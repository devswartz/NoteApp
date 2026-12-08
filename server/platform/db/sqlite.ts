// A Kysely SQLite dialect over an existing better-sqlite3 connection, for an app that is moving from
// synchronous better-sqlite3 calls to async repositories one area at a time.
//
// Generic: no imports from the app. It differs from Kysely's own SqliteDialect in four ways:
//
// 1. Kysely itself serializes the single connection (SqliteAdapter: no multiple connections), so a query from
//    another async chain waits for an open transaction to end instead of running inside it.
// 2. A statement cache, so a hot query isn't re-prepared on every call (better-sqlite3 statements are reusable).
// 3. Booleans are bound as 1/0 (SQLite has no boolean type; Postgres will take the booleans as they are).
// 4. Guards for the hybrid period, while sync code and repositories share the connection:
//    - A repository query issued while a *synchronous* better-sqlite3 transaction is open throws. Its awaited
//      query would run after that transaction had committed, outside it, so the write would silently escape
//      the transaction. Port the whole transaction instead.
//    - A Kysely transaction must finish within the macrotask it started in. On SQLite every query resolves as
//      a microtask, so a transaction that only awaits the database can't interleave with other requests.
//      Awaiting anything else inside it (a timer, the network, bcrypt) lets other requests' synchronous SQL
//      run inside the open transaction. In strict mode (tests, development) such a transaction is rolled
//      back with an error; otherwise it is reported through `onWarning` and commits as before.
import type BetterSqlite3 from 'better-sqlite3';
import {
  CompiledQuery,
  SqliteAdapter,
  SqliteIntrospector,
  SqliteQueryCompiler,
  type DatabaseConnection,
  type DatabaseIntrospector,
  type Dialect,
  type DialectAdapter,
  type Driver,
  type Kysely,
  type KyselyPlugin,
  type QueryCompiler,
  type QueryResult,
} from 'kysely';

export interface SqliteHybridOptions {
  /** The app's open better-sqlite3 connection. Kysely never closes it. */
  database: BetterSqlite3.Database;
  /** Throw (and roll back) on a transaction that spans macrotasks. Default: false. */
  strict?: boolean;
  /** Called with a description of a guard violation that didn't throw. */
  onWarning?: (message: string) => void;
  /** Most statements kept prepared. Default 500. */
  statementCacheSize?: number;
}

const bind = (v: unknown) => (typeof v === 'boolean' ? (v ? 1 : 0) : v);

class HybridConnection implements DatabaseConnection {
  readonly #db: BetterSqlite3.Database;
  readonly #cache = new Map<string, BetterSqlite3.Statement>();
  readonly #max: number;

  constructor(db: BetterSqlite3.Database, max: number) {
    this.#db = db;
    this.#max = max;
  }

  #prepare(sql: string): BetterSqlite3.Statement {
    let stmt = this.#cache.get(sql);
    if (stmt) {
      // Refresh its place: the cache drops the least recently used statement.
      this.#cache.delete(sql);
      this.#cache.set(sql, stmt);
      return stmt;
    }
    stmt = this.#db.prepare(sql);
    this.#cache.set(sql, stmt);
    if (this.#cache.size > this.#max) this.#cache.delete(this.#cache.keys().next().value!);
    return stmt;
  }

  async executeQuery<R>(compiled: CompiledQuery): Promise<QueryResult<R>> {
    const { sql, parameters } = compiled;
    const params = parameters.map(bind);
    // Transaction control and schema statements aren't cached: they are rare, and a cached statement must not
    // outlive the schema it was prepared against.
    const stmt = /^\s*(begin|commit|rollback|savepoint|release|create|drop|alter|pragma)\b/i.test(sql) ? this.#db.prepare(sql) : this.#prepare(sql);
    if (stmt.reader) return { rows: stmt.all(...params) as R[] };
    const { changes, lastInsertRowid } = stmt.run(...params);
    return { rows: [], numAffectedRows: BigInt(changes), insertId: lastInsertRowid != null ? BigInt(lastInsertRowid) : undefined };
  }

  // eslint-disable-next-line require-yield
  async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('streamQuery is not supported; use execute()');
  }
}

interface OpenTx {
  crossed: boolean;
}

