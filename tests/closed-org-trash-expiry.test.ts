// The daily Trash expiry and the closed-org retention job (server/identity/orgRetention.ts) on the same workspace.
//
// When a page expires from the Trash, its files lose their workspace (detachPagesTasks, server/data/trash/core.ts) and,
// with the page's row, their page. The retention job finds a workspace's files by workspace_id, so a file whose page
// had expired before the job ran was never found: its row and its stored object stayed for good.
// The page still expires on time. Its file now remembers where it came from (files.from_workspace_id, migration 049),
// and whatever deletes the workspace later decides that file too, with the same "still used elsewhere: keep" search as
// for the workspace's other files (server/data/files/workspaceFiles.ts). The column gives nobody access.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { startMockCore, type MockCore } from './fixtures/mockCore.ts';
import * as Y from 'yjs';
import { settled, storedPath } from './helpers/storage.ts';

const PUBLIC = 'http://localhost:5173';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nv-closed-trash-'));
const KEY_FILE = path.join(tmp, 'notivelo-core.key');
const SECRET_FILE = path.join(tmp, 'core_webhook_secret');
const DAY = 86_400_000;
const FAR = Date.now() + 400 * DAY; // long after any retention period

let core: MockCore;
let app: TestApp;
let db: typeof import('../server/db.ts').db;
let admin: TestUser, solo: TestUser;

before(async () => {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  fs.writeFileSync(KEY_FILE, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  const jwk = { ...(crypto.createPublicKey(privateKey).export({ format: 'jwk' }) as Record<string, string>), kid: 'notivelo-core-2026-12', alg: 'ES256', use: 'sig' };
  fs.writeFileSync(SECRET_FILE, `${crypto.randomBytes(32).toString('hex')}\n`);
  core = await startMockCore({ appOrigin: PUBLIC, serviceJwk: jwk, unknownSubEmpty: true });
  Object.assign(process.env, {
    AUTH_MODE: 'both', // password sign-ups for the fixtures; oidc below
    CORE_ISSUER: core.issuer,
    OIDC_CLIENT_ID: core.webClientId,
    OIDC_CLIENT_SECRET: core.webClientSecret,
    OIDC_NATIVE_CLIENT_ID: core.nativeClientId,
    CORE_API_URL: core.coreApi,
    CORE_SERVICE_KEY_FILE: KEY_FILE,
    CORE_WEBHOOK_SECRET_FILE: SECRET_FILE,
  });
  app = await startTestApp();
  db = (await import('../server/db.ts')).db;
  admin = await app.signUp('Admin'); // the first account: instance admin
  solo = await app.signUp('Solo');
  for (const u of [admin, solo]) db.prepare('UPDATE users SET external_sub = ? WHERE id = ?').run(u.user.id, u.user.id);
  process.env.AUTH_MODE = 'oidc';
});
after(async () => {
  await app.close();
  await core.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const n = (sql: string, ...args: unknown[]) => Number((db.prepare(sql).get(...args) as { n: number }).n);
const setMode = (mode: string | null) => app.call('PUT', '/admin/workspace-authority', admin.token, { mode });
const retention = async () => (await import('../server/identity/orgRetention.ts')).runClosedOrgRetention(FAR);
/** The daily job, as server/index.ts runs it. */
const expiry = async () => {
  const { withSystemScope } = await import('../server/data/db.ts');
  const { purgeExpired } = await import('../server/data/trash/repo.ts');
  return withSystemScope('housekeeping', (d) => purgeExpired(d));
};
const setStatus = (org: string, status: 'active' | 'closing' | 'closed') => {
  core.directory.upsertOrg({ id: org, kind: 'team', status }); // the retention job asks the core again before it deletes
  return db.prepare('UPDATE org_workspaces SET org_status = ?, closed_at = ? WHERE org_id = ?').run(status, status === 'closed' ? new Date().toISOString() : null, org);
};
const inTrash = (pageId: string) => n('SELECT COUNT(*) AS n FROM pages WHERE id = ? AND deleted_at IS NOT NULL', pageId);
type FileRow = { workspace_id: string | null; page_id: string | null; from_workspace_id: string | null; detached_at: string | null };
const fileRow = (id: string) => db.prepare('SELECT workspace_id, page_id, from_workspace_id, detached_at FROM files WHERE id = ?').get(id) as FileRow | undefined;
const gone = (pageId: string) => n('SELECT COUNT(*) AS n FROM pages WHERE id = ?', pageId) === 0;
/** Opening the file's bytes, as the app does (a fresh check, not the one-minute "yes" of the route). */
const opens = async (url: string, u: TestUser) => {
  (await import('../server/routes/files.ts')).clearFileReadCache();
  return (await app.fetchFile(url, u)).status;
};
/** A page in the person's own personal workspace (outside every org of these tests) that shows `url`. */
async function pageElsewhere(u: TestUser, url: string) {
  const nb = (await app.call('POST', `/workspaces/${u.wsId}/notebooks`, u.token, { name: `Own ${crypto.randomUUID()}` })).data as { id: string; sectionId: string };
  const page = (await app.call('POST', `/sections/${nb.sectionId}/pages`, u.token, { title: 'Copy' })).data.id as string;
  (await import('../server/collab.ts')).editPageDoc(page, (doc) => {
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText(`see ${url}`)]);
    doc.getXmlFragment('default').push([p]);
  });
  return page;
}

/** A team workspace mapped to a core org, with a page that holds a file and has been in the Trash for 61 days. */
async function workspaceWithOldTrash(name: string) {
  const ws = (await app.call('POST', '/workspaces', solo.token, { name })).data.id as string;
  db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, mapped_by) VALUES (?, ?, ?, ?, 'team', 'kept')").run(ws, ws, name, new Date().toISOString());
  core.directory.upsertOrg({ id: ws, name, kind: 'team' });
  core.directory.setMember(ws, solo.user.id, { org_role: 'owner', display_name: 'Solo S' });
  const nb = (await app.call('POST', `/workspaces/${ws}/notebooks`, solo.token, { name: 'Notes', visibility: 'shared' })).data.id as string;
  const sec = (await app.call('POST', `/notebooks/${nb}/sections`, solo.token, { name: 'Sec' })).data.id as string;
  const page = (await app.call('POST', `/sections/${sec}/pages`, solo.token, { title: 'Old page' })).data.id as string;
  const r = await fetch(`${app.origin}/api/workspaces/${ws}/files?pageId=${page}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${solo.token}`, 'content-type': 'application/octet-stream', 'x-filename': 'note.txt' },
    body: new Uint8Array(Buffer.from(`file ${crypto.randomUUID()}`)),
  });
  assert.equal(r.status, 200, 'upload');
  const up = (await r.json()) as { id: string; url: string };
  const file = up.id;
  assert.equal((await app.call('DELETE', `/pages/${page}`, solo.token)).status, 200, 'page to the Trash');
  db.prepare('UPDATE pages SET deleted_at = ? WHERE id = ?').run(new Date(Date.now() - 61 * DAY).toISOString(), page);
  assert.equal(inTrash(page), 1);
  return { ws, page, file, url: up.url, path: await storedPath(file) };
}

