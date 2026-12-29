// Account deletion and files that something else still uses (server/accounts.ts, server/data/files/purge.ts).
// A file of the deleted person stays while a page that stays still names it; it then belongs to "Deleted user".
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import * as Y from 'yjs';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { settled, storedPath } from './helpers/storage.ts';

const PW = 'password123';

let app: TestApp;
let db: typeof import('../server/db.ts').db;
let DELETED_USER_ID: string;
let purge: typeof import('../server/data/files/purge.ts');
let collab: typeof import('../server/collab.ts');

before(async () => {
  app = await startTestApp();
  ({ db, DELETED_USER_ID } = await import('../server/db.ts'));
  purge = await import('../server/data/files/purge.ts');
  collab = await import('../server/collab.ts');
});
after(() => app.close());
beforeEach(() => {
  purge.searchHooks.afterRooms = null;
  purge.searchHooks.beforeTable = null;
});

interface Upload {
  id: string;
  url: string;
  path: string;
}
interface Scene {
  alice: TestUser;
  bob: TestUser;
  ws: string;
  /** A page in a shared notebook: it stays when Alice goes. */
  shared: string;
  sharedSection: string;
  /** A page in Alice's private notebook: it goes with her. */
  priv: string;
}

/** Alice owns a workspace, Bob is its admin (so it stays and Bob takes over). */
async function scene(): Promise<Scene> {
  const alice = await app.signUp('Alice');
  const bob = await app.signUp('Bob');
  const ws = alice.wsId;
  assert.equal((await app.call('POST', `/workspaces/${ws}/members`, alice.token, { email: bob.user.email, role: 'admin' })).status, 200);
  const nb = async (visibility: 'shared' | 'private') => {
    const id = (await app.call('POST', `/workspaces/${ws}/notebooks`, alice.token, { name: visibility, visibility })).data.id as string;
    const section = (await app.call('POST', `/notebooks/${id}/sections`, alice.token, { name: 'Section' })).data.id as string;
    const page = (await app.call('POST', `/sections/${section}/pages`, alice.token, { title: `Page in ${visibility}` })).data.id as string;
    return { section, page };
  };
  const s = await nb('shared');
  const p = await nb('private');
  return { alice, bob, ws, shared: s.page, sharedSection: s.section, priv: p.page };
}

async function sent(r: Response): Promise<Upload> {
  assert.equal(r.status, 200, 'upload');
  const data = (await r.json()) as { id: string; url: string };
  return { id: data.id, url: data.url, path: await storedPath(data.id) };
}
const bytes = () => new Uint8Array(Buffer.from(`file ${crypto.randomUUID()}`));
const headers = (u: TestUser) => ({ authorization: `Bearer ${u.token}`, 'content-type': 'application/octet-stream', 'x-filename': 'note.txt' });
/** A file uploaded into the workspace, attached to `pageId` when given. */
const upload = async (u: TestUser, ws: string, pageId: string | null) =>
  sent(await fetch(`${app.origin}/api/workspaces/${ws}/files${pageId ? `?pageId=${pageId}` : ''}`, { method: 'POST', headers: headers(u), body: bytes() }));
/** A file uploaded without a workspace or a page (POST /uploads): it belongs to the uploader alone. */
const uploadOwn = async (u: TestUser) => sent(await fetch(`${app.origin}/api/uploads`, { method: 'POST', headers: headers(u), body: bytes() }));

function write(pageId: string, text: string) {
  collab.editPageDoc(pageId, (doc) => {
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText(text)]);
    doc.getXmlFragment('default').push([p]);
  });
}

const row = (f: Upload) =>
  db.prepare('SELECT workspace_id, page_id, created_by, detached_at FROM files WHERE id = ?').get(f.id) as { workspace_id: string | null; page_id: string | null; created_by: string; detached_at: string | null } | undefined;

async function deleteAccount(u: TestUser) {
  const r = await app.call('DELETE', '/auth/account', u.token, { password: PW });
  assert.equal(r.status, 200, `account deletion: ${JSON.stringify(r.data)}`);
  assert.equal(db.prepare('SELECT 1 FROM users WHERE id = ?').get(u.user.id), undefined, 'the account is gone');
}

