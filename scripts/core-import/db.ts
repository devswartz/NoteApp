// Opening Notivelo's database for the N1 import tool with the server's own settings (server/config.ts: DB_DRIVER,
// DB_FILE / DATA_DIR, DATABASE_URL / DATABASE_URL_FILE, PG_SCHEMA), but WITHOUT running migrations (server/db.ts
// migrates on import; a tool must never change the schema). `readonly` opens SQLite read-only and makes every
// Postgres transaction of the session read-only.
import Database from 'better-sqlite3';

import { DB_DRIVER, DB_FILE, PG_SCHEMA, databaseUrl } from '../../server/config.ts';
import { openPg } from '../../server/platform/db/pg/index.ts';

export type Db = Database.Database;

export interface OpenedDb {
  db: Db;
  driver: 'sqlite' | 'postgres';
  close: () => void;
}

export function openDb(opts: { readonly: boolean }): OpenedDb {
  if (DB_DRIVER === 'postgres') {
    const { db } = openPg({ url: databaseUrl(), schema: PG_SCHEMA, applicationName: 'notivelo-core-import', statementSavepoints: 'off' });
    if (opts.readonly) db.client.call({ sql: 'SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY', mode: 'query' });
    return { db: db as unknown as Db, driver: 'postgres', close: () => void db.close() };
  }
  if (DB_FILE === ':memory:') throw new Error('DB_FILE=:memory: is not a database to import from');
  const db = new Database(DB_FILE, { readonly: opts.readonly, fileMustExist: true });
  db.pragma('foreign_keys = ON');
  return { db, driver: 'sqlite', close: () => void db.close() };
}

/** Column names of a table ([] when the table does not exist). Works on both drivers (PRAGMA table_info). */
export function columnsOf(db: Db, table: string): string[] {
  return (db.pragma(`table_info(${table})`) as { name: string }[]).map((c) => c.name);
}

/** Whether migration 039 (core org authority, N0) is applied: the columns and table load-mapping writes. */
export function hasOrgAuthoritySchema(db: Db): { ok: boolean; missing: string[] } {
  const ow = columnsOf(db, 'org_workspaces');
  const missing: string[] = [];
  if (!ow.length) missing.push('org_workspaces');
  for (const c of ['kind', 'mapped_by']) if (ow.length && !ow.includes(c)) missing.push(`org_workspaces.${c}`);
  const ign = columnsOf(db, 'core_ignored_orgs');
  if (!ign.length) missing.push('core_ignored_orgs');
  else for (const c of ['org_id', 'reason', 'created_at']) if (!ign.includes(c)) missing.push(`core_ignored_orgs.${c}`);
  return { ok: missing.length === 0, missing };
}
