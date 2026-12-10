// Migration 029 (unified workspaces, notebook grants): everyone keeps exactly what they could see and edit.
// A fixture database at migration 028 gets users across workspaces, teams, private and shared notebooks, notebook
// shares, locked pages, page shares and links, private / assigned / page tasks, Trash and orphaned rows. Every user's
// visible notebooks, pages and tasks (and edit rights) are computed with the OLD rules (frozen copies below), then the
// database is migrated and the same is computed with the NEW rules (server/access.ts). They must be identical.
// The backfill is then run a second time and must change nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

process.env.DB_FILE = ':memory:';
const { loadMigrations, migrate } = await import('../server/db.ts');
const access = await import('../server/access.ts');

// ── The rules before migration 029, frozen (server/access.ts on origin/main, 2026-12-07) ──
const OLD_pageSharedSql = (pageIdExpr: string) =>
  `EXISTS (SELECT 1 FROM page_shares psh WHERE psh.page_id = ${pageIdExpr} AND psh.user_id = @userId)`;
const OLD_NOTEBOOK_VISIBLE_ANY = `(n.visibility = 'shared' OR n.created_by = @userId
  OR EXISTS (SELECT 1 FROM notebook_shares nsh WHERE nsh.notebook_id = n.id AND nsh.user_id = @userId))`;
const OLD_NOTEBOOK_VISIBLE = `(n.deleted_at IS NULL AND ${OLD_NOTEBOOK_VISIBLE_ANY})`;
const OLD_PAGE_VISIBLE = `(pg.deleted_at IS NULL AND (pg.locked_by IS NULL OR pg.locked_by = @userId) AND ((${OLD_NOTEBOOK_VISIBLE}
    AND EXISTS (SELECT 1 FROM workspace_members pvm WHERE pvm.workspace_id = n.workspace_id AND pvm.user_id = @userId))
  OR ${OLD_pageSharedSql('pg.id')}))`;
const OLD_TASK_VISIBLE = `((
  (EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = t.workspace_id AND wm.user_id = @userId)
  AND (
    (t.page_id IS NULL AND t.private_owner_only = 0)
    OR t.assignee_id = @userId
    OR t.created_by = @userId
    OR EXISTS (
      SELECT 1 FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id
      WHERE p.id = t.page_id AND ${OLD_NOTEBOOK_VISIBLE_ANY}
    )
  ))
  OR (t.page_id IS NOT NULL AND t.private_owner_only = 0 AND ${OLD_pageSharedSql('t.page_id')}
      AND EXISTS (SELECT 1 FROM pages tp WHERE tp.id = t.page_id AND tp.deleted_at IS NULL))
)
  AND NOT EXISTS (SELECT 1 FROM pages lkp WHERE lkp.id = t.page_id AND lkp.locked_by IS NOT NULL AND lkp.locked_by != @userId))`;

const MEMBER = `EXISTS (SELECT 1 FROM workspace_members mm WHERE mm.workspace_id = n.workspace_id AND mm.user_id = @userId)`;
const ROLE = `(SELECT mr.role FROM workspace_members mr WHERE mr.workspace_id = n.workspace_id AND mr.user_id = @userId)`;

interface Snapshot {
  notebooks: string[]; // visible (not in Trash), with ":edit" when the user may write in it
  notebooksAny: string[]; // Trash included (what Trash and task visibility use)
  deleters: string[]; // shared notebooks the user may delete (old: creator or owner/admin, with edit)
  pages: string[];
  tasks: string[];
}