async function assertKept(f: Upload, reader: TestUser, why: string) {
  const r = row(f);
  assert.ok(r, `${why}: the database record stays`);
  assert.equal(r.created_by, DELETED_USER_ID, `${why}: it no longer belongs to the deleted person`);
  await settled();
  assert.equal(fs.existsSync(f.path), true, `${why}: the stored object stays`);
  assert.equal((await app.fetchFile(f.url, reader)).status, 200, `${why}: the other person can still open it`);
}
async function assertGone(f: Upload, why: string) {
  assert.equal(row(f), undefined, `${why}: the database record is gone`);
  await settled();
  assert.equal(fs.existsSync(f.path), false, `${why}: the stored object is gone`);
}

test("a file uploaded without a page stays when a page that stays still shows it; the person's unused ones go", async () => {
  const s = await scene();
  const used = await uploadOwn(s.alice);
  const unused = await uploadOwn(s.alice);
  write(s.shared, `picture ${used.url}`);
  assert.equal((await app.fetchFile(used.url, s.bob)).status, 200, 'before: Bob sees the file through the shared page');

  await deleteAccount(s.alice);

  await assertKept(used, s.bob, 'used on a shared page');
  await assertGone(unused, 'used nowhere');
});

test('a file on a page in their private notebook stays when a shared page also shows it', async () => {
  const s = await scene();
  const copied = await upload(s.alice, s.ws, s.priv);
  const own = await upload(s.alice, s.ws, s.priv);
  write(s.priv, `mine ${copied.url} ${own.url}`);
  write(s.shared, `copied here ${copied.url}`);

  await deleteAccount(s.alice);

  assert.equal(db.prepare('SELECT 1 FROM pages WHERE id = ?').get(s.priv), undefined, 'the private page is gone');
  await assertKept(copied, s.bob, 'copied to a shared page');
  assert.equal(row(copied)!.page_id, null);
  assert.ok(row(copied)!.detached_at, 'marked: it can go later, with the last page that uses it');
  await assertGone(own, 'only on the private page');
});

test('a file kept by "Delete forever" because another page uses it stays when its uploader deletes their account', async () => {
  const s = await scene();
  const page1 = (await app.call('POST', `/sections/${s.sharedSection}/pages`, s.alice.token, { title: 'Page 1' })).data.id as string;
  const file = await upload(s.alice, s.ws, page1);
  write(page1, `here ${file.url}`);
  write(s.shared, `and here ${file.url}`);
  assert.equal((await app.call('DELETE', `/pages/${page1}`, s.alice.token)).status, 200);
  assert.equal((await app.call('DELETE', `/trash/page/${page1}`, s.alice.token)).status, 200);
  assert.ok(row(file)?.detached_at, 'kept by Delete forever, with the mark');

  await deleteAccount(s.alice);

  await assertKept(file, s.bob, 'still on page 2');
});

test('when the search for other uses fails, the files are kept and the account is still deleted', async () => {
  const s = await scene();
  const own = await uploadOwn(s.alice);
  const onPrivate = await upload(s.alice, s.ws, s.priv);
  write(s.shared, `picture ${own.url}`);
  purge.searchHooks.beforeTable = () => {
    throw new Error('table cannot be read');
  };

  await deleteAccount(s.alice);
  purge.searchHooks.beforeTable = null;

  await assertKept(own, s.bob, 'search failed, used');
  assert.ok(row(onPrivate), 'search failed: an unused file is kept too (keeping too much is the safe side)');
  assert.equal(row(onPrivate)!.created_by, DELETED_USER_ID);
});

test('a kept file goes later, when the last page that uses it is deleted forever', async () => {
  const s = await scene();
  const file = await uploadOwn(s.alice);
  write(s.shared, `picture ${file.url}`);
  await deleteAccount(s.alice);
  await assertKept(file, s.bob, 'used on a shared page');

  assert.equal((await app.call('DELETE', `/pages/${s.shared}`, s.bob.token)).status, 200);
  assert.equal((await app.call('DELETE', `/trash/page/${s.shared}`, s.bob.token)).status, 200);

  await assertGone(file, 'its last page was deleted forever');
});

// ── A whole workspace goes (with the account, or deleted by its owner): its files that a page elsewhere shows stay ──

