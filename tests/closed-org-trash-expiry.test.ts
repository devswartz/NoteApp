// The daily Trash expiry and the closed-org retention job (server/identity/orgRetention.ts) on the same workspace.
//
// When a page expires from the Trash, its files lose their workspace (detachPagesTasks, server/data/trash/core.ts) and,
// with the page's row, their page. The retention job finds a workspace's files by workspace_id, so a file whose page
// expired while the org was closing or closed was never found: its row and its stored object stayed for good.
// The expiry therefore leaves the Trash of a closing or closed org alone; the retention job takes those entries with
// the workspace, files included. A reopened org's Trash expires again as usual.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { startMockCore, type MockCore } from './fixtures/mockCore.ts';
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
const setStatus = (org: string, status: 'active' | 'closing' | 'closed') =>
  db.prepare('UPDATE org_workspaces SET org_status = ?, closed_at = ? WHERE org_id = ?').run(status, status === 'closed' ? new Date().toISOString() : null, org);
const inTrash = (pageId: string) => n('SELECT COUNT(*) AS n FROM pages WHERE id = ? AND deleted_at IS NOT NULL', pageId);
const fileRow = (id: string) => db.prepare('SELECT workspace_id, page_id FROM files WHERE id = ?').get(id) as { workspace_id: string | null; page_id: string | null } | undefined;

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
  const file = ((await r.json()) as { id: string }).id;
  assert.equal((await app.call('DELETE', `/pages/${page}`, solo.token)).status, 200, 'page to the Trash');
  db.prepare('UPDATE pages SET deleted_at = ? WHERE id = ?').run(new Date(Date.now() - 61 * DAY).toISOString(), page);
  assert.equal(inTrash(page), 1);
  return { ws, page, file, path: await storedPath(file) };
}

test('closed org: the Trash expiry leaves its entries; the retention job then removes the workspace with every file', async () => {
  const w = await workspaceWithOldTrash('Closed');
  assert.equal((await setMode('core')).data.mode, 'core');
  try {
    setStatus(w.ws, 'closed');
    await expiry();
    assert.equal(inTrash(w.page), 1, 'the entry waits for the retention job');
    assert.deepEqual(fileRow(w.file), { workspace_id: w.ws, page_id: w.page }, 'the file still belongs to the workspace');

    assert.deepEqual(await retention(), [w.ws]);
    assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', w.ws), 0);
    assert.equal(n('SELECT COUNT(*) AS n FROM pages WHERE id = ?', w.page), 0);
    assert.equal(fileRow(w.file), undefined, 'no file row is left behind');
    await settled();
    assert.equal(fs.existsSync(w.path), false, 'and the stored file is gone');
  } finally {
    assert.equal((await setMode(null)).status, 200);
  }
});

test('closing org: its Trash is left alone too; cancelled (active again), the expiry deletes the entry as usual', async () => {
  const w = await workspaceWithOldTrash('Closing');
  assert.equal((await setMode('core')).data.mode, 'core');
  try {
    setStatus(w.ws, 'closing');
    await expiry();
    assert.equal(inTrash(w.page), 1, 'left alone while the org is closing');
    assert.deepEqual(fileRow(w.file), { workspace_id: w.ws, page_id: w.page });

    setStatus(w.ws, 'active');
    assert.ok((await expiry()) >= 1);
    assert.equal(n('SELECT COUNT(*) AS n FROM pages WHERE id = ?', w.page), 0, 'expired as usual once the org is active again');
    assert.deepEqual(fileRow(w.file), { workspace_id: null, page_id: null }, 'the file is kept, private to its uploader, as before');
    assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', w.ws), 1);
  } finally {
    assert.equal((await setMode(null)).status, 200);
  }
});

test('closed, then reopened: nothing was changed meanwhile and the expiry deletes the entry', async () => {
  const w = await workspaceWithOldTrash('Reopened');
  assert.equal((await setMode('core')).data.mode, 'core');
  try {
    setStatus(w.ws, 'closed');
    await expiry();
    assert.equal(inTrash(w.page), 1);
    setStatus(w.ws, 'active');
    assert.equal((await app.call('GET', `/workspaces/${w.ws}/trash`, solo.token)).status, 200, 'the Trash still opens');
    await expiry();
    assert.equal(n('SELECT COUNT(*) AS n FROM pages WHERE id = ?', w.page), 0);
    assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', w.ws), 1, 'the reopened workspace stays');
  } finally {
    assert.equal((await setMode(null)).status, 200);
  }
});

test('a closed status recorded while the core is not the authority, and an open org under core authority: the expiry deletes as before', async () => {
  // No retention job runs outside core authority, so nothing else would ever take this entry.
  const local = await workspaceWithOldTrash('Not core');
  setStatus(local.ws, 'closed');
  await expiry();
  assert.equal(n('SELECT COUNT(*) AS n FROM pages WHERE id = ?', local.page), 0, 'expired: the authority is local');
  assert.deepEqual(fileRow(local.file), { workspace_id: null, page_id: null });
  setStatus(local.ws, 'active');

  const open = await workspaceWithOldTrash('Open');
  assert.equal((await setMode('core')).data.mode, 'core');
  try {
    assert.ok((await expiry()) >= 1);
    assert.equal(n('SELECT COUNT(*) AS n FROM pages WHERE id = ?', open.page), 0, 'an open org loses nothing of the usual expiry');
    assert.deepEqual(fileRow(open.file), { workspace_id: null, page_id: null });
  } finally {
    assert.equal((await setMode(null)).status, 200);
  }
});
