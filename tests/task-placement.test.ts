// Task placement (server/taskPlacement.ts, migration 032; docs/design/task-model.md §1-§5, phase 2): move, attach,
// detach, duplicate and bulk as server operations, one placement per task, the placement cache, notes on the row,
// completing a parent completes its subtasks, permissions and realtime events, and the connector's tools.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import WS from 'ws';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import type { Task, TrashItem } from '../shared/types.ts';

let app: TestApp;
before(async () => {
  app = await startTestApp();
});
after(() => app.close());

async function setup(name: string) {
  const u = await app.signUp(name);
  const nb = (await app.call('POST', `/workspaces/${u.wsId}/notebooks`, u.token, { name: 'NB' })).data as { id: string; sectionId: string };
  const page = (await app.call('POST', `/sections/${nb.sectionId}/pages`, u.token, { title: 'Plan' })).data.id as string;
  const page2 = (await app.call('POST', `/sections/${nb.sectionId}/pages`, u.token, { title: 'Other' })).data.id as string;
  return { u, ws: u.wsId, nb: nb.id, section: nb.sectionId, page, page2 };
}
const newTask = async (u: TestUser, ws: string, body: Record<string, unknown>) => {
  const r = await app.call('POST', `/workspaces/${ws}/tasks`, u.token, body);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data as Task;
};
const getT = async (id: string) => (await import('../server/tasks.ts')).getTask(id)!;
const row = async (id: string) => (await import('../server/db.ts')).db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Record<string, unknown>;

const para = (text: string) => {
  const p = new Y.XmlElement('paragraph');
  p.insert(0, [new Y.XmlText(text)]);
  return p;
};
const item = (text: string, checked: boolean) => {
  const li = new Y.XmlElement('taskItem');
  li.setAttribute('checked', checked as never);
  li.insert(0, [para(text)]);
  const list = new Y.XmlElement('taskList');
  list.insert(0, [li]);
  return list;
};
const taskLine = (id: string, notes: Y.XmlElement[] = []) => {
  const el = new Y.XmlElement('taskRef');
  el.setAttribute('taskId', id);
  if (notes.length) el.insert(0, notes);
  return el;
};

/** A fragment's blocks as short strings: "p:text", "task:<id>[children]", "list". */
function show(n: Y.XmlElement | Y.XmlText): string {
  if (n instanceof Y.XmlText) return n.toString();
  if (n.nodeName === 'taskRef') return `task:${n.getAttribute('taskId')}[${n.toArray().map((c) => show(c as Y.XmlElement)).join(',')}]`;
  if (n.nodeName === 'paragraph') return `p:${n.toArray().map((c) => (c instanceof Y.XmlText ? (c.toDelta() as { insert: string }[]).map((d) => d.insert).join('') : '')).join('')}`;
  return n.nodeName;
}
async function outline(pageId: string, field = 'default'): Promise<string[]> {
  const { pageDocState } = await import('../server/collab.ts');
  const doc = new Y.Doc();
  Y.applyUpdate(doc, pageDocState(pageId)!);
  const out = doc.getXmlFragment(field).toArray().map((n) => show(n as Y.XmlElement));
  doc.destroy();
  return out;
}
async function writePage(pageId: string, build: (frag: Y.XmlFragment, doc: Y.Doc) => void) {
  const { editPageDoc } = await import('../server/collab.ts');
  editPageDoc(pageId, (doc) => build(doc.getXmlFragment('default'), doc));
}
/** Give a page two canvas boxes, "a" (top) and "b" (below it), and write into them. */
async function writeBoxes(pageId: string, a: Y.XmlElement[], b: Y.XmlElement[]) {
  const { editPageDoc } = await import('../server/collab.ts');
  const { newBoxMap } = await import('../shared/pageDoc.ts');
  editPageDoc(pageId, (doc) => {
    doc.getMap('boxes').set('a', newBoxMap({ x: 0, y: 0, w: 400, z: 1 }));
    doc.getMap('boxes').set('b', newBoxMap({ x: 0, y: 500, w: 400, z: 2 }));
    doc.getXmlFragment('box:a').push(a);
    doc.getXmlFragment('box:b').push(b);
  });
}
const move = (u: TestUser, ids: string[], to: Record<string, unknown>) => app.call('POST', '/tasks/move', u.token, { ids, to });

// ───────── Move ─────────

