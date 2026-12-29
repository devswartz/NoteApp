// Independent review of PR #673 (files.from_workspace_id, migration 049). Not part of the PR.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import * as Y from 'yjs';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { settled, storedPath } from './helpers/storage.ts';

const DAY = 86_400_000;
let app: TestApp;
let db: typeof import('../server/db.ts').db;
let purge: typeof import('../server/data/files/purge.ts');
let collab: typeof import('../server/collab.ts');
let purgeExpired: typeof import('../server/trash.ts').purgeExpired;
let deleteAccount: typeof import('../server/accounts.ts').deleteAccount;
let clearCache: () => void;
const SETTINGS = ['PURGE_DELETES_FILES', 'TRASH_EXPIRY_DELETES_FILES', 'PURGE_FILES_SEARCH_MS'];

before(async () => {
  for (const k of SETTINGS) delete process.env[k];
  app = await startTestApp();
  ({ db } = await import('../server/db.ts'));
  purge = await import('../server/data/files/purge.ts');
  collab = await import('../server/collab.ts');
  ({ purgeExpired } = await import('../server/trash.ts'));
  ({ deleteAccount } = await import('../server/accounts.ts'));
  clearCache = (await import('../server/routes/files.ts')).clearFileReadCache;
});
after(async () => {
  await app.close();
});
beforeEach(() => {
  for (const k of SETTINGS) delete process.env[k];
  purge.searchHooks.afterRooms = null;
  purge.searchHooks.beforeTable = null;
});

interface Space {
  u: TestUser;
  ws: string;
  nb: string;
  section: string;
}
interface Upload {
  id: string;
  url: string;
  path: string;
}
async function space(u: TestUser, name: string): Promise<Space> {
  const ws = (await app.call('POST', '/workspaces', u.token, { name })).data.id as string;
  const nb = (await app.call('POST', `/workspaces/${ws}/notebooks`, u.token, { name: 'Notebook' })).data as { id: string; sectionId: string };
  return { u, ws, nb: nb.id, section: nb.sectionId };
}
const newPage = async (s: Space, title = 'Page') => (await app.call('POST', `/sections/${s.section}/pages`, s.u.token, { title })).data.id as string;
async function upload(s: Space, pageId: string | null): Promise<Upload> {
  const r = await fetch(`${app.origin}/api/workspaces/${s.ws}/files${pageId ? `?pageId=${pageId}` : ''}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${s.u.token}`, 'content-type': 'application/octet-stream', 'x-filename': 'note.txt' },
    body: new Uint8Array(Buffer.from(`file ${crypto.randomUUID()}`)),
  });
  assert.equal(r.status, 200, 'upload');
  const text = await r.text();
  assert.ok(!text.includes('from_workspace'), 'the upload answer does not carry the column');
  const data = JSON.parse(text) as { id: string; url: string };
  return { id: data.id, url: data.url, path: await storedPath(data.id) };
}
function write(pageId: string, text: string) {
  collab.editPageDoc(pageId, (doc) => {
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText(text)]);
    doc.getXmlFragment('default').push([p]);
  });
}
const toTrash = async (s: Space, page: string) => assert.equal((await app.call('DELETE', `/pages/${page}`, s.u.token)).status, 200, 'to Trash');
const row = (f: Upload) =>
  db.prepare('SELECT workspace_id, page_id, detached_at, from_workspace_id FROM files WHERE id = ?').get(f.id) as
    | { workspace_id: string | null; page_id: string | null; detached_at: string | null; from_workspace_id: string | null }
    | undefined;
async function gone(f: Upload, why: string) {
  assert.equal(row(f), undefined, `${why}: the record is gone`);
  await settled();
  assert.equal(fs.existsSync(f.path), false, `${why}: the stored object is gone`);
}
async function kept(f: Upload, why: string) {
  assert.ok(row(f), `${why}: the record stays`);
  await settled();
  assert.equal(fs.existsSync(f.path), true, `${why}: the stored object stays`);
}
const expire = () => purgeExpired(new Date(Date.now() + 61 * DAY));
/** A file left stored by the 60-day expiry (setting off), uploaded by `s.u` to a page of `s`. */
async function leftover(s: Space): Promise<Upload> {
  const page = await newPage(s, 'Goes');
  const f = await upload(s, page);
  write(page, `see ${f.url}`);
  await toTrash(s, page);
  assert.ok(expire() >= 1);
  assert.equal(db.prepare('SELECT 1 FROM pages WHERE id = ?').get(page), undefined);
  assert.deepEqual(row(f), { workspace_id: null, page_id: null, detached_at: null, from_workspace_id: s.ws }, 'a leftover that remembers its workspace');
  return f;
}
const deleteWorkspace = async (s: Space) => assert.equal((await app.call('DELETE', `/workspaces/${s.ws}`, s.u.token)).status, 200);
const member = async (s: Space, u: TestUser) => assert.equal((await app.call('POST', `/workspaces/${s.ws}/members`, s.u.token, { email: u.user.email, role: 'member' })).status, 200);

