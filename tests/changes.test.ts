// The change feed (server/changes.ts, migration 025, docs/rewrite/status/notes/m7-server.md): GET
// /workspaces/:id/changes?since=<cursor>. Entries come from triggers, so every write path is covered; the answer is
// each record as GET /tree or GET /tasks shows it to the caller now.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import type { ChangeEntry, ChangesPage } from '../shared/types.ts';

let app: TestApp;
let owner: TestUser, member: TestUser, outsider: TestUser;
let ws: string;
let db: typeof import('../server/db.ts').db;

before(async () => {
  app = await startTestApp();
  db = (await import('../server/db.ts')).db;
  [owner, member, outsider] = await Promise.all(['FeedOwner', 'FeedMember', 'FeedOutsider'].map((n) => app.signUp(n)));
  ws = owner.wsId;
  await app.call('POST', `/workspaces/${ws}/members`, owner.token, { email: member.user.email, role: 'member' });
});
after(() => app.close());

const changes = (u: TestUser, since: string, limit?: number, workspace = ws) =>
  app.call<ChangesPage>('GET', `/workspaces/${workspace}/changes?since=${encodeURIComponent(since)}${limit ? `&limit=${limit}` : ''}`, u.token);

async function head(u: TestUser): Promise<string> {
  const r = await changes(u, 'head');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.changes, []);
  return r.data.cursor;
}

/** Pull everything after `since`, following hasMore. */
async function pull(u: TestUser, since: string, limit?: number): Promise<{ cursor: string; reconcile: boolean; changes: ChangeEntry[] }> {
  let cursor = since;
  let reconcile = false;
  const all: ChangeEntry[] = [];
  for (let i = 0; i < 1000; i++) {
    const r = await changes(u, cursor, limit);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    all.push(...r.data.changes);
    reconcile ||= r.data.reconcile;
    cursor = r.data.cursor;
    if (!r.data.hasMore) break;
  }
  return { cursor, reconcile, changes: all };
}

const find = (list: ChangeEntry[], kind: string, id: string) => list.filter((c) => c.kind === kind && c.id === id);
const one = (list: ChangeEntry[], kind: string, id: string) => {
  const f = find(list, kind, id);
  assert.equal(f.length, 1, `exactly one ${kind} entry for ${id}: ${JSON.stringify(list)}`);
  return f[0];
};

test('head gives a cursor and nothing else; new tree records come back as GET /tree shows them', async () => {
  const c0 = await head(owner);
  assert.match(c0, /^[0-9a-f]+\.\d+$/);
  const nb = (await app.call('POST', `/workspaces/${ws}/notebooks`, owner.token, { name: 'Feed NB' })).data;
  const page = (await app.call('POST', `/sections/${nb.sectionId}/pages`, owner.token, { title: 'Feed page' })).data;
  const { changes: got, cursor } = await pull(owner, c0);
  const tree = (await app.call('GET', `/workspaces/${ws}/tree`, owner.token)).data;
  assert.deepEqual((one(got, 'notebook', nb.id) as { data: unknown }).data, tree.notebooks.find((n: { id: string }) => n.id === nb.id));
  assert.deepEqual((one(got, 'section', nb.sectionId) as { data: unknown }).data, tree.sections.find((s: { id: string }) => s.id === nb.sectionId));
  assert.deepEqual((one(got, 'page', page.id) as { data: unknown }).data, tree.pages.find((p: { id: string }) => p.id === page.id));
  // Ascending, and the next pull from the returned cursor is empty.
  assert.deepEqual(got.map((c) => c.seq), [...got.map((c) => c.seq)].sort((a, b) => a - b));
  assert.deepEqual((await pull(owner, cursor)).changes, []);
});

