// Independent review of #675 ("decide again", migration 050). Generated example data only.
//  1. A flow history entry that can't be unpacked must not stop a workspace deletion (namedByWorkspaces unpacks every
//     history entry of the workspace, outside any try, as soon as one kept file exists anywhere).
//  2. Files a workspace deletion kept after a failed search, named only by things that are easy to miss (a page in the
//     Trash of another workspace, a task without a page elsewhere), stay when the job decides them.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import * as Y from 'yjs';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';

const PW_SETTINGS = ['PURGE_DELETES_FILES', 'TRASH_EXPIRY_DELETES_FILES', 'PURGE_FILES_SEARCH_MS'];
const HOUR = 3600_000;

let app: TestApp;
let db: typeof import('../server/db.ts').db;
let purge: typeof import('../server/data/files/purge.ts');
let collab: typeof import('../server/collab.ts');

before(async () => {
  for (const k of PW_SETTINGS) delete process.env[k];
  app = await startTestApp();
  ({ db } = await import('../server/db.ts'));
  purge = await import('../server/data/files/purge.ts');
  collab = await import('../server/collab.ts');
});
after(() => app.close());
beforeEach(() => {
  purge.searchHooks.afterRooms = null;
  purge.searchHooks.beforeTable = null;
});

interface Place {
  ws: string;
  section: string;
  page: string;
}
async function place(u: TestUser, ws: string): Promise<Place> {
  const nb = (await app.call('POST', `/workspaces/${ws}/notebooks`, u.token, { name: 'Notes', visibility: 'shared' })).data.id as string;
  const section = (await app.call('POST', `/notebooks/${nb}/sections`, u.token, { name: 'Section' })).data.id as string;
  return { ws, section, page: await pageIn(u, section) };
}
const pageIn = async (u: TestUser, section: string) => (await app.call('POST', `/sections/${section}/pages`, u.token, { title: 'Page' })).data.id as string;
const workspace = async (u: TestUser) => place(u, (await app.call('POST', '/workspaces', u.token, { name: 'Another' })).data.id as string);
function write(pageId: string, text: string) {
  collab.editPageDoc(pageId, (doc) => {
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText(text)]);
    doc.getXmlFragment('default').push([p]);
  });
}
async function upload(u: TestUser, ws: string, pageId: string): Promise<{ id: string; url: string }> {
  const r = await fetch(`${app.origin}/api/workspaces/${ws}/files?pageId=${pageId}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${u.token}`, 'content-type': 'application/octet-stream', 'x-filename': 'note.txt' },
    body: new Uint8Array(Buffer.from(`file ${crypto.randomUUID()}`)),
  });
  assert.equal(r.status, 200, 'upload');
  const data = (await r.json()) as { id: string; url: string };
  write(pageId, data.url);
  return data;
}
const toTrash = async (u: TestUser, pageId: string) => assert.equal((await app.call('DELETE', `/pages/${pageId}`, u.token)).status, 200, 'to the Trash');
async function deleteForever(u: TestUser, pageId: string) {
  await toTrash(u, pageId);
  assert.equal((await app.call('DELETE', `/trash/page/${pageId}`, u.token)).status, 200, 'Delete forever');
}
const fileRow = (id: string) => db.prepare('SELECT * FROM files WHERE id = ?').get(id) as Record<string, unknown> | undefined;

test('REVIEW 675-1 a flow history entry that cannot be unpacked does not stop the deletion of its workspace', async () => {
  const alice = await app.signUp('Alice');
  const home = await place(alice, alice.wsId);
  // One kept file anywhere in the database is enough to switch the collection on: here a file two pages showed,
  // kept when the first of them was deleted forever.
  const other = await pageIn(alice, home.section);
  const f = await upload(alice, home.ws, home.page);
  write(other, f.url);
  await deleteForever(alice, home.page);
  assert.ok(fileRow(f.id)?.detached_at, 'a kept file exists');

  // A workspace with a flow graph whose history has one entry that is not gzip.
  const w = await workspace(alice);
  const g = await app.call('POST', `/workspaces/${w.ws}/flow/graphs`, alice.token, { name: 'Graph', description: '' });
  assert.equal(g.status, 200, JSON.stringify(g.data));
  const b = await app.call('POST', `/flow/graphs/${g.data.id}/batch`, alice.token, { ops: [{ op: 'create_node', ref: '$n', node: { name: 'Service', type: 'service', description: 'x' } }] });
  assert.equal(b.status, 200, JSON.stringify(b.data));
  const changed = db.prepare('UPDATE flow_revisions SET snapshot = ? WHERE graph_id = ?').run(Buffer.from('not gzip at all'), g.data.id);
  assert.ok(changed.changes > 0, 'the graph has a history entry with a snapshot');

  const r = await app.call('DELETE', `/workspaces/${w.ws}`, alice.token);
  // Not to disturb the next test: the entry goes whatever happened (while it is there, every file search fails).
  db.prepare('DELETE FROM flow_revisions WHERE graph_id = ?').run(g.data.id);
  assert.equal(r.status, 200, `the workspace is deleted (got ${r.status}: ${JSON.stringify(r.data)})`);
  assert.equal(db.prepare('SELECT 1 AS x FROM workspaces WHERE id = ?').get(w.ws), undefined, 'the workspace is gone');
});

