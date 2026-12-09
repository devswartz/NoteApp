// Notivelo SQLite ⇄ Postgres cutover tool (docs/design/postgres-cutover-runbook.md). Ships in the server image:
//
//   node --import tsx scripts/pg-cutover/cutover.ts <command> [options]
//
// Commands
//   snapshot --from <noteapp.db> --to <file>     Consistent copy of the live SQLite database (online backup API),
//                                                 integrity-checked, journal mode DELETE so it opens read-only.
//   copy     --sqlite <snapshot> [--replace]      SQLite snapshot → Postgres. One transaction: all or nothing. Brings
//                                                 the Postgres schema to the snapshot's migrations first. Refuses a
//                                                 non-empty target unless --replace (then it is emptied in the same
//                                                 transaction), so a rerun is safe.
//   verify   --sqlite <snapshot> [--api]          Row counts and SHA-256 per table, both sides. --api adds the
//                                                 per-user API equivalence check.
//   api      --sqlite <snapshot>                  Per-user API equivalence only: the same GET requests, as every user,
//                                                 against an API on the snapshot and one on Postgres; answers must match.
//   reverse  --out <new.sqlite>                   Postgres → a fresh SQLite file (rollback), then the same counts and
//                                                 checksums against Postgres. Refuses an existing --out.
//
// Options: --schema <name> (default PG_SCHEMA or notivelo). Postgres: DATABASE_URL or DATABASE_URL_FILE.
// Exit code 0 = PASS, 1 = FAIL (the reason is printed). Nothing here writes to the SQLite file given with --sqlite.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import jwt from 'jsonwebtoken';
import {
  FTS_TABLES,
  ROOT,
  SQLITE_MIGRATIONS,
  arg,
  canon,
  compareSums,
  fail,
  flag,
  log,
  openPgTarget,
  openSqlite,
  pgQuery,
  pgRows,
  pgUrl,
  preparePgSchema,
  quoteIdent as q,
  sqliteMigrations,
  sqliteRows,
  summarize,
  tableInfos,
  type TableInfo,
} from './lib.ts';
import type { PgCompatDatabase } from '../../server/platform/db/pg/index.ts';

const schema = arg('schema', process.env.PG_SCHEMA || 'notivelo')!;
const cmd = process.argv[2];

const ms = (t0: number) => `${Math.round(performance.now() - t0)} ms`;

