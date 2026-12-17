// A better-sqlite3-compatible database over one synchronous Postgres connection. Generic: no app imports.
//
// Why: most of the server still calls better-sqlite3 synchronously (db.prepare(...).get()), and the repositories
// (Kysely) share that connection inside the same transactions. With DB_DRIVER=postgres the app gets this object as
// its `db` instead of a better-sqlite3 Database, so the whole app (sync code and repositories) moves to Postgres at
// once, with the same single-connection, single-writer model it has on SQLite.
//
// How: a worker thread holds a `pg` Client (worker.mjs). Each statement is posted to it and the main thread blocks
// on Atomics.wait until the result is back (one network round trip per statement, no event-loop turn). SQL is
// translated once per statement text (translate.ts) and kept as a named prepared statement on the server.
//
// Reads that may take long (the version sweep's candidates, "Export my data") can instead go through readAsync():
// a small pool of ordinary asynchronous `pg` connections in the main thread, read-only on the server side
// (default_transaction_read_only), so the event loop keeps running while Postgres works. They see committed data
// only: never use them for a read that must see the caller's own open transaction.
//
// Semantics kept from better-sqlite3:
// - db.transaction(fn): BEGIN/COMMIT, nested calls are SAVEPOINTs, a throw rolls back (to the savepoint) and
//   rethrows; a transaction function may not return a promise.
// - A statement that fails inside a transaction doesn't abort the transaction (better-sqlite3/SQLite behaviour): each
//   statement inside a transaction runs under its own savepoint in the worker (option `statementSavepoints`).
// - Results: rows as objects, integers as numbers, booleans as 1/0; run() → { changes, lastInsertRowid }.
// - Errors: constraint failures carry SQLite's codes and messages (SQLITE_CONSTRAINT_UNIQUE, "UNIQUE constraint
//   failed: t.c", …), plus the Postgres code as `pgCode`.
import { MessageChannel, Worker, receiveMessageOnPort, type MessagePort } from 'node:worker_threads';
import pg from 'pg';
import { connectionConfig, sessionSetup, types } from './connect.mjs';
import { translate, type Catalog, type Translated } from './translate.ts';

export interface PgSyncOptions {
  connectionString: string;
  /** search_path for the connection (the app schema first). */
  searchPath?: string;
  /** Server-side statement timeout. Default 30 s. */
  statementTimeoutMs?: number;
  /** How long the main thread waits for a result before giving up. Default: statement timeout + 5 s. */
  waitTimeoutMs?: number;
  /** Savepoint around each statement inside a transaction: 'all' (default, exact better-sqlite3 behaviour), 'writes', 'off'. */
  statementSavepoints?: 'all' | 'writes' | 'off';
  /** Translated statements kept. Default 2000. */
  cacheSize?: number;
  applicationName?: string;
  /** Connections in the asynchronous read pool (readAsync). Default 4. */
  readPoolSize?: number;
}

interface WireResult {
  rows: Record<string, unknown>[];
  fields: string[];
  rowCount: number;
  command?: string;
}
interface WireError {
  message: string;
  code?: string;
  detail?: string;
  constraint?: string;
  table?: string;
  column?: string;
  hint?: string;
  position?: string;
}

/** Statistics: statements and time spent waiting on Postgres (for latency measurements). */
export interface PgStats {
  statements: number;
  roundTrips: number;
  waitMs: number;
  /** Statements run on the asynchronous read pool (readAsync). */
  asyncReads: number;
}

export class SqliteCompatError extends Error {
  code: string;
  pgCode?: string;
  sql?: string;
  constructor(message: string, code: string, pgCode?: string, sql?: string) {
    super(message);
    this.name = 'SqliteError';
    this.code = code;
    this.pgCode = pgCode;
    this.sql = sql;
  }
}