export class SqliteHybridDriver implements Driver {
  readonly #opts: SqliteHybridOptions;
  #conn!: HybridConnection;
  /** The Kysely transaction holding the connection, if any. */
  #tx: OpenTx | null = null;

  constructor(opts: SqliteHybridOptions) {
    this.#opts = opts;
  }

  async init() {
    this.#conn = new HybridConnection(this.#opts.database, this.#opts.statementCacheSize ?? 500);
  }

  /** True while a Kysely transaction holds the connection. */
  get inKyselyTransaction() {
    return this.#tx !== null;
  }

  /**
   * Guard 1 (see the file comment). Runs synchronously when a query is compiled, which is the moment the caller
   * issues it: by the time the driver is asked for the connection, the sync transaction has already ended.
   */
  checkIssue() {
    if (this.#opts.database.inTransaction && !this.#tx)
      throw new Error(
        'A repository query was issued inside a synchronous better-sqlite3 transaction; it would run after that transaction ended. Move the whole transaction into the repository.',
      );
  }

  async acquireConnection(): Promise<DatabaseConnection> {
    // Kysely serializes access for SQLite (one connection): a transaction holds this until it ends.
    return this.#conn;
  }

  async beginTransaction(conn: DatabaseConnection) {
    // Marked open before `begin` runs, so there is no moment where SQLite is in this transaction but guard 1
    // would take it for a synchronous one.
    const tx: OpenTx = { crossed: false };
    this.#tx = tx;
    try {
      await conn.executeQuery(CompiledQuery.raw('begin'));
    } catch (e) {
      this.#tx = null;
      throw e;
    }
    // These fire only after control returned to the event loop: if the transaction is still open then, it
    // awaited something other than the database. Both, because a transaction begun inside a setImmediate
    // callback would see a timer first, and one begun in a timer would see the immediate first.
    const mark = () => {
      if (this.#tx === tx) tx.crossed = true;
    };
    setImmediate(mark);
    setTimeout(mark, 0).unref();
  }

  async commitTransaction(conn: DatabaseConnection) {
    const tx = this.#tx;
    if (tx?.crossed) {
      const msg = 'A transaction stayed open across the event loop (it awaited something other than the database).';
      if (this.#opts.strict) throw new Error(msg); // Kysely rolls back on a throw here
      this.#opts.onWarning?.(msg);
    }
    await conn.executeQuery(CompiledQuery.raw('commit'));
    this.#tx = null;
  }

  async rollbackTransaction(conn: DatabaseConnection) {
    try {
      // A failed statement can already have ended the transaction (SQLite rolls back on some errors).
      if (this.#opts.database.inTransaction) await conn.executeQuery(CompiledQuery.raw('rollback'));
    } finally {
      this.#tx = null;
    }
  }

  async savepoint(conn: DatabaseConnection, name: string) {
    await conn.executeQuery(CompiledQuery.raw(`savepoint "${name}"`));
  }

  async rollbackToSavepoint(conn: DatabaseConnection, name: string) {
    await conn.executeQuery(CompiledQuery.raw(`rollback to "${name}"`));
  }

  async releaseSavepoint(conn: DatabaseConnection, name: string) {
    await conn.executeQuery(CompiledQuery.raw(`release "${name}"`));
  }

  async releaseConnection() {}

  async destroy() {
    // The connection belongs to the app; it closes it.
  }
}

export class SqliteHybridDialect implements Dialect {
  readonly driver: SqliteHybridDriver;
  constructor(opts: SqliteHybridOptions) {
    this.driver = new SqliteHybridDriver(opts);
  }
  createDriver(): Driver {
    return this.driver;
  }
  /** A plugin running guard 1 when each query is issued. */
  readonly plugin: KyselyPlugin = {
    transformQuery: (args) => {
      this.driver.checkIssue();
      return args.node;
    },
    transformResult: async (args) => args.result,
  };
  createQueryCompiler(): QueryCompiler {
    return new SqliteQueryCompiler();
  }
  createAdapter(): DialectAdapter {
    return new SqliteAdapter();
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  createIntrospector(db: Kysely<any>): DatabaseIntrospector {
    return new SqliteIntrospector(db);
  }
}