test('a record changed many times is one entry; trash, restore and purge come through', async () => {
  const sec = (await app.call('POST', `/workspaces/${ws}/notebooks`, owner.token, { name: 'Life NB' })).data.sectionId;
  const c0 = await head(owner);
  const page = (await app.call('POST', `/sections/${sec}/pages`, owner.token, { title: 'v1' })).data.id;
  for (const t of ['v2', 'v3', 'v4']) assert.equal((await app.call('PATCH', `/pages/${page}`, owner.token, { title: t })).status, 200);
  let r = await pull(owner, c0);
  const e = one(r.changes, 'page', page);
  assert.equal(e.op, 'upsert');
  assert.equal((e as { data: { title: string } }).data.title, 'v4');

  assert.equal((await app.call('DELETE', `/pages/${page}`, owner.token)).status, 200);
  const afterTrash = await pull(owner, r.cursor);
  assert.deepEqual(one(afterTrash.changes, 'page', page), { seq: one(afterTrash.changes, 'page', page).seq, kind: 'page', id: page, op: 'remove' });
  // The other member saw the page too, so they hear it went.
  assert.equal(one((await pull(member, r.cursor)).changes, 'page', page).op, 'remove');

  assert.equal((await app.call('POST', `/trash/page/${page}/restore`, owner.token)).status, 200);
  r = await pull(owner, afterTrash.cursor);
  assert.equal(one(r.changes, 'page', page).op, 'upsert');

  assert.equal((await app.call('DELETE', `/pages/${page}`, owner.token)).status, 200);
  assert.equal((await app.call('DELETE', `/trash/page/${page}`, owner.token)).status, 200);
  const gone = await pull(owner, r.cursor);
  assert.equal(one(gone.changes, 'page', page).op, 'remove');
});

test('trashing a notebook removes it, its sections and its pages', async () => {
  const nb = (await app.call('POST', `/workspaces/${ws}/notebooks`, owner.token, { name: 'Doomed NB' })).data;
  const page = (await app.call('POST', `/sections/${nb.sectionId}/pages`, owner.token, { title: 'Doomed' })).data.id;
  const c0 = await head(member);
  assert.equal((await app.call('DELETE', `/notebooks/${nb.id}`, owner.token)).status, 200);
  const r = await pull(member, c0);
  for (const [kind, id] of [['notebook', nb.id], ['section', nb.sectionId], ['page', page]]) assert.equal(one(r.changes, kind, id).op, 'remove', kind);
});

test('tasks: create, edit, tag and delete, as GET /tasks shows them', async () => {
  const c0 = await head(member);
  const task = (await app.call('POST', `/workspaces/${ws}/tasks`, owner.token, { title: 'Feed task' })).data.id;
  await app.call('PATCH', `/tasks/${task}`, owner.token, { priority: 1, dueDate: '2031-02-03' });
  const tag = (await app.call('POST', `/workspaces/${ws}/tags`, owner.token, { name: 'feedtag' })).data;
  assert.ok(tag?.id, JSON.stringify(tag));
  assert.equal((await app.call('PATCH', `/tasks/${task}`, owner.token, { tagIds: [tag.id] })).status, 200);
  let r = await pull(member, c0);
  const listed = (await app.call('GET', `/workspaces/${ws}/tasks`, member.token)).data.find((t: { id: string }) => t.id === task);
  assert.deepEqual((one(r.changes, 'task', task) as { data: unknown }).data, listed);
  assert.deepEqual(listed.tagIds, [tag.id]);

  // Deleting the tag changes the task's tagIds: the task comes again.
  assert.equal((await app.call('DELETE', `/tags/${tag.id}`, owner.token)).status, 200);
  const r2 = await pull(member, r.cursor);
  assert.deepEqual((one(r2.changes, 'task', task) as { data: { tagIds: string[] } }).data.tagIds, []);

  assert.equal((await app.call('DELETE', `/tasks/${task}`, owner.token)).status, 200);
  r = await pull(member, r2.cursor);
  assert.equal(one(r.changes, 'task', task).op, 'remove');
});