test('REVIEW 675-2 files kept by a workspace deletion whose search failed stay when only a page in the Trash elsewhere, or a task without a page elsewhere, names them', async () => {
  const decide = await import('../server/data/files/decide.ts');
  const alice = await app.signUp('Alice');
  const home = await place(alice, alice.wsId);
  const w = await workspace(alice);
  const inTrash = await upload(alice, w.ws, w.page);
  const inTask = await upload(alice, w.ws, w.page);
  const unused = await upload(alice, w.ws, w.page);

  const trashed = await pageIn(alice, home.section);
  write(trashed, inTrash.url);
  await toTrash(alice, trashed);
  assert.ok([200, 201].includes((await app.call('POST', `/workspaces/${home.ws}/tasks`, alice.token, { title: `see ${inTask.url}` })).status));

  purge.searchHooks.beforeTable = () => {
    throw new Error('test: a table could not be read');
  };
  assert.equal((await app.call('DELETE', `/workspaces/${w.ws}`, alice.token)).status, 200, 'workspace deleted');
  purge.searchHooks.beforeTable = null;
  for (const f of [inTrash, inTask, unused]) assert.ok(fileRow(f.id)?.decide_after, 'kept and marked');

  const r = await decide.decideFilesAgain(new Date(Date.now() + HOUR));
  assert.equal(r.searchFailed, false, JSON.stringify(r));
  assert.ok(fileRow(inTrash.id), 'named by a page in the Trash: stays');
  assert.equal(fileRow(inTrash.id)?.decide_after, null);
  assert.ok(fileRow(inTask.id), 'named by a task without a page: stays');
  assert.equal(fileRow(unused.id), undefined, 'named by nothing: deleted');

  // The page comes back from the Trash and still shows its file.
  const back = await app.call('POST', `/trash/page/${trashed}/restore`, alice.token);
  assert.equal(back.status, 200, `restore: ${JSON.stringify(back.data)}`);
  assert.equal((await app.fetchFile(inTrash.url, alice)).status, 200, 'the restored page still shows the file');
});

test('REVIEW 675-3 a flow history entry that cannot be unpacked does not stop the deletion of an account', async () => {
  // Somebody else's kept file is enough to switch the collection on.
  const bob = await app.signUp('Bob');
  const b = await place(bob, bob.wsId);
  const other = await pageIn(bob, b.section);
  const f = await upload(bob, b.ws, b.page);
  write(other, f.url);
  await deleteForever(bob, b.page);
  assert.ok(fileRow(f.id)?.detached_at, 'a kept file exists');

  const carol = await app.signUp('Carol');
  const g = await app.call('POST', `/workspaces/${carol.wsId}/flow/graphs`, carol.token, { name: 'Graph', description: '' });
  assert.equal(g.status, 200, JSON.stringify(g.data));
  const n = await app.call('POST', `/flow/graphs/${g.data.id}/batch`, carol.token, { ops: [{ op: 'create_node', ref: '$n', node: { name: 'Service', type: 'service', description: 'x' } }] });
  assert.equal(n.status, 200, JSON.stringify(n.data));
  assert.ok(db.prepare('UPDATE flow_revisions SET snapshot = ? WHERE graph_id = ?').run(Buffer.from('not gzip at all'), g.data.id).changes > 0);

  const r = await app.call('DELETE', '/auth/account', carol.token, { password: 'password123' });
  db.prepare('DELETE FROM flow_revisions WHERE graph_id = ?').run(g.data.id);
  assert.equal(r.status, 200, `the account is deleted (got ${r.status}: ${JSON.stringify(r.data)})`);
});
