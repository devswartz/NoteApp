// Migration 039 (core org authority, docs/design/core-org-authority.md): additive, applies on top of 037 with data,
// re-runs as a no-op, and works whichever order 038 (reserved by another change) and 039 land in. The Postgres twin
// declares the same tables and columns in the same order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

process.env.DB_FILE = ':memory:';
const { loadMigrations, migrate } = await import('../server/db.ts');

const NEW_TABLES = ['core_ignored_orgs', 'core_sync_state', 'core_write_log', 'core_invite_grants', 'workspace_authority_mismatches', 'workspace_members_pre_core'];

test('039 applies after 037 with existing data; every new column is nullable or defaulted; re-run is a no-op', () => {
  const all = loadMigrations();
  const m039 = all.find((m) => m.version === 39);
  assert.ok(m039 && m039.name === '039-core-org-authority.sql');
  const db = new Database(':memory:');
  migrate(db, all.filter((m) => m.version < 39));
  db.prepare("INSERT INTO users (id, email, name, password_hash, color, created_at) VALUES ('u1', 'a@b.c', 'A', 'x', '#000000', '2026-01-01')").run();
  db.prepare("INSERT INTO workspaces (id, name, created_by, created_at) VALUES ('w1', 'W', 'u1', '2026-01-01')").run();
  db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES ('w1', 'u1', 'owner', '2026-01-01')").run();
  db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at) VALUES ('w1', 'w1', 'W', '2026-01-01')").run();
  db.prepare("INSERT INTO core_webhook_events (id, type, received_at) VALUES ('evt_1', 'membership.added', '2026-01-01')").run();
  migrate(db, all);
  migrate(db, all); // recorded once, never re-run
  const cols = (t: string) => db.prepare(`PRAGMA table_info(${t})`).all() as { name: string; notnull: number; dflt_value: string | null }[];
  for (const t of NEW_TABLES) assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t), t);
  const ow = cols('org_workspaces');
  for (const c of ['kind', 'org_version', 'org_status', 'mapped_by', 'synced_at']) assert.ok(ow.some((x) => x.name === c), c);
  // Existing rows: kind defaults to team, the rest stay null.
  assert.deepEqual(db.prepare('SELECT kind, org_version, mapped_by FROM org_workspaces').get(), { kind: 'team', org_version: null, mapped_by: null });
  assert.throws(() => db.prepare("UPDATE org_workspaces SET kind = 'church'").run(), /CHECK/);
  assert.ok(cols('core_memberships').some((c) => c.name === 'display_name'));
  for (const c of ['membership_version', 'synced_at']) assert.ok(cols('workspace_members').some((x) => x.name === c && x.notnull === 0), c);
  const ev = db.prepare("SELECT status, attempts FROM core_webhook_events WHERE id = 'evt_1'").get() as { status: null; attempts: number };
  assert.equal(ev.status, null); // a row from before 039 (legacy, handled synchronously)
  assert.equal(Number(ev.attempts), 0);
  // Nothing new was filled.
  for (const t of NEW_TABLES) assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n, 0, t);
  assert.ok(!/CREATE (TABLE|INDEX|UNIQUE INDEX) (?!IF NOT EXISTS)/.test(m039.sql));
});

test('039 before 038, and 038 landing later on a database that has 039: both apply (the runner skips by recorded number)', () => {
  const all = loadMigrations().filter((m) => m.version !== 38);
  const fake38 = { version: 38, name: '038-reserved-elsewhere.sql', sql: 'CREATE TABLE IF NOT EXISTS reserved_038 (id TEXT PRIMARY KEY);' };
  // Today: 039 on main without 038.
  const db = new Database(':memory:');
  migrate(db, all);
  const versions = () => (db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: number }[]).map((r) => r.version);
  assert.ok(versions().includes(39) && !versions().includes(38));
  // Later: 038 merges. It is applied even though 039 already is, and 039 is not re-run.
  migrate(db, [...all, fake38].sort((a, b) => a.version - b.version));
  assert.ok(versions().includes(38) && versions().includes(39));
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'reserved_038'").get());
  // The other order (038 first, then 039) is the normal case.
  const db2 = new Database(':memory:');
  migrate(db2, [...all.filter((m) => m.version < 39), fake38].sort((a, b) => a.version - b.version));
  migrate(db2, [...all, fake38].sort((a, b) => a.version - b.version));
  assert.ok(db2.prepare("SELECT 1 FROM sqlite_master WHERE name = 'workspace_members_pre_core'").get());
});

test('the Postgres twin of 039 has the same tables, columns and order', () => {
  const dir = path.join(import.meta.dirname, '..', 'server', 'migrations');
  const shape = (sql: string) => {
    const out: string[] = [];
    const body = sql.replace(/--[^\n]*/g, '');
    for (const m of body.matchAll(/ALTER TABLE (\w+) ADD COLUMN (\w+)/g)) out.push(`${m[1]}.${m[2]}`);
    for (const m of body.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\n\);/g))
      for (const line of m[2].split('\n')) {
        const c = /^\s+(\w+)\s/.exec(line);
        if (c && !['PRIMARY', 'CHECK', 'UNIQUE', 'FOREIGN'].includes(c[1])) out.push(`${m[1]}.${c[1]}`);
      }
    for (const m of body.matchAll(/CREATE (?:UNIQUE )?INDEX IF NOT EXISTS (\w+) ON (\w+)/g)) out.push(`index ${m[1]} ${m[2]}`);
    return out;
  };
  const lite = shape(fs.readFileSync(path.join(dir, '039-core-org-authority.sql'), 'utf8'));
  const pg = shape(fs.readFileSync(path.join(dir, 'pg', '039-core-org-authority.sql'), 'utf8'));
  assert.ok(lite.length > 40);
  assert.deepEqual(pg, lite);
  assert.ok(!/\bINTEGER\b|\bTEXT\b/.test(fs.readFileSync(path.join(dir, 'pg', '039-core-org-authority.sql'), 'utf8').replace(/--[^\n]*/g, '')), 'PG types: text COLLATE "C" and bigint');
});