test('writes that bypass the routes are caught too (triggers)', async () => {
  const task = (await app.call('POST', `/workspaces/${ws}/tasks`, owner.token, { title: 'Direct' })).data.id;
  const c0 = await head(owner);
  db.prepare('UPDATE tasks SET title = ? WHERE id = ?').run('Changed underneath', task);
  const r = await pull(owner, c0);
  assert.equal((one(r.changes, 'task', task) as { data: { title: string } }).data.title, 'Changed underneath');
});

test('paging: small limits return everything once, in order, with hasMore', async () => {
  const c0 = await head(owner);
  const ids: string[] = [];
  for (let i = 0; i < 7; i++) ids.push((await app.call('POST', `/workspaces/${ws}/tasks`, owner.token, { title: `Page ${i}` })).data.id);
  const first = await changes(owner, c0, 3);
  assert.equal(first.data.hasMore, true);
  assert.equal(first.data.changes.length, 3);
  const all = await pull(owner, c0, 3);
  assert.deepEqual(all.changes.map((c) => c.id), ids);
  assert.deepEqual(all.changes, (await pull(owner, c0, 1000)).changes);
});

test("someone else's private notebook stays out of the feed; its tasks go as removes; visibility changes ask for a refetch", async () => {
  const priv = (await app.call('POST', `/workspaces/${ws}/notebooks`, owner.token, { name: 'Secret NB zqfeed', visibility: 'private' })).data;
  const c0 = await head(member);
  const page = (await app.call('POST', `/sections/${priv.sectionId}/pages`, owner.token, { title: 'Secret page zqfeed' })).data.id;
  const task = (await app.call('POST', `/workspaces/${ws}/tasks`, owner.token, { title: 'Secret task zqfeed', pageId: page })).data.id;
  await app.call('PATCH', `/notebooks/${priv.id}`, owner.token, { name: 'Renamed secret zqfeed' });
  const res = await changes(member, c0);
  assert.ok(!JSON.stringify(res.data).includes('zqfeed'), 'no titles leak');
  const r = await pull(member, c0);
  assert.deepEqual(find(r.changes, 'notebook', priv.id), []);
  assert.deepEqual(find(r.changes, 'page', page), []);
  assert.equal(one(r.changes, 'task', task).op, 'remove'); // as the live events send task-deleted
  assert.equal(r.reconcile, false);
  // The owner sees all of it.
  const mine = await pull(owner, c0);
  assert.equal(one(mine.changes, 'page', page).op, 'upsert');
  assert.equal(one(mine.changes, 'task', task).op, 'upsert');

  assert.equal((await app.call('PATCH', `/notebooks/${priv.id}`, owner.token, { visibility: 'shared' })).status, 200);
  const after = await pull(member, r.cursor);
  assert.equal(after.reconcile, true);
  assert.equal(one(after.changes, 'notebook', priv.id).op, 'upsert');
  // The flag is about the range: the next pull is clean.
  assert.equal((await pull(member, after.cursor)).reconcile, false);
});

test('a locked page: its owner gets it marked locked and its tasks redacted', async () => {
  const sec = (await app.call('POST', `/workspaces/${ws}/notebooks`, owner.token, { name: 'Diary', visibility: 'private' })).data.sectionId;
  const page = (await app.call('POST', `/sections/${sec}/pages`, owner.token, { title: 'Diary page' })).data.id;
  const task = (await app.call('POST', `/workspaces/${ws}/tasks`, owner.token, { title: 'zqlockedtask', pageId: page })).data.id;
  assert.equal((await app.call('POST', '/locked-notes/password', owner.token, { password: 'feed-lock-pw' })).status, 200);
  const c0 = await head(owner);
  const m0 = await head(member);
  assert.equal((await app.call('POST', `/pages/${page}/lock`, owner.token)).status, 200);
  assert.equal((await app.call('POST', '/locked-notes/lock', owner.token)).status, 200); // setting the password unlocked this sign-in
  const r = await pull(owner, c0);
  assert.equal((one(r.changes, 'page', page) as { data: { locked?: boolean } }).data.locked, true);
  const t = one(r.changes, 'task', task) as { op: string; data: { title: string; locked?: boolean } };
  assert.equal(t.op, 'upsert');
  assert.equal(t.data.locked, true);
  assert.ok(!JSON.stringify(r).includes('zqlockedtask'));
  // Never anything about it for anyone else.
  const m = await changes(member, m0);
  assert.ok(!JSON.stringify(m.data).includes('zqlockedtask'));
  assert.deepEqual(find(m.data.changes, 'page', page), []);
});

