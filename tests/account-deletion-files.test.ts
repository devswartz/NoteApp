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
let files: typeof import('../server/routes/files.ts');

before(async () => {
  app = await startTestApp();
  ({ db, DELETED_USER_ID } = await import('../server/db.ts'));
  purge = await import('../server/data/files/purge.ts');
  collab = await import('../server/collab.ts');
  files = await import('../server/routes/files.ts');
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

// ───────── Review round 2 (independent reviewer): who can open a file kept from a deleted workspace ─────────
test('REVIEW R3 a workspace deleted by its owner: a kept file is not opened by a former member who uploaded it, nor by a stranger', async () => {
  const s = await scene();
  const solo = await soloWorkspace(s.alice);
  const carl = await app.signUp(`Carl ${crypto.randomUUID().slice(0, 6)}`);
  const dana = await app.signUp(`Dana ${crypto.randomUUID().slice(0, 6)}`);
  assert.equal((await app.call('POST', `/workspaces/${solo.ws}/members`, s.alice.token, { email: carl.user.email, role: 'member' })).status, 200, 'Carl joins');
  const f = await upload(carl, solo.ws, solo.page); // Carl uploads to a page of Alice's workspace
  write(solo.page, `from Carl ${f.url}`);
  write(s.shared, `copied here ${f.url}`); // a page in another workspace (Alice and Bob) shows it too
  assert.equal((await app.call('DELETE', `/workspaces/${solo.ws}/members/${carl.user.id}`, s.alice.token)).status, 200, 'Carl is removed');
  assert.equal((await app.fetchFile(f.url, carl)).status, 403, 'before: a removed member cannot open the file');

  assert.equal((await app.call('DELETE', `/workspaces/${solo.ws}`, s.alice.token)).status, 200, 'Alice deletes the workspace');
  const r = row(f);
  assert.ok(r, 'the file stays: a page elsewhere shows it');
  assert.equal((await app.fetchFile(f.url, s.bob)).status, 200, 'Bob, who sees the page that shows it, opens it');
  assert.equal((await app.fetchFile(f.url, dana)).status, 403, 'a stranger does not');
  assert.equal((await app.fetchFile(f.url, carl)).status, 403, 'the removed member still cannot open it');
});

// ───────── A kept file opens through a page that shows it, never through "I uploaded it" ─────────
/** Removes everything from the page (the picture is taken off it). */
function clearPage(pageId: string) {
  collab.editPageDoc(pageId, (doc) => {
    const frag = doc.getXmlFragment('default');
    frag.delete(0, frag.length);
  });
}
/** A saved version of the page as it is now (what Version history keeps). */
function saveVersion(pageId: string) {
  const { ydoc } = db.prepare('SELECT ydoc FROM pages WHERE id = ?').get(pageId) as { ydoc: Buffer };
  const at = new Date().toISOString();
  db.prepare('INSERT INTO page_versions (id, page_id, ydoc, page_updated_at, created_at) VALUES (?, ?, ?, ?, ?)').run(crypto.randomUUID(), pageId, ydoc, at, at);
}
const opens = async (f: Upload, u: TestUser) => {
  files.clearFileReadCache();
  return (await app.fetchFile(f.url, u)).status;
};

test('a file kept by "Delete forever": its uploader opens it through every page they can open that shows it, also from a saved version and after the picture is put back', async () => {
  const s = await scene();
  const page1 = (await app.call('POST', `/sections/${s.sharedSection}/pages`, s.alice.token, { title: 'Page 1' })).data.id as string;
  const file = await upload(s.alice, s.ws, page1);
  write(page1, `here ${file.url}`);
  write(s.shared, `and here ${file.url}`);
  write(s.priv, `and in my private notebook ${file.url}`);
  assert.equal((await app.call('DELETE', `/pages/${page1}`, s.alice.token)).status, 200);
  assert.equal((await app.call('DELETE', `/trash/page/${page1}`, s.alice.token)).status, 200);
  assert.ok(row(file)?.detached_at, 'kept, with the mark');
  assert.equal(row(file)!.created_by, s.alice.user.id, 'still recorded as her upload');

  assert.equal(await opens(file, s.alice), 200, 'the uploader: two pages she can open show it');
  assert.equal(await opens(file, s.bob), 200, 'Bob: the shared page shows it');

  // Off the shared page: Alice still has her private page, Bob has nothing that shows it.
  clearPage(s.shared);
  assert.equal(await opens(file, s.alice), 200, 'the uploader: her private page shows it');
  assert.equal(await opens(file, s.bob), 403, 'Bob: no page he can open shows it');

  // Off her private page too, but a saved version of it still has the picture: Version history keeps working.
  saveVersion(s.priv);
  clearPage(s.priv);
  assert.equal(await opens(file, s.alice), 200, 'the uploader: a saved version of her page shows it');

  // Undo, or restoring that version: the picture is on the page again.
  db.prepare('DELETE FROM page_versions WHERE page_id = ?').run(s.priv);
  assert.equal(await opens(file, s.alice), 403, 'no page and no version shows it: not by being the uploader');
  write(s.priv, `back again ${file.url}`);
  assert.equal(await opens(file, s.alice), 200, 'the picture is back on her page: it opens again');
  assert.ok(row(file), 'and the file was there all the time');
  assert.equal((await app.call('GET', `/files/${file.id}`, s.alice.token)).status, 404, 'the file record on its own is not shown to her');
});

test('a file left without a page and without the mark (PURGE_DELETES_FILES=0) keeps the old rule: its uploader opens it', async () => {
  const s = await scene();
  const page1 = (await app.call('POST', `/sections/${s.sharedSection}/pages`, s.alice.token, { title: 'Page 1' })).data.id as string;
  const file = await upload(s.alice, s.ws, page1);
  process.env.PURGE_DELETES_FILES = '0';
  try {
    assert.equal((await app.call('DELETE', `/pages/${page1}`, s.alice.token)).status, 200);
    assert.equal((await app.call('DELETE', `/trash/page/${page1}`, s.alice.token)).status, 200);
  } finally {
    delete process.env.PURGE_DELETES_FILES;
  }
  assert.equal(row(file)!.detached_at, null, 'left stored, no mark');
  assert.equal(await opens(file, s.alice), 200, 'the uploader opens it');
  assert.equal(await opens(file, s.bob), 403, 'nobody else does');
});

// What the mark does NOT close, on main as well: the link of a file is the key to it. Whoever knows a file's link and
// puts it on a page they can open is shown the file (that is how a picture copied to another workspace keeps working).
test('known limit, as on main (today\'s behaviour, not a wish): a removed member who still has the link opens the file by putting it on a page of their own, before and after the workspace is deleted', async () => {
  const s = await scene();
  const solo = await soloWorkspace(s.alice);
  const carl = await app.signUp(`Carl ${crypto.randomUUID().slice(0, 6)}`);
  assert.equal((await app.call('POST', `/workspaces/${solo.ws}/members`, s.alice.token, { email: carl.user.email, role: 'member' })).status, 200);
  const f = await upload(carl, solo.ws, solo.page);
  write(solo.page, `from Carl ${f.url}`);
  write(s.shared, `copied here ${f.url}`);
  assert.equal((await app.call('DELETE', `/workspaces/${solo.ws}/members/${carl.user.id}`, s.alice.token)).status, 200);
  assert.equal(await opens(f, carl), 403, 'removed: no access');

  const own = db.prepare('SELECT p.id FROM pages p JOIN sections sec ON sec.id = p.section_id JOIN notebooks n ON n.id = sec.notebook_id WHERE n.workspace_id = ? LIMIT 1').get(carl.wsId) as { id: string } | undefined;
  assert.ok(own, 'Carl has a page of his own');
  write(own.id, `pasted link ${f.url}`);
  assert.equal(await opens(f, carl), 200, 'the workspace still exists, the file is not marked: the pasted link opens it (main does the same)');

  assert.equal((await app.call('DELETE', `/workspaces/${solo.ws}`, s.alice.token)).status, 200);
  assert.ok(row(f)?.detached_at, 'kept, with the mark');
  assert.equal(await opens(f, carl), 200, 'the same after the deletion: the mark changes nothing here');
  clearPage(own.id);
  assert.equal(await opens(f, carl), 403, 'without the pasted link: no access');
});

// ───────── Review round 2, head 66302f0b (independent reviewer): a file kept earlier, whose last page goes with a workspace ─────────
/** In Alice's own workspace: a file uploaded on one page, shown on a second; the first page is deleted for good, so the file is kept with the mark. */
async function keptInSolo(alice: TestUser) {
  const solo = await soloWorkspace(alice);
  const sec = (db.prepare('SELECT section_id AS s FROM pages WHERE id = ?').get(solo.page) as { s: string }).s;
  const first = (await app.call('POST', `/sections/${sec}/pages`, alice.token, { title: 'First' })).data.id as string;
  const f = await upload(alice, solo.ws, first);
  write(first, `scan ${f.url}`);
  write(solo.page, `same scan ${f.url}`);
  assert.equal((await app.call('DELETE', `/pages/${first}`, alice.token)).status, 200);
  assert.equal((await app.call('DELETE', `/trash/page/${first}`, alice.token)).status, 200);
  const r = db.prepare('SELECT workspace_id, page_id, detached_at FROM files WHERE id = ?').get(f.id) as { workspace_id: string | null; page_id: string | null; detached_at: string | null };
  assert.ok(r && r.workspace_id === null && r.page_id === null && r.detached_at, 'kept for the second page, with the mark');
  return { solo, f };
}

test('REVIEW R9 control: the account is deleted; a kept file that only a page of the person\'s own workspace named goes', async () => {
  const s = await scene();
  const { f } = await keptInSolo(s.alice);
  await deleteAccount(s.alice);
  assert.equal(exists('files', f.id), false, 'the file goes with the account');
});

test('REVIEW R9 a workspace deleted by its owner: a kept file that only a page of that workspace named goes with it', async () => {
  const s = await scene();
  const { solo, f } = await keptInSolo(s.alice);
  assert.equal((await app.fetchFile(f.url, s.alice)).status, 200, 'before: the page shows it');
  assert.equal((await app.call('DELETE', `/workspaces/${solo.ws}`, s.alice.token)).status, 200, 'Alice deletes the workspace');
  files.clearFileReadCache();
  assert.equal((await app.fetchFile(f.url, s.alice)).status, 403, 'nobody can open it any more, not its uploader either');
  const left = db.prepare('SELECT workspace_id, page_id, created_by = ? AS still_alices, detached_at IS NOT NULL AS marked, name FROM files WHERE id = ?').get(s.alice.user.id, f.id);
  assert.equal(left, undefined, `no page names it and nobody can open it, yet it stays stored: ${JSON.stringify(left)}`);
});

test('a workspace deleted by its owner: a kept file that a page of that workspace and a page elsewhere both show stays, and opens through the page that is left', async () => {
  const s = await scene();
  const { solo, f } = await keptInSolo(s.alice);
  write(s.shared, `also here ${f.url}`);
  assert.equal((await app.call('DELETE', `/workspaces/${solo.ws}`, s.alice.token)).status, 200);
  assert.ok(row(f)?.detached_at, 'still kept, still marked');
  await settled();
  assert.equal(fs.existsSync(f.path), true, 'still stored');
  assert.equal(await opens(f, s.bob), 200, 'through the shared page');
  assert.equal(await opens(f, s.alice), 200);
});

test('account deletion: a kept file that someone else uploaded and only a page of the person\'s own workspace named goes with it; one a page elsewhere also shows stays', async () => {
  const s = await scene();
  const solo = await soloWorkspace(s.alice);
  // Bob's two files on a shared page; Alice shows both on a page of her own workspace, one is also on another shared page.
  const first = (await app.call('POST', `/sections/${s.sharedSection}/pages`, s.bob.token, { title: 'Bob\'s page' })).data.id as string;
  const onlyAlice = await upload(s.bob, s.ws, first);
  const alsoShared = await upload(s.bob, s.ws, first);
  write(first, `${onlyAlice.url} ${alsoShared.url}`);
  write(solo.page, `copied ${onlyAlice.url} ${alsoShared.url}`);
  write(s.shared, `copied ${alsoShared.url}`);
  assert.equal((await app.call('DELETE', `/pages/${first}`, s.bob.token)).status, 200);
  assert.equal((await app.call('DELETE', `/trash/page/${first}`, s.bob.token)).status, 200);
  for (const f of [onlyAlice, alsoShared]) assert.ok(row(f)?.detached_at, 'kept for the pages that show it');

  await deleteAccount(s.alice);
  assert.equal(exists('workspaces', solo.ws), false);
  await assertGone(onlyAlice, 'only the deleted workspace named it');
  assert.ok(row(alsoShared)?.detached_at, 'a page that stays shows it: kept');
  await settled();
  assert.equal(fs.existsSync(alsoShared.path), true, 'still stored');
  assert.equal(await opens(alsoShared, s.bob), 200, 'and opens through that page');
});
