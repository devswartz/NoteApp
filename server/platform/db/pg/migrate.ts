// Postgres schema migrations for DB_DRIVER=postgres. Generic: the caller passes the directories.
//
// Layout (server/migrations/pg/):
//   000-sqlite-compat.sql      SQLite functions; run at every start (CREATE OR REPLACE), not recorded
//   034-baseline.sql           the schema of SQLite 001–034 ("-- covers: 1-34" is implied for the baseline)
//   NNN-name.sql (NNN > 34)    the Postgres twin of SQLite migration NNN-name.sql
//
// schema_migrations holds the SQLite numbers and file names, so both engines show the same history and the copy
// tool can check that the snapshot and the target are at the same version. A twin runs only once its SQLite
// migration exists (so a branch can carry a twin ahead of the SQLite file), and startup refuses a SQLite migration
// that has no Postgres twin. One advisory lock per schema: two processes starting at once apply each migration once.
import fs from 'node:fs';
import path from 'node:path';
import type { PgCompatDatabase } from './compat.ts';

export interface SqliteMigrationRef {
  version: number;
  name: string;
}

export interface PgMigration {
  version: number;
  name: string;
  /** SQLite versions this file brings the schema to (the baseline covers several). */
  covers: number[];
  sql: string;
}

export const BASELINE_UPTO = 34;

export function loadPgMigrations(dir: string): { compat: string; migrations: PgMigration[] } {
  const files = fs.readdirSync(dir).filter((f) => /^\d{3}-[\w-]+\.sql$/.test(f)).sort();
  let compat = '';
  const migrations: PgMigration[] = [];
  for (const f of files) {
    const version = Number(f.slice(0, 3));
    const sql = fs.readFileSync(path.join(dir, f), 'utf8');
    if (version === 0) {
      compat = sql;
      continue;
    }
    const covers = version === BASELINE_UPTO && f.includes('baseline') ? Array.from({ length: BASELINE_UPTO }, (_, i) => i + 1) : [version];
    migrations.push({ version, name: f, covers, sql });
  }
  return { compat, migrations };
}

export function migratePg(db: PgCompatDatabase, opts: { dir: string; sqlite: SqliteMigrationRef[]; schema: string }) {
  const { compat, migrations } = loadPgMigrations(opts.dir);
  const covered = new Set(migrations.flatMap((m) => m.covers));
  const missing = opts.sqlite.filter((m) => !covered.has(m.version));
  if (missing.length)
    throw new Error(`No Postgres twin for SQLite migration(s) ${missing.map((m) => m.name).join(', ')}: add server/migrations/pg/<same name>`);
  const sqliteName = new Map(opts.sqlite.map((m) => [m.version, m.name]));
  const now = () => new Date().toISOString();
  const q = (sql: string, params: unknown[] = []) => db.client.call({ sql, params, mode: 'query' });

  // CREATE SCHEMA IF NOT EXISTS needs CREATE on the database even when the schema exists (a restart without that
  // grant crash-looped): create it only when it is missing.
  if (!q('SELECT 1 FROM pg_namespace WHERE nspname = $1', [opts.schema]).rows.length) q(`CREATE SCHEMA IF NOT EXISTS "${opts.schema.replace(/"/g, '""')}"`);
  q('SELECT pg_advisory_lock(hashtext($1))', [`notivelo-migrate:${opts.schema}`]);
  try {
    db.client.call({ sql: compat, mode: 'simple' });
    q('CREATE TABLE IF NOT EXISTS schema_migrations (version bigint PRIMARY KEY, name text NOT NULL, applied_at text NOT NULL)');
    const done = new Set((q('SELECT version FROM schema_migrations').rows as { version: number }[]).map((r) => Number(r.version)));
    for (const m of migrations) {
      // A twin waits for its SQLite migration (the baseline's are all on main).
      if (m.covers.some((v) => !sqliteName.has(v))) continue;
      if (m.covers.every((v) => done.has(v))) continue;
      if (m.covers.some((v) => done.has(v))) throw new Error(`Postgres migration ${m.name} is partly recorded; fix schema_migrations by hand`);
      q('BEGIN');
      try {
        db.client.call({ sql: m.sql, mode: 'simple' });
        for (const v of m.covers) q('INSERT INTO schema_migrations (version, name, applied_at) VALUES ($1, $2, $3)', [v, sqliteName.get(v), now()]);
        q('COMMIT');
      } catch (e) {
        q('ROLLBACK');
        throw new Error(`Postgres migration ${m.name} failed: ${(e as Error).message}`, { cause: e });
      }
      for (const v of m.covers) done.add(v);
    }
  } finally {
    q('SELECT pg_advisory_unlock(hashtext($1))', [`notivelo-migrate:${opts.schema}`]);
  }
}
