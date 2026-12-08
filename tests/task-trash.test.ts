// Task Trash (server/taskTrash.ts, migration 031; docs/design/task-model.md §6): one delete, to Trash, from every path;
// restore (= Undo) puts the task, its subtasks and its line back where they were; recurring history is kept.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import type { Task, TrashItem } from '../shared/types.ts';

let app: TestApp;
before(async () => {
  app = await startTestApp();
});
after(() => app.close());

const DAY = 86_400_000;

async function setup(name: string) {
  const u = await app.signUp(name);
  const nb = (await app.call('POST', `/workspaces/${u.wsId}/notebooks`, u.token, { name: 'NB' })).data as { id: string; sectionId: string };
  const page = (await app.call('POST', `/sections/${nb.sectionId}/pages`, u.token, { title: 'Plan' })).data.id as string;
  return { u, ws: u.wsId, page };
}
const newTask = async (u: TestUser, ws: string, body: Record<string, unknown>) => (await app.call('POST', `/workspaces/${ws}/tasks`, u.token, body)).data as Task;
const tasks = async (u: TestUser, ws: string) => (await app.call('GET', `/workspaces/${ws}/tasks`, u.token)).data as Task[];
const trash = async (u: TestUser, ws: string) => (await app.call('GET', `/workspaces/${ws}/trash`, u.token)).data as TrashItem[];

const para = (text: string) => {
  const p = new Y.XmlElement('paragraph');
  p.insert(0, [new Y.XmlText(text)]);
  return p;
};
const taskLine = (id: string, notes: Y.XmlElement[] = []) => {
  const el = new Y.XmlElement('taskRef');
  el.setAttribute('taskId', id);
  if (notes.length) el.insert(0, notes);
  return el;
};

/** The page's top-level blocks as short strings: "p:text" or "task:<id>[children]". */
async function outline(pageId: string): Promise<string[]> {
  const { pageDocState } = await import('../server/collab.ts');
  const doc = new Y.Doc();
  Y.applyUpdate(doc, pageDocState(pageId)!);
  const show = (n: Y.XmlElement | Y.XmlText): string =>
    n instanceof Y.XmlText ? n.toString() : n.nodeName === 'taskRef' ? `task:${n.getAttribute('taskId')}[${n.toArray().map((c) => show(c as Y.XmlElement)).join(',')}]` : `p:${n.toArray().map((c) => (c instanceof Y.XmlText ? (c.toDelta() as { insert: string }[]).map((d) => d.insert).join('') : '')).join('')}`;
  const out = doc.getXmlFragment('default').toArray().map((n) => show(n as Y.XmlElement));
  doc.destroy();
  return out;
}

async function writePage(pageId: string, build: (frag: Y.XmlFragment) => void) {
  const { editPageDoc } = await import('../server/collab.ts');
  editPageDoc(pageId, (doc) => build(doc.getXmlFragment('default')));
}

test('delete from a task list: the task, its subtask and its line (with notes) go to Trash; restore puts them all back in place', async () => {
  const { u, ws, page } = await setup('Trash List User');
  const t = await newTask(u, ws, { title: 'Write report', pageId: page });
  const sub = await newTask(u, ws, { title: 'Outline', parentId: t.id });
  await writePage(page, (f) => f.push([para('Before'), taskLine(t.id, [para('my notes'), taskLine(sub.id)]), para('After')]));
  assert.deepEqual(await outline(page), ['p:Before', `task:${t.id}[p:my notes,task:${sub.id}[]]`, 'p:After']);

  const del = await app.call('DELETE', `/tasks/${t.id}`, u.token);
  assert.equal(del.status, 200);
  assert.equal(del.data.removedFromPage, true);
  assert.deepEqual(await outline(page), ['p:Before', 'p:After'], 'no dead line left on the page');
  const live = await tasks(u, ws);
  assert.ok(!live.some((x) => x.id === t.id || x.id === sub.id), 'hidden from the task list, subtask too');
  const items = await trash(u, ws);
  const item = items.find((i) => i.id === t.id)!;
  assert.equal(item.kind, 'task');
  assert.equal(item.name, 'Write report');
  assert.equal(item.tasks, 1, 'one subtask in it');
  assert.match(item.path, /Plan$/, 'where it was');

  const back = await app.call('POST', `/trash/task/${t.id}/restore`, u.token);
  assert.equal(back.status, 200);
  assert.equal(back.data.movedTo, '');
  assert.deepEqual(await outline(page), ['p:Before', `task:${t.id}[p:my notes,task:${sub.id}[]]`, 'p:After'], 'the line is back where it was, notes and subtask line too');
  const again = await tasks(u, ws);
  assert.equal(again.find((x) => x.id === t.id)?.createdBy, u.user.id, 'same id, same creator');
  assert.equal(again.find((x) => x.id === sub.id)?.parentId, t.id, 'the subtask is back under it');
  assert.ok(!(await trash(u, ws)).some((i) => i.id === t.id));
  // A second restore is refused: it's not in the Trash any more.
  assert.equal((await app.call('POST', `/trash/task/${t.id}/restore`, u.token)).status, 404);
});