test('closed org: the page expires on time, its file remembers the workspace, and the retention job removes the workspace with that file', async () => {
  const w = await workspaceWithOldTrash('Closed');
  assert.equal((await setMode('core')).data.mode, 'core');
  try {
    setStatus(w.ws, 'closed');
    assert.ok((await expiry()) >= 1);
    assert.ok(gone(w.page), 'a closed org does not hold the 60 days up');
    assert.deepEqual(fileRow(w.file), { workspace_id: null, page_id: null, from_workspace_id: w.ws, detached_at: null }, 'left stored, without a workspace, remembering where it came from');
    await settled();
    assert.equal(fs.existsSync(w.path), true, 'the expiry itself deletes no file (TRASH_EXPIRY_DELETES_FILES is off)');

    assert.deepEqual(await retention(), [w.ws]);
    assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', w.ws), 0);
    assert.equal(fileRow(w.file), undefined, 'no file row is left behind');
    await settled();
    assert.equal(fs.existsSync(w.path), false, 'and the stored file is gone');
  } finally {
    assert.equal((await setMode(null)).status, 200);
  }
});

test('the page expired long before the org closed: the retention job still finds the file', async () => {
  const w = await workspaceWithOldTrash('Expired first');
  assert.ok((await expiry()) >= 1); // local authority, org open
  assert.ok(gone(w.page));
  assert.equal(fileRow(w.file)!.from_workspace_id, w.ws);
  assert.equal((await setMode('core')).data.mode, 'core');
  try {
    setStatus(w.ws, 'closed');
    assert.deepEqual(await retention(), [w.ws]);
    assert.equal(fileRow(w.file), undefined);
    await settled();
    assert.equal(fs.existsSync(w.path), false);
  } finally {
    assert.equal((await setMode(null)).status, 200);
  }
});

