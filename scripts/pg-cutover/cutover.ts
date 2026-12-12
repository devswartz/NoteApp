// Notivelo SQLite ⇄ Postgres cutover tool (docs/design/postgres-cutover-runbook.md). Ships in the server image:
//
//   node scripts/pg-cutover/cutover.mjs <command> [options]      (= node --import tsx scripts/pg-cutover/cutover.ts)
//
// Commands
//   check                                         Connect to Postgres (TLS as the URL says) and report: server version,
//                                                 TLS in use, user, database, privileges, citext, the schema's state.
//   snapshot --from <noteapp.db> --to <file>     Consistent copy of the live SQLite database (online backup API),
//                                                 integrity-checked, journal mode DELETE so it opens read-only.
//   copy     --sqlite <snapshot> [--replace]      SQLite snapshot → Postgres. One transaction: all or nothing. Brings
//                                                 the Postgres schema to the snapshot's migrations first. Refuses a
//                                                 non-empty target unless --replace (then it is emptied in the same
//                                                 transaction), so a rerun is safe.
//   verify   --sqlite <snapshot> [--api]          Row counts and SHA-256 per table, both sides. --api adds the
//                                                 per-user API equivalence check.
//   api      --sqlite <snapshot>                  Per-user API equivalence only: the same GET requests, as every user,
//                                                 against an API on (a copy of) the snapshot and one on Postgres (a
//                                                 scratch schema copied from it, dropped after); answers must match.
//   smoke    [--url http://127.0.0.1:3001]        The live server (run inside the app container): health, then as every
//                                                 user (Postgres users, tokens signed with JWT_SECRET) GET /me, /tree,
//                                                 /workspaces, each workspace's tree and tasks, a page and its doc: all 200.
//   drop     --schema <name>                      Drop a dry-run/scratch schema (refuses the app schema without --i-mean-it).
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
import { API_SEARCH_QUERIES, searchParity, type SearchParity } from './search-parity.ts';

const schema = arg('schema', process.env.PG_SCHEMA || 'notivelo')!;
const cmd = process.argv[2];

const ms = (t0: number) => `${Math.round(performance.now() - t0)} ms`;

// ── check ──
function check() {
  const t0 = performance.now();
  const pg = openPgTarget('public');
  const one = (sql: string, params: unknown[] = []) => pgQuery(pg, sql, params).rows[0] as Record<string, unknown>;
  const info = one(`SELECT current_setting('server_version') AS version, current_user AS "user", current_database() AS database,
                           coalesce((SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()), false) AS ssl,
                           (SELECT version FROM pg_stat_ssl WHERE pid = pg_backend_pid()) AS tls,
                           has_database_privilege(current_database(), 'CREATE') AS can_create_schema,
                           EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'citext') AS citext,
                           EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'citext') AS citext_available,
                           EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'unaccent') AS unaccent,
                           EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'unaccent') AS unaccent_available`);
  const sch = one(`SELECT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = $1) AS exists,
                          EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = $1 AND table_name = 'schema_migrations') AS migrated`, [schema]);
  let version = 'none';
  let users = 'n/a';
  if (sch.migrated) {
    version = String(one(`SELECT coalesce(max(version), 0) AS v FROM ${q(schema)}.schema_migrations`).v);
    users = String(one(`SELECT count(*) AS n FROM ${q(schema)}.users`).n);
  }
  log(`postgres ${info.version}, database ${info.database}, user ${info.user}`);
  log(`tls ${info.ssl ? `on (${info.tls})` : 'OFF'}`);
  log(`create schema/extension privilege ${info.can_create_schema ? 'yes' : 'NO'}; citext ${info.citext ? 'installed' : info.citext_available ? 'available, not installed' : 'NOT available'}; unaccent ${info.unaccent ? 'installed' : info.unaccent_available ? 'available, not installed' : 'NOT available'}`);
  log(`schema "${schema}": ${sch.exists ? 'exists' : 'absent'}; migrations ${version}; users ${users}`);
  pg.close();
  const problems: string[] = [];
  if (flag('require-tls') && !info.ssl) problems.push('TLS is off');
  if (!info.citext && !info.can_create_schema) problems.push('citext is not installed and this user cannot install it (ask the DB admin: CREATE EXTENSION citext WITH SCHEMA public)');
  // Search folds accents like SQLite only with unaccent (000-sqlite-compat.sql installs it at start when it can).
  if (!info.unaccent && !info.can_create_schema) problems.push('unaccent is not installed and this user cannot install it (ask the DB admin: CREATE EXTENSION unaccent WITH SCHEMA public)');
  if (!sch.exists && !info.can_create_schema) problems.push(`schema "${schema}" is absent and this user cannot create it`);
  if (flag('expect-empty') && sch.migrated && users !== '0') problems.push(`schema "${schema}" already holds ${users} users`);
  log(`(${ms(t0)})`);
  if (problems.length) fail(problems.join('; '));
  log('PASS check');
}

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
  copyInto(arg('sqlite') ?? fail('--sqlite <snapshot> is required'), schema, flag('replace'));
  log('PASS copy');
}

