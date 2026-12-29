// A second (third, …) real Postgres connection for tests of what two transactions do to each other.
//
// With DB_DRIVER=postgres the server has ONE synchronous connection (server/platform/db/pg/compat.ts), so inside one
// test process nothing ever runs concurrently on it. A PgConn is an ordinary asynchronous `pg` connection to the same
// throwaway schema, with the same session settings and value parsing, that runs the server's own dual-mode logic
// (server/platform/db/dual.ts: the generators the routes run) statement by statement through the same SQL translation.
// Two PgConns are two sessions as Postgres sees them: one can sit inside a transaction, holding its row locks, while
// the other runs and really waits for them.
//
// Test-only. What a generator does between its database steps (events, the access cache, closing collab rooms) runs
// in this process as usual; anything that goes through the server's own connection there would block the whole
// process on a lock a PgConn holds, so `guardServerConnection` makes that an error after a few seconds, not a hang.
import pg from 'pg';
import { databaseUrl } from '../../server/config.ts';
import { connectionConfig, sessionSetup, types } from '../../server/platform/db/pg/connect.mjs';
import { translate, type PgCompatDatabase } from '../../server/platform/db/pg/index.ts';
import type { Op, Q } from '../../server/platform/db/dual.ts';

type Statement = Exclude<Op, { m: 'tx' }>;

export interface StepHooks {
  /** Before a step runs. `inTx`: inside a transaction of this connection (its locks are held while this waits). */
  before?: (op: Op, at: { inTx: boolean }) => void | Promise<void>;
  /** After a statement has run (not called for a `tx` step as a whole). */
  after?: (op: Statement, at: { inTx: boolean }) => void | Promise<void>;
}

const toWire = (v: unknown): unknown => {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Uint8Array && !Buffer.isBuffer(v)) return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  if (v instanceof Date) return v.toISOString();
  return v;
};

const serverDb = async () => (await import('../../server/db.ts')).db as unknown as PgCompatDatabase;

/** A lock wait on the server's own connection becomes an error after `ms` instead of freezing the test process. */
export async function guardServerConnection(ms = 8000): Promise<void> {
  (await serverDb()).client.call({ sql: `SET lock_timeout = ${Number(ms)}`, mode: 'query' });
}

export class PgConn {
  readonly #client: pg.Client;
  readonly #db: PgCompatDatabase;
  #savepoints = 0;
  /** The Postgres backend process of this session (pg_stat_activity.pid). */
  pid = 0;

  private constructor(client: pg.Client, db: PgCompatDatabase) {
    this.#client = client;
    this.#db = db;
  }

  /** Connect to the schema the server in this process uses. */
  static async open(name: string): Promise<PgConn> {
    const db = await serverDb();
    const schema = db.client.call({ sql: 'SELECT current_schema() AS s', mode: 'query' }).rows[0].s as string;
    const client = new pg.Client({ ...connectionConfig(databaseUrl()), types, application_name: `test ${name}` });
    await client.connect();
    const conn = new PgConn(client, db);
    for (const s of sessionSetup({ searchPath: `"${schema.replace(/"/g, '""')}", public`, statementTimeoutMs: 30_000 })) await client.query(s);
    await client.query('SET lock_timeout = 20000'); // a test that would wait forever fails instead
    conn.pid = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
    return conn;
  }

  async close(): Promise<void> {
    await this.#client.end();
  }

  /** Plain Postgres SQL on this session. */
  async query<R = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<R[]> {
    return (await this.#client.query(text, values)).rows as R[];
  }

  /** Whether this session is waiting for a lock right now, as another session (`this`) sees it. */
  async isWaitingForLock(pid: number): Promise<boolean> {
    const r = await this.query<{ w: string | null }>('SELECT wait_event_type AS w FROM pg_stat_activity WHERE pid = $1', [pid]);
    return r[0]?.w === 'Lock';
  }

  /** Run a dual-mode computation on this session: what runAsync does, with hooks around each step. */
  run<R>(g: Q<R>, hooks: StepHooks = {}): Promise<R> {
    return this.#drive(g, hooks, false);
  }

  async #drive<R>(g: Q<R>, hooks: StepHooks, inTx: boolean): Promise<R> {
    let input: unknown;
    let failure: { e: unknown } | null = null;
    for (;;) {
      const step = failure ? g.throw(failure.e) : g.next(input);
      failure = null;
      if (step.done) return step.value;
      const op = step.value;
      try {
        await hooks.before?.(op, { inTx });
        if (op.m === 'tx') input = await this.#tx(op.body, hooks, inTx);
        else {
          input = await this.#exec(op);
          await hooks.after?.(op, { inTx });
        }
      } catch (e) {
        failure = { e };
      }
    }
  }

  /** A transaction; inside one, a savepoint (as dual.ts txAsync). A throw rolls back and is thrown on. */
  async #tx(body: () => Q<unknown>, hooks: StepHooks, inTx: boolean): Promise<unknown> {
    const sp = `test_sp_${++this.#savepoints}`;
    await this.#client.query(inTx ? `SAVEPOINT ${sp}` : 'BEGIN');
    try {
      const r = await this.#drive(body(), hooks, true);
      await this.#client.query(inTx ? `RELEASE SAVEPOINT ${sp}` : 'COMMIT');
      return r;
    } catch (e) {
      await this.#client.query(inTx ? `ROLLBACK TO SAVEPOINT ${sp}` : 'ROLLBACK');
      throw e;
    }
  }

  async #exec(op: Statement): Promise<unknown> {
    const tr = translate(op.sql, this.#db.catalog);
    const params = op.params;
    const values = tr.params.map((p) => {
      if (typeof p === 'number') {
        if (!Array.isArray(params) || p >= params.length) throw new RangeError(`Too few parameter values were provided: ${op.sql}`);
        return toWire(params[p]);
      }
      if (Array.isArray(params) || !(p in params)) throw new RangeError(`Missing named parameter "${p}": ${op.sql}`);
      return toWire((params as Record<string, unknown>)[p]);
    });
    const res = await this.#client.query({ text: tr.sql, values });
    const firstColumn = res.fields[0]?.name;
    const pluck = (r: Record<string, unknown> | undefined) => (r && firstColumn !== undefined ? r[firstColumn] : undefined);
    switch (op.m) {
      case 'all':
        return res.rows;
      case 'first':
        return res.rows[0];
      case 'value':
        return pluck(res.rows[0]);
      case 'column':
        return res.rows.map(pluck);
      case 'run':
        return res.rowCount ?? 0;
    }
  }
}

/** A point where one side stops until the test lets it go on. */
export function gate() {
  let hit!: () => void;
  let open!: () => void;
  const reached = new Promise<void>((r) => (hit = r));
  const opened = new Promise<void>((r) => (open = r));
  return {
    /** Resolves when the paused side has arrived. */
    reached,
    /** Let it go on. */
    open,
    /** Called by the paused side. */
    async wait() {
      hit();
      await opened;
    },
  };
}

/** Wait until session `pid` is waiting for a lock (seen from `monitor`); fails when it never does. */
export async function untilWaitingForLock(monitor: PgConn, pid: number, what: string, ms = 10_000): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await monitor.isWaitingForLock(pid)) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`${what}: expected it to wait for a row lock, but it did not`);
}
