// Migration 037 (saved task views above workspaces; docs/rewrite/tasks-workspaces-calendar.md §3): every task_views
// row is copied with its id, owner, name and times; shared views stay shared in their workspace; personal views get
// their scope from filters.workspaces ([] = all, a list = the picks that still exist and the owner is in, none = the
// workspace they were saved in); layout and filters.workspaces leave the query; positions are renumbered per owner.
// Each old view still appears in the old per-workspace list where it did, with the same filters. Running the backfill
// again changes nothing.
//
// The first test runs on whichever engine the suite uses (DB_DRIVER): legacy rows go into task_views, then the engine's
// own 037 file (server/migrations/037-… or server/migrations/pg/037-…) runs again over them. Migration 038 has dropped
// task_views from the test database, so the test puts the legacy table back for the run and drops it afterwards.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import type { SavedTaskView, TaskView } from '../shared/types.ts';

let app: TestApp;
let ann: TestUser, bob: TestUser;
let ws1: string, ws2: string, wsBob: string;
const PG = process.env.DB_DRIVER === 'postgres';

before(async () => {
  app = await startTestApp();
  [ann, bob] = await Promise.all([app.signUp('MigAnn'), app.signUp('MigBob')]);
  ws1 = ann.wsId;
  ws2 = (await app.call('POST', '/workspaces', ann.token, { name: 'Mig shared' })).data.id;
  await app.call('POST', `/workspaces/${ws2}/members`, ann.token, { email: bob.user.email, role: 'member' });
  wsBob = bob.wsId;
});
after(() => app.close());

async function runMigration037() {
  const { db, loadMigrations } = await import('../server/db.ts');
  if (PG) {
    const sql = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../server/migrations/pg/037-saved-task-views.sql'), 'utf8');
    (db as unknown as { client: { call(o: { sql: string; mode: 'simple' }): unknown } }).client.call({ sql, mode: 'simple' });
  } else db.exec(loadMigrations().find((m) => m.version === 37)!.sql);
}

const T = '2026-01-02T03:04:05.000Z';

// task_views as 014 (SQLite) and pg/034-baseline (Postgres) made it, foreign keys left out (038 dropped the table).
async function legacyTaskViews(create: boolean) {
  const { db } = await import('../server/db.ts');
  const sql = !create
    ? 'DROP TABLE IF EXISTS task_views'
    : PG
      ? `CREATE TABLE task_views (id text COLLATE "C", workspace_id text COLLATE "C" NOT NULL, owner_id text COLLATE "C" NOT NULL,
           shared bigint NOT NULL DEFAULT 0, name text COLLATE "C" NOT NULL, query text COLLATE "C" NOT NULL,
           position double precision NOT NULL, created_at text COLLATE "C" NOT NULL, PRIMARY KEY (id))`
      : `CREATE TABLE task_views (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, owner_id TEXT NOT NULL, shared INTEGER NOT NULL DEFAULT 0,
           name TEXT NOT NULL, query TEXT NOT NULL, position REAL NOT NULL, created_at TEXT NOT NULL)`;
  if (PG) (db as unknown as { client: { call(o: { sql: string; mode: 'simple' }): unknown } }).client.call({ sql, mode: 'simple' });
  else db.exec(sql);
}

test('037 backfill: shared, personal all / picked / legacy / vanished picks, calendar layout, positions; twice is a no-op', async () => {
  await legacyTaskViews(true);
  try {
    await backfill();
  } finally {
    await legacyTaskViews(false);
  }
});