test('673-1 kept: a leftover shown only by a version, a page in the Trash, a task or a template of another workspace survives its workspace; its uploader then opens it only through a page', async () => {
  const boss = await app.signUp('R673 Boss');
  const up = await app.signUp('R673 Uploader');
  const s = await space(boss, 'From');
  const other = await space(boss, 'Elsewhere');
  await member(s, up);
  const asUp = { ...s, u: up };
  const [byVersion, byTrash, byTask, byTemplate, byNothing] = [await leftover(asUp), await leftover(asUp), await leftover(asUp), await leftover(asUp), await leftover(asUp)];

  // Only an old version of a page elsewhere names it.
  const vPage = await newPage(other, 'Had it once');
  const blank = (db.prepare('SELECT ydoc FROM pages WHERE id = ?').get(vPage) as { ydoc: Buffer }).ydoc;
  write(vPage, `old ${byVersion.url}`);
  const cur = db.prepare('SELECT ydoc, title, updated_at FROM pages WHERE id = ?').get(vPage) as { ydoc: Buffer; title: string; updated_at: string };
  db.prepare('INSERT INTO page_versions (id, page_id, ydoc, title, author_id, reason, page_updated_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(crypto.randomUUID(), vPage, cur.ydoc, cur.title, boss.user.id, 'auto', cur.updated_at, cur.updated_at);
  db.prepare("UPDATE pages SET ydoc = ?, text = '' WHERE id = ?").run(blank, vPage);
  // A page in the Trash elsewhere.
  const tPage = await newPage(other, 'In the Trash');
  write(tPage, `trash ${byTrash.url}`);
  await toTrash(other, tPage);
  // A task without a page elsewhere.
  assert.equal((await app.call('POST', `/workspaces/${other.ws}/tasks`, boss.token, { title: 'Task', description: `see ${byTask.url}` })).status, 200);
  // A template elsewhere whose content names the original (written by hand: templates normally hold their own copies).
  const tplPage = await newPage(other, 'Template source');
  const tpl = (await app.call('POST', `/pages/${tplPage}/templates`, boss.token, { name: 'T', content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] }] } })).data as { id: string };
  assert.ok(tpl.id, 'template made');
  db.prepare("UPDATE templates SET content = COALESCE(content, '') || ? WHERE id = ?").run(` ${byTemplate.url}`, tpl.id);

  // Before: the uploader opens every leftover directly.
  clearCache();
  for (const f of [byVersion, byNothing]) {
    const meta = await app.call('GET', `/files/${f.id}`, up.token);
    assert.equal(meta.status, 200);
    assert.ok(!JSON.stringify(meta.data).includes('from_workspace'), 'file details do not carry the column');
    assert.equal((await app.fetchFile(f.url, up)).status, 200);
  }
  const mine = await fetch(`${app.origin}/api/me/export`, { headers: { authorization: `Bearer ${up.token}` } });
  assert.equal(mine.status, 200);
  const zip = await (await import('../server/zip.ts')).readZip(Buffer.from(await mine.arrayBuffer()));
  for (const e of zip) if (/\.(json|md|txt|html)$/.test(e.name)) assert.ok(!e.data.toString().includes('from_workspace'), `${e.name} does not carry the column`);
  assert.ok(zip.some((e) => e.name.includes(byNothing.id) || e.data.toString().includes(byNothing.id)), 'the uploader\'s own export has the leftover');

  await deleteWorkspace(s);
  for (const [f, why] of [[byVersion, 'version'], [byTrash, 'Trash page'], [byTask, 'task'], [byTemplate, 'template']] as const) {
    await kept(f, why);
    const r = row(f)!;
    assert.ok(r.detached_at, `${why}: marked`);
    assert.equal(r.from_workspace_id, null, `${why}: the deleted workspace is forgotten`);
  }
  await gone(byNothing, 'shown nowhere');
  // The uploader (alive, never able to open `other`) no longer opens the kept ones directly.
  clearCache();
  assert.equal((await app.call('GET', `/files/${byVersion.id}`, up.token)).status, 404);
  assert.notEqual((await app.fetchFile(byTask.url, up)).status, 200);
});

