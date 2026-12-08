// Migration 035 (Universal Core identity): additive, applies on top of main's 034, and is a no-op when re-run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

process.env.DB_FILE = ':memory:';
const { loadMigrations, migrate } = await import('../server/db.ts');

test('035 applies after 034 with existing data, adds only nullable columns and new tables, re-run is a no-op', () => {
  const all = loadMigrations();
  const m035 = all.find((m) => m.version === 35);
  assert.ok(m035 && m035.name === '035-core-identity.sql');
  const db = new Database(':memory:');
  migrate(db, all.filter((m) => m.version < 35));
  db.prepare("INSERT INTO users (id, email, name, password_hash, color, created_at) VALUES ('u1', 'a@b.c', 'A', 'x', '#000000', '2026-01-01')").run();
  migrate(db, all);
  migrate(db, all); // idempotent: recorded once, never re-run
  const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string; notnull: number }[]);
  const ext = cols('users').find((c) => c.name === 'external_sub');
  assert.ok(ext && ext.notnull === 0);
  assert.ok(cols('workspace_members').some((c) => c.name === 'via_org'));
  for (const t of ['org_workspaces', 'oidc_login_states', 'bff_sessions', 'core_revocations', 'core_webhook_events', 'core_memberships', 'core_membership_syncs', 'core_entitlements', 'webhook_subscriptions', 'webhook_deliveries'])
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t), t);
  assert.equal((db.prepare('SELECT external_sub FROM users WHERE id = ?').get('u1') as { external_sub: null }).external_sub, null);
  // external_sub is unique when set
  db.prepare("UPDATE users SET external_sub = 's1' WHERE id = 'u1'").run();
  db.prepare("INSERT INTO users (id, email, name, password_hash, color, created_at) VALUES ('u2', 'b@b.c', 'B', 'x', '#000000', '2026-01-01')").run();
  assert.throws(() => db.prepare("UPDATE users SET external_sub = 's1' WHERE id = 'u2'").run(), /UNIQUE/);
  // The SQL itself is safe to replay for every CREATE (IF NOT EXISTS).
  assert.ok(!/CREATE (TABLE|INDEX|UNIQUE INDEX) (?!IF NOT EXISTS)/.test(m035.sql));
});