test('move to another page: the line goes with its notes, checklists and subtask line; the row follows; one placement', async () => {
  const { u, ws, page, page2 } = await setup('Move Page User');
  const t = await newTask(u, ws, { title: 'Report', pageId: page });
  const sub = await newTask(u, ws, { title: 'Outline', parentId: t.id });
  const other = await newTask(u, ws, { title: 'Stays', pageId: page2 });
  await writePage(page, (f) => f.push([para('Before'), taskLine(t.id, [para('my notes'), item('check', true), taskLine(sub.id, [para('sub notes')])]), para('After')]));
  await writePage(page2, (f) => f.push([para('Top'), taskLine(other.id), para('Bottom')]));
  const r = await move(u, [t.id], { pageId: page2, index: 1 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.changes, []);
  assert.deepEqual(await outline(page), ['p:Before', 'p:After'], 'gone from the source page');
  assert.deepEqual(await outline(page2), ['p:Top', `task:${t.id}[p:my notes,taskList,task:${sub.id}[p:sub notes]]`, `task:${other.id}[]`, 'p:Bottom'], 'at index 1 of the target, notes and all');
  const moved = await getT(t.id);
  assert.equal(moved.pageId, page2);
  assert.deepEqual(moved.checklist, { done: 1, total: 1 });
  assert.equal((await getT(sub.id)).pageId, page2, 'the subtask follows');
  assert.equal((await getT(sub.id)).parentId, t.id);
  assert.equal(r.data.tasks[0].id, t.id);
});

test('move within a page to another box and position: one line, the box cache follows', async () => {
  const { u, ws, page } = await setup('Move Box User');
  const t1 = await newTask(u, ws, { title: 'One', pageId: page });
  const t2 = await newTask(u, ws, { title: 'Two', pageId: page });
  await writeBoxes(page, [taskLine(t1.id, [para('n1')]), para('a-text'), taskLine(t2.id)], [para('b1'), para('b2')]);
  assert.equal((await getT(t1.id)).boxId, 'a', 'the save filled the box cache');
  const r = await move(u, [t2.id, t1.id], { pageId: page, boxId: 'b', index: 1 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(await outline(page, 'box:a'), ['p:a-text']);
  assert.deepEqual(await outline(page, 'box:b'), ['p:b1', `task:${t2.id}[]`, `task:${t1.id}[p:n1]`, 'p:b2'], 'in the order asked for');
  assert.equal((await getT(t1.id)).boxId, 'b');
  // Reordering inside one box: index counts as the box was before the move.
  assert.equal((await move(u, [t1.id], { pageId: page, boxId: 'b', index: 0 })).status, 200);
  assert.deepEqual(await outline(page, 'box:b'), [`task:${t1.id}[p:n1]`, 'p:b1', `task:${t2.id}[]`, 'p:b2']);
  // After a task.
  assert.equal((await move(u, [t1.id], { pageId: page, afterTaskId: t2.id })).status, 200);
  assert.deepEqual(await outline(page, 'box:b'), ['p:b1', `task:${t2.id}[]`, `task:${t1.id}[p:n1]`, 'p:b2']);
  assert.equal((await move(u, [t1.id], { pageId: page, boxId: 'nope' })).status, 404, 'an unknown box');
  assert.equal((await move(u, [t1.id], { pageId: page, afterTaskId: t1.id })).status, 400, 'after itself');
});

test('move into a task’s notes makes it a subtask there; a task with subtasks can’t; moving a subtask onto a page makes it top-level', async () => {
  const { u, ws, page, page2 } = await setup('Move Parent User');
  const p = await newTask(u, ws, { title: 'Parent', pageId: page });
  const t = await newTask(u, ws, { title: 'Child to be', pageId: page2 });
  const withKids = await newTask(u, ws, { title: 'Has kids', pageId: page2 });
  const kid = await newTask(u, ws, { title: 'Kid', parentId: withKids.id });
  await writePage(page, (f) => f.push([taskLine(p.id, [para('p notes')])]));
  await writePage(page2, (f) => f.push([taskLine(t.id, [para('t notes')]), taskLine(withKids.id, [taskLine(kid.id)])]));
  const r = await move(u, [t.id], { parentTaskId: p.id });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(await outline(page), [`task:${p.id}[p:p notes,task:${t.id}[p:t notes]]`]);
  assert.equal((await getT(t.id)).parentId, p.id);
  assert.equal((await getT(t.id)).pageId, page);
  assert.equal((await move(u, [withKids.id], { parentTaskId: p.id })).status, 400, 'one level only');
  assert.equal((await move(u, [p.id], { parentTaskId: p.id })).status, 400, 'not into itself');
  // The kid out of its parent, onto the other page's top.
  assert.equal((await move(u, [kid.id], { pageId: page2, index: 0 })).status, 200);
  assert.equal((await getT(kid.id)).parentId, null);
  assert.deepEqual(await outline(page2), [`task:${kid.id}[]`, `task:${withKids.id}[]`]);
});

test('detach: the line leaves, the notes go onto the row, subtasks follow; attach puts them back; audience never widens', async () => {
  const { u, ws, page, page2 } = await setup('Detach User');
  const t = await newTask(u, ws, { title: 'Free me', pageId: page });
  const sub = await newTask(u, ws, { title: 'Sub', parentId: t.id });
  await writePage(page, (f) => f.push([para('A'), taskLine(t.id, [para('keep these notes'), taskLine(sub.id, [para('sub n')])]), para('B')]));
  const r = await app.call('POST', '/tasks/detach', u.token, { ids: [t.id] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(await outline(page), ['p:A', 'p:B']);
  const free = await getT(t.id);
  assert.equal(free.pageId, null);
  assert.equal(free.boxId, null);
  assert.equal(free.hasNotes, true);
  assert.equal(free.audience, 'workspace', 'the notebook is open to the whole workspace');
  assert.equal((await getT(sub.id)).pageId, null);
  assert.equal((await getT(sub.id)).parentId, t.id);
  const notes = await app.call('GET', `/tasks/${t.id}/notes`, u.token);
  assert.equal(notes.data.placed, false);
  assert.match(notes.data.markdown, /keep these notes/);
  assert.equal(notes.data.notes[0].type, 'paragraph');
  // Attach to the other page: the notes go back into a line, nothing stays on the row.
  const a = await app.call('POST', '/tasks/attach', u.token, { ids: [t.id], to: { pageId: page2 } });
  assert.equal(a.status, 200, JSON.stringify(a.data));
  assert.deepEqual(await outline(page2), [`task:${t.id}[p:keep these notes,task:${sub.id}[p:sub n]]`]);
  assert.equal((await row(t.id)).notes, null);
  assert.equal((await getT(sub.id)).pageId, page2);
  // A private notebook: detaching makes it private (creator and assignee), not visible to the whole workspace.
  const privNb = (await app.call('POST', `/workspaces/${ws}/notebooks`, u.token, { name: 'Mine', visibility: 'private' })).data as { sectionId: string };
  const privPage = (await app.call('POST', `/sections/${privNb.sectionId}/pages`, u.token, { title: 'Secret' })).data.id as string;
  const s = await newTask(u, ws, { title: 'Secret task', pageId: privPage });
  await writePage(privPage, (f) => f.push([taskLine(s.id)]));
  assert.equal((await app.call('POST', '/tasks/detach', u.token, { ids: [s.id] })).status, 200);
  assert.equal((await getT(s.id)).audience, 'private');
});

test('detach a subtask on its own: it becomes a task of its own, with its notes, out of the parent’s line', async () => {
  const { u, ws, page } = await setup('Detach Sub User');
  const p = await newTask(u, ws, { title: 'P', pageId: page });
  const sub = await newTask(u, ws, { title: 'S', parentId: p.id });
  await writePage(page, (f) => f.push([taskLine(p.id, [para('pn'), taskLine(sub.id, [para('sn')])])]));
  assert.equal((await app.call('POST', '/tasks/detach', u.token, { ids: [sub.id] })).status, 200);
  assert.deepEqual(await outline(page), [`task:${p.id}[p:pn]`]);
  const s = await getT(sub.id);
  assert.equal(s.parentId, null);
  assert.equal(s.pageId, null);
  assert.match((await app.call('GET', `/tasks/${sub.id}/notes`, u.token)).data.markdown, /sn/);
});

test('notes of a task without a line: PUT writes them (cleaned, subtask lines only its own), 409 for a task on a page', async () => {
  const { u, ws, page } = await setup('Notes User');
  const t = await newTask(u, ws, { title: 'Loose' });
  const other = await newTask(u, ws, { title: 'Other' });
  const sub = await newTask(u, ws, { title: 'Sub', parentId: t.id });
  const notes = [
    { type: 'paragraph', content: [{ type: 'text', text: 'hello', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }] },
    { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'done' }] }] }, { type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'todo' }] }] }] },
    { type: 'taskRef', attrs: { taskId: other.id }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'not mine' }] }] },
    { type: 'taskRef', attrs: { taskId: sub.id } },
  ];
  const w = await app.call('PUT', `/tasks/${t.id}/notes`, u.token, { notes });
  assert.equal(w.status, 200, JSON.stringify(w.data));
  const types = w.data.notes.map((n: { type: string }) => n.type);
  assert.deepEqual(types, ['paragraph', 'taskList', 'paragraph', 'taskRef'], 'a foreign task line is unwrapped to its notes; its own subtask stays');
  assert.equal(w.data.notes[0].content[0].marks, undefined, 'the unsafe link is gone');
  assert.deepEqual((await getT(t.id)).checklist, { done: 1, total: 2 });
  const placed = await newTask(u, ws, { title: 'Placed', pageId: page });
  await writePage(page, (f) => f.push([taskLine(placed.id)]));
  assert.equal((await app.call('PUT', `/tasks/${placed.id}/notes`, u.token, { notes: [] })).status, 409);
  assert.equal((await app.call('PUT', `/tasks/${t.id}/notes`, u.token, { notes: 'x' })).status, 400);
});

