// Shared pieces of the Postgres cutover tools (docs/design/postgres-cutover-runbook.md).
//
// Both directions use the same engine: tables in a fixed order, rows read in primary-key order, values carried
// as they are (the Night-A Postgres schema keeps SQLite-compatible types), Yjs docs and other blobs byte for byte.
// Verification compares row counts and a SHA-256 per table over canonical rows on both sides.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { PgCompatDatabase, migratePg, type SqliteMigrationRef } from '../../server/platform/db/pg/index.ts';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const SQLITE_MIGRATIONS = path.join(ROOT, 'server/migrations');
export const PG_MIGRATIONS = path.join(ROOT, 'server/migrations/pg');

/** FTS5 tables: copied as plain rows (Postgres computes the search vector itself). */
export const FTS_TABLES: Record<string, string[]> = {
  pages_fts: ['page_id', 'title', 'text'],
  tasks_fts: ['task_id', 'title', 'description'],
};

// ── Output ──
export const log = (...a: unknown[]) => console.log(...a);
export function fail(msg: string): never {
  console.error(`FAIL: ${msg}`);
  process.exit(1);
}

// ── Connections ──
export function pgUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL.trim();
  if (process.env.DATABASE_URL_FILE) return fs.readFileSync(process.env.DATABASE_URL_FILE, 'utf8').split(/\r?\n/)[0].trim();
  fail('set DATABASE_URL or DATABASE_URL_FILE');
}

const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
export const quoteIdent = q;

export function openPgTarget(schema: string): PgCompatDatabase {
  return new PgCompatDatabase({ connectionString: pgUrl(), searchPath: `${q(schema)}, public`, statementTimeoutMs: 600_000, applicationName: 'notivelo-cutover' });
}

export function pgQuery(db: PgCompatDatabase, sql: string, params: unknown[] = []) {
  return db.client.call({ sql, params, mode: 'query' });
}

export function openSqlite(file: string, readonly = true) {
  if (!fs.existsSync(file)) fail(`no such SQLite file: ${file}`);
  const d = new Database(file, { readonly, fileMustExist: true });
  d.defaultSafeIntegers(true);
  return d;
}

export function sqliteMigrations(d: Database.Database): SqliteMigrationRef[] {
  return (d.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all() as { version: bigint; name: string }[]).map((r) => ({
    version: Number(r.version),
    name: r.name,
  }));
}

/** Bring the Postgres schema to exactly the snapshot's migrations (with or without 035, etc.). */
export function preparePgSchema(pg: PgCompatDatabase, schema: string, migrations: SqliteMigrationRef[]) {
  migratePg(pg, { dir: PG_MIGRATIONS, sqlite: migrations, schema });
}

// ── Tables ──
export interface TableInfo {
  name: string;
  /** Columns copied: those present on both sides, except generated Postgres columns. */
  columns: string[];
  /** Primary key (or, for FTS tables, the id column). */
  pk: string[];
  /** Postgres identity column, if any (its sequence is set after the copy). */
  identity?: string;
}

/** Tables of the SQLite snapshot in insert order (parents first), with the columns both sides share. */
export function tableInfos(sq: Database.Database, pg: PgCompatDatabase): TableInfo[] {
  const names = (sq.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[])
    .map((r) => r.name)
    // schema_migrations is compared on its own (versions and names; each side keeps its own applied_at).
    .filter((n) => !/_fts_(config|content|data|docsize|idx)$/.test(n) && n !== 'schema_migrations');
  const pgCols = new Map<string, { column_name: string; is_generated: string; is_identity: string }[]>();
  for (const r of pgQuery(
    pg,
    `SELECT c.table_name, c.column_name, c.is_generated, c.is_identity FROM information_schema.columns c
       JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
     WHERE c.table_schema = current_schema() ORDER BY c.table_name, c.ordinal_position`,
  ).rows as { table_name: string; column_name: string; is_generated: string; is_identity: string }[]) {
    if (!pgCols.has(r.table_name)) pgCols.set(r.table_name, []);
    pgCols.get(r.table_name)!.push(r);
  }
  const infos: TableInfo[] = [];
  const problems: string[] = [];
  for (const name of names) {
    const pc = pgCols.get(name);
    if (!pc) {
      problems.push(`table ${name} is in SQLite but not in Postgres`);
      continue;
    }
    let sqCols: string[];
    let pk: string[];
    if (FTS_TABLES[name]) {
      sqCols = FTS_TABLES[name];
      pk = [FTS_TABLES[name][0]];
    } else {
      const info = sq.prepare(`PRAGMA table_info(${q(name)})`).all() as { name: string; pk: bigint }[];
      sqCols = info.map((c) => c.name);
      pk = info.filter((c) => Number(c.pk) > 0).sort((a, b) => Number(a.pk) - Number(b.pk)).map((c) => c.name);
    }
    const copyable = new Set(pc.filter((c) => c.is_generated === 'NEVER').map((c) => c.column_name));
    for (const c of sqCols) if (!copyable.has(c)) problems.push(`column ${name}.${c} is in SQLite but not in Postgres`);
    for (const c of copyable) if (!sqCols.includes(c)) problems.push(`column ${name}.${c} is in Postgres but not in SQLite`);
    infos.push({
      name,
      columns: sqCols.filter((c) => copyable.has(c)),
      pk: pk.length ? pk : sqCols,
      identity: pc.find((c) => c.is_identity === 'YES')?.column_name,
    });
  }
  for (const t of pgCols.keys()) if (t !== 'schema_migrations' && !names.includes(t)) problems.push(`table ${t} is in Postgres but not in SQLite`);
  if (problems.length) fail(`the schemas differ:\n  ${problems.join('\n  ')}`);

  // Parents first (foreign keys deferred anyway; the order only keeps the copy readable and FK checks cheap).
  const deps = new Map<string, Set<string>>();
  for (const t of infos) {
    deps.set(t.name, new Set());
    if (FTS_TABLES[t.name]) continue;
    for (const fk of sq.prepare(`PRAGMA foreign_key_list(${q(t.name)})`).all() as { table: string }[]) if (fk.table !== t.name) deps.get(t.name)!.add(fk.table);
  }
  const ordered: TableInfo[] = [];
  const seen = new Set<string>();
  const visit = (t: TableInfo, stack: Set<string>) => {
    if (seen.has(t.name) || stack.has(t.name)) return;
    stack.add(t.name);
    for (const d of deps.get(t.name)!) {
      const dt = infos.find((x) => x.name === d);
      if (dt) visit(dt, stack);
    }
    stack.delete(t.name);
    seen.add(t.name);
    ordered.push(t);
  };
  for (const t of infos) visit(t, new Set());
  return ordered;
}

