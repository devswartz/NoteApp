// Client-chosen ids for new notebooks, sections and pages (server/data/tree/clientIds.ts, feature "clientIds"): an app
// whose create was made but whose answer was lost asks again with the same id and must get that node, not a second one.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import type { UnifiedTree } from '../shared/types.ts';

let app: TestApp;
let alice: TestUser, bob: TestUser;
before(async () => {
  app = await startTestApp();
  [alice, bob] = await Promise.all(['CidAlice', 'CidBob'].map((n) => app.signUp(n)));
});
after(() => app.close());

type Made = { id: string; sectionId?: string; pendingTemplate?: { id: string; name: string } | null };
const post = (u: TestUser, url: string, body: unknown) => app.call<Made & { error?: string }>('POST', url, u.token, body);
async function make(u: TestUser, url: string, body: unknown): Promise<Made> {
  const r = await post(u, url, body);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
}
const tree = async (u: TestUser) => (await app.call<UnifiedTree>('GET', '/tree', u.token)).data;
async function counts(u: TestUser) {
  const t = await tree(u);
  return [t.workspaces.flatMap((w) => w.notebooks).length, t.sections.length, t.pages.length];
}
/** Alice's workspace with a notebook; the three create URLs in it. */
async function urls(u: TestUser) {
  const nb = await make(u, `/workspaces/${u.wsId}/notebooks`, { name: 'Base' });
  return [
    { url: `/workspaces/${u.wsId}/notebooks`, body: { name: 'N' }, path: 'notebooks' },
    { url: `/notebooks/${nb.id}/sections`, body: { name: 'S' }, path: 'sections' },
    { url: `/sections/${nb.sectionId}/pages`, body: { title: 'P' }, path: 'pages' },
  ];
}

test('GET /api/health advertises clientIds', async () => {
  assert.ok(((await app.call('GET', '/health')).data.features as string[]).includes('clientIds'));
});

test('a create with an id makes the node under it, and a repeat answers the same node', async () => {
  for (const { url, body } of await urls(alice)) {
    const id = randomUUID();
    const first = await make(alice, url, { ...body, id });
    assert.equal(first.id, id, url);
    const made = await counts(alice);
    assert.deepEqual(await make(alice, url, { ...body, id }), first, url);
    assert.deepEqual(await counts(alice), made, `${url}: nothing more was made`);
  }
});

test('repeats sent at the same time make one node', async () => {
  for (const { url, body } of await urls(alice)) {
    const id = randomUUID();
    const before = await counts(alice);
    const all = await Promise.all([1, 2, 3, 4].map(() => make(alice, url, { ...body, id })));
    assert.deepEqual(all, all.map(() => all[0]), url);
    assert.equal(all[0].id, id);
    const now = await counts(alice);
    const grew = now.map((n, i) => n - before[i]);
    assert.deepEqual(grew, url.startsWith('/workspaces') ? [1, 1, 0] : url.startsWith('/notebooks') ? [0, 1, 0] : [0, 0, 1], url);
  }
});

test('a repeat neither undoes a later rename nor brings back what went to the Trash', async () => {
  for (const { url, body, path } of await urls(alice)) {
    const id = randomUUID();
    await make(alice, url, { ...body, id });
    const label = path === 'pages' ? { title: 'Renamed' } : { name: 'Renamed' };
    assert.equal((await app.call('PATCH', `/${path}/${id}`, alice.token, label)).status, 200);
    await make(alice, url, { ...body, id });
    const t = await tree(alice);
    const names = [...t.workspaces.flatMap((w) => w.notebooks), ...t.sections, ...t.pages].filter((n) => n.id === id).map((n) => ('title' in n ? n.title : n.name));
    assert.deepEqual(names, ['Renamed'], url);
    assert.equal((await app.call('DELETE', `/${path}/${id}`, alice.token)).status, 200);
    const trashed = await counts(alice);
    assert.equal((await make(alice, url, { ...body, id })).id, id, url);
    assert.deepEqual(await counts(alice), trashed, `${url}: still in the Trash`);
  }
});

test('a repeat for a page whose section went to the Trash meanwhile still answers the page', async () => {
  const [, sections] = await urls(alice);
  const section = await make(alice, sections.url, { name: 'Goes' });
  const id = randomUUID();
  await make(alice, `/sections/${section.id}/pages`, { title: 'P', id });
  await app.call('DELETE', `/sections/${section.id}`, alice.token);
  assert.equal((await make(alice, `/sections/${section.id}/pages`, { title: 'P', id })).id, id);
});

test('an id that is not a UUID is refused, and without an id the server picks one', async () => {
  for (const { url, body } of await urls(alice)) {
    const before = await counts(alice);
    for (const id of ['', 'x', 7, {}, `${randomUUID()}0`]) assert.equal((await post(alice, url, { ...body, id })).status, 400, `${url} ${JSON.stringify(id)}`);
    assert.deepEqual(await counts(alice), before);
    const a = await make(alice, url, body);
    const b = await make(alice, url, body);
    assert.notEqual(a.id, b.id, url);
  }
});

test("someone else's id is refused without telling anything, and their node stays as it is", async () => {
  const mine = await urls(alice);
  const theirs = await urls(bob);
  for (const [i, { url, body }] of mine.entries()) {
    const id = randomUUID();
    await make(alice, url, { ...body, id });
    const [a, b] = [await counts(alice), await counts(bob)];
    const r = await post(bob, theirs[i].url, { ...body, id });
    assert.equal(r.status, 409, url);
    assert.deepEqual(Object.keys(r.data), ['error'], url);
    assert.deepEqual([await counts(alice), await counts(bob)], [a, b], url);
  }
});

test('an id does not open a parent the caller may not write in', async () => {
  for (const { url, body } of await urls(alice)) {
    const r = await post(bob, url, { ...body, id: randomUUID() });
    assert.ok(r.status === 403 || r.status === 404, `${url}: ${r.status}`);
  }
});