test('delete from the editor: the line is already gone, the anchor comes with the delete, and restore puts the line back', async () => {
  const { u, ws, page } = await setup('Trash Editor User');
  const t = await newTask(u, ws, { title: 'Call Bob', pageId: page });
  await writePage(page, (f) => f.push([para('One'), para('Two')]));
  // The editor removed the line (Backspace) before its DELETE reached the server; it sends where the line was.
  const anchor = {
    box: 'default',
    path: [1],
    parentTaskId: null,
    node: { type: 'taskRef', attrs: { taskId: t.id }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'call notes', marks: [{ type: 'bold' }] }] }] },
  };
  const del = await app.call('DELETE', `/tasks/${t.id}`, u.token, { anchor });
  assert.equal(del.status, 200);
  assert.ok(!(await tasks(u, ws)).some((x) => x.id === t.id));
  // The editor's own Ctrl+Z puts the line back itself: placeLine false leaves the page alone.
  // Here the toast's Undo (placeLine default): the server puts it back from the anchor.
  await app.call('POST', `/trash/task/${t.id}/restore`, u.token);
  assert.deepEqual(await outline(page), ['p:One', `task:${t.id}[p:call notes]`, 'p:Two']);
  const { pageDocState } = await import('../server/collab.ts');
  const doc = new Y.Doc();
  Y.applyUpdate(doc, pageDocState(page)!);
  const text = ((doc.getXmlFragment('default').get(1) as Y.XmlElement).get(0) as Y.XmlElement).get(0) as Y.XmlText;
  assert.deepEqual(text.toDelta(), [{ insert: 'call notes', attributes: { bold: {} } }], 'marks survive the round trip');
  doc.destroy();

  // Undo by the editor's own Ctrl+Z: the line comes back with the undo, the restore must not add a second one.
  await app.call('DELETE', `/tasks/${t.id}`, u.token);
  assert.deepEqual(await outline(page), ['p:One', 'p:Two']);
  await writePage(page, (f) => f.insert(1, [taskLine(t.id, [para('call notes')])]));
  await app.call('POST', `/trash/task/${t.id}/restore`, u.token, { placeLine: false });
  assert.deepEqual(await outline(page), ['p:One', `task:${t.id}[p:call notes]`, 'p:Two']);
  assert.ok((await tasks(u, ws)).some((x) => x.id === t.id && x.pageId === page));
});

test('old clients: their delete trashes (never deletes for good), and their Undo (re-creating the same id) restores', async () => {
  const { u, ws, page } = await setup('Trash Old Client');
  const t = await newTask(u, ws, { title: 'Legacy', pageId: page, dueDate: '2026-12-24' });
  await writePage(page, (f) => f.push([taskLine(t.id)]));
  await app.call('DELETE', `/tasks/${t.id}`, u.token);
  const { db } = await import('../server/db.ts');
  assert.ok(db.prepare('SELECT 1 FROM tasks WHERE id = ?').get(t.id), 'the row is kept');
  // Deleting again (a retry) is fine.
  assert.equal((await app.call('DELETE', `/tasks/${t.id}`, u.token)).status, 200);
  const re = await app.call('POST', `/workspaces/${ws}/tasks`, u.token, { id: t.id, title: 'Legacy', pageId: page });
  assert.equal(re.status, 200);
  assert.equal(re.data.dueDate, '2026-12-24', 'restored with its fields, not created afresh');
  assert.deepEqual(await outline(page), [`task:${t.id}[]`], 'and its line');
});

test('recurring: deleting keeps the history rows linked (occurrence_of), restore brings them back, delete forever removes them', async () => {
  const { u, ws } = await setup('Trash Recurring');
  const t = await newTask(u, ws, { title: 'Water plants', dueDate: '2026-12-01', recurrence: { freq: 'day', interval: 1 } });
  await app.call('PATCH', `/tasks/${t.id}`, u.token, { status: 'done' });
  await app.call('PATCH', `/tasks/${t.id}`, u.token, { status: 'done' });
  const { db } = await import('../server/db.ts');
  const history = () => db.prepare('SELECT id, occurrence_of AS of, deleted_at AS d FROM tasks WHERE occurrence_of = ?').all(t.id) as { id: string; of: string; d: string | null }[];
  assert.equal(history().length, 2);
  await app.call('DELETE', `/tasks/${t.id}`, u.token);
  assert.equal(history().length, 2, 'history rows keep occurrence_of');
  assert.ok(history().every((h) => h.d), 'and are in Trash with it');
  const done = (await app.call('GET', `/workspaces/${ws}/tasks/completed`, u.token)).data as Task[];
  assert.ok(!done.some((x) => history().some((h) => h.id === x.id)), 'hidden from Completed meanwhile');
  await app.call('POST', `/trash/task/${t.id}/restore`, u.token);
  const done2 = (await app.call('GET', `/workspaces/${ws}/tasks/completed`, u.token)).data as Task[];
  assert.equal(done2.filter((x) => history().some((h) => h.id === x.id)).length, 2, 'history back');
  // Delete forever by hand, and the daily job for the rest.
  await app.call('DELETE', `/tasks/${t.id}`, u.token);
  assert.equal((await app.call('DELETE', `/trash/task/${t.id}`, u.token)).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) FROM tasks WHERE id = ? OR occurrence_of = ?').pluck().get(t.id, t.id), 0);
  const old = await newTask(u, ws, { title: 'Expires' });
  await app.call('DELETE', `/tasks/${old.id}`, u.token);
  const { purgeExpired } = await import('../server/trash.ts');
  purgeExpired(new Date(Date.now() + 59 * DAY));
  assert.ok(db.prepare('SELECT 1 FROM tasks WHERE id = ?').get(old.id), 'kept for 60 days');
  purgeExpired(new Date(Date.now() + 61 * DAY));
  assert.equal(db.prepare('SELECT 1 FROM tasks WHERE id = ?').get(old.id), undefined, 'gone after');
});