// ───────── Duplicate ─────────

test('duplicate: new ids, same fields, open, notes copied with subtask lines renamed; right after the original by default', async () => {
  const { u, ws, page, page2 } = await setup('Dup User');
  const t = await newTask(u, ws, { title: 'Original', pageId: page, priority: 1, dueDate: '2026-12-24' });
  const sub = await newTask(u, ws, { title: 'Sub', parentId: t.id });
  const lineless = await newTask(u, ws, { title: 'No line sub', parentId: t.id });
  await app.call('PATCH', `/tasks/${t.id}`, u.token, { status: 'done' });
  await writePage(page, (f) => f.push([taskLine(t.id, [para('notes'), taskLine(sub.id, [para('sn')])]), para('End')]));
  const r = await app.call('POST', '/tasks/duplicate', u.token, { ids: [t.id] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const copy = r.data.tasks[0] as Task;
  assert.notEqual(copy.id, t.id);
  assert.equal(copy.title, 'Original');
  assert.equal(copy.status, 'open');
  assert.equal(copy.priority, 1);
  assert.equal(copy.dueDate, '2026-12-24');
  assert.equal(copy.copiedFrom, t.id);
  assert.equal(copy.pageId, page);
  const subCopy = r.data.ids[sub.id] as string;
  assert.ok(subCopy && r.data.ids[lineless.id], 'subtasks duplicated, the lineless one too');
  assert.deepEqual(await outline(page), [`task:${t.id}[p:notes,task:${sub.id}[p:sn]]`, `task:${copy.id}[p:notes,task:${subCopy}[p:sn]]`, 'p:End']);
  assert.equal((await getT(subCopy)).parentId, copy.id);
  assert.equal((await getT(subCopy)).status, 'open');
  // Without subtasks, to another page: the subtask lines are left out.
  const r2 = await app.call('POST', '/tasks/duplicate', u.token, { ids: [t.id], subtasks: false, to: { pageId: page2 } });
  assert.equal(r2.status, 200);
  assert.deepEqual(await outline(page2), [`task:${r2.data.tasks[0].id}[p:notes]`]);
  assert.deepEqual(Object.keys(r2.data.ids), [t.id]);
  // A standalone task's copy stands alone, notes on its row.
  const loose = await newTask(u, ws, { title: 'Loose', audience: 'private' });
  await app.call('PUT', `/tasks/${loose.id}/notes`, u.token, { notes: [{ type: 'paragraph', content: [{ type: 'text', text: 'ln' }] }] });
  const r3 = await app.call('POST', '/tasks/duplicate', u.token, { ids: [loose.id] });
  assert.equal(r3.data.tasks[0].pageId, null);
  assert.equal(r3.data.tasks[0].audience, 'private');
  assert.match((await app.call('GET', `/tasks/${r3.data.tasks[0].id}/notes`, u.token)).data.markdown, /ln/);
});

// ───────── Bulk ─────────

test('bulk: all or nothing; complete, set, move and delete in one request; delete is one Trash entry and one restore', async () => {
  const { u, ws, page, page2 } = await setup('Bulk User');
  const a = await newTask(u, ws, { title: 'A', pageId: page });
  const b = await newTask(u, ws, { title: 'B', pageId: page });
  const c = await newTask(u, ws, { title: 'C' });
  await writePage(page, (f) => f.push([taskLine(a.id, [para('an')]), para('mid'), taskLine(b.id)]));
  // One id that doesn't exist: nothing changes.
  const bad = await app.call('POST', '/tasks/batch', u.token, { ids: [a.id, 'no-such-task'], action: 'complete' });
  assert.equal(bad.status, 404);
  assert.equal((await getT(a.id)).status, 'open', 'rolled back');
  const done = await app.call('POST', '/tasks/batch', u.token, { ids: [a.id, b.id, c.id], action: 'complete' });
  assert.equal(done.status, 200);
  assert.ok(done.data.tasks.every((t: Task) => t.status === 'done'));
  const set = await app.call('POST', '/tasks/batch', u.token, { ids: [a.id, b.id], action: 'set', patch: { priority: 2, dueDate: '2026-12-31' } });
  assert.equal(set.status, 200);
  assert.equal((await getT(b.id)).priority, 2);
  assert.equal((await app.call('POST', '/tasks/batch', u.token, { ids: [a.id], action: 'set', patch: { pageId: page2 } })).status, 400, 'where tasks are: move / detach');
  assert.equal((await app.call('POST', '/tasks/batch', u.token, { ids: [a.id], action: 'explode' })).status, 400);
  assert.equal((await app.call('POST', '/tasks/batch', u.token, { ids: [], action: 'complete' })).status, 400);
  const mv = await app.call('POST', '/tasks/batch', u.token, { ids: [a.id, b.id], action: 'move', to: { pageId: page2 } });
  assert.equal(mv.status, 200, JSON.stringify(mv.data));
  assert.deepEqual(await outline(page), ['p:mid']);
  assert.deepEqual(await outline(page2), [`task:${a.id}[p:an]`, `task:${b.id}[]`]);
  const del = await app.call('POST', '/tasks/batch', u.token, { ids: [a.id, b.id, c.id], action: 'delete' });
  assert.equal(del.status, 200, JSON.stringify(del.data));
  assert.equal(del.data.trash.length, 1, 'one Trash entry');
  assert.deepEqual(await outline(page2), []);
  const items = (await app.call('GET', `/workspaces/${ws}/trash`, u.token)).data as TrashItem[];
  assert.equal(items.filter((i) => i.kind === 'task').length, 1);
  assert.equal(items.find((i) => i.kind === 'task')!.tasks, 2, '"A" and 2 more');
  const back = await app.call('POST', `/trash/task/${del.data.trash[0].trashId}/restore`, u.token);
  assert.equal(back.status, 200);
  assert.deepEqual(await outline(page2), [`task:${a.id}[p:an]`, `task:${b.id}[]`], 'one restore puts every line back');
  for (const id of [a.id, b.id, c.id]) assert.ok(!(await import('../server/tasks.ts')).isTrashed(id));
  // An old client's Undo for one of them (re-POST of the id) brings the batch back too, and doesn't 409.
  const again = await app.call('POST', '/tasks/batch', u.token, { ids: [b.id, c.id], action: 'delete' });
  const undo = await app.call('POST', `/workspaces/${ws}/tasks`, u.token, { id: c.id, title: 'C' });
  assert.equal(undo.status, 200);
  assert.ok(again.data.trash[0].trashId);
  assert.ok(!(await import('../server/tasks.ts')).isTrashed(b.id));
});

test('completing a parent completes its open subtasks, silently; reopening it leaves them; recurring subtasks are left alone', async () => {
  const { u, ws } = await setup('Cascade User');
  const p = await newTask(u, ws, { title: 'Parent' });
  const s1 = await newTask(u, ws, { title: 'S1', parentId: p.id });
  const s2 = await newTask(u, ws, { title: 'S2', parentId: p.id });
  const rec = await newTask(u, ws, { title: 'Weekly', parentId: p.id, dueDate: '2026-12-10', recurrence: { freq: 'week', interval: 1 } });
  await app.call('PATCH', `/tasks/${s2.id}`, u.token, { status: 'done' });
  const s2Done = (await getT(s2.id)).completedAt;
  assert.equal((await app.call('PATCH', `/tasks/${p.id}`, u.token, { status: 'done' })).status, 200);
  assert.equal((await getT(s1.id)).status, 'done');
  assert.equal((await getT(s1.id)).completedBy, u.user.id);
  assert.equal((await getT(s2.id)).completedAt, s2Done, 'an already done one keeps its time');
  assert.equal((await getT(rec.id)).status, 'open');
  await app.call('PATCH', `/tasks/${p.id}`, u.token, { status: 'open' });
  assert.equal((await getT(s1.id)).status, 'done', 'reopening the parent leaves them');
});

// ───────── Across workspaces, permissions ─────────

test('across workspaces: needs edit on both sides; the task takes the target workspace; assignee, team and tags adjust', async () => {
  const { u, ws, page } = await setup('Cross Owner');
  const sam = await app.signUp('Cross Sam');
  await app.call('POST', `/workspaces/${ws}/members`, u.token, { email: sam.user.email, role: 'member' });
  const ws2 = (await app.call('POST', '/workspaces', u.token, { name: 'Second' })).data.id as string;
  const nb2 = (await app.call('POST', `/workspaces/${ws2}/notebooks`, u.token, { name: 'NB2' })).data as { sectionId: string };
  const target = (await app.call('POST', `/sections/${nb2.sectionId}/pages`, u.token, { title: 'There' })).data.id as string;
  const tag = (await app.call('POST', `/workspaces/${ws}/tags`, u.token, { name: 'Urgent' })).data.id as string;
  const gone = (await app.call('POST', `/workspaces/${ws}/tags`, u.token, { name: 'Local' })).data.id as string;
  const tag2 = (await app.call('POST', `/workspaces/${ws2}/tags`, u.token, { name: 'urgent' })).data.id as string;
  const t = await newTask(u, ws, { title: 'Travel', pageId: page, assigneeId: sam.user.id, tagIds: [tag, gone] });
  await writePage(page, (f) => f.push([taskLine(t.id, [para('tn')])]));
  // Sam can edit the source but isn't in the target workspace.
  assert.equal((await move(sam, [t.id], { pageId: target })).status, 404);
  const r = await move(u, [t.id], { pageId: target });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const moved = await getT(t.id);
  assert.equal(moved.workspaceId, ws2);
  assert.equal(moved.assigneeId, null);
  assert.deepEqual(moved.tagIds, [tag2], 'matched by name');
  assert.ok(r.data.changes.some((c: string) => /Unassigned Cross Sam/.test(c)));
  assert.ok(r.data.changes.some((c: string) => /Local/.test(c)));
  assert.deepEqual(await outline(target), [`task:${t.id}[p:tn]`]);
  assert.deepEqual(await outline(page), []);
});

test('permissions: viewers, view-only page shares and strangers can’t move, detach or duplicate into places they can’t edit', async () => {
  const { u, ws, page, page2 } = await setup('Perm Owner');
  const viewer = await app.signUp('Perm Viewer');
  const stranger = await app.signUp('Perm Stranger');
  await app.call('POST', `/workspaces/${ws}/members`, u.token, { email: viewer.user.email, role: 'viewer' });
  const t = await newTask(u, ws, { title: 'Guarded', pageId: page });
  await writePage(page, (f) => f.push([taskLine(t.id)]));
  assert.equal((await move(viewer, [t.id], { pageId: page2 })).status, 403);
  assert.equal((await app.call('POST', '/tasks/detach', viewer.token, { ids: [t.id] })).status, 403);
  assert.equal((await app.call('POST', '/tasks/duplicate', viewer.token, { ids: [t.id] })).status, 403, 'sees it, but may not write the copy');
  assert.equal((await move(stranger, [t.id], { pageId: page2 })).status, 404);
  assert.equal((await app.call('POST', '/tasks/duplicate', stranger.token, { ids: [t.id] })).status, 404);
  // A stranger's own page as the target doesn't help: they can't see the task.
  const theirs = (await app.call('POST', `/workspaces/${stranger.wsId}/notebooks`, stranger.token, { name: 'S' })).data as { sectionId: string };
  const theirPage = (await app.call('POST', `/sections/${theirs.sectionId}/pages`, stranger.token, { title: 'Mine' })).data.id as string;
  assert.equal((await move(stranger, [t.id], { pageId: theirPage })).status, 404);
  // The owner can't put a task onto a page they can't see.
  assert.equal((await move(u, [t.id], { pageId: theirPage })).status, 404);
  assert.equal((await getT(t.id)).pageId, page, 'unchanged');
  assert.equal((await move(u, [t.id], {})).status, 400);
  assert.equal((await move(u, [t.id], { pageId: page, parentTaskId: t.id })).status, 400);
});

// ───────── Realtime ─────────

test('realtime: a move sends the task to open clients; a move to another workspace tells the old one to drop it', async () => {
  const { u, ws, page } = await setup('Live Owner');
  const ws2 = (await app.call('POST', '/workspaces', u.token, { name: 'Live Two' })).data.id as string;
  const nb2 = (await app.call('POST', `/workspaces/${ws2}/notebooks`, u.token, { name: 'NB' })).data as { sectionId: string };
  const target = (await app.call('POST', `/sections/${nb2.sectionId}/pages`, u.token, { title: 'There' })).data.id as string;
  const t = await newTask(u, ws, { title: 'Live', pageId: page });
  await writePage(page, (f) => f.push([taskLine(t.id)]));
  const sock = new WS(`${app.origin.replace('http', 'ws')}/api/events?token=${u.token}`);
  const got: { type: string; id?: string; task?: Task; workspaceId?: string }[] = [];
  sock.on('message', (m) => got.push(JSON.parse(String(m))));
  await new Promise((r) => sock.once('open', r));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await move(u, [t.id], { pageId: target })).status, 200);
  await new Promise((r) => setTimeout(r, 100));
  sock.close();
  assert.ok(got.some((e) => e.type === 'task' && e.task?.id === t.id && e.task.pageId === target && e.task.workspaceId === ws2), JSON.stringify(got.map((e) => e.type)));
  assert.ok(got.some((e) => e.type === 'task-deleted' && e.id === t.id && e.workspaceId === ws));
});