test('673-2 account deletion: a sole workspace that holds a former member\'s leftover stays, with its files; a workspace deleted for good takes leftovers, a search failure keeps them', async () => {
  const boss = await app.signUp('R673 Leaves');
  const up = await app.signUp('R673 Former');
  const s = await space(boss, 'Sole');
  await member(s, up);
  const theirs = await leftover({ ...s, u: up });
  const own = await leftover(s);
  assert.equal((await app.call('DELETE', `/workspaces/${s.ws}/members/${up.user.id}`, boss.token)).status, 200, 'member removed');
  clearCache();
  assert.equal((await app.fetchFile(theirs.url, up)).status, 200, 'the former member still opens their leftover');
  // What another person has in the workspace is not the leaving account's to take along: the workspace stays,
  // without members, and so does what other people have in it (server/accounts.ts keepWhatOthersUse).
  assert.equal(await deleteAccount(boss.user.id), true);
  assert.ok(db.prepare('SELECT 1 FROM workspaces WHERE id = ?').get(s.ws), 'the sole workspace stays: a former member has a file in it');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ?').get(s.ws) as { n: number }).n, 0);
  await gone(own, 'the account\'s own leftover goes with the account, as in any workspace that stays');
  await kept(theirs, 'the former member\'s leftover stays');

  const boss2 = await app.signUp('R673 Leaves Too');
  const s2 = await space(boss2, 'Sole 2');
  const f = await leftover(s2);
  db.prepare("UPDATE files SET created_by = 'deleted-user' WHERE id = ?").run(f.id); // not the account's own, so only the workspace decides
  purge.searchHooks.afterRooms = () => {
    throw new Error('test: search failed');
  };
  await deleteWorkspace(s2);
  purge.searchHooks.afterRooms = null;
  await kept(f, 'search failed');
  assert.ok(row(f)!.detached_at, 'marked');
  assert.equal(row(f)!.from_workspace_id, null, 'and nothing remembers a workspace: only a page that names it can remove it now');
});

test('673-3 moving a notebook: leftovers made before the move stay with the old workspace, later ones follow the new; a moved page that shows an old leftover keeps it', async () => {
  const boss = await app.signUp('R673 Mover');
  const a = await space(boss, 'Old home');
  const b = await space(boss, 'New home');
  const before1 = await leftover(a);
  const shownByMoved = await leftover(a);
  const stays = await newPage(a, 'Moves along');
  write(stays, `copied ${shownByMoved.url}`);
  const later = await newPage(a, 'Removed after the move');
  const laterFile = await upload(a, later);
  write(later, `see ${laterFile.url}`);

  const moved = await app.call('POST', `/notebooks/${a.nb}/move-workspace`, boss.token, { workspaceId: b.ws });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  assert.equal(row(laterFile)!.workspace_id, b.ws, 'a page\'s file moves with it');
  assert.equal(row(before1)!.from_workspace_id, a.ws, 'a leftover does not move');
  await toTrash({ ...a, u: boss }, later);
  assert.ok(expire() >= 1);
  assert.equal(row(laterFile)!.from_workspace_id, b.ws, 'removed after the move: it came from the new workspace');

  await deleteWorkspace(a);
  await gone(before1, 'old workspace deleted');
  await kept(shownByMoved, 'the moved page shows it');
  assert.ok(row(shownByMoved)!.detached_at);
  await kept(laterFile, 'belongs to the new workspace');
  clearCache();
  assert.equal((await app.fetchFile(shownByMoved.url, boss)).status, 200);

  await deleteWorkspace(b);
  await gone(laterFile, 'new workspace deleted');
  await gone(shownByMoved, 'its last page went with the new workspace');
});

test('673-4 a workspace member or owner gets nothing from the column: a leftover of someone else stays closed to them', async () => {
  const boss = await app.signUp('R673 Owner');
  const up = await app.signUp('R673 Uploads');
  const s = await space(boss, 'Shared');
  await member(s, up);
  const f = await leftover({ ...s, u: up });
  clearCache();
  assert.equal((await app.call('GET', `/files/${f.id}`, boss.token)).status, 404);
  assert.notEqual((await app.fetchFile(f.url, boss)).status, 200);
});