async function backfill() {
  const { db } = await import('../server/db.ts');
  // Workspace ages decide the per-owner order: ws1 (Ann's own) before ws2.
  db.prepare('UPDATE workspaces SET created_at = ? WHERE id = ?').run('2026-01-01T00:00:00.000Z', ws1);
  db.prepare('UPDATE workspaces SET created_at = ? WHERE id = ?').run('2026-01-01T00:00:01.000Z', ws2);
  const ins = db.prepare('INSERT INTO task_views (id, workspace_id, owner_id, shared, name, query, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const q = (filters: Record<string, unknown>, extra: Record<string, unknown> = {}) => JSON.stringify({ filters: { status: 'open', ...filters }, sort: 'due', group: 'none', ...extra });
  const rows: [string, string, string, number, string, string, number][] = [
    ['mig-legacy-000001', ws2, ann.user.id, 0, 'Legacy in ws2', q({ priority: { values: ['1'], not: false } }), 1],
    ['mig-all-000000002', ws1, ann.user.id, 0, 'All', q({ workspaces: [] }), 1],
    ['mig-picked-000003', ws1, ann.user.id, 0, 'Picked', q({ workspaces: [ws1, ws2, 'gone-workspace', wsBob, 7] }), 2],
    ['mig-vanish-000004', ws2, ann.user.id, 0, 'Vanished picks', q({ workspaces: ['gone-workspace'] }), 2],
    ['mig-shared-000005', ws2, ann.user.id, 1, 'Shared cal', q({ workspaces: [ws2] }, { layout: 'calendar', base: 'team' }), 7.5],
    ['mig-cal-0000000006', ws2, ann.user.id, 0, 'Calendar', q({}, { layout: 'calendar', base: 'upcoming', showCompleted: true, order: ['t1', 't2'] }), 3],
    ['mig-bob-0000000007', ws2, bob.user.id, 0, 'Bob legacy', q({}), 1],
  ];
  for (const r of rows) ins.run(...r, T);
  const views = () => db.prepare("SELECT * FROM saved_task_views WHERE id LIKE 'mig-%' ORDER BY id").all() as Record<string, unknown>[];
  const picks = () => db.prepare("SELECT view_id, workspace_id FROM saved_task_view_workspaces WHERE view_id LIKE 'mig-%' ORDER BY view_id, workspace_id").all();
  assert.equal(views().length, 0);

  await runMigration037();
  const after1 = views();
  const picks1 = picks();
  await runMigration037();
  assert.deepEqual(views(), after1, 'a second run changes no view');
  assert.deepEqual(picks(), picks1, 'nor any pick');

  // Counts and ids: every old row is there once.
  assert.deepEqual(after1.map((v) => v.id), rows.map((r) => r[0]).sort());
  const byId = new Map(after1.map((v) => [v.id as string, v]));
  const pickOf = (id: string) => (picks1 as { view_id: string; workspace_id: string }[]).filter((p) => p.view_id === id).map((p) => p.workspace_id).sort();
  for (const [id, , owner, , name] of rows) {
    const v = byId.get(id)!;
    assert.equal(v.owner_id, owner, id);
    assert.equal(v.name, name, id);
    assert.equal(v.created_at, T, id);
    assert.equal(v.updated_at, T, id);
    const query = JSON.parse(v.query as string);
    assert.equal(query.layout, undefined, `${id}: no layout`);
    assert.equal(query.filters.workspaces, undefined, `${id}: no filters.workspaces`);
    assert.equal(query.filters.status, 'open', `${id}: filters kept`);
  }
  // Shared: anchored, no picks, position kept, calendar.
  const sh = byId.get('mig-shared-000005')!;
  assert.equal(sh.shared_workspace_id, ws2);
  assert.equal(sh.presentation, 'calendar');
  assert.equal(Number(sh.position), 7.5);
  assert.equal(JSON.parse(sh.query as string).base, 'team');
  assert.deepEqual(pickOf('mig-shared-000005'), []);
  // Personal scopes.
  assert.equal(byId.get('mig-all-000000002')!.workspace_scope, 'all');
  assert.deepEqual(pickOf('mig-all-000000002'), []);
  assert.equal(byId.get('mig-picked-000003')!.workspace_scope, 'picked');
  assert.deepEqual(pickOf('mig-picked-000003'), [ws1, ws2].sort(), 'only picks that exist and the owner is in');
  assert.deepEqual(pickOf('mig-vanish-000004'), [ws2], 'no pick survives: the workspace it was saved in');
  assert.deepEqual(pickOf('mig-legacy-000001'), [ws2], 'legacy: the workspace it was saved in');
  assert.deepEqual(pickOf('mig-bob-0000000007'), [ws2]);
  for (const id of ['mig-legacy-000001', 'mig-all-000000002', 'mig-picked-000003', 'mig-vanish-000004', 'mig-cal-0000000006', 'mig-bob-0000000007'])
    assert.equal(byId.get(id)!.shared_workspace_id, null, id);
  // Calendar layout → presentation; base, showCompleted and order stay in the query.
  const cal = byId.get('mig-cal-0000000006')!;
  assert.equal(cal.presentation, 'calendar');
  assert.equal(cal.calendar_mode, null);
  assert.deepEqual(JSON.parse(cal.query as string), { filters: { status: 'open' }, sort: 'due', group: 'none', base: 'upcoming', showCompleted: true, order: ['t1', 't2'] });
  assert.equal(byId.get('mig-legacy-000001')!.presentation, 'list');
  // Positions per owner: ws1's views first (by old position), then ws2's.
  const pos = (id: string) => Number(byId.get(id)!.position);
  assert.deepEqual(
    ['mig-all-000000002', 'mig-picked-000003', 'mig-legacy-000001', 'mig-vanish-000004', 'mig-cal-0000000006'].map(pos),
    [1, 2, 3, 4, 5],
  );
  assert.equal(pos('mig-bob-0000000007'), 1);

  // The old per-workspace list still shows each old view where it was, with the same filters.
  const compat = async (u: TestUser, w: string) => (await app.call<TaskView[]>('GET', `/workspaces/${w}/task-views`, u.token)).data;
  for (const [id, w, owner, shared, name, query] of rows) {
    const who = owner === ann.user.id ? ann : bob;
    const v = (await compat(who, w)).find((x) => x.id === id);
    assert.ok(v, `${name} is in the old list of its workspace`);
    assert.equal(v.shared, !!shared, name);
    assert.equal(v.name, name);
    const { workspaces: _w, ...oldFilters } = JSON.parse(query).filters;
    const { workspaces: _n, ...newFilters } = v.query.filters;
    assert.deepEqual(newFilters, oldFilters, `${name}: filters`);
  }
  // Shared stays shared: Bob sees Ann's shared view in ws2, and no personal view of hers.
  const bobs = (await compat(bob, ws2)).map((v) => v.id).sort();
  assert.deepEqual(bobs, ['mig-bob-0000000007', 'mig-shared-000005']);
  const bobSaved = (await app.call<SavedTaskView[]>('GET', '/saved-views', bob.token)).data.filter((v) => v.id.startsWith('mig-'));
  assert.deepEqual(bobSaved.map((v) => v.id).sort(), ['mig-bob-0000000007', 'mig-shared-000005']);
  assert.equal(bobSaved.find((v) => v.id === 'mig-shared-000005')!.canEdit, false);
  // The scope as Ann sees it.
  const annSaved = new Map((await app.call<SavedTaskView[]>('GET', '/saved-views', ann.token)).data.map((v) => [v.id, v]));
  assert.equal(annSaved.get('mig-all-000000002')!.workspaces, 'all');
  assert.deepEqual([...(annSaved.get('mig-picked-000003')!.workspaces as string[])].sort(), [ws1, ws2].sort());
  assert.deepEqual(annSaved.get('mig-shared-000005')!.workspaces, [ws2]);
  // A view's id stays its own: the old table is left as it was (read-only from now on).
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM task_views WHERE id LIKE 'mig-%'").get() as { n: number }).n, rows.length);
}

test('037 through the SQLite migration runner: a database at 036 with views migrates once, task_views kept; 038 then drops it', () => {
  // Runs the SQLite files on a private better-sqlite3 database (the Postgres twin is covered above on the pg job).
  return import('../server/db.ts').then(({ loadMigrations, migrate }) => {
    const all = loadMigrations();
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    migrate(db, all.filter((m) => m.version <= 36));
    // Only the columns that matter; any other NOT NULL column without a default gets 'x' / 0.
    const fill = (table: string, row: Record<string, unknown>) => {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string; notnull: number; dflt_value: unknown }[];
      const full: Record<string, unknown> = { ...row };
      for (const c of cols) if (!(c.name in full) && c.notnull && c.dflt_value === null) full[c.name] = /INT|REAL/i.test(c.type) ? 0 : c.name.endsWith('_at') ? T : 'x';
      db.prepare(`INSERT INTO ${table} (${Object.keys(full).join(', ')}) VALUES (${Object.keys(full).map((k) => '@' + k).join(', ')})`).run(full);
    };
    fill('users', { id: 'u1', email: 'a@example.com', name: 'Ann', password_hash: 'h', color: '#111', created_at: T });
    for (const [id, name] of [['w1', 'One'], ['w2', 'Two']]) {
      fill('workspaces', { id, name, created_by: 'u1', created_at: T });
      fill('workspace_members', { workspace_id: id, user_id: 'u1', role: 'owner', joined_at: T });
    }
    const ins = db.prepare('INSERT INTO task_views (id, workspace_id, owner_id, shared, name, query, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    ins.run('v1', 'w1', 'u1', 0, 'One', '{"filters":{"workspaces":["w1","w2"]},"sort":"due","group":"none"}', 1, T);
    ins.run('v2', 'w2', 'u1', 1, 'Two', '{"filters":{},"sort":"due","group":"none","layout":"list"}', 1, T);
    const before = JSON.stringify(db.prepare('SELECT * FROM task_views ORDER BY id').all());
    migrate(db, all.filter((m) => m.version <= 37));
    assert.ok(db.prepare('SELECT 1 FROM schema_migrations WHERE version = 37').get());
    assert.equal(JSON.stringify(db.prepare('SELECT * FROM task_views ORDER BY id').all()), before, 'task_views untouched');
    assert.deepEqual(db.prepare('SELECT id, shared_workspace_id, workspace_scope FROM saved_task_views ORDER BY id').all(), [
      { id: 'v1', shared_workspace_id: null, workspace_scope: 'picked' },
      { id: 'v2', shared_workspace_id: 'w2', workspace_scope: 'picked' },
    ]);
    assert.deepEqual(db.prepare('SELECT view_id, workspace_id FROM saved_task_view_workspaces ORDER BY 1, 2').all(), [
      { view_id: 'v1', workspace_id: 'w1' },
      { view_id: 'v1', workspace_id: 'w2' },
    ]);
    // Deleting a workspace takes its picks and its shared views; the personal view stays.
    db.prepare("DELETE FROM workspaces WHERE id = 'w2'").run();
    assert.deepEqual(db.prepare('SELECT id FROM saved_task_views ORDER BY id').all(), [{ id: 'v1' }]);
    assert.deepEqual(db.prepare('SELECT workspace_id FROM saved_task_view_workspaces').all(), [{ workspace_id: 'w1' }]);
    migrate(db, all); // the rest still apply on top: 038 drops task_views, the saved views stay
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name IN ('task_views', 'task_views_workspace')").get(), undefined);
    assert.deepEqual(db.prepare('SELECT id FROM saved_task_views ORDER BY id').all(), [{ id: 'v1' }]);
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    db.close();
  });
});