function snapshot(db: Database.Database, userId: string, rules: 'old' | 'new'): Snapshot {
  const ids = (sql: string) => (db.prepare(sql).all({ userId }) as { id: string }[]).map((r) => r.id).sort();
  const NB = rules === 'old' ? OLD_NOTEBOOK_VISIBLE : access.NOTEBOOK_VISIBLE;
  const NB_ANY = rules === 'old' ? OLD_NOTEBOOK_VISIBLE_ANY : access.NOTEBOOK_VISIBLE_ANY;
  const EDIT =
    rules === 'old'
      ? `${ROLE} IN ('owner','admin','member')`
      : `(CASE WHEN ${ROLE} = 'viewer' THEN 1 ELSE ${access.NOTEBOOK_GRANT_RANK} END) >= 2`;
  const DELETE =
    rules === 'old'
      ? `(n.created_by = @userId OR ${ROLE} IN ('owner','admin')) AND ${ROLE} != 'viewer'`
      : `(CASE WHEN ${ROLE} = 'viewer' THEN 1 ELSE ${access.NOTEBOOK_GRANT_RANK} END) = 3`;
  return {
    notebooks: ids(`SELECT n.id || CASE WHEN ${EDIT} THEN ':edit' ELSE '' END AS id FROM notebooks n WHERE ${MEMBER} AND ${NB}`),
    notebooksAny: ids(`SELECT n.id FROM notebooks n WHERE ${MEMBER} AND ${NB_ANY}`),
    // Compared for notebooks that were shared before the migration (private ones: see the notes file).
    deleters: ids(`SELECT n.id FROM notebooks n WHERE n.visibility = 'shared' AND ${MEMBER} AND ${NB_ANY} AND ${DELETE}`),
    pages: ids(`SELECT pg.id FROM pages pg JOIN sections s ON s.id = pg.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE ${rules === 'old' ? OLD_PAGE_VISIBLE : access.PAGE_VISIBLE}`),
    tasks: ids(`SELECT t.id FROM tasks t WHERE ${rules === 'old' ? OLD_TASK_VISIBLE : access.TASK_VISIBLE}`),
  };
}

