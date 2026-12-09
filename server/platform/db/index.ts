// Database handle for repositories. Generic (no app imports), shaped like the core's @core/db
// (createDb, RootDb, Tx) so that moving to Postgres is a change of dialect and driver here, not in the
// repositories.
//
// Rules for repository code (docs/design/postgres-migration-progress.md):
// - Every function takes an `Executor` (the root handle or a transaction) as its first argument.
// - A unit of work that must be atomic runs in `inTx(exec, fn)`. Inside it, await only the database.
// - Portable SQL only: no SQLite-only functions in new queries unless wrapped in a helper that has a
//   Postgres twin. Pass timestamps and ids from JS, bind booleans as booleans.
import { Kysely, sql, type Transaction } from 'kysely';
import type BetterSqlite3 from 'better-sqlite3';
import { SqliteHybridDialect } from './sqlite.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type RootDb = Kysely<any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Tx = Transaction<any>;

/** The engine. Only `sqlite` exists today; `pg` arrives with the Postgres phase (same build, flipped at runtime). */
export type DbMode = 'sqlite' | 'pg';

export type DbConfig =
  | {
      mode: 'sqlite';
      /** The app's open better-sqlite3 connection, shared with code not yet moved to repositories. */
      database: BetterSqlite3.Database;
      /** Fail transactions that await something other than the database (tests, development). */
      strict?: boolean;
      onWarning?: (message: string) => void;
    }
  | { mode: 'pg'; connectionString: string; max?: number };

export function createDb<T = unknown>(config: DbConfig): Kysely<T> {
  if (config.mode === 'pg') throw new Error('DB_MODE=pg is not available yet (docs/design/postgres-migration.md, phase P3)');
  const dialect = new SqliteHybridDialect({ database: config.database, strict: config.strict, onWarning: config.onWarning });
  return new Kysely<T>({ dialect, plugins: [dialect.plugin] });
}

/**
 * Run `fn` in a transaction: a new one on the root handle, or the caller's when `exec` already is one (so
 * repository functions compose). Inside `fn`, await only database calls.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function inTx<E extends Kysely<any>, R>(exec: E, fn: (tx: E) => Promise<R>): Promise<R> {
  // The transaction keeps the caller's type (a scoped handle stays scoped: server/platform/db/scope.ts).
  if (exec.isTransaction) return fn(exec);
  return exec.transaction().execute((tx) => fn(tx as unknown as E));
}

export { sql };
export { createScopes, type Scoped, type Scopes, type ScopeEvent, type ScopeKind } from './scope.ts';
export { sqlNamed, all, first, value, column, run, type Params } from './raw.ts';