test('closed org: a left-over file that a page in a workspace outside the org still shows is kept, and opens for those who can open that page only', async () => {
  const w = await workspaceWithOldTrash('Closed, used elsewhere');
  await pageElsewhere(solo, w.url);
  assert.equal((await setMode('core')).data.mode, 'core');
  try {
    setStatus(w.ws, 'closed');
    await expiry();
    assert.ok(gone(w.page));
    assert.deepEqual(await retention(), [w.ws]);
    assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', w.ws), 0);
    const row = fileRow(w.file);
    assert.ok(row, 'still used: kept');
    assert.equal(row.from_workspace_id, null, 'the deleted workspace is not remembered');
    assert.ok(row.detached_at, 'marked: it goes with the last page that uses it');
    await settled();
    assert.equal(fs.existsSync(w.path), true);
    assert.equal(await opens(w.url, solo), 200, 'the person who can open the page that shows it');
    assert.notEqual(await opens(w.url, admin), 200, 'nobody else');
  } finally {
    assert.equal((await setMode(null)).status, 200);
  }
});

test('closed org, file search fails: the left-over file is kept', async () => {
  const purge = await import('../server/data/files/purge.ts');
  const w = await workspaceWithOldTrash('Closed, search fails');
  assert.equal((await setMode('core')).data.mode, 'core');
  try {
    setStatus(w.ws, 'closed');
    await expiry();
    purge.searchHooks.afterRooms = () => {
      throw new Error('test: search failed');
    };
    assert.deepEqual(await retention(), [w.ws]);
    assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', w.ws), 0, 'the workspace goes all the same');
    assert.ok(fileRow(w.file), 'kept: nothing is deleted on a failed search');
    await settled();
    assert.equal(fs.existsSync(w.path), true);
  } finally {
    purge.searchHooks.afterRooms = null;
    assert.equal((await setMode(null)).status, 200);
  }
});

test('closing, then cancelled: the page expires as usual and the remembered workspace changes nothing for anyone', async () => {
  const w = await workspaceWithOldTrash('Closing');
  db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'admin', ?)").run(w.ws, admin.user.id, new Date().toISOString());
  assert.equal((await setMode('core')).data.mode, 'core');
  try {
    setStatus(w.ws, 'closing');
    assert.ok((await expiry()) >= 1);
    assert.ok(gone(w.page), 'a closing org does not hold the 60 days up either');
    setStatus(w.ws, 'active');
    assert.deepEqual(await retention(), [], 'nothing to purge: the closing was cancelled');
    assert.deepEqual(fileRow(w.file), { workspace_id: null, page_id: null, from_workspace_id: w.ws, detached_at: null });
    await settled();
    assert.equal(fs.existsSync(w.path), true, 'the file stays stored');
    assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', w.ws), 1);

    // As for every file left without a page: its uploader, and nobody else in the workspace it came from.
    assert.equal((await app.call('GET', `/files/${w.file}`, solo.token)).status, 200, 'the uploader, as before');
    assert.equal((await app.call('GET', `/files/${w.file}`, admin.token)).status, 404, 'another member of that workspace: not found');
    assert.notEqual(await opens(w.url, admin), 200, 'nor its content');
  } finally {
    assert.equal((await setMode(null)).status, 200);
  }
});

test('closed, then reopened: the workspace works on, the left-over file stays; closed again later, the retention job takes it', async () => {
  const w = await workspaceWithOldTrash('Reopened');
  assert.equal((await setMode('core')).data.mode, 'core');
  try {
    setStatus(w.ws, 'closed');
    await expiry();
    assert.ok(gone(w.page));
    setStatus(w.ws, 'active');
    assert.deepEqual(await retention(), []);
    assert.equal((await app.call('GET', `/workspaces/${w.ws}/trash`, solo.token)).status, 200, 'the Trash still opens');
    const nb = (await app.call('POST', `/workspaces/${w.ws}/notebooks`, solo.token, { name: 'After reopening', visibility: 'shared' })).status;
    assert.equal(nb, 200, 'and the workspace can be written to');
    assert.equal(fileRow(w.file)!.from_workspace_id, w.ws);
    await settled();
    assert.equal(fs.existsSync(w.path), true);

    setStatus(w.ws, 'closed');
    assert.deepEqual(await retention(), [w.ws]);
    assert.equal(fileRow(w.file), undefined);
    await settled();
    assert.equal(fs.existsSync(w.path), false);
  } finally {
    assert.equal((await setMode(null)).status, 200);
  }
});