/** Insert a row, filling any other NOT NULL column without a default ('x' / 0), so the fixture only names what matters. */
function ins(db: Database.Database, table: string, row: Record<string, unknown>) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string; notnull: number; dflt_value: unknown; pk: number }[];
  const full: Record<string, unknown> = { ...row };
  for (const c of cols)
    if (!(c.name in full) && c.notnull && c.dflt_value === null) full[c.name] = /INT|REAL/i.test(c.type) ? 0 : c.name.endsWith('_at') ? '2026-01-01T00:00:00.000Z' : 'x';
  const keys = Object.keys(full);
  db.prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((k) => '@' + k).join(', ')})`).run(full);
}

function buildFixture(db: Database.Database) {
  db.pragma('foreign_keys = OFF'); // orphaned rows on purpose (see below); production runs migrations with them on
  const users = ['own', 'adm', 'mem', 'vie', 'two', 'solo', 'gone', 'out'];
  for (const u of users) ins(db, 'users', { id: u, email: `${u}@example.com`, name: u, password_hash: 'x', color: '#000000', created_at: '2026-01-01T00:00:00.000Z' });
  const ws = (id: string, by: string) => ins(db, 'workspaces', { id, name: id, created_by: by, created_at: '2026-01-01T00:00:00.000Z' });
  const member = (w: string, u: string, role: string, at = '2026-01-02T00:00:00.000Z') => ins(db, 'workspace_members', { workspace_id: w, user_id: u, role, joined_at: at });
  ws('W', 'own');
  member('W', 'own', 'owner', '2026-01-01T00:00:00.000Z');
  member('W', 'adm', 'admin');
  member('W', 'mem', 'member');
  member('W', 'vie', 'viewer');
  member('W', 'two', 'member');
  ws('V', 'two'); // a second workspace: 'two' owns it, 'own' is a member there
  member('V', 'two', 'owner', '2026-01-01T00:00:00.000Z');
  member('V', 'own', 'member');
  ws('S', 'solo'); // a personal, single-member workspace
  member('S', 'solo', 'owner');
  ws('E', 'gone'); // an empty workspace (its only member left)

  ins(db, 'teams', { id: 'team', workspace_id: 'W', parent_id: null, name: 'T', color: '#000000', position: 1, created_at: '2026-01-01T00:00:00.000Z' });
  ins(db, 'team_members', { team_id: 'team', user_id: 'mem' });

  const nb = (id: string, w: string, by: string, visibility: string, deleted = false) =>
    ins(db, 'notebooks', { id, workspace_id: w, name: id, color: '#000000', visibility, created_by: by, position: 1, created_at: '2026-01-01T00:00:00.000Z', ...(deleted ? { deleted_at: '2026-02-01T00:00:00.000Z', trash_id: id } : {}) });
  nb('W-shared', 'W', 'own', 'shared');
  nb('W-shared-by-mem', 'W', 'mem', 'shared');
  nb('W-shared-by-viewer', 'W', 'vie', 'shared');
  nb('W-private-own', 'W', 'own', 'private');
  nb('W-private-mem-shared', 'W', 'mem', 'private'); // shared with 'two' and the viewer
  nb('W-private-adm', 'W', 'adm', 'private');
  nb('W-shared-by-gone', 'W', 'gone', 'shared'); // creator no longer a member
  nb('W-private-by-gone', 'W', 'gone', 'private');
  nb('W-trashed-shared', 'W', 'mem', 'shared', true);
  nb('W-trashed-private', 'W', 'own', 'private', true);
  nb('V-shared', 'V', 'two', 'shared');
  nb('V-private-own', 'V', 'own', 'private');
  nb('S-shared', 'S', 'solo', 'shared');
  nb('S-private', 'S', 'solo', 'private');
  nb('E-shared', 'E', 'gone', 'shared');
  nb('orphan-nb', 'no-such-workspace', 'own', 'shared'); // workspace row gone
  nb('W-nb-by-deleted-user', 'W', 'deleted-user', 'shared'); // creator deleted (server/accounts.ts stand-in)

  const share = (n: string, u: string) => ins(db, 'notebook_shares', { notebook_id: n, user_id: u, created_by: 'mem', created_at: '2026-01-03T00:00:00.000Z' });
  share('W-private-mem-shared', 'two');
  share('W-private-mem-shared', 'vie');
  share('W-shared', 'mem'); // a leftover share on a shared notebook
  share('W-private-own', 'no-such-user'); // orphan

  // One section per notebook, two pages per section (one plain, one more interesting).
  const nbs = (db.prepare('SELECT id FROM notebooks').all() as { id: string }[]).map((r) => r.id);
  for (const n of nbs) {
    ins(db, 'sections', { id: `${n}/s`, notebook_id: n, name: 's', color: '#000000', position: 1, created_at: '2026-01-01T00:00:00.000Z' });
    ins(db, 'pages', { id: `${n}/p`, section_id: `${n}/s`, title: 'p', position: 1, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' });
  }
  const page = (id: string, n: string, extra: Record<string, unknown> = {}) =>
    ins(db, 'pages', { id, section_id: `${n}/s`, title: id, position: 2, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', ...extra });
  page('locked-own', 'W-private-own', { locked_by: 'own' });
  page('locked-solo', 'S-shared', { locked_by: 'solo' });
  page('trashed-page', 'W-shared', { deleted_at: '2026-02-01T00:00:00.000Z', trash_id: 'trashed-page' });
  page('page-shared-out', 'W-private-own');
  const pshare = (p: string, u: string, canEdit: number) => ins(db, 'page_shares', { page_id: p, user_id: u, can_edit: canEdit, created_by: 'own', created_at: '2026-01-03T00:00:00.000Z' });
  pshare('page-shared-out', 'out', 0); // outsider
  pshare('page-shared-out', 'mem', 1); // member without the notebook
  pshare('W-private-adm/p', 'two', 1);
  pshare('trashed-page', 'out', 1);
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'page_links'").get()) ins(db, 'page_links', { page_id: 'W-shared/p', token: 'tok', created_by: 'own', created_at: '2026-01-03T00:00:00.000Z' });
  ins(db, 'pages', { id: 'orphan-page', section_id: 'no-such-section', title: 'o', position: 1, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' });

  const task = (id: string, w: string, by: string, extra: Record<string, unknown> = {}) =>
    ins(db, 'tasks', { id, workspace_id: w, title: id, created_by: by, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', ...extra });
  task('t-standalone', 'W', 'own');
  task('t-private', 'W', 'mem', { private_owner_only: 1, assignee_id: 'two' });
  task('t-private-team', 'W', 'mem', { private_owner_only: 1, team_id: 'team' });
  task('t-team', 'W', 'own', { team_id: 'team' });
  task('t-on-private', 'W', 'own', { page_id: 'W-private-own/p', assignee_id: 'mem' });
  task('t-on-private-2', 'W', 'own', { page_id: 'W-private-own/p' });
  task('t-on-shared', 'W', 'mem', { page_id: 'W-shared/p' });
  task('t-on-mem-shared', 'W', 'mem', { page_id: 'W-private-mem-shared/p' });
  task('t-on-locked', 'W', 'own', { page_id: 'locked-own', assignee_id: 'adm' });
  task('t-on-locked-solo', 'S', 'solo', { page_id: 'locked-solo' });
  task('t-on-trashed-page', 'W', 'own', { page_id: 'trashed-page' });
  task('t-on-trashed-nb', 'W', 'mem', { page_id: 'W-trashed-private/p', assignee_id: 'two' });
  task('t-on-page-share', 'W', 'own', { page_id: 'page-shared-out' });
  task('t-done', 'W', 'own', { status: 'done', completed_at: '2026-01-05T00:00:00.000Z' });
  task('t-sub-private', 'W', 'mem', { private_owner_only: 1, parent_id: 't-private' });
  task('t-v', 'V', 'two');
  task('t-v-on-private', 'V', 'own', { page_id: 'V-private-own/p' });
  task('t-gone', 'W', 'gone', { private_owner_only: 1 });
  task('t-orphan', 'W', 'own', { page_id: 'no-such-page' });
  db.pragma('foreign_keys = ON');
  return users;
}

const BACKFILL = (() => {
  const sql = fs.readFileSync(path.join(import.meta.dirname, '../server/migrations/029-unified-workspaces.sql'), 'utf8');
  const at = sql.indexOf('-- ── BACKFILL');
  assert.ok(at > 0, 'the migration marks its backfill');
  return sql.slice(at);
})();

const dump = (db: Database.Database) => ({
  grants: db.prepare('SELECT notebook_id, principal_kind, principal_id, role FROM notebook_grants ORDER BY 1, 2, 3').all(),
  audience: db.prepare('SELECT id, audience, private_owner_only FROM tasks ORDER BY id').all(),
  defaults: db.prepare('SELECT id, default_workspace_id FROM users ORDER BY id').all(),
  visibility: db.prepare('SELECT id, visibility FROM notebooks ORDER BY id').all(),
  shares: db.prepare('SELECT notebook_id, user_id FROM notebook_shares ORDER BY 1, 2').all(),
});

test('migration 029: every user sees exactly the same notebooks, pages and tasks, with the same edit rights', () => {
  const all = loadMigrations();
  assert.ok(all.some((m) => m.name === '029-unified-workspaces.sql'));
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db, all.filter((m) => m.version < 29));
  const users = buildFixture(db);

  const before = Object.fromEntries(users.map((u) => [u, snapshot(db, u, 'old')]));
  const counts = { notebooks: 0, pages: 0, tasks: 0 };
  for (const s of Object.values(before)) {
    counts.notebooks += s.notebooks.length;
    counts.pages += s.pages.length;
    counts.tasks += s.tasks.length;
  }
  assert.ok(counts.notebooks > 20 && counts.pages > 30 && counts.tasks > 30, `fixture has substance: ${JSON.stringify(counts)}`);

  // Spot checks that the old rules saw what the fixture means them to (so "identical" is about something).
  assert.ok(before.two.notebooks.includes('W-private-mem-shared:edit'), 'shared with two');
  assert.ok(before.vie.notebooks.includes('W-private-mem-shared'), 'shared with the viewer, view only');
  assert.ok(!before.adm.notebooks.some((n) => n.startsWith('W-private-own')), "the owner's private notebook is not the admin's");
  assert.ok(before.out.pages.includes('page-shared-out') && before.out.tasks.includes('t-on-page-share'), 'outsider: page share');
  assert.ok(before.adm.tasks.includes('t-standalone') && !before.adm.tasks.includes('t-private'), 'standalone vs private');
  assert.ok(before.two.tasks.includes('t-on-trashed-nb') && !before.adm.tasks.includes('t-on-locked'), 'assignee; locked page');
  assert.ok(before.own.pages.includes('locked-own') && !before.solo.pages.includes('locked-own'));

  migrate(db, all);
  for (const u of users) assert.deepEqual(snapshot(db, u, 'new'), before[u], `user ${u}`);

  // Nothing old clients or an older server read was changed.
  const d = dump(db);
  assert.deepEqual(
    d.visibility.filter((r) => (r as { id: string }).id === 'W-private-mem-shared'),
    [{ id: 'W-private-mem-shared', visibility: 'private' }],
  );
  assert.equal(d.shares.length, 4, 'notebook_shares kept');
  // No grant to the whole workspace: people who join later get nothing.
  assert.equal(db.prepare("SELECT COUNT(*) FROM notebook_grants WHERE principal_kind != 'user'").pluck().get(), 0);
  // Tasks: private_owner_only became the 'private' audience.
  assert.deepEqual(
    db.prepare("SELECT id FROM tasks WHERE audience = 'private' ORDER BY id").pluck().all(),
    ['t-gone', 't-private', 't-private-team', 't-sub-private'],
  );
  // Default workspace: the one they created, else the first they joined; none for someone in no workspace.
  const def = Object.fromEntries((d.defaults as { id: string; default_workspace_id: string | null }[]).map((r) => [r.id, r.default_workspace_id]));
  assert.deepEqual([def.own, def.two, def.solo, def.mem, def.out, def.gone], ['W', 'V', 'S', 'W', null, null]);
});

test('migration 029: the backfill is idempotent, and a second start migrates nothing', () => {
  const all = loadMigrations();
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db, all.filter((m) => m.version < 29));
  buildFixture(db);
  migrate(db, all);
  const once = dump(db);
  db.transaction(() => db.exec(BACKFILL))();
  assert.deepEqual(dump(db), once, 'running the backfill again changes nothing');
  db.transaction(() => db.exec(BACKFILL))();
  assert.deepEqual(dump(db), once);
  migrate(db, all);
  assert.deepEqual(dump(db), once);
});

test('migration 029 applies to an empty database and to one with only users and empty workspaces', () => {
  const all = loadMigrations();
  const empty = new Database(':memory:');
  empty.pragma('foreign_keys = ON');
  migrate(empty, all);
  assert.equal(empty.prepare('SELECT COUNT(*) FROM notebook_grants').pluck().get(), 0);

  const bare = new Database(':memory:');
  bare.pragma('foreign_keys = ON');
  migrate(bare, all.filter((m) => m.version < 29));
  ins(bare, 'users', { id: 'u', email: 'u@example.com', name: 'u', password_hash: 'x', color: '#000000', created_at: '2026-01-01T00:00:00.000Z' });
  ins(bare, 'workspaces', { id: 'w', name: 'w', created_by: 'u', created_at: '2026-01-01T00:00:00.000Z' });
  migrate(bare, all);
  assert.equal(bare.prepare('SELECT default_workspace_id FROM users').pluck().get(), null);
});

test('after migration 029, new rows keep grants and audiences in step (triggers)', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db, loadMigrations());
  ins(db, 'users', { id: 'u', email: 'u@example.com', name: 'u', password_hash: 'x', color: '#000000', created_at: '2026-01-01T00:00:00.000Z' });
  ins(db, 'workspaces', { id: 'w', name: 'w', created_by: 'u', created_at: '2026-01-01T00:00:00.000Z' });
  ins(db, 'workspace_members', { workspace_id: 'w', user_id: 'u', role: 'owner', joined_at: '2026-01-01T00:00:00.000Z' });
  assert.equal(db.prepare('SELECT default_workspace_id FROM users').pluck().get(), 'w', 'first join sets the default workspace');
  ins(db, 'notebooks', { id: 'p', workspace_id: 'w', name: 'p', color: '#000000', visibility: 'private', created_by: 'u', position: 1, created_at: '2026-01-01T00:00:00.000Z' });
  ins(db, 'notebooks', { id: 's', workspace_id: 'w', name: 's', color: '#000000', visibility: 'shared', created_by: 'u', position: 2, created_at: '2026-01-01T00:00:00.000Z' });
  assert.deepEqual(db.prepare('SELECT notebook_id, principal_kind, role FROM notebook_grants ORDER BY 1, 2').all(), [
    { notebook_id: 'p', principal_kind: 'user', role: 'manage' },
    { notebook_id: 's', principal_kind: 'user', role: 'manage' },
    { notebook_id: 's', principal_kind: 'workspace', role: 'edit' },
  ]);
  ins(db, 'tasks', { id: 't', workspace_id: 'w', title: 't', created_by: 'u', private_owner_only: 1, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' });
  assert.equal(db.prepare("SELECT audience FROM tasks WHERE id = 't'").pluck().get(), 'private', 'inserted private_owner_only → private');
  db.prepare("UPDATE tasks SET private_owner_only = 0 WHERE id = 't'").run();
  assert.equal(db.prepare("SELECT audience FROM tasks WHERE id = 't'").pluck().get(), 'private', 'clearing it off a page changes nothing');
  ins(db, 'sections', { id: 'sec', notebook_id: 's', name: 's', color: '#000000', position: 1, created_at: '2026-01-01T00:00:00.000Z' });
  ins(db, 'pages', { id: 'pg', section_id: 'sec', title: 'p', created_by: 'u', position: 1, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' });
  db.prepare("UPDATE tasks SET private_owner_only = 1 WHERE id = 't'").run();
  db.prepare("UPDATE tasks SET page_id = 'pg', private_owner_only = 0 WHERE id = 't'").run();
  assert.equal(db.prepare("SELECT audience FROM tasks WHERE id = 't'").pluck().get(), 'workspace', 'put on a page');
  db.prepare("UPDATE tasks SET page_id = NULL, private_owner_only = 1 WHERE id = 't'").run();
  assert.equal(db.prepare("SELECT audience FROM tasks WHERE id = 't'").pluck().get(), 'private', 'left a private notebook');
  db.prepare("DELETE FROM workspace_members WHERE user_id = 'u'").run();
  assert.equal(db.prepare('SELECT default_workspace_id FROM users').pluck().get(), null, 'leaving the last workspace clears it');
  db.prepare("DELETE FROM notebooks WHERE id = 'p'").run();
  assert.equal(db.prepare("SELECT COUNT(*) FROM notebook_grants WHERE notebook_id = 'p'").pluck().get(), 0, 'grants go with their notebook');
});

// Prod shape at release time: 030 (Flow history, v1.5.24) and anything else main had were applied before 029 existed.
// The runner applies every unapplied file by number (server/db.ts), so 029 must still run, once, with the same result.
test('migration 029 runs on a database that already has later migrations (030+) applied, and stays equivalent', () => {
  const all = loadMigrations();
  assert.ok(all.some((m) => m.version > 29), 'a later migration exists (030-flow-history)');
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  // Everything after 029 that doesn't build on it (034, the change feed, has triggers on 029's notebook_grants).
  migrate(db, all.filter((m) => m.version !== 29 && m.version < 34));
  assert.ok((db.pragma('user_version', { simple: true }) as number) >= 30, 'user_version already past 029');
  assert.equal(db.prepare('SELECT 1 FROM schema_migrations WHERE version = 29').get(), undefined);
  const users = buildFixture(db);
  const before = Object.fromEntries(users.map((u) => [u, snapshot(db, u, 'old')]));

  migrate(db, all);
  assert.equal(db.prepare('SELECT name FROM schema_migrations WHERE version = 29').pluck().get(), '029-unified-workspaces.sql');
  assert.ok((db.prepare('SELECT COUNT(*) FROM notebook_grants').pluck().get() as number) > 0, 'backfill ran');
  for (const u of users) assert.deepEqual(snapshot(db, u, 'new'), before[u], `user ${u}`);

  const once = dump(db);
  migrate(db, all);
  assert.deepEqual(dump(db), once, 'a second start migrates nothing');
  db.transaction(() => db.exec(BACKFILL))();
  assert.deepEqual(dump(db), once, 'running the backfill again changes nothing');
});
