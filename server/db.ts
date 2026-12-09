import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DB_DRIVER, DB_FILE, PG_SCHEMA, databaseUrl } from './config.ts';
import { uuidv7 } from '../shared/uuid.ts';
import { migratePg, openPg, type PgCompatDatabase } from './platform/db/pg/index.ts';

/**
 * The connection. SQLite: better-sqlite3 on DB_FILE. Postgres (DB_DRIVER=postgres): a better-sqlite3-compatible
 * object over one synchronous Postgres connection (server/platform/db/pg/), so every caller (the synchronous code
 * and the repositories, which share this connection) runs on Postgres unchanged.
 */
let pgSchema = PG_SCHEMA;
export const db: Database.Database = DB_DRIVER === 'postgres' ? openPostgres() : openSqlite();
/** Where the data lives, for the start-up line (server/index.ts): "sqlite <file>" or "postgres <host>/<db> schema <s>". */
export const dbDescription = (): string => {
  if (DB_DRIVER !== 'postgres') return `sqlite ${DB_FILE}`;
  try {
    const u = new URL(databaseUrl());
    return `postgres ${u.hostname}${u.port ? `:${u.port}` : ''}${u.pathname} schema ${pgSchema} (sslmode ${u.searchParams.get('sslmode') ?? 'none'})`;
  } catch {
    return `postgres schema ${pgSchema}`;
  }
};

function openSqlite() {
  if (DB_FILE !== ':memory:') fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  const d = new Database(DB_FILE);
  d.pragma('journal_mode = WAL');
  d.pragma('foreign_keys = ON');
  return d;
}

function openPostgres() {
  const { db: d, schema } = openPg({
    url: databaseUrl(),
    schema: PG_SCHEMA,
    // Tests use DB_FILE=':memory:' (or run under `node --test` without PG_SCHEMA, as a file that imports the server
    // before its helper sets DB_FILE does): a fresh schema per process, dropped at exit.
    temporary: DB_FILE === ':memory:' || (!!process.env.NODE_TEST_CONTEXT && !process.env.PG_SCHEMA),
    statementSavepoints: (process.env.PG_STATEMENT_SAVEPOINTS as 'all' | 'writes' | 'off' | undefined) ?? 'all',
    applicationName: 'notivelo',
  });
  pgSchema = schema;
  return d as unknown as Database.Database;
}

/** Stand-in author for content that outlives its deleted creator (server/accounts.ts). Not a real account: nobody can sign in as it. */
export const DELETED_USER_ID = 'deleted-user';

/** A new row id: a UUIDv7 (shared/uuid.ts). Older rows have UUIDv4 ids; both are valid everywhere. */
export const newId = () => uuidv7();
export const now = () => new Date().toISOString();

// Schema migrations live in server/migrations/NNN-name.sql. Each one is
// recorded in schema_migrations when applied; any not yet applied run in
// numeric order at startup, one transaction each. Numbers must be unique but
// may have gaps, because numbers are reserved per PR and can merge out of
// order (a later-numbered migration landing first doesn't make an earlier one
// get skipped). So migrations must not depend on a higher-numbered one.
const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export function loadMigrations(dir = MIGRATIONS_DIR): Migration[] {
  const list = fs
    .readdirSync(dir)
    .filter((f) => /^\d{3}-[\w-]+\.sql$/.test(f))
    .map((f) => ({ version: Number(f.slice(0, 3)), name: f, sql: fs.readFileSync(path.join(dir, f), 'utf8') }))
    .sort((a, b) => a.version - b.version);
  for (let i = 1; i < list.length; i++) {
    if (list[i].version === list[i - 1].version)
      throw new Error(`Two migrations share number ${list[i].version}: ${list[i - 1].name} and ${list[i].name}. Renumber one.`);
  }
  return list;
}

export function migrate(database: Database.Database, migrations = loadMigrations()) {
  const now = () => new Date().toISOString();
  // BEGIN IMMEDIATE takes the write lock up front, so two processes starting
  // at once can't both apply the same migration: the second waits, then sees
  // it recorded and skips it.
  database
    .transaction(() => {
      const fresh = !database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get();
      if (!fresh) return;
      database.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
      // Databases from before this table tracked progress in user_version, with
      // migrations 1..N applied contiguously. Record those as applied, in the
      // same transaction as creating the table, so a crash can't half-do it.
      const legacy = database.pragma('user_version', { simple: true }) as number;
      const mark = database.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)');
      for (const m of migrations) if (m.version <= legacy) mark.run(m.version, m.name, now());
    })
    .immediate();

  for (const m of migrations) {
    database
      .transaction(() => {
        if (database.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(m.version)) return;
        database.exec(m.sql);
        database.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(m.version, m.name, now());
        // Kept for tools that read it: the highest applied number.
        database.pragma(`user_version = ${Math.max(m.version, database.pragma('user_version', { simple: true }) as number)}`);
      })
      .immediate();
  }
}

if (DB_DRIVER === 'postgres') {
  migratePg(db as unknown as PgCompatDatabase, {
    dir: path.join(MIGRATIONS_DIR, 'pg'),
    sqlite: loadMigrations().map((m) => ({ version: m.version, name: m.name })),
    schema: pgSchema,
  });
} else {
  migrate(db);
}

import { COLORS } from '../shared/config.ts';
export { COLORS };
export const pickColor = () => COLORS[Math.floor(Math.random() * COLORS.length)];