/** SQLite file → Postgres schema `target`, in one transaction. */
function copyInto(file: string, target: string, replace: boolean, quiet = false) {
  const t0 = performance.now();
  const sq = openSqlite(file);
  const fkProblems = sq.pragma('foreign_key_check') as unknown[];
  if (fkProblems.length) fail(`the snapshot has ${fkProblems.length} foreign key problems (PRAGMA foreign_key_check); fix them first: ${JSON.stringify(fkProblems.slice(0, 5), (_, v) => (typeof v === 'bigint' ? Number(v) : v))}`);
  const pg = openPgTarget(target);
  const migrations = sqliteMigrations(sq);
  preparePgSchema(pg, target, migrations);
  checkVersions(sq, pg);
  const tables = tableInfos(sq, pg);

  const nonEmpty = tables.filter((t) => Number(pgQuery(pg, `SELECT count(*) AS n FROM ${q(t.name)}`).rows[0].n) > 0 && !(t.name === 'feed_meta'));
  if (nonEmpty.length && !replace) fail(`the Postgres schema "${target}" already has data (${nonEmpty.map((t) => t.name).join(', ')}); use --replace to empty it and copy again`);

  pgQuery(pg, 'BEGIN');
  try {
    pgQuery(pg, 'SET CONSTRAINTS ALL DEFERRED');
    // Recorded times as in the snapshot (as reverse does the other way): Catch up starts at migration 036's
    // applied_at, which must not jump to the copy's time.
    for (const a of sq.prepare('SELECT version, applied_at FROM schema_migrations').all() as { version: bigint; applied_at: string }[])
      pgQuery(pg, 'UPDATE schema_migrations SET applied_at = $1 WHERE version = $2', [a.applied_at, Number(a.version)]);
    // Triggers must not fire for copied rows (the feed, task search, default workspace, initial grants): the copy
    // brings their results along. DISABLE TRIGGER is transactional: a failed copy leaves them enabled.
    for (const t of tables) pgQuery(pg, `ALTER TABLE ${q(t.name)} DISABLE TRIGGER USER`);
    pgQuery(pg, `TRUNCATE ${tables.map((t) => q(t.name)).join(', ')}`);
    let total = 0;
    for (const t of tables) {
      const n = copyTable(sq, pg, t);
      total += n;
      if (!quiet) log(`  ${t.name.padEnd(28)} ${String(n).padStart(8)} rows`);
    }
    // Check the deferred foreign keys now (they must pass before the triggers can be switched back on).
    pgQuery(pg, 'SET CONSTRAINTS ALL IMMEDIATE');
    for (const t of tables) {
      if (t.identity)
        pgQuery(pg, `SELECT setval(pg_get_serial_sequence($1, $2), coalesce(max(${q(t.identity)}), 0) + 1, false) FROM ${q(t.name)}`, [t.name, t.identity]);
      pgQuery(pg, `ALTER TABLE ${q(t.name)} ENABLE TRIGGER USER`);
    }
    pgQuery(pg, 'COMMIT');
    log(`copied ${total} rows in ${tables.length} tables into schema "${target}" (${ms(t0)})`);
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
function verifyTables(sq: Database.Database, pg: PgCompatDatabase, labels = ['sqlite', 'postgres'], quiet = false) {
  const tables = tableInfos(sq, pg);
  let bad = 0;
  if (!quiet) log(`${'table'.padEnd(28)} ${labels[0].padStart(8)} ${labels[1].padStart(8)}  sha256 (first 16)`);
  for (const t of tables) {
    const a = summarize(sqliteRows(sq, t), t);
    const b = summarize(pgRows(pg, t), t);
    const c = compareSums(t.name, a, b, labels);
    if (!quiet || !c.ok) log(`${t.name.padEnd(28)} ${String(a.rows).padStart(8)} ${String(b.rows).padStart(8)}  ${a.sha256.slice(0, 16)} ${c.ok ? '=' : '≠'} ${b.sha256.slice(0, 16)}${c.ok ? '' : '  MISMATCH'}`);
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
  const t1 = performance.now();
  const s = r.bad ? null : searchParity(sq, pg);
  pg.close();
  sq.close();
  log(`counts and checksums: ${r.tables - r.bad}/${r.tables} tables equal (${ms(t0)})`);
  if (r.bad) fail(`${r.bad} table(s) differ`);
  log('PASS counts and checksums');
  if (s) {
    reportSearchParity(s, t1);
    if (s.unexplained.length) fail(`search matches differ in ${s.unexplained.length} case(s)`);
    log('PASS search parity');
  }
  if (flag('api')) await api();
}

function reportSearchParity(s: SearchParity, t0: number) {
  log(
    `search parity: ${s.queries} queries on pages_fts and tasks_fts, full match sets (no LIMIT): ${s.unexplained.length} differences` +
      `${s.explainedCount ? `; ${s.explainedCount} row(s) differ only by tokenizing (a word inside a URL, e-mail address, path or dotted number)` : ''} (${ms(t0)})`,
  );
  for (const d of s.unexplained.slice(0, 30)) log(`  ${d}`);
  if (s.unexplained.length > 30) log(`  … ${s.unexplained.length - 30} more`);
}

// ── api: per-user equivalence ──
async function api() {
  const file = arg('sqlite') ?? fail('--sqlite <snapshot> is required');
  const t0 = performance.now();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nv-cutover-'));
  // The SQLite API works on its own copy: nothing touches the snapshot.
  const copyFile = path.join(tmp, 'snapshot.db');
  fs.copyFileSync(file, copyFile);
  // The Postgres API runs on a scratch schema copied from the same file (and checked equal to it), never on the
  // real one: reads can write (an auto version when one is due), and the check must leave the target untouched.
  const scratch = `${schema}_apicheck_${crypto.randomBytes(3).toString('hex')}`;
  copyInto(file, scratch, false, true);
  let parity: SearchParity;
  {
    const sq = openSqlite(file);
    const pg = openPgTarget(scratch);
    const r = verifyTables(sq, pg, ['sqlite', 'scratch'], true);
    if (r.bad) fail(`the scratch copy for the API check differs from ${file} in ${r.bad} table(s)`);
    // Full match sets (search-parity.ts): which rows each search query may legitimately differ on.
    const t1 = performance.now();
    parity = searchParity(sq, pg);
    sq.close();
    pg.close();
    reportSearchParity(parity, t1);
  }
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
      env: { ...common, DB_DRIVER: 'postgres', DATABASE_URL: pgUrl(), PG_SCHEMA: scratch, DATA_DIR: path.join(tmp, 'b'), PORT: String(basePort + 1) },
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
  // Set at the end of the check; failing happens after the cleanup below (fail() exits at once).
  let failure = 'the API check did not finish';
  try {
    for (const s of servers) await waitHealthy(s.port, s.label);
    const sq = openSqlite(file);
    const users = (sq.prepare("SELECT id, email FROM users WHERE id <> 'deleted-user' ORDER BY id").all() as { id: string; email: string }[]).map((u) => ({
      id: String(u.id),
      email: String(u.email),
    }));
    const catchUp = !!sq.prepare('SELECT 1 FROM schema_migrations WHERE version = 36').get();
    // Saved task views above workspaces (migration 037): the account-wide list joins the per-workspace one.
    const savedViews = !!sq.prepare('SELECT 1 FROM schema_migrations WHERE version = 37').get();
    sq.close();
    let requests = 0;
    let diffs = 0;
    const checkStart = new Date(Date.now() - 1000).toISOString();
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
        const isSearch = /\/search\?/.test(url);
        let na = normalize(a, checkStart, isSearch);
        let nb = normalize(b, checkStart, isSearch);
        const sm = /^\/workspaces\/[^/]+\/search\?q=([^&]*)/.exec(url);
        if (sm) [na, nb] = alignSearch(na, nb, decodeURIComponent(sm[1]), parity.explained);
        const sa = stable(na);
        const sb = stable(nb);
        if (sa !== sb) {
          diffs++;
          // Show where the answers start to differ.
          let at = 0;
          while (at < sa.length && sa[at] === sb[at]) at++;
          const from = Math.max(0, at - 120);
          log(`  DIFF user ${u.id} GET ${url} (status ${a.status} / ${b.status}; first difference at character ${at})\n    sqlite   …${sa.slice(from, at + 200)}\n    postgres …${sb.slice(from, at + 200)}`);
        }
        return a;
      };
      // Account-wide reads
      for (const url of ['/me', '/workspaces', '/tree', '/changes', '/shared-pages', '/shared-tasks', '/notifications', '/notifications/settings', '/notifications/quiet-hours', '/locked-notes', '/me/connected-apps', '/calendar-feed', '/auth/account/deletion-preview'])
        await both(url);
      // Catch up (migration 036), when the snapshot has it.
      if (catchUp) {
        for (const url of ['/catchup', '/catchup/count', '/follow']) await both(url);
      }
      if (savedViews) await both('/saved-views');
      const ws = (await both('/workspaces')).body as { id: string }[];
      for (const w of Array.isArray(ws) ? ws : []) {
        for (const url of ['tree', 'tasks', 'tasks/completed', 'members', 'team', 'teams', 'templates', 'activity', 'trash', 'tags', 'task-views', 'notebooks/all', 'reminders', 'webhooks', 'flow/graphs', ...API_SEARCH_QUERIES.map((x) => `search?q=${encodeURIComponent(x)}`), 'flow/search?q=a'])
          await both(`/workspaces/${w.id}/${url}`);
        const tree = (await both(`/workspaces/${w.id}/tree`)).body as { pages?: { id: string }[]; notebooks?: unknown[] };
        for (const p of collectIds(tree, 'pages')) for (const url of ['', '/versions', '/comments']) await both(`/pages/${p}${url}`);
        if (catchUp) for (const p of collectIds(tree, 'pages').slice(0, 20)) await both(`/pages/${p}/seen`);
        const tasks = (await both(`/workspaces/${w.id}/tasks`)).body;
        for (const t of collectIds(tasks, 'tasks').slice(0, 200)) for (const url of ['', '/notes', '/reminders']) await both(`/tasks/${t}${url}`);
        const graphs = (await both(`/workspaces/${w.id}/flow/graphs`)).body;
        for (const g of collectIds(graphs, 'graphs')) for (const url of ['', '/history', '/version']) await both(`/flow/graphs/${g}${url}`);
      }
    }
    log(`per-user API equivalence: ${users.length} users, ${requests} requests, ${diffs} differences (${ms(t0)})`);
    failure = [diffs ? `${diffs} API answers differ` : '', parity.unexplained.length ? `search matches differ in ${parity.unexplained.length} case(s)` : '']
      .filter(Boolean)
      .join('; ');
  } finally {
    stop();
    // Wait for both APIs to exit (their files and connections close), then clean up.
    await Promise.all(kids.map((k) => (k.exitCode !== null || k.signalCode !== null ? null : new Promise((r) => k.once('exit', r)))));
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch (e) {
      log(`note: could not remove ${tmp}: ${(e as Error).message}`);
    }
    const pg = openPgTarget('public');
    pgQuery(pg, `DROP SCHEMA IF EXISTS ${q(scratch)} CASCADE`);
    pg.close();
  }
  if (failure) fail(failure);
  log('PASS API equivalence');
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

/**
 * Engine-specific parts of an answer, made comparable (docs/design/postgres-cutover-runbook.md, "API equivalence"):
 * - search snippets: FTS5's snippet() and Postgres's ts_headline() pick different words around the hits, so a
 *   snippet compares as "present" or "empty" (which results, and their order, still compare exactly);
 * - search hits: the same pages and tasks must come back, but Postgres ranks with ts_rank (weighted like the
 *   app's bm25) where SQLite uses BM25, so close matches can swap places: hits compare in id order;
 * - version lists: GET /pages/:id/versions takes an auto snapshot when one is due, so each API adds its own during
 *   the check (new id, new time); versions created after the check started are left out on both sides.
 */
function normalize(v: unknown, checkStart: string, searchAnswer = false): unknown {
  if (Array.isArray(v)) {
    return v
      .filter((x) => !(x && typeof x === 'object' && (x as { reason?: unknown }).reason === 'auto' && typeof (x as { createdAt?: unknown }).createdAt === 'string' && (x as { createdAt: string }).createdAt >= checkStart))
      .map((x) => normalize(x, checkStart, searchAnswer));
  }
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if ((k === 'snippet' || k === 'fts_snippet') && typeof x === 'string') out[k] = x ? '<snippet>' : '';
      // Catch up answers carry the time they were built at.
      else if (k === 'generated_at' && typeof x === 'string') out[k] = '<time>';
      // Search hits: the same hits, compared in id order (bm25 and ts_rank can order close matches differently).
      else if (searchAnswer && (k === 'pages' || k === 'tasks') && Array.isArray(x))
        out[k] = (normalize(x, checkStart) as { id?: string }[]).slice().sort((a, b) => String(a?.id).localeCompare(String(b?.id)));
      else out[k] = normalize(x, checkStart, searchAnswer);
    }
    return out;
  }
  return v;
}