// ── Canonical rows and checksums ──

/** A value in a form both engines agree on: null, text, or base64 for bytes. Numbers as their decimal text. */
export function canon(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return 'b64:' + Buffer.from(v as Uint8Array).toString('base64');
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'number') return Number.isInteger(v) ? BigInt(v).toString() : String(v);
  return String(v);
}

export interface TableSum {
  rows: number;
  sha256: string;
  /** Primary key → row hash, kept for diffing. */
  byKey: Map<string, string>;
}

export function summarize(rows: Iterable<Record<string, unknown>>, t: TableInfo): TableSum {
  const byKey = new Map<string, string>();
  let n = 0;
  for (const r of rows) {
    n++;
    const key = JSON.stringify(t.pk.map((c) => canon(r[c])));
    const h = crypto.createHash('sha256').update(JSON.stringify(t.columns.map((c) => canon(r[c])))).digest('hex');
    // FTS tables have no unique key: several rows per id are summed into one entry.
    byKey.set(key, byKey.has(key) ? crypto.createHash('sha256').update([byKey.get(key), h].sort().join('')).digest('hex') : h);
  }
  const all = crypto.createHash('sha256');
  for (const k of [...byKey.keys()].sort()) all.update(k).update(byKey.get(k)!);
  return { rows: n, sha256: all.digest('hex'), byKey };
}

export function sqliteRows(sq: Database.Database, t: TableInfo) {
  return sq.prepare(`SELECT ${t.columns.map(q).join(', ')} FROM ${q(t.name)}`).iterate() as Iterable<Record<string, unknown>>;
}

export function* pgRows(pg: PgCompatDatabase, t: TableInfo, batch = 2000): Generator<Record<string, unknown>> {
  // Pages by OFFSET in primary-key order (the data is small; order only keeps the pages stable).
  const order = t.pk.map(q).join(', ');
  const cols = t.columns.map(q).join(', ');
  for (let off = 0; ; off += batch) {
    const r = pgQuery(pg, `SELECT ${cols} FROM ${q(t.name)} ORDER BY ${order} LIMIT ${batch} OFFSET ${off}`);
    for (const row of r.rows) {
      for (const k in row) if (row[k] instanceof Uint8Array && !Buffer.isBuffer(row[k])) row[k] = Buffer.from(row[k] as Uint8Array);
      yield row;
    }
    if (r.rows.length < batch) return;
  }
}


export function compareSums(name: string, a: TableSum, b: TableSum, labels = ['sqlite', 'postgres']) {
  const diffs: string[] = [];
  for (const [k, h] of a.byKey) if (b.byKey.get(k) !== h) diffs.push(b.byKey.has(k) ? `changed ${k}` : `only in ${labels[0]} ${k}`);
  for (const k of b.byKey.keys()) if (!a.byKey.has(k)) diffs.push(`only in ${labels[1]} ${k}`);
  return { table: name, ok: a.rows === b.rows && a.sha256 === b.sha256, rows: [a.rows, b.rows], sha: [a.sha256, b.sha256], diffs };
}

export function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) return process.argv[i + 1];
  return fallback;
}
export const flag = (name: string) => process.argv.includes(`--${name}`);