// ── snapshot ──
async function snapshot() {
  const from = arg('from') ?? fail('--from <noteapp.db> is required');
  const to = arg('to') ?? fail('--to <file> is required');
  if (fs.existsSync(to)) fail(`${to} exists; choose a new name`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const t0 = performance.now();
  const src = new Database(from, { fileMustExist: true });
  await src.backup(to);
  src.close();
  const d = new Database(to);
  d.pragma('journal_mode = DELETE');
  const ok = d.pragma('integrity_check', { simple: true });
  const fk = d.pragma('foreign_key_check') as unknown[];
  const users = d.prepare('SELECT count(*) AS n FROM users').get() as { n: number };
  const version = d.prepare('SELECT max(version) AS v FROM schema_migrations').get() as { v: number };
  d.close();
  const sha = crypto.createHash('sha256').update(fs.readFileSync(to)).digest('hex');
  log(`snapshot ${to}: ${fs.statSync(to).size} bytes, sha256 ${sha}, users ${users.n}, schema ${version.v}, integrity ${ok}, foreign key problems ${fk.length} (${ms(t0)})`);
  if (ok !== 'ok') fail(`integrity_check: ${ok}`);
  log('PASS snapshot');
}

// ── copy ──
function copy() {
  const file = arg('sqlite') ?? fail('--sqlite <snapshot> is required');
  const t0 = performance.now();
  const sq = openSqlite(file);
  const fkProblems = sq.pragma('foreign_key_check') as unknown[];
  if (fkProblems.length) fail(`the snapshot has ${fkProblems.length} foreign key problems (PRAGMA foreign_key_check); fix them first: ${JSON.stringify(fkProblems.slice(0, 5), (_, v) => (typeof v === 'bigint' ? Number(v) : v))}`);
  const pg = openPgTarget(schema);
  const migrations = sqliteMigrations(sq);
  preparePgSchema(pg, schema, migrations);
  checkVersions(sq, pg);
  const tables = tableInfos(sq, pg);

  const nonEmpty = tables.filter((t) => Number(pgQuery(pg, `SELECT count(*) AS n FROM ${q(t.name)}`).rows[0].n) > 0 && !(t.name === 'feed_meta'));
  if (nonEmpty.length && !flag('replace')) fail(`the Postgres schema "${schema}" already has data (${nonEmpty.map((t) => t.name).join(', ')}); use --replace to empty it and copy again`);

  pgQuery(pg, 'BEGIN');
  try {
    pgQuery(pg, 'SET CONSTRAINTS ALL DEFERRED');
    // Triggers must not fire for copied rows (the feed, task search, default workspace, initial grants): the copy
    // brings their results along. DISABLE TRIGGER is transactional: a failed copy leaves them enabled.
    for (const t of tables) pgQuery(pg, `ALTER TABLE ${q(t.name)} DISABLE TRIGGER USER`);
    pgQuery(pg, `TRUNCATE ${tables.map((t) => q(t.name)).join(', ')}`);
    let total = 0;
    for (const t of tables) {
      const n = copyTable(sq, pg, t);
      total += n;
      log(`  ${t.name.padEnd(28)} ${String(n).padStart(8)} rows`);
    }
    // Check the deferred foreign keys now (they must pass before the triggers can be switched back on).
    pgQuery(pg, 'SET CONSTRAINTS ALL IMMEDIATE');
    for (const t of tables) {
      if (t.identity)
        pgQuery(pg, `SELECT setval(pg_get_serial_sequence($1, $2), coalesce(max(${q(t.identity)}), 0) + 1, false) FROM ${q(t.name)}`, [t.name, t.identity]);
      pgQuery(pg, `ALTER TABLE ${q(t.name)} ENABLE TRIGGER USER`);
    }
    pgQuery(pg, 'COMMIT');
    log(`copied ${total} rows in ${tables.length} tables (${ms(t0)})`);
  } catch (e) {
    try {
      pgQuery(pg, 'ROLLBACK');
    } catch {
      // the connection is gone
    }
    fail(`copy rolled back, Postgres unchanged: ${(e as Error).message}`);
  }
  pgQuery(pg, 'ANALYZE');
  pg.close();
  sq.close();
  log('PASS copy');
}

function toPg(v: unknown) {
  if (typeof v === 'bigint') return v.toString();
  return v;
}

function copyTable(sq: Database.Database, pg: PgCompatDatabase, t: TableInfo): number {
  const cols = t.columns;
  // At most ~30k parameters and ~8 MB per statement (Yjs docs can be large).
  const maxRows = Math.max(1, Math.floor(30_000 / cols.length));
  let batch: unknown[][] = [];
  let bytes = 0;
  let n = 0;
  const flush = () => {
    if (!batch.length) return;
    const values = batch.map((_, r) => `(${cols.map((__, c) => `$${r * cols.length + c + 1}`).join(', ')})`).join(', ');
    pgQuery(pg, `INSERT INTO ${q(t.name)} (${cols.map(q).join(', ')}) VALUES ${values}`, batch.flat());
    batch = [];
    bytes = 0;
  };
  for (const row of sqliteRows(sq, t)) {
    const vals = cols.map((c) => toPg(row[c]));
    for (const v of vals) {
      if (typeof v === 'string') {
        if (v.includes('\u0000')) throw new Error(`${t.name}: a text value contains a NUL character (key ${JSON.stringify(t.pk.map((c) => canon(row[c])))})`);
        bytes += v.length;
      } else if (Buffer.isBuffer(v)) bytes += v.length;
    }
    batch.push(vals);
    n++;
    if (batch.length >= maxRows || bytes > 8_000_000) flush();
  }
  flush();
  return n;
}

function checkVersions(sq: Database.Database, pg: PgCompatDatabase) {
  const a = sqliteMigrations(sq).map((m) => `${m.version}:${m.name}`).join(',');
  const b = (pgQuery(pg, 'SELECT version, name FROM schema_migrations ORDER BY version').rows as { version: number; name: string }[])
    .map((m) => `${m.version}:${m.name}`)
    .join(',');
  if (a !== b) fail(`schema versions differ:\n  sqlite   ${a}\n  postgres ${b}`);
}

// ── verify ──
function verifyTables(sq: Database.Database, pg: PgCompatDatabase, labels = ['sqlite', 'postgres']) {
  const tables = tableInfos(sq, pg);
  let bad = 0;
  log(`${'table'.padEnd(28)} ${labels[0].padStart(8)} ${labels[1].padStart(8)}  sha256 (first 16)`);
  for (const t of tables) {
    const a = summarize(sqliteRows(sq, t), t);
    const b = summarize(pgRows(pg, t), t);
    const c = compareSums(t.name, a, b, labels);
    log(`${t.name.padEnd(28)} ${String(a.rows).padStart(8)} ${String(b.rows).padStart(8)}  ${a.sha256.slice(0, 16)} ${c.ok ? '=' : '≠'} ${b.sha256.slice(0, 16)}${c.ok ? '' : '  MISMATCH'}`);
    if (!c.ok) {
      bad++;
      for (const d of c.diffs.slice(0, 20)) log(`    ${d}`);
      if (c.diffs.length > 20) log(`    … ${c.diffs.length - 20} more`);
    }
  }
  return { tables: tables.length, bad };
}

async function verify() {
  const file = arg('sqlite') ?? fail('--sqlite <snapshot> is required');
  const t0 = performance.now();
  const sq = openSqlite(file);
  const pg = openPgTarget(schema);
  checkVersions(sq, pg);
  const r = verifyTables(sq, pg);
  pg.close();
  sq.close();
  log(`counts and checksums: ${r.tables - r.bad}/${r.tables} tables equal (${ms(t0)})`);
  if (r.bad) fail(`${r.bad} table(s) differ`);
  log('PASS counts and checksums');
  if (flag('api')) await api();
}

// ── api: per-user equivalence ──
async function api() {
  const file = arg('sqlite') ?? fail('--sqlite <snapshot> is required');
  const t0 = performance.now();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nv-cutover-'));
  // The SQLite API works on its own copy: nothing touches the snapshot.
  const copyFile = path.join(tmp, 'snapshot.db');
  fs.copyFileSync(file, copyFile);
  const secret = crypto.randomBytes(32).toString('hex');
  const basePort = Number(arg('port', '3901'));
  const common = {
    PATH: process.env.PATH ?? '',
    NODE_ENV: 'production',
    PUBLIC_URL: 'http://127.0.0.1',
    JWT_SECRET: secret,
    LOG_LEVEL: 'warn',
  } as Record<string, string>;
  const servers = [
    { label: 'sqlite', port: basePort, env: { ...common, DB_DRIVER: 'sqlite', DB_FILE: copyFile, DATA_DIR: path.join(tmp, 'a'), PORT: String(basePort) } },
    {
      label: 'postgres',
      port: basePort + 1,
      env: { ...common, DB_DRIVER: 'postgres', DATABASE_URL: pgUrl(), PG_SCHEMA: schema, DATA_DIR: path.join(tmp, 'b'), PORT: String(basePort + 1) },
    },
  ];
  const kids = servers.map((s) => {
    fs.mkdirSync(s.env.DATA_DIR, { recursive: true });
    const k = spawn(process.execPath, ['--import', 'tsx', path.join(ROOT, 'scripts/pg-cutover/serve.ts')], { cwd: ROOT, env: s.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    k.stdout.on('data', (d) => (out += d));
    k.stderr.on('data', (d) => (out += d));
    k.on('exit', (code) => {
      if (code && code !== 0) console.error(`[${s.label} api exited ${code}]\n${out.slice(-4000)}`);
    });
    return k;
  });
  const stop = () => kids.forEach((k) => k.kill('SIGTERM'));
  process.on('exit', stop);
  try {
    for (const s of servers) await waitHealthy(s.port, s.label);
    const sq = openSqlite(file);
    const users = (sq.prepare("SELECT id, email FROM users WHERE id <> 'deleted-user' ORDER BY id").all() as { id: string; email: string }[]).map((u) => ({
      id: String(u.id),
      email: String(u.email),
    }));
    sq.close();
    let requests = 0;
    let diffs = 0;
    for (const u of users) {
      const token = jwt.sign({ sub: u.id, typ: 'access' }, secret, { expiresIn: 3600 });
      const get = async (port: number, url: string) => {
        const r = await fetch(`http://127.0.0.1:${port}/api${url}`, { headers: { authorization: `Bearer ${token}` } });
        const text = await r.text();
        let body: unknown = text;
        try {
          body = JSON.parse(text);
        } catch {
          // not JSON: compare as text
        }
        return { status: r.status, body };
      };
      const both = async (url: string) => {
        const [a, b] = await Promise.all([get(servers[0].port, url), get(servers[1].port, url)]);
        requests++;
        const sa = stable(a);
        const sb = stable(b);
        if (sa !== sb) {
          diffs++;
          log(`  DIFF user ${u.id} GET ${url}\n    sqlite   ${a.status} ${sa.slice(0, 300)}\n    postgres ${b.status} ${sb.slice(0, 300)}`);
        }
        return a;
      };
      // Account-wide reads
      for (const url of ['/me', '/workspaces', '/tree', '/changes', '/shared-pages', '/shared-tasks', '/notifications', '/notifications/settings', '/notifications/quiet-hours', '/locked-notes', '/me/connected-apps', '/calendar-feed', '/auth/account/deletion-preview'])
        await both(url);
      const ws = (await both('/workspaces')).body as { id: string }[];
      for (const w of Array.isArray(ws) ? ws : []) {
        for (const url of ['tree', 'tasks', 'tasks/completed', 'members', 'team', 'teams', 'templates', 'activity', 'trash', 'flow/graphs', 'search?q=a', 'search?q=the', 'flow/search?q=a'])
          await both(`/workspaces/${w.id}/${url}`);
        const tree = (await both(`/workspaces/${w.id}/tree`)).body as { pages?: { id: string }[]; notebooks?: unknown[] };
        for (const p of collectIds(tree, 'pages')) for (const url of ['', '/versions', '/comments']) await both(`/pages/${p}${url}`);
        const tasks = (await both(`/workspaces/${w.id}/tasks`)).body;
        for (const t of collectIds(tasks, 'tasks').slice(0, 200)) for (const url of ['', '/notes', '/reminders']) await both(`/tasks/${t}${url}`);
        const graphs = (await both(`/workspaces/${w.id}/flow/graphs`)).body;
        for (const g of collectIds(graphs, 'graphs')) for (const url of ['', '/history', '/version']) await both(`/flow/graphs/${g}${url}`);
      }
    }
    log(`per-user API equivalence: ${users.length} users, ${requests} requests, ${diffs} differences (${ms(t0)})`);
    if (diffs) fail(`${diffs} API answers differ`);
    log('PASS API equivalence');
  } finally {
    stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Ids from an API answer: an array of {id}, or {key: [{id}]}, recursively for pages in a tree. */
function collectIds(body: unknown, key: string): string[] {
  const out = new Set<string>();
  const walk = (v: unknown, parentKey: string) => {
    if (Array.isArray(v)) {
      for (const x of v) {
        if (parentKey === key && x && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string') out.add((x as { id: string }).id);
        walk(x, parentKey);
      }
    } else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (x && typeof x === 'object') walk(x, k);
    }
  };
  walk(body, Array.isArray(body) ? key : '');
  return [...out];
}

/** JSON with sorted keys: the same answer in another key order is the same answer. */
function stable(v: unknown): string {
  return JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
}

async function waitHealthy(port: number, label: string) {
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (r.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  fail(`the ${label} API did not start on port ${port}`);
}

// ── reverse: Postgres → fresh SQLite ──
function reverse() {
  const out = arg('out') ?? fail('--out <new.sqlite> is required');
  if (fs.existsSync(out)) fail(`${out} exists; choose a new name`);
  const t0 = performance.now();
  const pg = openPgTarget(schema);
  const versions = (pgQuery(pg, 'SELECT version, name FROM schema_migrations ORDER BY version').rows as { version: number; name: string }[]).map((r) => ({
    version: Number(r.version),
    name: r.name,
  }));
  if (!versions.length) fail(`schema "${schema}" has no schema_migrations`);
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  const tmpOut = `${out}.partial`;
  fs.rmSync(tmpOut, { force: true });
  const d = new Database(tmpOut);
  d.pragma('journal_mode = DELETE');
  // The same migrations, in the same order, as the app's runner (server/db.ts migrate).
  d.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
  for (const v of versions) {
    const f = path.join(SQLITE_MIGRATIONS, v.name);
    if (!fs.existsSync(f)) fail(`SQLite migration ${v.name} (recorded in Postgres) is not in this image`);
    d.transaction(() => {
      d.exec(fs.readFileSync(f, 'utf8'));
      d.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(v.version, v.name, new Date().toISOString());
      d.pragma(`user_version = ${v.version}`);
    })();
  }
  // Recorded times as in Postgres.
  const applied = pgQuery(pg, 'SELECT version, applied_at FROM schema_migrations').rows as { version: number; applied_at: string }[];
  for (const a of applied) d.prepare('UPDATE schema_migrations SET applied_at = ? WHERE version = ?').run(a.applied_at, a.version);

  // SQLite triggers can't be switched off: drop them for the copy and create them again after.
  const triggers = d.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'").all() as { name: string; sql: string }[];
  d.pragma('foreign_keys = OFF');
  const ro = openSqliteHandle(d);
  const tables = tableInfos(ro, pg).filter((t) => t.name !== 'schema_migrations');
  d.transaction(() => {
    for (const t of triggers) d.exec(`DROP TRIGGER ${q(t.name)}`);
    for (const t of tables) d.exec(`DELETE FROM ${q(t.name)}`);
    for (const t of tables) {
      const ins = d.prepare(`INSERT INTO ${q(t.name)} (${t.columns.map(q).join(', ')}) VALUES (${t.columns.map(() => '?').join(', ')})`);
      let n = 0;
      for (const row of pgRows(pg, t)) {
        ins.run(...t.columns.map((c) => fromPg(row[c])));
        n++;
      }
      log(`  ${t.name.padEnd(28)} ${String(n).padStart(8)} rows`);
    }
    for (const t of triggers) d.exec(t.sql);
  })();
  d.pragma('foreign_keys = ON');
  const fk = d.pragma('foreign_key_check') as unknown[];
  const ok = d.pragma('integrity_check', { simple: true });
  d.close();
  if (ok !== 'ok') fail(`integrity_check on the new file: ${ok}`);
  if (fk.length) fail(`the new file has ${fk.length} foreign key problems`);
  fs.renameSync(tmpOut, out);
  log(`wrote ${out} (${ms(t0)})`);

  // Verify the new file against Postgres with the same engine.
  const sq = openSqlite(out);
  checkVersions(sq, pg);
  const r = verifyTables(sq, pg, ['new sqlite', 'postgres']);
  sq.close();
  pg.close();
  if (r.bad) fail(`${r.bad} table(s) differ between ${out} and Postgres`);
  log('PASS reverse');
}

function openSqliteHandle(d: Database.Database) {
  return d;
}

function fromPg(v: unknown) {
  if (v instanceof Uint8Array && !Buffer.isBuffer(v)) return Buffer.from(v);
  return v;
}

switch (cmd) {
  case 'snapshot':
    await snapshot();
    break;
  case 'copy':
    copy();
    break;
  case 'verify':
    await verify();
    break;
  case 'api':
    await api();
    break;
  case 'reverse':
    reverse();
    break;
  default:
    console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
    process.exit(cmd ? 1 : 0);
}
process.exit(0);