test('outsiders get 404; a removed member gets 404 and the rest a refetch', async () => {
  assert.equal((await changes(outsider, 'head')).status, 404);
  const leaver = await app.signUp('FeedLeaver');
  await app.call('POST', `/workspaces/${ws}/members`, owner.token, { email: leaver.user.email, role: 'viewer' });
  const c = await head(leaver);
  const m0 = await head(member);
  assert.equal((await app.call('DELETE', `/workspaces/${ws}/members/${leaver.user.id}`, owner.token)).status, 200);
  assert.equal((await changes(leaver, c)).status, 404);
  assert.equal((await pull(member, m0)).reconcile, true);
});

test('bad, foreign, future and too-old cursors', async () => {
  assert.equal((await app.call('GET', `/workspaces/${ws}/changes`, owner.token)).status, 400);
  assert.equal((await changes(owner, 'nope')).status, 400);
  const c = await head(owner);
  const [epoch, seq] = c.split('.');
  const other = await changes(owner, `${epoch === 'abc' ? 'abd' : 'abc'}.${seq}`);
  assert.equal(other.status, 410);
  assert.equal((other.data as unknown as { code: string }).code, 'epoch_changed');
  const future = await changes(owner, `${epoch}.${Number(seq) + 1000}`);
  assert.equal(future.status, 410);

  // A deletion older than the tombstone window is forgotten, and cursors from before it can't be served.
  const task = (await app.call('POST', `/workspaces/${ws}/tasks`, owner.token, { title: 'Old' })).data.id;
  const before = await head(owner);
  await app.call('DELETE', `/tasks/${task}`, owner.token);
  const afterDelete = await head(owner);
  const { pruneChanges, TOMBSTONE_DAYS } = await import('../server/changes.ts');
  assert.equal(pruneChanges(new Date(Date.now() + (TOMBSTONE_DAYS + 1) * 86_400_000)) > 0, true);
  const old = await changes(owner, before);
  assert.equal(old.status, 410);
  assert.equal((old.data as unknown as { code: string }).code, 'cursor_too_old');
  assert.equal((await changes(owner, afterDelete)).status, 200);
});

test('deleting a workspace deletes its feed', async () => {
  const solo = await app.signUp('FeedSolo');
  const extra = (await app.call('POST', '/workspaces', solo.token, { name: 'Throwaway' })).data;
  assert.ok(extra?.id, JSON.stringify(extra));
  await app.call('POST', `/workspaces/${extra.id}/tasks`, solo.token, { title: 'x' });
  assert.ok((db.prepare('SELECT COUNT(*) FROM changes WHERE workspace_id = ?').pluck().get(extra.id) as number) > 0);
  assert.equal((await app.call('DELETE', `/workspaces/${extra.id}`, solo.token)).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) FROM changes WHERE workspace_id = ?').pluck().get(extra.id), 0);
});

test('CHANGE_FEED=0 turns the endpoint off and stops advertising it', async () => {
  process.env.CHANGE_FEED = '0';
  try {
    assert.equal((await changes(owner, 'head')).status, 404);
    assert.deepEqual((await app.call('GET', '/health')).data.features, []);
  } finally {
    delete process.env.CHANGE_FEED;
  }
  assert.deepEqual((await app.call('GET', '/health')).data.features, ['changes']);
});
