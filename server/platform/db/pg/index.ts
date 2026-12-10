// Opening the Postgres compatibility database (DB_DRIVER=postgres). Generic: no app imports.
import crypto from 'node:crypto';
import { PgCompatDatabase, type PgSyncOptions } from './compat.ts';

export { PgCompatDatabase, PgSyncClient, SqliteCompatError, type PgStats } from './compat.ts';
export { migratePg, loadPgMigrations, BASELINE_UPTO, type SqliteMigrationRef } from './migrate.ts';
export { translate } from './translate.ts';

const quoteIdent = (s: string) => `"${s.replace(/"/g, '""')}"`;

export interface OpenPgOptions extends Omit<PgSyncOptions, 'connectionString' | 'searchPath'> {
  url: string;
  /** The app schema. */
  schema: string;
  /** A throwaway schema (tests): a random name derived from `schema`, dropped when the process exits. */
  temporary?: boolean;
}

export function openPg(opts: OpenPgOptions): { db: PgCompatDatabase; schema: string } {
  const schema = opts.temporary ? `${opts.schema}_t${process.pid}_${crypto.randomBytes(4).toString('hex')}` : opts.schema;
  const db = new PgCompatDatabase({ ...opts, connectionString: opts.url, searchPath: `${quoteIdent(schema)}, public` });
  if (opts.temporary) {
    process.once('exit', () => {
      try {
        if (db.open) db.client.call({ sql: `DROP SCHEMA IF EXISTS ${quoteIdent(schema)} CASCADE`, mode: 'query' });
      } catch {
        // Best effort: CI databases are thrown away anyway.
      }
    });
  }
  return { db, schema };
}