test('restoring when the page is gone to Trash: the task comes back without a page', async () => {
  const { u, ws, page } = await setup('Trash Page Gone');
  const t = await newTask(u, ws, { title: 'Orphan', pageId: page });
  await app.call('DELETE', `/tasks/${t.id}`, u.token);
  await app.call('DELETE', `/pages/${page}`, u.token);
  const r = await app.call('POST', `/trash/task/${t.id}/restore`, u.token);
  assert.equal(r.status, 200);
  assert.equal(r.data.movedTo, 'Tasks');
  assert.equal((await tasks(u, ws)).find((x) => x.id === t.id)?.pageId, null);
});

test('unified workspaces: the Trash lists and restores only tasks the user could see (audience, notebook grants)', async () => {
  const alice = await app.signUp('Trash Grants Alice');
  const bob = await app.signUp('Trash Grants Bob');
  const work = (await app.call('POST', '/workspaces', alice.token, { name: 'Trash Work' })).data.id as string;
  await app.call('POST', `/workspaces/${work}/members`, alice.token, { email: bob.user.email, role: 'member' });
  const shared = (await app.call('POST', `/workspaces/${work}/notebooks`, alice.token, { name: 'Shared NB', visibility: 'private' })).data as { id: string; sectionId: string };
  await app.call('POST', `/notebooks/${shared.id}/grants`, alice.token, { principalKind: 'user', principalId: bob.user.id, role: 'edit' });
  const secret = (await app.call('POST', `/workspaces/${work}/notebooks`, alice.token, { name: 'Secret NB', visibility: 'private' })).data as { id: string; sectionId: string };
  const sharedPage = (await app.call('POST', `/sections/${shared.sectionId}/pages`, alice.token, { title: 'Shared page' })).data.id as string;
  const secretPage = (await app.call('POST', `/sections/${secret.sectionId}/pages`, alice.token, { title: 'Secret page' })).data.id as string;

  const everyone = await newTask(alice, work, { title: 'TG everyone', audience: 'workspace' });
  const mine = await newTask(alice, work, { title: 'TG alice only', audience: 'private' });
  const onShared = await newTask(alice, work, { title: 'TG on shared page', pageId: sharedPage });
  const onSecret = await newTask(alice, work, { title: 'TG on secret page', pageId: secretPage });
  for (const t of [everyone, mine, onShared, onSecret]) assert.ok([200, 204].includes((await app.call('DELETE', `/tasks/${t.id}`, alice.token)).status));

  const aliceSees = (await trash(alice, work)).filter((i) => i.kind === 'task').map((i) => i.name);
  for (const n of ['TG everyone', 'TG alice only', 'TG on shared page', 'TG on secret page']) assert.ok(aliceSees.includes(n), `alice sees ${n}`);
  const bobSees = (await trash(bob, work)).filter((i) => i.kind === 'task').map((i) => i.name);
  assert.ok(bobSees.includes('TG everyone') && bobSees.includes('TG on shared page'), 'bob sees what he could see');
  for (const n of ['TG alice only', 'TG on secret page']) assert.ok(!bobSees.includes(n), `bob never sees ${n} in the Trash`);

  // Restoring (and deleting forever) what he couldn't see is a 404, and leaves it in the Trash.
  for (const t of [mine, onSecret]) {
    assert.equal((await app.call('POST', `/trash/task/${t.id}/restore`, bob.token)).status, 404);
    assert.equal((await app.call('DELETE', `/trash/task/${t.id}`, bob.token)).status, 404);
  }
  assert.equal((await trash(alice, work)).filter((i) => i.kind === 'task').length, 4);
  // What he could see, he can restore; it comes back for the same people.
  assert.equal((await app.call('POST', `/trash/task/${onShared.id}/restore`, bob.token)).status, 200);
  assert.ok((await tasks(bob, work)).some((t) => t.id === onShared.id));
  assert.equal((await app.call('POST', `/trash/task/${mine.id}/restore`, alice.token)).status, 200);
  const back = (await tasks(alice, work)).find((t) => t.id === mine.id);
  assert.equal(back?.audience, 'private');
  assert.ok(!(await tasks(bob, work)).some((t) => t.id === mine.id), 'a private task stays private after a restore');
});