function mapError(e: WireError, sql: string): SqliteCompatError {
  const cols = () => {
    const m = /^Key \((.+?)\)=/.exec(e.detail ?? '');
    return m ? m[1].split(',').map((c) => `${e.table}.${c.trim().replace(/^"|"$/g, '')}`).join(', ') : `${e.table}`;
  };
  switch (e.code) {
    case '23505':
      return new SqliteCompatError(`UNIQUE constraint failed: ${cols()}`, 'SQLITE_CONSTRAINT_UNIQUE', e.code, sql);
    case '23503':
      return new SqliteCompatError('FOREIGN KEY constraint failed', 'SQLITE_CONSTRAINT_FOREIGNKEY', e.code, sql);
    case '23514':
      return new SqliteCompatError(`CHECK constraint failed: ${e.constraint ?? ''}`, 'SQLITE_CONSTRAINT_CHECK', e.code, sql);
    case '23502':
      return new SqliteCompatError(`NOT NULL constraint failed: ${e.table}.${e.column}`, 'SQLITE_CONSTRAINT_NOTNULL', e.code, sql);
    case '40001':
    case '40P01':
    case '55P03':
      return new SqliteCompatError(`database is locked (${e.message})`, 'SQLITE_BUSY', e.code, sql);
    case '57014':
      return new SqliteCompatError(`interrupted: ${e.message}`, 'SQLITE_INTERRUPT', e.code, sql);
    default: {
      const where = e.position ? ` at ${e.position}` : '';
      return new SqliteCompatError(`${e.message}${where}${e.hint ? ` (${e.hint})` : ''} [pg ${e.code ?? '?'}] in: ${sql}`, 'SQLITE_ERROR', e.code, sql);
    }
  }
}

/** The synchronous client: one worker, one connection. */
export class PgSyncClient {
  readonly #worker: Worker;
  readonly #port: MessagePort;
  readonly #flag: Int32Array;
  /** Never notified: Atomics.wait on it is a short sleep. */
  readonly #sleep = new Int32Array(new SharedArrayBuffer(4));
  #seq = 0;
  readonly #waitMs: number;
  readonly stats: PgStats = { statements: 0, roundTrips: 0, waitMs: 0, asyncReads: 0 };
  #closed = false;