// ───────── Placement cache and old clients ─────────

test('an old client’s paste of a second line for a task changes nothing: the first line counts, no new placement', async () => {
  const { u, ws, page, page2 } = await setup('Old Client User');
  const t = await newTask(u, ws, { title: 'Once', pageId: page });
  await writePage(page, (f) => f.push([taskLine(t.id, [para('n')]), taskLine(t.id)]));
  assert.equal((await getT(t.id)).pageId, page);
  // A move takes every line of it off the page and puts one at the target.
  assert.equal((await move(u, [t.id], { pageId: page2 })).status, 200);
  assert.deepEqual(await outline(page), []);
  assert.deepEqual(await outline(page2), [`task:${t.id}[p:n]`]);
});

// ───────── The connector ─────────

test('connector tools: move_task, detach_task, duplicate_task and update_tasks do what the API does', async () => {
  const { u, ws, page, page2 } = await setup('Mcp Place User');
  const tools = await import('../server/mcp/tools.ts');
  const ctx = { userId: u.user.id, clientId: 'c', clientName: 'Test AI' };
  const t = await newTask(u, ws, { title: 'Via AI', pageId: page });
  const t2 = await newTask(u, ws, { title: 'Second', pageId: page });
  await writePage(page, (f) => f.push([taskLine(t.id, [para('ai notes')]), taskLine(t2.id)]));
  const m = await tools.moveTaskTool(ctx, t.id, { pageId: page2, position: 'start' });
  assert.equal((m.page as { id: string }).id, page2);
  assert.deepEqual(await outline(page2), [`task:${t.id}[p:ai notes]`]);
  const d = await tools.detachTaskTool(ctx, t.id);
  assert.equal(d.page, null);
  assert.match(d.seen_by, /everyone/);
  const c = await tools.duplicateTaskTool(ctx, t2.id, {});
  assert.equal(c.copied_from, t2.id);
  assert.deepEqual(await outline(page), [`task:${t2.id}[]`, `task:${c.id}[]`]);
  const b = await tools.updateTasksTool(ctx, [t2.id, c.id], { done: true });
  assert.ok(b.tasks.every((x) => x.status === 'done'));
  await assert.rejects(async () => tools.updateTasksTool(ctx, [t2.id], { done: true, detach: true }), /one thing/);
  const mv = await tools.updateTasksTool(ctx, [t2.id, c.id], { pageId: page2 });
  assert.equal(mv.tasks.length, 2);
  assert.deepEqual(await outline(page), []);
});

