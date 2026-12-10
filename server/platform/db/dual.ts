// One piece of database logic, two ways to run it, for the period while synchronous code and repositories coexist.
// Generic: no app imports.
//
// Logic that is still called from synchronous code (inside a better-sqlite3 transaction, or from a sync caller that
// can't await) and from async repository code is written ONCE, as a generator that yields its queries:
//
//   function* taskRow(id: string): Q<TaskRow | undefined> {
//     return yield* first<TaskRow>('SELECT * FROM tasks WHERE id = ?', [id]);
//   }
//   function* rename(id: string, title: string): Q<void> {
//     yield* tx(function* () {                       // a transaction (joins the caller's, if any)
//       if (!(yield* taskRow(id))) throw new Error('gone');
//       yield* run('UPDATE tasks SET title = ? WHERE id = ?', [title, id]);
//     });
//   }
//
//   runSync(rawDb, rename(id, t))        // legacy callers: better-sqlite3, synchronous, as before
//   await runAsync(kysely, rename(id, t)) // repositories: Kysely (and later Postgres), awaiting only the database
//
// Both runners execute exactly the same statements in the same order, so the two entry points can't drift apart. SQL
// text and parameters follow server/platform/db/raw.ts (`@name` with an object, `?` with an array). Plain synchronous
// code (publishing events, pure helpers) may be called between yields in both modes. When the last synchronous caller
// is ported, the generator can be rewritten as a plain async function and runSync deleted.
import type BetterSqlite3 from 'better-sqlite3';
import { sql, type Kysely } from 'kysely';
import { all as allA, column as columnA, first as firstA, run as runA, value as valueA, type Params } from './raw.ts';
import { inTx } from './index.ts';

type Method = 'all' | 'first' | 'value' | 'column' | 'run';
export type Op = { m: Method; sql: string; params: Params } | { m: 'tx'; body: () => Q<unknown> };
/** A database computation: a generator yielding queries, returning R. */
export type Q<R> = Generator<Op, R, unknown>;

export function* all<R>(sql: string, params: Params = {}): Q<R[]> {
  return (yield { m: 'all', sql, params }) as R[];
}
export function* first<R>(sql: string, params: Params = {}): Q<R | undefined> {
  return (yield { m: 'first', sql, params }) as R | undefined;
}
/** The first column of the first row (`.pluck().get()`). */
export function* value<V>(sql: string, params: Params = {}): Q<V | undefined> {
  return (yield { m: 'value', sql, params }) as V | undefined;
}
/** The first column of every row (`.pluck().all()`). */
export function* column<V>(sql: string, params: Params = {}): Q<V[]> {
  return (yield { m: 'column', sql, params }) as V[];
}
/** A write; the number of rows changed. */
export function* run(sql: string, params: Params = {}): Q<number> {
  return (yield { m: 'run', sql, params }) as number;
}
/** Run `body` in a transaction: a new one, or the caller's when already inside one. */
export function* tx<R>(body: () => Q<R>): Q<R> {
  return (yield { m: 'tx', body }) as R;
}

// ── Synchronous runner (better-sqlite3) ──

const bind = (v: unknown) => (typeof v === 'boolean' ? (v ? 1 : 0) : v);
const statements = new WeakMap<BetterSqlite3.Database, Map<string, BetterSqlite3.Statement>>();

function prepare(raw: BetterSqlite3.Database, sql: string): BetterSqlite3.Statement {
  let cache = statements.get(raw);
  if (!cache) statements.set(raw, (cache = new Map()));
  let stmt = cache.get(sql);
  if (!stmt) {
    stmt = raw.prepare(sql);
    if (cache.size > 500) cache.delete(cache.keys().next().value!);
    cache.set(sql, stmt);
  }
  return stmt;
}

function execSync(raw: BetterSqlite3.Database, op: Exclude<Op, { m: 'tx' }>): unknown {
  const stmt = prepare(raw, op.sql);
  const args: unknown[] = Array.isArray(op.params) ? op.params.map(bind) : [Object.fromEntries(Object.entries(op.params).map(([k, v]) => [k, bind(v)]))];
  switch (op.m) {
    case 'all':
      return stmt.pluck(false).all(...args);
    case 'first':
      return stmt.pluck(false).get(...args);
    case 'value':
      return stmt.pluck(true).get(...args);
    case 'column':
      return stmt.pluck(true).all(...args);
    case 'run':
      return stmt.run(...args).changes;
  }
}

/** Run a computation synchronously on the raw connection (for callers that can't await). */
export function runSync<R>(raw: BetterSqlite3.Database, g: Q<R>): R {
  let input: unknown;
  let failure: { e: unknown } | null = null;
  for (;;) {
    const step = failure ? g.throw(failure.e) : g.next(input);
    failure = null;
    if (step.done) return step.value;
    const op = step.value;
    try {
      input = op.m === 'tx' ? raw.transaction(() => runSync(raw, op.body()))() : execSync(raw, op);
    } catch (e) {
      failure = { e }; // thrown back into the generator, so its try/catch sees it as the sync code did
    }
  }
}

// ── Async runner (Kysely) ──

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Exec = Kysely<any>;

function execAsync(exec: Exec, op: Exclude<Op, { m: 'tx' }>): Promise<unknown> {
  switch (op.m) {
    case 'all':
      return allA(exec, op.sql, op.params);
    case 'first':
      return firstA(exec, op.sql, op.params);
    case 'value':
      return valueA(exec, op.sql, op.params);
    case 'column':
      return columnA(exec, op.sql, op.params);
    case 'run':
      return runA(exec, op.sql, op.params);
  }
}

let savepoints = 0;

/**
 * A `tx` step: a new transaction, or, inside one, a savepoint, exactly as better-sqlite3 nests transactions. So a
 * failure the logic catches undoes the same writes in both modes.
 */
async function txAsync(exec: Exec, body: () => Q<unknown>): Promise<unknown> {
  if (!exec.isTransaction) return inTx(exec, (t) => runAsync(t, body()));
  const name = `dual_${++savepoints}`;
  await sql.raw(`SAVEPOINT ${name}`).execute(exec);
  try {
    const r = await runAsync(exec, body());
    await sql.raw(`RELEASE ${name}`).execute(exec);
    return r;
  } catch (e) {
    await sql.raw(`ROLLBACK TO ${name}`).execute(exec);
    await sql.raw(`RELEASE ${name}`).execute(exec);
    throw e;
  }
}

/** Run a computation through Kysely. A `tx` step opens a transaction (a savepoint when `exec` already is one). */
export async function runAsync<R, E extends Exec>(exec: E, g: Q<R>): Promise<R> {
  let input: unknown;
  let failure: { e: unknown } | null = null;
  for (;;) {
    const step = failure ? g.throw(failure.e) : g.next(input);
    failure = null;
    if (step.done) return step.value;
    const op = step.value;
    try {
      input = op.m === 'tx' ? await txAsync(exec, op.body) : await execAsync(exec, op);
    } catch (e) {
      failure = { e };
    }
  }
}
