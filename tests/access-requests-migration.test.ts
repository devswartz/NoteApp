// Migration 033 (access requests, users.workspace_order, workspaces.icon/icon_color): additive, idempotent and all-or-nothing. A database at 032
// with users, workspaces and notebooks keeps every existing row byte for byte; the new table starts empty and the
// new column NULL; running it again is a no-op; a run that fails partway leaves nothing behind and the next start
// applies it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

process.env.DB_FILE = ':memory:';
const { loadMigrations, migrate } = await import('../server/db.ts');

const AT = '2026-01-01T00:00:00.000Z';

function at032() {
  const all = loadMigrations();
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db, all.filter((m) => m.version <= 32));
  db.prepare("INSERT INTO users (id, email, name, password_hash, color, created_at) VALUES ('u1', 'a@example.com', 'Ann', 'h', '#111', ?)").run(AT);
  db.prepare("INSERT INTO users (id, email, name, password_hash, color, created_at) VALUES ('u2', 'b@example.com', 'Bo', 'h', '#222', ?)").run(AT);
  db.prepare("INSERT INTO workspaces (id, name, created_by, created_at) VALUES ('w1', 'Work', 'u1', ?)").run(AT);
  db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES ('w1', 'u1', 'owner', ?), ('w1', 'u2', 'member', ?)").run(AT, AT);
  const nbCols = (db.prepare('PRAGMA table_info(notebooks)').all() as { name: string; notnull: number; dflt_value: unknown }[]).filter((c) => c.notnull && c.dflt_value === null);
  const row: Record<string, unknown> = { id: 'n1', workspace_id: 'w1', name: 'Plans', created_by: 'u1', created_at: AT, visibility: 'private' };
  for (const c of nbCols) if (!(c.name in row)) row[c.name] = c.name === 'position' ? 0 : c.name.endsWith('_at') ? AT : 'x';
  db.prepare(`INSERT INTO notebooks (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map((k) => '@' + k).join(', ')})`).run(row);
  return { db, all };
}

const dump = (db: Database.Database, table: string) => JSON.stringify(db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());

test('migration 033 is additive: existing rows unchanged, new table empty, new column NULL', () => {
  const { db, all } = at032();
  const before = Object.fromEntries(['workspace_members', 'notebooks', 'notebook_grants'].map((t) => [t, dump(db, t)]));
  const workspaces = db.prepare('SELECT * FROM workspaces ORDER BY id').all() as Record<string, unknown>[];
  const users = db.prepare('SELECT * FROM users ORDER BY id').all() as Record<string, unknown>[];
  migrate(db, all.filter((m) => m.version <= 33)); // 033 itself (later migrations add their own columns)
  for (const [t, d] of Object.entries(before)) assert.equal(dump(db, t), d, t);
  const after = db.prepare('SELECT * FROM users ORDER BY id').all() as Record<string, unknown>[];
  assert.deepEqual(
    after.map(({ workspace_order, ...rest }) => (assert.equal(workspace_order, null), rest)),
    users,
  );
  // Existing workspaces: every column as it was, and no icon or colour (the neutral folder).
  assert.deepEqual(
    (db.prepare('SELECT * FROM workspaces ORDER BY id').all() as Record<string, unknown>[]).map(({ icon, icon_color, ...rest }) => (assert.equal(icon, null), assert.equal(icon_color, null), rest)),
    workspaces,
  );
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM access_requests').get() as { n: number }).n, 0);
  assert.ok(db.prepare('SELECT 1 FROM schema_migrations WHERE version = 33').get());
});

test('migration 033: one pending request per (notebook, requester); decided ones may repeat; cascades', () => {
  const { db, all } = at032();
  migrate(db, all);
  const ins = db.prepare("INSERT INTO access_requests (id, notebook_id, workspace_id, requester_id, status, created_at) VALUES (?, 'n1', 'w1', 'u2', ?, ?)");
  ins.run('r1', 'pending', AT);
  assert.throws(() => ins.run('r2', 'pending', AT), /UNIQUE/);
  ins.run('r3', 'declined', AT);
  ins.run('r4', 'declined', AT);
  assert.throws(() => ins.run('r5', 'maybe', AT), /CHECK/);
  db.prepare("DELETE FROM users WHERE id = 'u2'").run();
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM access_requests').get() as { n: number }).n, 0, 'requests go with their requester');
});

test('migration 033 is all or nothing, and a second run is a no-op', () => {
  const { db, all } = at032();
  const broken = all.map((m) => (m.version === 33 ? { ...m, sql: `${m.sql}\nSELECT no_such_function();` } : m));
  assert.throws(() => migrate(db, broken));
  assert.ok(!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'access_requests'").get(), 'no table');
  assert.ok(!(db.prepare('PRAGMA table_info(users)').all() as { name: string }[]).some((c) => c.name === 'workspace_order'), 'no column');
  assert.ok(!(db.prepare('PRAGMA table_info(workspaces)').all() as { name: string }[]).some((c) => c.name === 'icon' || c.name === 'icon_color'), 'no icon columns');
  assert.ok(!db.prepare('SELECT 1 FROM schema_migrations WHERE version = 33').get());
  migrate(db, all);
  assert.ok(db.prepare('SELECT 1 FROM schema_migrations WHERE version = 33').get());
  migrate(db, all); // recorded: skipped, no "duplicate column" error
  // The SQL itself tolerates a re-run of its table and indexes (IF NOT EXISTS); only the ALTER relies on the record.
  const m033 = all.find((m) => m.version === 33)!;
  db.exec(m033.sql.replace(/ALTER TABLE[^;]+;/g, ''));
});

test('migration 033 applies to an empty database', () => {
  const all = loadMigrations();
  assert.ok(all.some((m) => m.version === 33));
  const db = new Database(':memory:');
  migrate(db, all);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'access_requests'").get());
});