test('workspace export → import keeps the notes of tasks off any page, subtask lines renamed to the imported tasks', async () => {
  const { u, ws } = await setup('Export Notes User');
  const t = await newTask(u, ws, { title: 'Loose with notes' });
  const sub = await newTask(u, ws, { title: 'Its sub', parentId: t.id });
  const w = await app.call('PUT', `/tasks/${t.id}/notes`, u.token, {
    notes: [{ type: 'paragraph', content: [{ type: 'text', text: 'carried over' }] }, { type: 'taskRef', attrs: { taskId: sub.id } }],
  });
  assert.equal(w.status, 200);
  const exp = await fetch(`${app.origin}/api/workspaces/${ws}/export`, { headers: { authorization: `Bearer ${u.token}` } });
  assert.equal(exp.status, 200);
  const other = await app.signUp('Export Notes Importer');
  const imp = await fetch(`${app.origin}/api/workspaces/import`, {
    method: 'POST',
    headers: { authorization: `Bearer ${other.token}`, 'content-type': 'application/zip' },
    body: new Uint8Array(await exp.arrayBuffer()),
  });
  assert.equal(imp.status, 200);
  const { workspaceId } = (await imp.json()) as { workspaceId: string };
  const list = (await app.call('GET', `/workspaces/${workspaceId}/tasks`, other.token)).data as Task[];
  const copy = list.find((x) => x.title === 'Loose with notes')!;
  const subCopy = list.find((x) => x.title === 'Its sub')!;
  const notes = await app.call('GET', `/tasks/${copy.id}/notes`, other.token);
  assert.match(notes.data.markdown, /carried over/);
  assert.equal(notes.data.notes[1].attrs.taskId, subCopy.id, 'the subtask line points at the imported subtask');
});

