// Migration 032 (task placement; docs/design/task-model.md §7) and its data step (backfillTaskBoxes): nothing a user sees
// changes. A fixture database at migration 031 gets canvas pages with boxes, a legacy one-fragment page, nested task lines
// (with and without parent_id, as native clients nest them today), a task written twice, tasks whose line is missing,
// tasks in Trash, a page in Trash, a locked page, recurring history, private / team / assigned standalone tasks, a page
// without content and one with a damaged document. Every user's task list (the API's Task objects) and every page
// (its stored document, byte for byte) are taken before; then the migration and the backfill run; they must be
// identical, every pre-existing column of every task row must be unchanged, and only tasks.box_id may have been filled,
// with the box of each task's (first) line. The backfill is then run again (a no-op), interrupted midway and re-run
// (the same result), and a migration that fails partway leaves nothing behind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import Database from 'better-sqlite3';

process.env.DB_FILE = ':memory:';
const { loadMigrations, migrate } = await import('../server/db.ts');
const access = await import('../server/access.ts');
const { rowToTask } = await import('../server/tasks.ts');
const { backfillTaskBoxes, TASK_BOXES_STEP } = await import('../server/dataMigrations.ts');
const { newBoxMap } = await import('../shared/pageDoc.ts');

const AT = '2026-01-01T00:00:00.000Z';

