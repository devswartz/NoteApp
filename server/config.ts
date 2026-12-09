// Runtime configuration, read once from the environment. See docs/DEPLOY_CONTRACT.md.
import fs from 'node:fs';
import path from 'node:path';

export const IS_PROD = process.env.NODE_ENV === 'production';

/** Persistent data. The container mounts a volume at /data; local dev uses ./data. */
export const DATA_DIR = path.resolve(process.env.DATA_DIR ?? (IS_PROD ? '/data' : 'data'));
/** SQLite database. DB_FILE overrides it (tests use ':memory:'). */
export const DB_FILE = process.env.DB_FILE ?? path.join(DATA_DIR, 'noteapp.db');
/**
 * Database engine: `sqlite` (default) or `postgres` (docs/design/postgres-cutover-runbook.md). With `postgres` the
 * server uses DATABASE_URL, or the first line of the file named by DATABASE_URL_FILE (a mounted secret), and the
 * schema PG_SCHEMA (default `notivelo`). SQLite settings (DB_FILE) are then unused, except that DB_FILE=':memory:'
 * (tests) gives each process a fresh throwaway schema.
 */
export const DB_DRIVER: 'sqlite' | 'postgres' = (() => {
  const v = (process.env.DB_DRIVER ?? 'sqlite').trim().toLowerCase();
  if (v === 'sqlite' || v === '') return 'sqlite';
  if (v === 'postgres' || v === 'pg' || v === 'postgresql') return 'postgres';
  throw new Error(`DB_DRIVER must be sqlite or postgres (got "${process.env.DB_DRIVER}")`);
})();

/** The Postgres connection string: DATABASE_URL, or the contents of DATABASE_URL_FILE. */
export function databaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL.trim();
  const file = process.env.DATABASE_URL_FILE;
  if (file) {
    const url = fs.readFileSync(file, 'utf8').split(/\r?\n/)[0].trim();
    if (!url) throw new Error(`DATABASE_URL_FILE ${file} is empty`);
    return url;
  }
  throw new Error('DB_DRIVER=postgres needs DATABASE_URL or DATABASE_URL_FILE');
}
export const PG_SCHEMA = process.env.PG_SCHEMA || 'notivelo';

/** Uploaded attachments and images. */
export const FILES_DIR = path.join(DATA_DIR, 'files');

export const PORT = Number(process.env.PORT ?? 3001);
/** Public origin of the web app, used in emailed links. Required in production (contract). */
export const PUBLIC_URL = (process.env.PUBLIC_URL || (IS_PROD ? '' : 'http://localhost:5173')).replace(/\/+$/, '');
/** Build identifier reported by /api/health: the git SHA or tag baked in at image build time. */
export const VERSION = process.env.GIT_SHA || 'dev';
/** Load demo content into an empty database on startup (staging only). */
export const SEED_DEMO = process.env.SEED_DEMO === '1';

/**
 * Who may create an account (PLAN.md: invite-only).
 *   invite — only people with a pending invite, plus bootstrap (the first
 *            account, or an email listed in ADMIN_EMAILS)
 *   open   — anyone
 * Default: invite in production, open in local development. Read on each call
 * so tests can switch it.
 */
export function signupMode(): 'invite' | 'open' {
  const v = process.env.SIGNUP_MODE;
  if (v === 'open' || v === 'invite') return v;
  return process.env.NODE_ENV === 'production' ? 'invite' : 'open';
}