test('to a workspace (phase 3): off any page as a task of its own, notes onto the row; a copy too; across workspaces as a move', async () => {
  const { u, ws, page } = await setup('To Workspace User');
  const t = await newTask(u, ws, { title: 'Loose', pageId: page });
  const sub = await newTask(u, ws, { title: 'Kid', parentId: t.id });
  await writePage(page, (f) => f.push([para('A'), taskLine(t.id, [para('my notes'), taskLine(sub.id)])]));
  // Bad shapes: two destinations, or a position for a task off any page.
  assert.equal((await app.call('POST', '/tasks/move', u.token, { ids: [t.id], to: { pageId: page, workspaceId: ws } })).status, 400);
  assert.equal((await app.call('POST', '/tasks/move', u.token, { ids: [t.id], to: { workspaceId: ws, index: 0 } })).status, 400);
  // A copy pasted into the Tasks view: a new task of its own with the notes on its row; the original stays.
  const c = await app.call('POST', '/tasks/duplicate', u.token, { ids: [t.id], to: { workspaceId: ws } });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  const copy = await getT(c.data.ids[t.id]);
  assert.equal(copy.pageId, null);
  assert.equal(copy.hasNotes, true);
  assert.equal((await getT(c.data.ids[sub.id])).parentId, copy.id);
  assert.deepEqual(await outline(page), ['p:A', `task:${t.id}[p:my notes,task:${sub.id}[]]`]);
  // A cut pasted there: the line leaves, the notes and the subtask go with it.
  const m = await app.call('POST', '/tasks/move', u.token, { ids: [t.id], to: { workspaceId: ws } });
  assert.equal(m.status, 200, JSON.stringify(m.data));
  assert.deepEqual(await outline(page), ['p:A']);
  const free = await getT(t.id);
  assert.equal(free.pageId, null);
  assert.equal(free.hasNotes, true);
  assert.match((await app.call('GET', `/tasks/${t.id}/notes`, u.token)).data.markdown, /my notes/);
  assert.equal((await getT(sub.id)).parentId, t.id);
  // Promote a subtask without a line: it leaves its parent's notes and stands alone.
  const p2 = await app.call('POST', '/tasks/move', u.token, { ids: [sub.id], to: { workspaceId: ws } });
  assert.equal(p2.status, 200, JSON.stringify(p2.data));
  assert.equal((await getT(sub.id)).parentId, null);
  assert.doesNotMatch(String((await row(t.id)).notes ?? ''), new RegExp(sub.id));
  // Another workspace: it goes there; a stranger to it can't.
  const ws2 = (await app.call('POST', '/workspaces', u.token, { name: 'Elsewhere' })).data.id as string;
  const x = await app.call('POST', '/tasks/move', u.token, { ids: [t.id], to: { workspaceId: ws2 } });
  assert.equal(x.status, 200, JSON.stringify(x.data));
  assert.equal((await getT(t.id)).workspaceId, ws2);
  const other = await app.signUp('To Workspace Stranger');
  assert.equal((await app.call('POST', '/tasks/move', other.token, { ids: [sub.id], to: { workspaceId: ws2 } })).status, 404);
});
