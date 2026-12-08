// The app's repository handle: Kysely over the same better-sqlite3 connection the rest of the server
// still uses directly (server/db.ts). See server/platform/db/ for the rules and the hybrid-period guards.
import type { Kysely } from 'kysely';
import { createDb, type DbMode } from '../platform/db/index.ts';
import { db as sqlite } from '../db.ts';
import { IS_PROD } from '../config.ts';
import { log } from '../log.ts';
import type { Schema } from './schema.ts';

export type Db = Kysely<Schema>;

/** The engine in use. Only `sqlite` today; held here so a later ops switch can flip it in process. */
export const dbMode = (): DbMode => 'sqlite';

const sqliteDb: Db = createDb<Schema>({
  mode: 'sqlite',
  database: sqlite,
  // Tests and development fail a transaction that awaits something other than the database; production logs it.
  strict: !IS_PROD,
  onWarning: (message) => log.warn('db guard', { message }),
});

/** The root handle for the current engine. Call it per use: don't keep the result across requests. */
export function rootDb(): Db {
  return sqliteDb;
}
