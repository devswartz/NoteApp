// A read-only Kysely handle whose queries don't block the event loop. Generic: no app imports.
//
// On Postgres the app's connection is synchronous (server/platform/db/pg/compat.ts: the main thread waits on
// Atomics.wait for every statement), and so is every Kysely query over it: an `await` on it resolves as a microtask,
// so a long run of queries (the version sweep, "Export my data") holds the event loop from start to end and every
// other request waits. This handle sends its queries to the compat database's asynchronous read pool instead
// (readAsync): each one is real I/O, and other requests run while Postgres works.
//
// Rules:
// - Reads only. The pool is read-only on the server (default_transaction_read_only): a write fails.
// - No transactions (begin throws). Each read sees the latest committed data, not an open transaction on the
//   synchronous connection, so use it only where the reads don't need to see the caller's own uncommitted writes.
// - Same SQL as the synchronous handle (SQLite dialect, translated per statement), same row shapes.
import {
  SqliteAdapter,
  SqliteIntrospector,
  SqliteQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type DatabaseIntrospector,
  type Dialect,
  type DialectAdapter,
  type Driver,
  type Kysely,
  type QueryCompiler,
  type QueryResult,
} from 'kysely';

/** The compat database's asynchronous read (server/platform/db/pg/compat.ts PgCompatDatabase.readAsync). */
export interface AsyncReader {
  readAsync(sql: string, ...args: unknown[]): Promise<unknown[]>;
}

const bind = (v: unknown) => (typeof v === 'boolean' ? (v ? 1 : 0) : v);

class AsyncReadConnection implements DatabaseConnection {
  readonly #reader: AsyncReader;
  constructor(reader: AsyncReader) {
    this.#reader = reader;
  }
  async executeQuery<R>(compiled: CompiledQuery): Promise<QueryResult<R>> {
    return { rows: (await this.#reader.readAsync(compiled.sql, compiled.parameters.map(bind))) as R[] };
  }
  // eslint-disable-next-line require-yield
  async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('streamQuery is not supported; use execute()');
  }
}

const noTx = () => {
  throw new Error('The read-only database handle has no transactions: use the read-write handle');
};

class AsyncReadDriver implements Driver {
  readonly #conn: AsyncReadConnection;
  constructor(reader: AsyncReader) {
    this.#conn = new AsyncReadConnection(reader);
  }
  async init() {}
  async acquireConnection(): Promise<DatabaseConnection> {
    // One object; the reader's pool runs several queries at once.
    return this.#conn;
  }
  async beginTransaction() {
    noTx();
  }
  async commitTransaction() {
    noTx();
  }
  async rollbackTransaction() {
    noTx();
  }
  async releaseConnection() {}
  async destroy() {}
}

export class AsyncReadDialect implements Dialect {
  readonly #reader: AsyncReader;
  constructor(reader: AsyncReader) {
    this.#reader = reader;
  }
  createDriver(): Driver {
    return new AsyncReadDriver(this.#reader);
  }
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

/** True for a connection that can serve the read-only handle (the Postgres compat database). */
export const hasAsyncReads = (database: unknown): database is AsyncReader => typeof (database as Partial<AsyncReader>)?.readAsync === 'function';
