// Catch up (docs/design/catch-up-api.md): the list and count, seen on open and on edit, mark read, follow levels,
// the off switch, and access (grants, Trash, single-page shares, muted notebooks, the bell staying separate).
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import * as Y from 'yjs';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { collabClient } from './helpers/collab.ts';

let app: TestApp;
const cleanup: (() => void)[] = [];
before(async () => {
  process.env.RATE_LIMIT = 'off';
  app = await startTestApp();
});
after(async () => {
  for (const c of cleanup) c();
  await app.close();
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function team() {
  const [ann, bob] = await Promise.all(['Ann', 'Bob'].map((n) => app.signUp(n)));
  await app.call('POST', `/workspaces/${ann.wsId}/members`, ann.token, { email: bob.user.email, role: 'member' });
  const nb = (await app.call('POST', `/workspaces/${ann.wsId}/notebooks`, ann.token, { name: 'Projects' })).data.id as string;
  const sec = (await app.call('POST', `/notebooks/${nb}/sections`, ann.token, { name: 'S' })).data.id as string;
  const page = (await app.call('POST', `/sections/${sec}/pages`, ann.token, { title: 'Roadmap' })).data.id as string;
  await sleep(5);
  return { ann, bob, nb, sec, page };
}

interface ListPage {
  id: string;
  title: string;
  actors: { id: string; name: string }[];
  counts: Record<string, number>;
  snippet: string | null;
  locked: boolean;
}
interface List {
  enabled: boolean;
  generated_at: string;
  items: { notebook: { id: string; name: string } | null; pages: ListPage[] }[];
  total_pages: number;
  next_cursor: string | null;
}
const list = async (u: TestUser, q = '') => (await app.call('GET', `/catchup${q}`, u.token)).data as List;
const pagesOf = (l: List) => l.items.flatMap((g) => g.pages);
const comment = (u: TestUser, page: string, body: string) => app.call('POST', `/pages/${page}/comments`, u.token, { threadId: crypto.randomUUID(), quote: 'q', body });

async function edit(u: TestUser, page: string, text: string) {
  const c = collabClient(app, page, u.token);
  cleanup.push(c.destroy);
  while (!c.provider.synced) await sleep(20);
  const p = new Y.XmlElement('paragraph');
  p.insert(0, [new Y.XmlText(text)]);
  c.doc.getXmlFragment('default').push([p]);
  await sleep(1400); // the room saves about a second after the last change
  c.destroy();
}

test('others’ comments and tasks show in Catch up, grouped by notebook; your own do not; the bell is separate', async () => {
  const { ann, bob, nb, page } = await team();
  assert.equal(pagesOf(await list(bob)).length, 0, 'nothing before anyone acts');
  await comment(ann, page, 'Budget moved to Q2, see the table below for the new numbers please');
  const task = (await app.call('POST', `/workspaces/${ann.wsId}/tasks`, ann.token, { title: 'Ship it' })).data.id;
  assert.equal((await app.call('POST', '/tasks/move', ann.token, { ids: [task], to: { pageId: page } })).status, 200);
  const l = await list(bob);
  assert.equal(l.enabled, true);
  assert.equal(l.items.length, 1);
  assert.deepEqual(l.items[0].notebook && [l.items[0].notebook.id, l.items[0].notebook.name], [nb, 'Projects']);
  const p = l.items[0].pages[0];
  assert.equal(p.id, page);
  assert.equal(p.title, 'Roadmap');
  assert.deepEqual(p.actors, [{ id: ann.user.id, name: 'Ann' }]);
  assert.equal(p.counts.comments, 1);
  assert.equal(p.counts.tasks_added, 1);
  assert.equal(p.snippet, 'Ship it');
  // Bob comments (which also marks the page seen for him): Ann sees Bob's comment, never her own.
  await comment(bob, page, 'my own');
  await sleep(50);
  assert.deepEqual(pagesOf(await list(ann)).map((x) => x.counts), [{ comments: 1, replies: 0, resolved: 0, edits: 0, renames: 0, tasks_added: 0, tasks_done: 0 }]);
  assert.equal(pagesOf(await list(bob)).length, 0);

  const c = (await app.call('GET', '/catchup/count', ann.token)).data;
  assert.deepEqual([c.enabled, c.toast, c.pages, c.changes, c.notebooks], [true, true, 1, 1, 1]);
  // Catch up never feeds the bell: Bob has no notification for any of this.
  assert.equal((await app.call('GET', '/notifications', bob.token)).data.unread, 0);
});

test('opening a page (seen) clears it until something new arrives; mark read moves the cursor', async () => {
  const { ann, bob, nb, page } = await team();
  await comment(ann, page, 'one');
  const l = await list(bob);
  assert.equal(pagesOf(l).length, 1);
  const seen = await app.call('POST', '/catchup/seen', bob.token, { items: [{ pageId: page, seenAt: new Date().toISOString(), marker: Buffer.from('m').toString('base64') }] });
  assert.equal(seen.status, 200);
  assert.equal(pagesOf(await list(bob)).length, 0);
  const s = (await app.call('GET', `/pages/${page}/seen`, bob.token)).data;
  assert.equal(s.marker, Buffer.from('m').toString('base64'));
  assert.deepEqual(s.own_clients, []);

  await sleep(5);
  await comment(ann, page, 'two');
  const again = pagesOf(await list(bob));
  assert.equal(again.length, 1);
  assert.equal(again[0].counts.comments, 1, 'only what came after the visit');
  // An older seen time (an offline replay) can't move it back.
  await app.call('POST', '/catchup/seen', bob.token, { items: [{ pageId: page, seenAt: '2020-01-01T00:00:00.000Z' }] });
  assert.equal(pagesOf(await list(bob)).length, 1);

  // Mark the notebook read up to generated_at: what arrives after stays.
  const upTo = (await list(bob)).generated_at;
  await sleep(5);
  await comment(ann, page, 'three');
  assert.equal((await app.call('POST', '/catchup/read', bob.token, { scope: nb, upTo })).status, 200);
  const left = pagesOf(await list(bob));
  assert.equal(left.length, 1);
  assert.equal(left[0].counts.comments, 1);
  assert.equal((await app.call('POST', '/catchup/read', bob.token, { scope: 'all', upTo: new Date().toISOString() })).status, 200);
  assert.equal(pagesOf(await list(bob)).length, 0);
  assert.equal((await app.call('POST', '/catchup/read', bob.token, { scope: 'all', upTo: 'yesterday' })).status, 400);
});

test('editing a page marks it seen for the editor (others’ edits and comments up to then)', async () => {
  const { ann, bob, page } = await team();
  await edit(ann, page, 'Ann wrote this');
  await comment(ann, page, 'look');
  const p = pagesOf(await list(bob))[0];
  assert.equal(p?.counts.edits, 1);
  assert.equal(p?.counts.comments, 1);
  const edits = (await app.call('GET', `/catchup/pages/${page}/edits`, bob.token)).data;
  assert.equal(edits.page_id, page);

  await edit(bob, page, 'Bob replied in the text');
  await sleep(100);
  assert.equal(pagesOf(await list(bob)).length, 0, 'Bob edited: caught up on the page');
  assert.ok((await app.call('GET', `/pages/${page}/seen`, bob.token)).data.own_clients.length >= 1, 'Bob’s Yjs client is recorded as his');
  assert.equal(pagesOf(await list(ann)).length, 1, 'Ann sees Bob’s edit');
  // Commenting marks it seen too.
  await comment(bob, page, 'done');
  await sleep(50);
  assert.equal(pagesOf(await list(ann)).length, 1, 'Bob’s comment is news for Ann');
  await comment(ann, page, 'thanks');
  await sleep(50);
  assert.equal(pagesOf(await list(ann)).length, 0, 'Ann commented: caught up');
});

test('two people editing at once: one entry per person and page, the feed stays in time order', async () => {
  const { ann, bob, page } = await team();
  await edit(ann, page, 'a1');
  await edit(bob, page, 'b1');
  await edit(ann, page, 'a2');
  const feed = (await app.call('GET', `/workspaces/${ann.wsId}/activity`, ann.token)).data as { verb: string; actorId: string; createdAt: string }[];
  const edits = feed.filter((i) => i.verb === 'edited');
  assert.equal(edits.filter((e) => e.actorId === ann.user.id).length, 1);
  assert.equal(edits.filter((e) => e.actorId === bob.user.id).length, 1);
  const times = feed.map((i) => i.createdAt);
  assert.deepEqual(times, [...times].sort().reverse(), 'newest first');
});

test('follow levels: muted hides a notebook (mentions still reach For you); levels are listed and validated', async () => {
  const { ann, bob, nb, page } = await team();
  const f = (await app.call('GET', '/follow', bob.token)).data as { items: { id: string; scope: string; level: string }[] };
  assert.deepEqual(f.items.find((i) => i.id === nb), { scope: 'notebook', id: nb, name: 'Projects', workspace_id: ann.wsId, level: 'catchup' });
  assert.equal((await app.call('PUT', `/follow/${nb}`, bob.token, { level: 'loud' })).status, 400);
  assert.equal((await app.call('PUT', `/follow/${crypto.randomUUID()}`, bob.token, { level: 'muted' })).status, 404);
  assert.equal((await app.call('PUT', `/follow/${nb}`, bob.token, { level: 'muted' })).data.level, 'muted');
  await comment(ann, page, `hey @[Bob](${bob.user.id})`);
  assert.equal(pagesOf(await list(bob)).length, 0);
  assert.equal((await app.call('GET', '/catchup/count', bob.token)).data.pages, 0);
  assert.equal((await app.call('GET', '/notifications', bob.token)).data.unread, 1, 'the mention still arrives');
  await app.call('PUT', `/follow/${nb}`, bob.token, { level: 'all' });
  assert.equal(pagesOf(await list(bob)).length, 1);
  await app.call('PUT', `/follow/${nb}`, bob.token, { level: 'catchup' });
  assert.equal((await app.call('GET', '/follow', bob.token)).data.items.find((i: { id: string }) => i.id === nb).level, 'catchup');
});

test('Catch up off: nothing listed or counted, nothing stored; the toast switch is separate', async () => {
  const { ann, bob, page } = await team();
  await comment(ann, page, 'x');
  assert.equal((await app.call('PATCH', '/notifications/settings', bob.token, { catchUpToast: false })).data.catchUpToast, false);
  assert.deepEqual([(await app.call('GET', '/catchup/count', bob.token)).data.toast, pagesOf(await list(bob)).length], [false, 1]);
  const s = (await app.call('PATCH', '/notifications/settings', bob.token, { catchUp: false })).data;
  assert.equal(s.catchUp, false);
  const l = await list(bob);
  assert.deepEqual([l.enabled, l.items.length, l.total_pages], [false, 0, 0]);
  const c = (await app.call('GET', '/catchup/count', bob.token)).data;
  assert.deepEqual([c.enabled, c.pages, c.changes], [false, 0, 0]);
  const seen = (await app.call('POST', '/catchup/seen', bob.token, { items: [{ pageId: page, seenAt: new Date().toISOString() }] })).data;
  assert.equal(seen.stored, 0);
  assert.equal((await app.call('GET', `/pages/${page}/seen`, bob.token)).data.seen_at, null);
  assert.equal((await app.call('PATCH', '/notifications/settings', bob.token, { catchUp: 'no' })).status, 400);
  await app.call('PATCH', '/notifications/settings', bob.token, { catchUp: true });
  assert.equal(pagesOf(await list(bob)).length, 1);
});

test('access: a revoked grant or Trash removes items; a single-page share shows the title only', async () => {
  const { ann, bob, nb, sec, page } = await team();
  await comment(ann, page, 'secret');
  assert.equal(pagesOf(await list(bob)).length, 1);
  await app.call('PATCH', `/notebooks/${nb}`, ann.token, { visibility: 'private' });
  assert.equal(pagesOf(await list(bob)).length, 0);
  assert.ok(!(await app.call('GET', '/follow', bob.token)).data.items.some((i: { id: string }) => i.id === nb));
  await app.call('PATCH', `/notebooks/${nb}`, ann.token, { visibility: 'shared' });
  assert.equal(pagesOf(await list(bob)).length, 0, 'a new grant starts clean');
  await sleep(5);
  await comment(ann, page, 'after the grant');
  assert.equal(pagesOf(await list(bob)).length, 1);
  await app.call('DELETE', `/pages/${page}`, ann.token);
  assert.equal(pagesOf(await list(bob)).length, 0);

  // Cy, outside the workspace, gets one page shared.
  const cy = await app.signUp('Cy');
  const solo = (await app.call('POST', `/sections/${sec}/pages`, ann.token, { title: 'Solo' })).data.id as string;
  assert.equal((await app.call('POST', `/pages/${solo}/shares`, ann.token, { email: cy.user.email, canEdit: true })).status, 200);
  await sleep(5);
  await comment(ann, solo, 'for Cy');
  const l = await list(cy);
  assert.equal(l.items.length, 1);
  assert.equal(l.items[0].notebook, null, 'no notebook name');
  assert.deepEqual(l.items[0].pages.map((p) => p.title), ['Solo']);
  const f = (await app.call('GET', '/follow', cy.token)).data.items;
  assert.deepEqual(f.map((i: { scope: string; id: string }) => [i.scope, i.id]), [['page', solo]]);
  await app.call('DELETE', `/pages/${solo}/shares/${cy.user.id}`, ann.token);
  assert.equal(pagesOf(await list(cy)).length, 0);
});