/** A second workspace only Alice is in, with a page; it is deleted together with her account. */
async function soloWorkspace(alice: TestUser) {
  const ws = (await app.call('POST', '/workspaces', alice.token, { name: 'Only Alice' })).data.id as string;
  const nb = (await app.call('POST', `/workspaces/${ws}/notebooks`, alice.token, { name: 'Notes', visibility: 'shared' })).data.id as string;
  const section = (await app.call('POST', `/notebooks/${nb}/sections`, alice.token, { name: 'Section' })).data.id as string;
  const page = (await app.call('POST', `/sections/${section}/pages`, alice.token, { title: 'Page in the workspace that goes' })).data.id as string;
  return { ws, page };
}
const exists = (table: string, id: string) => db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id) !== undefined;

test('a file in a workspace that goes with the account stays when a page in another workspace still shows it', async () => {
  const s = await scene();
  const solo = await soloWorkspace(s.alice);
  const copied = await upload(s.alice, solo.ws, solo.page);
  const loose = await upload(s.alice, solo.ws, null);
  const onlyThere = await upload(s.alice, solo.ws, solo.page);
  const unused = await upload(s.alice, solo.ws, null);
  write(solo.page, `mine ${copied.url} ${onlyThere.url}`);
  write(s.shared, `copied here ${copied.url} and ${loose.url}`);
  assert.equal((await app.fetchFile(copied.url, s.bob)).status, 200, 'before: Bob sees the file through the shared page');

  await deleteAccount(s.alice);

  assert.equal(exists('workspaces', solo.ws), false, 'the workspace only Alice was in is gone');
  assert.equal(exists('pages', solo.page), false, 'its page is gone');
  for (const f of [copied, loose]) {
    await assertKept(f, s.bob, 'shown on a page in another workspace');
    assert.equal(row(f)!.workspace_id, null, 'no workspace: its details are not listed to anyone');
    assert.equal(row(f)!.page_id, null);
    assert.ok(row(f)!.detached_at, 'marked: it can go later, with the last page that uses it');
  }
  await assertGone(onlyThere, 'only on the page that went');
  await assertGone(unused, 'used nowhere');

  // It goes with the last page that shows it.
  assert.equal((await app.call('DELETE', `/pages/${s.shared}`, s.bob.token)).status, 200);
  assert.equal((await app.call('DELETE', `/trash/page/${s.shared}`, s.bob.token)).status, 200);
  await assertGone(copied, 'its last page was deleted forever');
});

test('a workspace goes with the account and the search fails: its files are kept, the account and the workspace still go', async () => {
  const s = await scene();
  const solo = await soloWorkspace(s.alice);
  const copied = await upload(s.alice, solo.ws, solo.page);
  const unused = await upload(s.alice, solo.ws, solo.page);
  write(s.shared, `copied here ${copied.url}`);
  purge.searchHooks.beforeTable = () => {
    throw new Error('table cannot be read');
  };

  await deleteAccount(s.alice);
  purge.searchHooks.beforeTable = null;

  assert.equal(exists('workspaces', solo.ws), false);
  await assertKept(copied, s.bob, 'search failed, used');
  assert.ok(row(unused), 'search failed: an unused file is kept too (keeping too much is the safe side)');
  assert.equal(row(unused)!.workspace_id, null);
  assert.ok(row(unused)!.detached_at);
});

test('a workspace deleted by its owner: a file a page in another workspace still shows stays, the rest go', async () => {
  const s = await scene();
  const solo = await soloWorkspace(s.alice);
  const copied = await upload(s.alice, solo.ws, solo.page);
  const onlyThere = await upload(s.alice, solo.ws, solo.page);
  write(solo.page, `mine ${copied.url} ${onlyThere.url}`);
  write(s.shared, `copied here ${copied.url}`);

  assert.equal((await app.call('DELETE', `/workspaces/${solo.ws}`, s.alice.token)).status, 200);

  assert.equal(exists('workspaces', solo.ws), false);
  assert.ok(row(copied), 'the file shown elsewhere stays');
  assert.equal(row(copied)!.workspace_id, null);
  assert.ok(row(copied)!.detached_at);
  await settled();
  assert.equal(fs.existsSync(copied.path), true, 'its stored object stays');
  for (const u of [s.bob, s.alice]) assert.equal((await app.fetchFile(copied.url, u)).status, 200, 'the people who see the page can open it');
  await assertGone(onlyThere, 'only on a page of the deleted workspace');
});