  constructor(opts: PgSyncOptions) {
    const { port1, port2 } = new MessageChannel();
    const sab = new SharedArrayBuffer(4);
    this.#flag = new Int32Array(sab);
    this.#port = port1;
    const statementTimeoutMs = opts.statementTimeoutMs ?? 30_000;
    this.#waitMs = opts.waitTimeoutMs ?? statementTimeoutMs + 5_000;
    this.#worker = new Worker(new URL('./worker.mjs', import.meta.url), {
      workerData: {
        port: port2,
        flag: sab,
        connectionString: opts.connectionString,
        searchPath: opts.searchPath,
        statementTimeoutMs,
        applicationName: opts.applicationName,
      },
      transferList: [port2],
      // No TypeScript loader needed in the worker (plain .mjs), and none wanted: it must start fast.
      execArgv: [],
    });
    this.#worker.unref();
    this.#port.unref();
  }

  /** Run one request on the worker and wait for its answer. */
  call(req: { sql: string; params?: unknown[]; mode: 'query' | 'simple' | 'wrap' | 'close'; name?: string }): WireResult {
    if (this.#closed) throw new SqliteCompatError('The database connection is not open', 'SQLITE_MISUSE');
    const t0 = performance.now();
    const deadline = t0 + this.#waitMs;
    const id = ++this.#seq;
    Atomics.store(this.#flag, 0, 0);
    this.#port.postMessage({ ...req, id });
    // Wait for the answer with this id. The worker posts the answer, then sets the flag; the flag can be seen before
    // the message is (so poll a little longer), and an answer to an earlier call that timed out can still arrive
    // (dropped by its id).
    let msg: { id: number; ok: boolean; result?: WireResult; error?: WireError } | undefined;
    let spins = 0;
    for (;;) {
      const m = receiveMessageOnPort(this.#port)?.message as typeof msg;
      if (m) {
        if (m.id === id) {
          msg = m;
          break;
        }
        continue; // a late answer to an earlier call
      }
      const left = deadline - performance.now();
      if (left <= 0) break;
      if (Atomics.load(this.#flag, 0) === 0) {
        Atomics.wait(this.#flag, 0, 0, left);
      } else if (++spins < 2000) {
        Atomics.wait(this.#sleep, 0, 0, 0.1);
      } else {
        // The flag was left set by a late answer: clear it and wait for ours.
        Atomics.store(this.#flag, 0, 0);
        spins = 0;
      }
    }
    this.stats.waitMs += performance.now() - t0;
    this.stats.statements++;
    this.stats.roundTrips += req.mode === 'wrap' ? 3 : 1;
    if (!msg) throw new SqliteCompatError(`Postgres did not answer within ${this.#waitMs} ms`, 'SQLITE_BUSY');
    if (!msg.ok) throw mapError(msg.error!, req.sql);
    return msg.result!;
  }

  close() {
    if (this.#closed) return;
    try {
      this.call({ sql: '', mode: 'close' });
    } finally {
      this.#closed = true;
      void this.#worker.terminate();
    }
  }
}

type Param = unknown;

/** PG_TRACE=1: log every statement (translated) to stderr. */
const TRACE = process.env.PG_TRACE === '1';

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Uint8Array) && !(v instanceof Date);

function toWire(v: unknown): unknown {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Uint8Array && !Buffer.isBuffer(v)) return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  if (v instanceof Date) return v.toISOString();
  return v;
}

function fromWire(row: Record<string, unknown>) {
  // Structured clone turns Buffers into Uint8Arrays: give the app Buffers back, as better-sqlite3 does.
  for (const k in row) {
    const v = row[k];
    if (v instanceof Uint8Array && !Buffer.isBuffer(v)) row[k] = Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  }
  return row;
}

export class PgStatement {
  readonly #db: PgCompatDatabase;
  readonly #tr: Translated;
  readonly source: string;
  #pluck = false;
  #raw = false;
  #bound: Param[] | null = null;

  constructor(db: PgCompatDatabase, tr: Translated, source: string) {
    this.#db = db;
    this.#tr = tr;
    this.source = source;
  }

  get reader() {
    return this.#tr.reader;
  }
  get readonly() {
    return this.#tr.verb === 'select';
  }
  get busy() {
    return false;
  }
  get database() {
    return this.#db;
  }

  pluck(on = true) {
    this.#pluck = on;
    if (on) this.#raw = false;
    return this;
  }
  raw(on = true) {
    this.#raw = on;
    if (on) this.#pluck = false;
    return this;
  }
  expand() {
    throw new Error('expand() is not supported on Postgres');
  }
  safeIntegers() {
    return this;
  }
  bind(...args: Param[]) {
    this.#bound = args;
    return this;
  }

  #values(args: Param[]): unknown[] {
    const all = this.#bound ?? args;
    const positional: unknown[] = [];
    let named: Record<string, unknown> | null = null;
    for (const a of all) {
      if (Array.isArray(a)) positional.push(...a);
      else if (isPlainObject(a)) named = { ...(named ?? {}), ...a };
      else positional.push(a);
    }
    const nPositional = this.#tr.params.filter((p) => typeof p === 'number').reduce((m, p) => Math.max(m, (p as number) + 1), 0);
    if (positional.length > nPositional) throw new RangeError('Too many parameter values were provided');
    if (positional.length < nPositional) throw new RangeError('Too few parameter values were provided');
    return this.#tr.params.map((p) => {
      if (typeof p === 'number') return toWire(positional[p]);
      if (!named || !(p in named)) throw new RangeError(`Missing named parameter "${p}"`);
      return toWire(named[p]);
    });
  }

  #exec(args: Param[]) {
    return this.#db._execute(this.#tr, this.#values(args));
  }

  #shape(row: Record<string, unknown>, fields: string[]) {
    fromWire(row);
    if (this.#pluck) return row[fields[0]];
    if (this.#raw) return fields.map((f) => row[f]);
    return row;
  }

  get(...args: Param[]) {
    if (!this.#tr.reader) throw new TypeError('This statement does not return data. Use run() instead');
    const r = this.#exec(args);
    return r.rows.length ? this.#shape(r.rows[0], r.fields) : undefined;
  }

  all(...args: Param[]) {
    if (!this.#tr.reader) throw new TypeError('This statement does not return data. Use run() instead');
    const r = this.#exec(args);
    return r.rows.map((row) => this.#shape(row, r.fields));
  }

  /**
   * all(), on the asynchronous read pool: the event loop runs while Postgres works. Read-only statements only, and
   * only committed data is seen (not the synchronous connection's open transaction).
   */
  async allAsync(...args: Param[]) {
    if (!this.#tr.reader || this.#tr.control || !['select', 'with', 'values'].includes(this.#tr.verb))
      throw new TypeError(`Only a read-only statement can run on the read pool: ${this.source}`);
    const r = await this.#db._readAsync(this.#tr, this.#values(args));
    return r.rows.map((row) => this.#shape(row, r.fields));
  }

  *iterate(...args: Param[]) {
    yield* this.all(...args);
  }

  run(...args: Param[]) {
    const r = this.#exec(args);
    let lastInsertRowid: number | bigint = 0;
    if (this.#tr.insertTable && r.rows.length && this.#tr.returning) {
      const last = r.rows[r.rows.length - 1];
      const id = last.__rowid ?? last.id;
      if (typeof id === 'number') lastInsertRowid = id;
    }
    return { changes: r.rowCount, lastInsertRowid };
  }

  columns() {
    throw new Error('columns() is not supported on Postgres');
  }
}

/** The better-sqlite3 Database surface the app uses, over Postgres. */
export class PgCompatDatabase {
  readonly client: PgSyncClient;
  readonly name = 'postgres';
  readonly memory = false;
  readonly readonly = false;
  readonly #opts: PgSyncOptions;
  readonly #cache = new Map<string, Translated>();
  readonly #names = new Map<string, string>();
  #depth = 0;
  #aborted = false;
  #open = true;
  readonly #pk = new Map<string, string[] | undefined>();
  readonly #cols = new Map<string, string[] | undefined>();
  readonly #identity = new Map<string, string | null>();
  /** The asynchronous read pool (readAsync), opened on first use. */
  #readPool: pg.Pool | null = null;
  /** Named statements already prepared on each read connection. */
  readonly #readNames = new Map<string, string>();
  #readSetup: string[] = [];
  readonly #readReady = new WeakSet<pg.PoolClient>();
  readonly catalog: Catalog;

  constructor(opts: PgSyncOptions) {
    this.#opts = opts;
    this.client = new PgSyncClient(opts);
    this.catalog = {
      primaryKey: (t) => {
        if (!this.#pk.has(t)) {
          const r = this.client.call({
            sql: `SELECT a.attname AS c FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
                  WHERE i.indrelid = to_regclass($1) AND i.indisprimary ORDER BY array_position(i.indkey::int2[], a.attnum)`,
            params: [t],
            mode: 'query',
          });
          this.#pk.set(t, r.rows.length ? r.rows.map((x) => x.c as string) : undefined);
        }
        return this.#pk.get(t);
      },
      columns: (t) => {
        if (!this.#cols.has(t)) {
          const r = this.client.call({
            sql: `SELECT column_name AS c FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1
                    AND is_generated = 'NEVER' AND column_name <> 'rowid' ORDER BY ordinal_position`,
            params: [t],
            mode: 'query',
          });
          this.#cols.set(t, r.rows.length ? r.rows.map((x) => x.c as string) : undefined);
        }
        return this.#cols.get(t);
      },
    };
  }

  get open() {
    return this.#open;
  }
  get inTransaction() {
    return this.#depth > 0;
  }
  get stats() {
    return this.client.stats;
  }

  /** The identity column of a table (AUTOINCREMENT ids), for lastInsertRowid. */
  #identityOf(table: string): string | null {
    if (!this.#identity.has(table)) {
      const r = this.client.call({
        sql: `SELECT column_name AS c FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND is_identity = 'YES' AND column_name <> 'rowid'`,
        params: [table],
        mode: 'query',
      });
      this.#identity.set(table, (r.rows[0]?.c as string) ?? null);
    }
    return this.#identity.get(table)!;
  }

  #translate(sql: string): Translated {
    let tr = this.#cache.get(sql);
    if (tr) {
      this.#cache.delete(sql);
      this.#cache.set(sql, tr);
      return tr;
    }
    tr = translate(sql, this.catalog);
    // INSERT into a table with an identity id: return it for lastInsertRowid.
    if (tr.verb === 'insert' && tr.insertTable && !tr.returning) {
      const id = this.#identityOf(tr.insertTable);
      if (id) {
        const body = tr.sql.replace(/[\s;]+$/, '');
        tr = { ...tr, sql: `${body} RETURNING "${id}" AS __rowid`, returning: true };
      }
    }
    this.#cache.set(sql, tr);
    if (this.#cache.size > (this.#opts.cacheSize ?? 2000)) this.#cache.delete(this.#cache.keys().next().value!);
    return tr;
  }

  prepare(sql: string) {
    if (!this.#open) throw new TypeError('The database connection is not open');
    return new PgStatement(this, this.#translate(sql), sql);
  }

  /** @internal Run a translated statement with its wire values, keeping transaction state. */
  _execute(tr: Translated, values: unknown[]): WireResult {
    if (tr.control) return this.#control(tr);
    if (this.#aborted) throw new SqliteCompatError('The transaction was aborted by an earlier error; roll it back', 'SQLITE_ERROR');
    const sp = this.#opts.statementSavepoints ?? 'all';
    const wrap = this.#depth > 0 && (sp === 'all' || (sp === 'writes' && !tr.reader));
    let name: string | undefined;
    if (['select', 'insert', 'update', 'delete', 'with', 'values'].includes(tr.verb)) {
      name = this.#names.get(tr.sql);
      if (!name) {
        name = `nv${this.#names.size + 1}`;
        this.#names.set(tr.sql, name);
      }
    }
    try {
      const r = this.client.call({ sql: tr.sql, params: values, mode: wrap ? 'wrap' : 'query', name });
      if (TRACE) process.stderr.write(`[pg] ${tr.sql.replace(/\s+/g, ' ').slice(0, 400)} ${JSON.stringify(values).slice(0, 200)} -> ${r.rowCount}
`);
      return r;
    } catch (e) {
      if (TRACE) process.stderr.write(`[pg] FAIL ${tr.sql.replace(/\s+/g, ' ')} ${JSON.stringify(values).slice(0, 300)} -> ${(e as Error).message}
`);
      if (this.#depth > 0 && !wrap) this.#aborted = true;
      throw e;
    }
  }

  #pool(): pg.Pool {
    if (this.#readPool) return this.#readPool;
    const o = this.#opts;
    const setup = sessionSetup({ searchPath: o.searchPath, statementTimeoutMs: o.statementTimeoutMs ?? 30_000, readOnly: true });
    const pool = new pg.Pool({
      ...connectionConfig(o.connectionString),
      types,
      application_name: `${o.applicationName ?? 'notivelo'}-read`,
      max: o.readPoolSize ?? 4,
      idleTimeoutMillis: 30_000,
      // Idle read connections never keep the process alive (tests, shutdown).
      allowExitOnIdle: true,
    });
    this.#readSetup = setup;
    // An idle connection that drops is removed by the pool; the next query opens a new one.
    pool.on('error', () => {});
    this.#readPool = pool;
    return pool;
  }

  /** A read connection with the session settings applied (a failed setup discards the connection and throws). */
  async #readClient(): Promise<pg.PoolClient> {
    const c = await this.#pool().connect();
    if (this.#readReady.has(c)) return c;
    try {
      for (const q of this.#readSetup) await c.query(q);
    } catch (e) {
      c.release(e as Error);
      throw e;
    }
    this.#readReady.add(c);
    return c;
  }

  /** @internal Run a translated read on the asynchronous pool. */
  async _readAsync(tr: Translated, values: unknown[]): Promise<WireResult> {
    if (!this.#open) throw new SqliteCompatError('The database connection is not open', 'SQLITE_MISUSE');
    let name = this.#readNames.get(tr.sql);
    if (!name) {
      name = `nr${this.#readNames.size + 1}`;
      this.#readNames.set(tr.sql, name);
    }
    this.client.stats.asyncReads++;
    let c: pg.PoolClient | undefined;
    let broken: Error | undefined;
    try {
      c = await this.#readClient();
      const r = await c.query({ name, text: tr.sql, values });
      if (TRACE) process.stderr.write(`[pg read] ${tr.sql.replace(/\s+/g, ' ').slice(0, 400)} ${JSON.stringify(values).slice(0, 200)} -> ${r.rowCount}
`);
      return { rows: r.rows.map(fromWire), fields: r.fields.map((f) => f.name), rowCount: r.rowCount ?? 0, command: r.command };
    } catch (e) {
      // A connection-level failure (no SQLSTATE): don't hand that connection out again.
      if (!(e as WireError).code) broken = e as Error;
      const err = e as WireError;
      throw mapError({ message: err.message ?? String(e), code: err.code, detail: err.detail, constraint: err.constraint, table: err.table, column: err.column, hint: err.hint, position: err.position }, tr.sql);
    } finally {
      c?.release(broken);
    }
  }

  /** Every row of a read-only statement (better-sqlite3 SQL and parameters), on the asynchronous read pool. */
  readAsync(sql: string, ...args: Param[]): Promise<unknown[]> {
    return this.prepare(sql).allAsync(...args);
  }

  #control(tr: Translated): WireResult {
    const run = (sql: string) => this.client.call({ sql, mode: 'query' });
    switch (tr.control) {
      case 'begin':
        if (this.#depth > 0) throw new SqliteCompatError('cannot start a transaction within a transaction', 'SQLITE_ERROR');
        run('BEGIN');
        this.#depth = 1;
        this.#aborted = false;
        return { rows: [], fields: [], rowCount: 0 };
      case 'commit':
        if (this.#depth === 0) throw new SqliteCompatError('cannot commit - no transaction is active', 'SQLITE_ERROR');
        try {
          run(this.#aborted ? 'ROLLBACK' : 'COMMIT');
        } finally {
          this.#depth = 0;
        }
        if (this.#aborted) {
          this.#aborted = false;
          throw new SqliteCompatError('The transaction was aborted by an earlier error and has been rolled back', 'SQLITE_ERROR');
        }
        return { rows: [], fields: [], rowCount: 0 };
      case 'rollback':
        if (this.#depth === 0) throw new SqliteCompatError('cannot rollback - no transaction is active', 'SQLITE_ERROR');
        try {
          run('ROLLBACK');
        } finally {
          this.#depth = 0;
          this.#aborted = false;
        }
        return { rows: [], fields: [], rowCount: 0 };
      case 'savepoint':
        if (this.#depth === 0) {
          // SQLite: a SAVEPOINT outside a transaction starts one.
          run('BEGIN');
          this.#depth = 1;
        }
        this.#depth++;
        run(tr.sql);
        return { rows: [], fields: [], rowCount: 0 };
      case 'release':
        run(tr.sql);
        this.#depth = Math.max(1, this.#depth - 1);
        return { rows: [], fields: [], rowCount: 0 };
      case 'rollback_to':
        run(tr.sql);
        this.#aborted = false;
        return { rows: [], fields: [], rowCount: 0 };
    }
    return { rows: [], fields: [], rowCount: 0 };
  }

  exec(sql: string) {
    const tr = translate(sql, this.catalog);
    if (tr.control) {
      this.#control(tr);
      return this;
    }
    this.client.call({ sql: tr.sql, mode: 'simple' });
    return this;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  transaction<F extends (...args: any[]) => any>(fn: F) {
    const wrapped = (...args: Parameters<F>): ReturnType<F> => {
      const outer = this.#depth === 0;
      const sp = `nv_tx_${this.#depth}`;
      if (outer) this.#control({ control: 'begin' } as Translated);
      else {
        this.client.call({ sql: `SAVEPOINT ${sp}`, mode: 'query' });
        this.#depth++;
      }
      let result: ReturnType<F>;
      try {
        result = fn(...args);
        if (result && typeof (result as { then?: unknown }).then === 'function')
          throw new TypeError('Transaction function cannot return a promise');
      } catch (e) {
        if (outer) {
          if (this.#depth > 0) this.#control({ control: 'rollback' } as Translated);
        } else {
          this.#depth--;
          try {
            this.client.call({ sql: `ROLLBACK TO SAVEPOINT ${sp}`, mode: 'query' });
            this.client.call({ sql: `RELEASE SAVEPOINT ${sp}`, mode: 'query' });
            this.#aborted = false;
          } catch {
            // The outer transaction will fail on its own.
          }
        }
        throw e;
      }
      if (outer) this.#control({ control: 'commit' } as Translated);
      else {
        this.#depth--;
        this.client.call({ sql: `RELEASE SAVEPOINT ${sp}`, mode: 'query' });
      }
      return result;
    };
    const t = wrapped as typeof wrapped & { deferred: typeof wrapped; immediate: typeof wrapped; exclusive: typeof wrapped; default: typeof wrapped };
    t.deferred = t.immediate = t.exclusive = t.default = wrapped;
    return t;
  }

  pragma(source: string, opts?: { simple?: boolean }): unknown {
    const m = /^\s*(\w+)\s*(?:=\s*(.+?))?\s*;?\s*$/.exec(source);
    const name = /^\s*(\w+)/.exec(source)?.[1]?.toLowerCase();
    const simple = (v: unknown, key: string) => (opts?.simple ? v : [{ [key]: v }]);
    switch (name) {
      case 'foreign_keys':
        return m?.[2] !== undefined ? [] : simple(1, 'foreign_keys');
      case 'journal_mode':
        return simple('wal', 'journal_mode');
      case 'busy_timeout':
      case 'synchronous':
      case 'cache_size':
      case 'wal_checkpoint':
      case 'optimize':
        return opts?.simple ? undefined : [];
      case 'foreign_key_check':
        return [];
      case 'foreign_key_list': {
        // PRAGMA foreign_key_list(t): one row per column of each foreign key of t, SQLite's shape.
        const table = /\(\s*["'`]?(\w+)["'`]?\s*\)/.exec(source)?.[1] ?? '';
        const act: Record<string, string> = { a: 'NO ACTION', r: 'RESTRICT', c: 'CASCADE', n: 'SET NULL', d: 'SET DEFAULT' };
        const r = this.client.call({
          sql: `SELECT c.conname AS name, ref.relname AS "table", a.attname AS "from", af.attname AS "to",
                       c.confupdtype AS upd, c.confdeltype AS del, (k.ord - 1)::int AS seq
                  FROM pg_constraint c
                  JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
                  JOIN pg_class ref ON ref.oid = c.confrelid
                  CROSS JOIN LATERAL unnest(c.conkey, c.confkey) WITH ORDINALITY AS k(attnum, fattnum, ord)
                  JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
                  JOIN pg_attribute af ON af.attrelid = c.confrelid AND af.attnum = k.fattnum
                 WHERE c.contype = 'f' AND n.nspname = current_schema() AND t.relname = $1
                 ORDER BY c.conname, k.ord`,
          params: [table],
          mode: 'query',
        });
        const ids = new Map<string, number>();
        return r.rows.map((row) => {
          if (!ids.has(row.name as string)) ids.set(row.name as string, ids.size);
          return {
            id: ids.get(row.name as string),
            seq: row.seq,
            table: row.table,
            from: row.from,
            to: row.to,
            on_update: act[row.upd as string] ?? 'NO ACTION',
            on_delete: act[row.del as string] ?? 'NO ACTION',
            match: 'NONE',
          };
        });
      }
      case 'table_info': {
        const table = (/\(\s*["'`]?(\w+)["'`]?\s*\)/.exec(source)?.[1] ?? '').trim();
        const r = this.client.call({
          sql: `SELECT (a.attnum - 1)::int AS cid, a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
                       a.attnotnull::int AS notnull, pg_get_expr(d.adbin, d.adrelid) AS dflt_value,
                       coalesce(array_position(pk.conkey, a.attnum), 0)::int AS pk
                  FROM pg_attribute a
                  JOIN pg_class t ON t.oid = a.attrelid JOIN pg_namespace n ON n.oid = t.relnamespace
                  LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                  LEFT JOIN pg_constraint pk ON pk.conrelid = t.oid AND pk.contype = 'p'
                 WHERE n.nspname = current_schema() AND t.relname = $1 AND a.attnum > 0 AND NOT a.attisdropped
                 ORDER BY a.attnum`,
          params: [table],
          mode: 'query',
        });
        return r.rows;
      }
      case 'user_version': {
        const r = this.client.call({ sql: 'SELECT coalesce(max(version), 0) AS v FROM schema_migrations', mode: 'query' });
        return simple(Number(r.rows[0]?.v ?? 0), 'user_version');
      }
      default:
        throw new SqliteCompatError(`PRAGMA ${source} is not supported on Postgres`, 'SQLITE_ERROR');
    }
  }

  function(): never {
    throw new Error('User-defined SQL functions are not supported on Postgres');
  }
  aggregate(): never {
    throw new Error('User-defined aggregates are not supported on Postgres');
  }
  backup(): never {
    throw new Error('backup() is not supported on Postgres: use pg_dump');
  }
  serialize(): never {
    throw new Error('serialize() is not supported on Postgres');
  }

  close() {
    if (!this.#open) return this;
    this.#open = false;
    this.client.close();
    void this.#readPool?.end().catch(() => {});
    this.#readPool = null;
    return this;
  }
}