/** Insert a row, filling any other NOT NULL column without a default, so the fixture names only what matters. */
function ins(db: Database.Database, table: string, row: Record<string, unknown>) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string; notnull: number; dflt_value: unknown }[];
  const full: Record<string, unknown> = { ...row };
  for (const c of cols) if (!(c.name in full) && c.notnull && c.dflt_value === null) full[c.name] = /INT|REAL/i.test(c.type) ? 0 : c.name.endsWith('_at') ? AT : 'x';
  const keys = Object.keys(full);
  db.prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((k) => '@' + k).join(', ')})`).run(full);
}

const para = (text: string) => {
  const p = new Y.XmlElement('paragraph');
  p.insert(0, [new Y.XmlText(text)]);
  return p;
};
const line = (id: string, kids: Y.XmlElement[] = []) => {
  const el = new Y.XmlElement('taskRef');
  el.setAttribute('taskId', id);
  if (kids.length) el.insert(0, kids);
  return el;
};
/** A canvas page's stored document: boxes by id (top to bottom in the order given) with their blocks. */
function canvas(boxes: Record<string, Y.XmlElement[]>): Buffer {
  const doc = new Y.Doc();
  let y = 0;
  for (const [id, blocks] of Object.entries(boxes)) {
    doc.getMap('boxes').set(id, newBoxMap({ x: 0, y, w: 400, z: 1 }));
    y += 300;
    doc.getXmlFragment(`box:${id}`).push(blocks);
  }
  const out = Buffer.from(Y.encodeStateAsUpdate(doc));
  doc.destroy();
  return out;
}
/** A page from before canvases: one `default` fragment. */
function legacy(blocks: Y.XmlElement[]): Buffer {
  const doc = new Y.Doc();
  doc.getXmlFragment('default').push(blocks);
  const out = Buffer.from(Y.encodeStateAsUpdate(doc));
  doc.destroy();
  return out;
}

const USERS = ['own', 'mem', 'vie', 'two', 'out'];

function buildFixture(db: Database.Database) {
  db.pragma('foreign_keys = OFF');
  for (const u of USERS) ins(db, 'users', { id: u, email: `${u}@example.com`, name: u, password_hash: 'x', color: '#000000', created_at: AT });
  ins(db, 'workspaces', { id: 'W', name: 'W', created_by: 'own', created_at: AT });
  ins(db, 'workspaces', { id: 'V', name: 'V', created_by: 'two', created_at: AT });
  const member = (w: string, u: string, role: string) => ins(db, 'workspace_members', { workspace_id: w, user_id: u, role, joined_at: AT });
  member('W', 'own', 'owner');
  member('W', 'mem', 'member');
  member('W', 'vie', 'viewer');
  member('V', 'two', 'owner');
  member('V', 'own', 'member');
  ins(db, 'teams', { id: 'team', workspace_id: 'W', parent_id: null, name: 'T', color: '#000000', position: 1, created_at: AT });
  ins(db, 'team_members', { team_id: 'team', user_id: 'mem' });
  const nb = (id: string, w: string, by: string, visibility: string) => {
    ins(db, 'notebooks', { id, workspace_id: w, name: id, color: '#000000', visibility, created_by: by, position: 1, created_at: AT });
    ins(db, 'sections', { id: `${id}/s`, notebook_id: id, name: 's', color: '#000000', position: 1, created_at: AT });
  };
  nb('NB', 'W', 'own', 'shared');
  nb('NBP', 'W', 'own', 'private');
  nb('NBV', 'V', 'two', 'shared');
  const page = (id: string, n: string, ydoc: Buffer | null, extra: Record<string, unknown> = {}) =>
    ins(db, 'pages', { id, section_id: `${n}/s`, title: id, position: 1, ydoc, text: id, created_at: AT, updated_at: AT, ...extra });
  const task = (id: string, extra: Record<string, unknown> = {}) =>
    ins(db, 'tasks', { id, workspace_id: 'W', title: id, description: '', status: 'open', priority: 4, created_by: 'own', created_at: AT, updated_at: AT, ...extra });

  // P1: a canvas with two boxes. T1 (notes, checklist, subtask S1 with parent_id) in box a; T2 in box b with T3 nested
  // under it but no parent_id (how native Tab-nesting stores it today): T3 must stay top-level in every list.
  const checklist = new Y.XmlElement('taskList');
  const it = new Y.XmlElement('taskItem');
  it.setAttribute('checked', true as never);
  it.insert(0, [para('ticked')]);
  checklist.insert(0, [it]);
  page('P1', 'NB', canvas({ a: [para('intro'), line('T1', [para('notes'), checklist, line('S1')])], b: [line('T2', [line('T3', [para('nested')])])] }));
  task('T1', { page_id: 'P1', assignee_id: 'mem', checklist_done: 1, checklist_total: 1, due_date: '2026-12-24' });
  task('S1', { page_id: 'P1', parent_id: 'T1' });
  task('T2', { page_id: 'P1', status: 'done', completed_at: '2026-12-01T00:00:00.000Z', completed_by: 'own' });
  task('T3', { page_id: 'P1', created_by: 'mem' });
  task('H1', { page_id: 'P1', status: 'done', occurrence_of: 'T1', completed_at: '2026-11-01T00:00:00.000Z' }); // recurring history: no line
  task('SX', { page_id: 'P1', parent_id: 'T1' }); // a subtask made in the task panel: no line
  // P2: a page from before canvases (one `default` fragment).
  page('P2', 'NB', legacy([para('old page'), line('T4')]));
  task('T4', { page_id: 'P2' });
  // P3: the same task written twice (an old client's paste): its first line counts.
  page('P3', 'NB', canvas({ a: [line('T5', [para('first')])], b: [line('T5', [para('second')])] }));
  task('T5', { page_id: 'P3' });
  // P4: a task that claims the page, with no line there; P5: no content at all; P6: a damaged document.
  page('P4', 'NB', canvas({ a: [para('nothing here')] }));
  task('T6', { page_id: 'P4' });
  page('P5', 'NB', null);
  task('T7', { page_id: 'P5' });
  page('P6', 'NB', Buffer.from([1, 2, 3, 250, 251]));
  task('T8', { page_id: 'P6' });
  // In Trash: a task on its own (its line left the page), and a page with its task.
  task('TT', { page_id: 'P1', deleted_at: '2026-12-02T00:00:00.000Z', deleted_by: 'own', trash_id: 'TT', trash_anchor: '{"pageId":"P1","box":"box:a","path":[1],"parentTaskId":null,"node":null}' });
  page('PT', 'NB', canvas({ a: [line('T9')] }), { deleted_at: '2026-12-03T00:00:00.000Z', deleted_by: 'own', trash_id: 'PT' });
  task('T9', { page_id: 'PT', deleted_at: '2026-12-03T00:00:00.000Z', deleted_by: 'own', trash_id: 'PT' });
  // A private notebook's page, and a page locked by 'own'.
  page('PP', 'NBP', canvas({ a: [line('TP')] }));
  task('TP', { page_id: 'PP' });
  page('PL', 'NB', canvas({ k: [line('TL')] }), { locked_by: 'own' });
  task('TL', { page_id: 'PL' });
  // Another workspace.
  page('PV', 'NBV', canvas({ v: [line('TV')] }));
  task('TV', { page_id: 'PV', workspace_id: 'V', created_by: 'two' });
  // Standalone tasks: workspace, private, team, assigned to a viewer.
  task('A1');
  task('A2', { private_owner_only: 1, audience: 'private', created_by: 'mem' });
  task('A3', { team_id: 'team', audience: 'team' });
  task('A4', { assignee_id: 'vie', audience: 'private', private_owner_only: 1 });
  ins(db, 'tags', { id: 'tag', workspace_id: 'W', name: 'Urgent', color: '#000000', created_at: AT });
  ins(db, 'task_tags', { task_id: 'T1', tag_id: 'tag' });
}

const NEW_FIELDS = ['boxId', 'hasNotes', 'copiedFrom'];

/** What each user sees: their task lists (as the API sends them, without the fields 032 added) and the pages. */
function snapshot(db: Database.Database) {
  const tagsOf = (id: string) => (db.prepare('SELECT tag_id FROM task_tags WHERE task_id = ? ORDER BY tag_id').pluck().all(id) as string[]);
  const out: Record<string, unknown> = {};
  for (const userId of USERS) {
    const list = (pred: string) =>
      (db.prepare(`SELECT * FROM tasks t WHERE ${pred} ORDER BY t.id`).all({ userId }) as Parameters<typeof rowToTask>[0][]).map((r) => {
        const t = rowToTask(r, tagsOf(r.id)) as unknown as Record<string, unknown>;
        for (const k of NEW_FIELDS) delete t[k];
        return t;
      });
    out[userId] = { live: list(access.TASK_VISIBLE), any: list(access.TASK_VISIBLE_ANY) };
  }
  out.pages = db.prepare('SELECT id, ydoc, text, updated_at, updated_by FROM pages ORDER BY id').all();
  return out;
}

/** Every task row, every column that existed before 032. */
function taskRows(db: Database.Database, cols: string[]) {
  return db.prepare(`SELECT ${cols.join(', ')} FROM tasks ORDER BY id`).all();
}
const boxes = (db: Database.Database) => Object.fromEntries((db.prepare('SELECT id, box_id FROM tasks ORDER BY id').all() as { id: string; box_id: string | null }[]).map((r) => [r.id, r.box_id]));

function at031() {
  const all = loadMigrations();
  const db = new Database(':memory:');
  migrate(db, all.filter((m) => m.version <= 31));
  buildFixture(db);
  return { db, all };
}

const EXPECTED_BOXES = {
  T1: 'a', S1: 'a', T2: 'b', T3: 'b', // their lines' boxes (T3 nested in T2's line)
  T4: null, // the legacy `default` fragment
  T5: 'a', // written twice: the first line's box
  T6: null, T7: null, T8: null, H1: null, SX: null, // no line (or no readable page)
  TP: 'a', TL: 'k', TV: 'v', T9: 'a', TT: null, // private notebook, locked page, other workspace, page in Trash; TT has no line
  A1: null, A2: null, A3: null, A4: null, // standalone
};

test('migration 032 + backfill: every task list and every page is identical; only the box cache is filled, correctly', () => {
  const { db, all } = at031();
  const cols = (db.prepare('PRAGMA table_info(tasks)').all() as { name: string }[]).map((c) => c.name);
  const before = snapshot(db);
  const rowsBefore = taskRows(db, cols);
  migrate(db, all);
  const errors: unknown[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => errors.push(a);
  let changed: number;
  try {
    changed = backfillTaskBoxes(db);
  } finally {
    console.error = orig;
  }
  assert.deepEqual(snapshot(db), before, 'task lists and pages are exactly as they were');
  assert.deepEqual(taskRows(db, cols), rowsBefore, 'every pre-existing column of every task row is unchanged (parent_id included)');
  assert.deepEqual(boxes(db), EXPECTED_BOXES);
  assert.equal(changed, Object.values(EXPECTED_BOXES).filter(Boolean).length);
  assert.equal(errors.length, 1, 'the damaged page is logged and skipped, the rest go on');
  assert.equal((db.prepare('SELECT COUNT(*) FROM tasks WHERE notes IS NOT NULL OR copied_from IS NOT NULL').pluck().get() as number), 0, 'nothing else is filled');
  assert.ok(db.prepare('SELECT 1 FROM data_migrations WHERE name = ?').get(TASK_BOXES_STEP), 'the step is recorded as done');
});

test('backfill: a second start does nothing; an interrupted run, run again, ends exactly like an uninterrupted one', () => {
  const clean = at031();
  migrate(clean.db, clean.all);
  backfillTaskBoxes(clean.db);
  const expected = boxes(clean.db);
  assert.equal(backfillTaskBoxes(clean.db), 0, 'a second start: done already, nothing read');
  // Even when forced (marker removed), re-running computes the same values and changes nothing.
  clean.db.prepare('DELETE FROM data_migrations').run();
  assert.equal(backfillTaskBoxes(clean.db), 0);
  assert.deepEqual(boxes(clean.db), expected);

  const crash = at031();
  migrate(crash.db, crash.all);
  const quiet = console.error;
  console.error = () => {};
  try {
    assert.throws(() => backfillTaskBoxes(crash.db, 2, 2), /stopped/); // two pages in, it "crashes"
    assert.ok(!crash.db.prepare('SELECT 1 FROM data_migrations').get(), 'not recorded as done');
    const partial = boxes(crash.db);
    assert.ok(Object.values(partial).some(Boolean) && Object.values(partial).filter(Boolean).length < Object.values(expected).filter(Boolean).length, 'it got part of the way');
    backfillTaskBoxes(crash.db, 2); // the next start
  } finally {
    console.error = quiet;
  }
  assert.deepEqual(boxes(crash.db), expected);
  assert.ok(crash.db.prepare('SELECT 1 FROM data_migrations WHERE name = ?').get(TASK_BOXES_STEP));
});

test('migration 032 is all or nothing: if it fails partway nothing is left behind, and the next start applies it', () => {
  const { db, all } = at031();
  const m032 = all.find((m) => m.version === 32)!;
  const broken = all.map((m) => (m.version === 32 ? { ...m, sql: `${m.sql}\nSELECT no_such_function();` } : m));
  assert.throws(() => migrate(db, broken));
  const cols = (db.prepare('PRAGMA table_info(tasks)').all() as { name: string }[]).map((c) => c.name);
  assert.ok(!cols.includes('box_id') && !cols.includes('notes'), 'no column added');
  assert.ok(!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'data_migrations'").get());
  assert.ok(!db.prepare('SELECT 1 FROM schema_migrations WHERE version = 32').get());
  migrate(db, all);
  assert.ok(db.prepare('SELECT 1 FROM schema_migrations WHERE version = 32').get());
  migrate(db, all); // and again: recorded, so skipped
  assert.ok(m032.sql.includes('ALTER TABLE tasks ADD COLUMN box_id'));
});

test('migration 032 applies to an empty database, and the backfill copes with no tasks', () => {
  const db = new Database(':memory:');
  migrate(db, loadMigrations());
  assert.equal(backfillTaskBoxes(db), 0);
  assert.ok(db.prepare('SELECT 1 FROM data_migrations WHERE name = ?').get(TASK_BOXES_STEP));
});