/**
 * Search answers (pages and tasks, already in id order), made comparable:
 * - rows the tokenizer explains for this query (search-parity.ts) are left out on both sides;
 * - an answer cut at the limit (20) holds each engine's best 20 by its own ranking (bm25 / ts_rank), so when either
 *   side is full only the hits both returned are compared (their content must still be equal); which rows match at
 *   all is checked without a limit by search parity.
 */
function alignSearch(a: unknown, b: unknown, q: string, explained: Map<string, Set<string>>, limit = 20): [unknown, unknown] {
  const body = (x: unknown) => (x as { body?: Record<string, unknown> })?.body;
  const ba = body(a);
  const bb = body(b);
  if (!ba || !bb || typeof ba !== 'object' || typeof bb !== 'object') return [a, b];
  const skip = explained.get(q) ?? new Set<string>();
  const outA = { ...ba };
  const outB = { ...bb };
  for (const k of ['pages', 'tasks']) {
    const xa = ba[k];
    const xb = bb[k];
    if (!Array.isArray(xa) || !Array.isArray(xb)) continue;
    const id = (x: unknown) => String((x as { id?: unknown })?.id);
    let fa = xa.filter((x) => !skip.has(id(x)));
    let fb = xb.filter((x) => !skip.has(id(x)));
    if (xa.length >= limit || xb.length >= limit) {
      const ia = new Set(fa.map(id));
      const ib = new Set(fb.map(id));
      fa = fa.filter((x) => ib.has(id(x)));
      fb = fb.filter((x) => ia.has(id(x)));
    }
    outA[k] = fa;
    outB[k] = fb;
  }
  return [{ ...(a as object), body: outA }, { ...(b as object), body: outB }];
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

// ── smoke: the live server, after the flip ──
async function smoke() {
  const base = (arg('url') ?? `http://127.0.0.1:${process.env.PORT || 3001}`).replace(/\/$/, '');
  const secret = process.env.JWT_SECRET ?? fail('JWT_SECRET is not set (run this inside the app container)');
  const t0 = performance.now();
  const health = await fetch(`${base}/api/health`).then(
    async (r) => ({ status: r.status, body: (await r.json().catch(() => null)) as { ok?: boolean; version?: string } | null }),
    (e) => fail(`${base}/api/health: ${(e as Error).message}`),
  );
  log(`health ${health.status} ${JSON.stringify(health.body)}`);
  if (health.status !== 200 || !health.body?.ok) fail('the server is not healthy');
  // The users, read from Postgres (the database the server should now be on).
  const pg = openPgTarget(schema);
  const users = (pgQuery(pg, "SELECT id FROM users WHERE id <> 'deleted-user' ORDER BY created_at").rows as { id: string }[]).map((u) => u.id);
  // Catch up (migration 036): when applied, its read endpoints are part of the smoke.
  const m36 = pgQuery(pg, 'SELECT name, applied_at FROM schema_migrations WHERE version = 36').rows[0] as { name: string; applied_at: string } | undefined;
  // Saved task views above workspaces (migration 037): GET /saved-views joins the smoke.
  const m37 = pgQuery(pg, 'SELECT name, applied_at FROM schema_migrations WHERE version = 37').rows[0] as { name: string; applied_at: string } | undefined;
  pg.close();
  log(m36 ? `migration 036: ${m36.name} applied at ${m36.applied_at}` : 'migration 036: not applied');
  log(m37 ? `migration 037: ${m37.name} applied at ${m37.applied_at}` : 'migration 037: not applied');
  const counts = { users: 0, requests: 0, workspaces: 0, pages: 0, tasks: 0 };
  const bad: string[] = [];
  for (const id of users) {
    counts.users++;
    const token = jwt.sign({ sub: id, typ: 'access' }, secret, { expiresIn: 300 });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const get = async (url: string): Promise<any> => {
      counts.requests++;
      const r = await fetch(`${base}/api${url}`, { headers: { authorization: `Bearer ${token}` } });
      const text = await r.text();
      if (r.status !== 200) {
        bad.push(`user ${id} GET ${url}: ${r.status} ${text.slice(0, 200)}`);
        return null;
      }
      try {
        return JSON.parse(text);
      } catch {
        return text;
      }
    };
    await get('/me');
    await get('/tree');
    if (m36) for (const url of ['/catchup', '/catchup/count', '/follow']) await get(url);
    if (m37) await get('/saved-views');
    const wss = (await get('/workspaces')) as { id: string }[] | null;
    for (const w of wss ?? []) {
      counts.workspaces++;
      const tree = await get(`/workspaces/${w.id}/tree`);
      const tasks = await get(`/workspaces/${w.id}/tasks`);
      counts.tasks += collectIds(tasks, 'tasks').length;
      const pages = collectIds(tree, 'pages');
      counts.pages += pages.length;
      if (pages[0]) {
        await get(`/pages/${pages[0]}`);
        await get(`/pages/${pages[0]}/doc`);
      }
    }
  }
  log(`smoke: ${counts.users} users, ${counts.workspaces} workspaces, ${counts.pages} pages in trees, ${counts.tasks} tasks listed, ${counts.requests} requests, ${bad.length} failed (${ms(t0)})`);
  for (const b of bad.slice(0, 30)) log(`  ${b}`);
  if (bad.length) fail(`${bad.length} requests failed`);
  log('PASS smoke');
}

// ── drop: remove a scratch/dry-run schema ──
function drop() {
  if (!arg('schema')) fail('--schema <name> is required (there is no default for drop)');
  if (schema === (process.env.PG_SCHEMA || 'notivelo') && !flag('i-mean-it')) fail(`refusing to drop the app schema "${schema}" (add --i-mean-it if that is really what you want)`);
  const pg = openPgTarget('public');
  const exists = pgQuery(pg, 'SELECT 1 FROM pg_namespace WHERE nspname = $1', [schema]).rows.length > 0;
  if (exists) pgQuery(pg, `DROP SCHEMA ${q(schema)} CASCADE`);
  pg.close();
  log(exists ? `dropped schema "${schema}"` : `schema "${schema}" did not exist`);
  log('PASS drop');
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

try {
  switch (cmd) {
    case 'check':
      check();
      break;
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
    case 'drop':
      drop();
      break;
    case 'smoke':
      await smoke();
      break;
    case 'reverse':
      reverse();
      break;
    default:
      console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
      process.exit(cmd ? 1 : 0);
  }
} catch (e) {
  // Connection, TLS and SQL errors: one line, no stack (the message says what failed).
  fail(String((e as Error)?.message ?? e).split(/\r?\n/)[0]);
}
process.exit(0);
