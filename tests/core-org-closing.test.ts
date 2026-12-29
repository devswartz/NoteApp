// The 30-day wait of a shared-account deletion, seen from Notivelo (docs/design/shared-account-delete.md).
// While an account waits for deletion the core sets the organisations it is alone in (the personal one included) to
// `closing` and says so with `org.updated`; a cancel sets them back to `active` with another `org.updated`, and
// GET /v1/accounts/{sub} answers status `deleting` in between. None of this may delete content, start the closed-org
// retention clock or lock the workspace for good, and `active` must leave everything as it was.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { startMockCore, type MockCore } from './fixtures/mockCore.ts';

const PUBLIC = 'http://localhost:5173';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nv-core-closing-'));
const KEY_FILE = path.join(tmp, 'notivelo-core.key');
const SECRET_FILE = path.join(tmp, 'core_webhook_secret');
const SECRET = crypto.randomBytes(32).toString('hex');
const FAR = Date.now() + 400 * 86_400_000; // long after any retention period

let core: MockCore;
let app: TestApp;
let db: typeof import('../server/db.ts').db;
let admin: TestUser, solo: TestUser;
let PERSONAL: string; // solo's personal workspace, mapped to a personal org with the same id
let TEAM: string; // a team workspace solo is alone in
let section: Record<string, string>;

before(async () => {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  fs.writeFileSync(KEY_FILE, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  const jwk = { ...(crypto.createPublicKey(privateKey).export({ format: 'jwk' }) as Record<string, string>), kid: 'notivelo-core-2026-12', alg: 'ES256', use: 'sig' };
  fs.writeFileSync(SECRET_FILE, `${SECRET}\n`);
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
  PERSONAL = solo.wsId;
  TEAM = (await app.call('POST', '/workspaces', solo.token, { name: 'Solo team' })).data.id as string;
  section = {};
  for (const ws of [PERSONAL, TEAM]) {
    const nb = (await app.call('POST', `/workspaces/${ws}/notebooks`, solo.token, { name: 'Notes', visibility: 'shared' })).data.id as string;
    section[ws] = (await app.call('POST', `/notebooks/${nb}/sections`, solo.token, { name: 'Sec' })).data.id as string;
    const page = (await app.call('POST', `/sections/${section[ws]}/pages`, solo.token, { title: 'Diary' })).data.id as string;
    assert.equal((await app.call('POST', `/workspaces/${ws}/tasks`, solo.token, { title: 'on page', pageId: page })).status, 200);
    assert.equal((await app.call('POST', `/workspaces/${ws}/tasks`, solo.token, { title: 'standalone' })).status, 200);
  }
  const ts = new Date().toISOString();
  db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, mapped_by) VALUES (?, ?, 'Solo', ?, 'personal', 'auto')").run(PERSONAL, PERSONAL, ts);
  db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, mapped_by) VALUES (?, ?, 'Solo team', ?, 'team', 'kept')").run(TEAM, TEAM, ts);
  process.env.AUTH_MODE = 'oidc';
  core.directory.upsertOrg({ id: PERSONAL, name: 'Solo', kind: 'personal' });
  core.directory.upsertOrg({ id: TEAM, name: 'Solo team', kind: 'team' });
  for (const org of [PERSONAL, TEAM]) core.directory.setMember(org, solo.user.id, { org_role: 'owner', display_name: 'Solo S' });
});
after(async () => {
  await app.close();
  await core.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const n = (sql: string, ...args: unknown[]) => Number((db.prepare(sql).get(...args) as { n: number }).n);
const orgRow = (org: string) => db.prepare('SELECT org_status, closed_at FROM org_workspaces WHERE org_id = ?').get(org) as { org_status: string | null; closed_at: string | null };
const role = (ws: string) => (db.prepare('SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?').get(ws, solo.user.id) as { role: string } | undefined)?.role;
/** Everything in a workspace that a deletion, a retention run or a lock would change. */
const content = (ws: string) => ({
  workspace: n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', ws),
  name: (db.prepare('SELECT name FROM workspaces WHERE id = ?').get(ws) as { name: string } | undefined)?.name,
  notebooks: n('SELECT COUNT(*) AS n FROM notebooks WHERE workspace_id = ?', ws),
  pages: n('SELECT COUNT(*) AS n FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks b ON b.id = s.notebook_id WHERE b.workspace_id = ?', ws),
  tasks: n('SELECT COUNT(*) AS n FROM tasks WHERE workspace_id = ?', ws),
  members: db.prepare('SELECT user_id, role FROM workspace_members WHERE workspace_id = ? ORDER BY user_id').all(ws),
});
const setMode = (mode: string | null) => app.call('PUT', '/admin/workspace-authority', admin.token, { mode });
const inbox = async () => (await import('../server/identity/webhookInbox.ts')).processInbox();
const retention = async () => (await import('../server/identity/orgRetention.ts')).runClosedOrgRetention(FAR);
/** The core changes an org's status and tells Notivelo with org.updated, as it does at a deletion request and at a cancel. */
async function coreSetsStatus(status: 'closing' | 'active') {
  for (const org of [PERSONAL, TEAM]) {
    const o = core.directory.upsertOrg({ id: org, status });
    const ev = core.webhookEvent({ type: 'org.updated', subject: org, org, data: { org_version: o.version, fields: ['status'] } });
    assert.equal(await core.sendWebhook(`${app.origin}/api/core/webhooks`, SECRET, ev), 202);
  }
  await inbox();
}
const newPage = (ws: string, title: string) => app.call('POST', `/sections/${section[ws]}/pages`, solo.token, { title });

test('local authority: org.updated closing, then active, is not applied at all', async () => {
  assert.equal((await app.call('GET', '/admin/workspace-authority', admin.token)).data.mode, 'local');
  const was = { [PERSONAL]: content(PERSONAL), [TEAM]: content(TEAM) };
  await coreSetsStatus('closing');
  for (const ws of [PERSONAL, TEAM]) {
    assert.deepEqual(orgRow(ws), { org_status: null, closed_at: null }, 'core events are kept but not applied in local authority');
    assert.deepEqual(content(ws), was[ws], 'nothing deleted, no role changed');
    assert.equal(role(ws), 'owner');
  }
  assert.deepEqual(await retention(), [], 'the retention job never takes a closing org, however long it waits');
  assert.equal((await newPage(PERSONAL, 'written during the wait')).status, 200, 'not locked in local authority');
  was[PERSONAL] = content(PERSONAL);

  await coreSetsStatus('active');
  for (const ws of [PERSONAL, TEAM]) {
    assert.deepEqual(orgRow(ws), { org_status: null, closed_at: null });
    assert.deepEqual(content(ws), was[ws]);
  }
});

test('core authority: closing is read-only while it lasts and deletes nothing; active gives everything back', async () => {
  assert.equal((await setMode('core')).data.mode, 'core');
  await (await import('../server/identity/orgSync.ts')).runDeltaSweep();
  for (const ws of [PERSONAL, TEAM]) assert.equal(role(ws), 'owner');
  assert.equal((await newPage(TEAM, 'before the request')).status, 200);
  const was = { [PERSONAL]: content(PERSONAL), [TEAM]: content(TEAM) };

  // Deletion requested at the core: both orgs go to closing.
  await coreSetsStatus('closing');
  for (const ws of [PERSONAL, TEAM]) {
    assert.deepEqual(orgRow(ws), { org_status: 'closing', closed_at: null }, 'closing starts no retention clock');
    assert.equal(role(ws), 'viewer', 'read-only while the org is closing');
    assert.deepEqual({ ...content(ws), members: null }, { ...was[ws], members: null }, 'no content deleted');
    assert.equal(content(ws).members.length, 1, 'the membership row stays');
    assert.equal((await app.call('GET', `/workspaces/${ws}/tree`, solo.token)).status, 200, 'still readable');
    assert.equal((await newPage(ws, 'refused')).status, 403, 'no writes while closing');
  }
  assert.deepEqual(await retention(), [], 'the retention job never takes a closing org, however long it waits');
  for (const ws of [PERSONAL, TEAM]) assert.equal(content(ws).workspace, 1);

  // Cancelled: both orgs are active again.
  await coreSetsStatus('active');
  for (const ws of [PERSONAL, TEAM]) {
    assert.deepEqual(orgRow(ws), { org_status: 'active', closed_at: null });
    assert.equal(role(ws), 'owner', 'the role is restored, not left at viewer');
    assert.deepEqual(content(ws), was[ws], 'everything as it was before the request');
    assert.equal((await newPage(ws, 'after the cancel')).status, 200, 'writable again');
  }
  assert.deepEqual(await retention(), []);

  // A second request and cancel behave the same (no state left over from the first).
  await coreSetsStatus('closing');
  assert.equal(role(PERSONAL), 'viewer');
  await coreSetsStatus('active');
  assert.equal(role(PERSONAL), 'owner');
  assert.deepEqual(orgRow(PERSONAL), { org_status: 'active', closed_at: null });
  assert.equal((await setMode(null)).status, 200);
});

test('core authority, by poll alone (no webhook reaches us): closing deletes nothing; active gives everything back', async () => {
  const { runDeltaSweep, ensureFreshMembership } = await import('../server/identity/orgSync.ts');
  assert.equal((await setMode('core')).data.mode, 'core');
  await runDeltaSweep();
  for (const ws of [PERSONAL, TEAM]) assert.equal(role(ws), 'owner');
  const was = { [PERSONAL]: content(PERSONAL), [TEAM]: content(TEAM) };
  const events = n('SELECT COUNT(*) AS n FROM core_webhook_events');
  /** The core changes the status and every webhook is lost: only the sweep and the point lookup see it. */
  const polled = async (status: 'closing' | 'active') => {
    for (const org of [PERSONAL, TEAM]) core.directory.upsertOrg({ id: org, status });
    await runDeltaSweep();
    for (const ws of [PERSONAL, TEAM]) await ensureFreshMembership(ws, solo.user.id, true);
    await runDeltaSweep(); // a second poll with nothing new changes nothing
  };

  await polled('closing');
  for (const ws of [PERSONAL, TEAM]) {
    assert.deepEqual(orgRow(ws), { org_status: 'closing', closed_at: null }, 'closing starts no retention clock');
    assert.equal(role(ws), 'viewer', 'read-only while the org is closing');
    assert.deepEqual({ ...content(ws), members: null }, { ...was[ws], members: null }, 'no content deleted');
    assert.equal(content(ws).members.length, 1, 'the membership row stays');
    assert.equal((await app.call('GET', `/workspaces/${ws}/tree`, solo.token)).status, 200, 'still readable');
  }
  assert.deepEqual(await retention(), [], 'the retention job never takes a closing org, however long it waits');
  for (const ws of [PERSONAL, TEAM]) assert.deepEqual({ ...content(ws), members: null }, { ...was[ws], members: null });

  await polled('active'); // cancelled
  for (const ws of [PERSONAL, TEAM]) {
    assert.deepEqual(orgRow(ws), { org_status: 'active', closed_at: null });
    assert.equal(role(ws), 'owner', 'the role is restored, not left at viewer');
    assert.deepEqual(content(ws), was[ws], 'everything as it was before the request');
    assert.equal((await newPage(ws, 'after the cancel, by poll')).status, 200, 'writable again');
  }
  assert.deepEqual(await retention(), []);
  assert.equal(n('SELECT COUNT(*) AS n FROM core_webhook_events'), events, 'no webhook was involved');
  assert.equal(n('SELECT COUNT(*) AS n FROM core_account_deletions'), 0, 'no erasure task without account.deleted');
  assert.equal((await setMode(null)).status, 200);
});

test('an account the core reports as `deleting` is never linked, created or erased by the account lookup', async () => {
  const { resolveUnknownSub, resetUnknownSubCache } = await import('../server/identity/memberships.ts');
  resetUnknownSubCache();
  const users = n('SELECT COUNT(*) AS n FROM users');
  const tasks = n('SELECT COUNT(*) AS n FROM core_account_deletions');
  // An unknown sub in the wait: no account is made for it.
  const waiting = core.addAccount({ email: 'waiting@example.test', status: 'deleting' });
  assert.equal(await resolveUnknownSub(waiting.sub), null);
  // A sub we know keeps its account whatever the core says about its status: only account.deleted erases.
  core.addAccount({ sub: solo.user.id, email: 'solo-core@example.test', status: 'deleting' });
  assert.equal(await resolveUnknownSub(solo.user.id), solo.user.id);
  assert.equal(n('SELECT COUNT(*) AS n FROM users'), users);
  assert.equal(n('SELECT COUNT(*) AS n FROM core_account_deletions'), tasks, 'no erasure task without account.deleted');
  assert.equal(content(PERSONAL).workspace, 1);
});

test('shadow authority, by poll alone: closing and the cancel change no content, role or write access', async () => {
  const { runDeltaSweep, ensureFreshMembership } = await import('../server/identity/orgSync.ts');
  assert.equal((await setMode('shadow')).data.mode, 'shadow');
  await runDeltaSweep();
  const was = { [PERSONAL]: content(PERSONAL), [TEAM]: content(TEAM) };
  for (const ws of [PERSONAL, TEAM]) assert.equal(role(ws), 'owner');
  const events = n('SELECT COUNT(*) AS n FROM core_webhook_events');
  const erasures = n('SELECT COUNT(*) AS n FROM core_account_deletions');
  let written = 0;
  /** The core changes the status and no webhook arrives: only the sweep and the point lookup see it. */
  const polled = async (status: 'closing' | 'active') => {
    for (const org of [PERSONAL, TEAM]) core.directory.upsertOrg({ id: org, status });
    await runDeltaSweep();
    for (const ws of [PERSONAL, TEAM]) await ensureFreshMembership(ws, solo.user.id, true);
    await runDeltaSweep();
    for (const ws of [PERSONAL, TEAM]) {
      assert.equal(orgRow(ws).closed_at, null, `${status}: no retention clock`);
      assert.equal(role(ws), 'owner', `${status}: the role is untouched in shadow`);
      assert.deepEqual(content(ws), was[ws], `${status}: no content or member row changed`);
      assert.equal((await app.call('GET', `/workspaces/${ws}/tree`, solo.token)).status, 200);
      assert.equal((await newPage(ws, `shadow ${status} ${++written}`)).status, 200, `${status}: still writable`);
      was[ws] = content(ws); // the page just written
    }
    assert.deepEqual(await retention(), [], `${status}: the retention job, 400 days ahead, takes nothing`);
    for (const ws of [PERSONAL, TEAM]) assert.deepEqual(content(ws), was[ws]);
    assert.equal(n('SELECT COUNT(*) AS n FROM core_account_deletions'), erasures, `${status}: no erasure task`);
  };
  try {
    await polled('closing'); // deletion requested at the core
    await polled('active'); // cancelled
    assert.equal(n('SELECT COUNT(*) AS n FROM core_webhook_events'), events, 'no webhook was involved');
  } finally {
    assert.equal((await setMode(null)).status, 200);
  }
});

test('closed org, 30 days on: a file that a page in another workspace still shows is kept and stays openable; the rest go with the workspace', async () => {
  const { settled, storedPath } = await import('./helpers/storage.ts');
  const Y = await import('yjs');
  const collab = await import('../server/collab.ts');
  const write = (pageId: string, text: string) =>
    collab.editPageDoc(pageId, (doc) => {
      const p = new Y.XmlElement('paragraph');
      p.insert(0, [new Y.XmlText(text)]);
      doc.getXmlFragment('default').push([p]);
    });
  const upload = async (pageId: string) => {
    const r = await fetch(`${app.origin}/api/workspaces/${TEAM}/files?pageId=${pageId}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${solo.token}`, 'content-type': 'application/octet-stream', 'x-filename': 'note.txt' },
      body: new Uint8Array(Buffer.from(`file ${crypto.randomUUID()}`)),
    });
    assert.equal(r.status, 200, 'upload');
    const data = (await r.json()) as { id: string; url: string };
    return { id: data.id, url: data.url, path: await storedPath(data.id) };
  };
  // A page in the org's workspace with two files; one of them is also shown on a page in a workspace outside the org.
  const page = (await newPage(TEAM, 'With files')).data.id as string;
  const copied = await upload(page);
  const onlyThere = await upload(page);
  write(page, `here ${copied.url} ${onlyThere.url}`);
  const nb = (await app.call('POST', `/workspaces/${admin.wsId}/notebooks`, admin.token, { name: 'Elsewhere', visibility: 'shared' })).data.id as string;
  const sec = (await app.call('POST', `/notebooks/${nb}/sections`, admin.token, { name: 'Sec' })).data.id as string;
  const outside = (await app.call('POST', `/sections/${sec}/pages`, admin.token, { title: 'Outside the org' })).data.id as string;
  write(outside, `copied here ${copied.url}`);
  assert.equal((await app.fetchFile(copied.url, admin)).status, 200, 'before: seen through the page outside the org');

  assert.equal((await setMode('core')).data.mode, 'core');
  try {
    core.directory.upsertOrg({ id: TEAM, kind: 'team', status: 'closed' }); // the retention job asks the core again
    db.prepare("UPDATE org_workspaces SET org_status = 'closed', closed_at = ? WHERE org_id = ?").run(new Date().toISOString(), TEAM);
    assert.deepEqual(await retention(), [TEAM]);
    assert.equal(content(TEAM).workspace, 0, 'the closed org\'s workspace is deleted');
    const kept = db.prepare('SELECT workspace_id, page_id, detached_at FROM files WHERE id = ?').get(copied.id) as { workspace_id: string | null; page_id: string | null; detached_at: string | null } | undefined;
    assert.ok(kept, 'the file a page outside the org shows stays');
    assert.equal(kept.workspace_id, null);
    assert.equal(kept.page_id, null);
    assert.ok(kept.detached_at, 'marked: it can go later, with the last page that uses it');
    assert.equal(n('SELECT COUNT(*) AS n FROM files WHERE id = ?', onlyThere.id), 0, 'a file only the org used is gone');
    await settled();
    assert.equal(fs.existsSync(copied.path), true, 'the kept file is still stored');
    assert.equal(fs.existsSync(onlyThere.path), false, 'the other one is not');
    assert.equal((await app.fetchFile(copied.url, admin)).status, 200, 'still openable through the page outside the org');
  } finally {
    assert.equal((await setMode(null)).status, 200);
  }
});

test('closed org, 30 days on: a file kept earlier that only a page of the org\'s workspace names goes with it; one a page outside also shows stays', async () => {
  const { settled, storedPath } = await import('./helpers/storage.ts');
  const Y = await import('yjs');
  const collab = await import('../server/collab.ts');
  const write = (pageId: string, text: string) =>
    collab.editPageDoc(pageId, (doc) => {
      const p = new Y.XmlElement('paragraph');
      p.insert(0, [new Y.XmlText(text)]);
      doc.getXmlFragment('default').push([p]);
    });
  // A file kept earlier: no page, no workspace, the mark. Here uploaded by somebody outside the org and marked
  // directly; how files get the mark is covered in tests/account-deletion-files.test.ts.
  const keptEarlier = async () => {
    const r = await fetch(`${app.origin}/api/uploads`, {
      method: 'POST',
      headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/octet-stream', 'x-filename': 'note.txt' },
      body: new Uint8Array(Buffer.from(`file ${crypto.randomUUID()}`)),
    });
    assert.equal(r.status, 200, 'upload');
    const data = (await r.json()) as { id: string; url: string };
    db.prepare('UPDATE files SET detached_at = ? WHERE id = ? AND workspace_id IS NULL AND page_id IS NULL').run(new Date().toISOString(), data.id);
    return { id: data.id, url: data.url, path: await storedPath(data.id) };
  };
  const ws = (await app.call('POST', '/workspaces', solo.token, { name: 'Closes with kept files' })).data.id as string;
  db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, mapped_by) VALUES (?, ?, 'Closes', ?, 'team', 'kept')").run(ws, ws, new Date().toISOString());
  const nb = (await app.call('POST', `/workspaces/${ws}/notebooks`, solo.token, { name: 'Notes', visibility: 'shared' })).data.id as string;
  const sec = (await app.call('POST', `/notebooks/${nb}/sections`, solo.token, { name: 'Sec' })).data.id as string;
  const page = (await app.call('POST', `/sections/${sec}/pages`, solo.token, { title: 'Shows kept files' })).data.id as string;
  const onlyHere = await keptEarlier();
  const alsoOutside = await keptEarlier();
  write(page, `${onlyHere.url} ${alsoOutside.url}`);
  const onb = (await app.call('POST', `/workspaces/${admin.wsId}/notebooks`, admin.token, { name: 'Outside', visibility: 'shared' })).data.id as string;
  const osec = (await app.call('POST', `/notebooks/${onb}/sections`, admin.token, { name: 'Sec' })).data.id as string;
  const outside = (await app.call('POST', `/sections/${osec}/pages`, admin.token, { title: 'Outside the org' })).data.id as string;
  write(outside, `copied here ${alsoOutside.url}`);

  assert.equal((await setMode('core')).data.mode, 'core');
  try {
    core.directory.upsertOrg({ id: ws, kind: 'team', status: 'closed' }); // the retention job asks the core again
    db.prepare("UPDATE org_workspaces SET org_status = 'closed', closed_at = ? WHERE org_id = ?").run(new Date().toISOString(), ws);
    assert.deepEqual(await retention(), [ws]);
    assert.equal(n('SELECT COUNT(*) AS n FROM files WHERE id = ?', onlyHere.id), 0, 'nothing that is left names it: gone');
    assert.equal(n('SELECT COUNT(*) AS n FROM files WHERE id = ? AND detached_at IS NOT NULL', alsoOutside.id), 1, 'still shown outside the org: stays');
    await settled();
    assert.equal(fs.existsSync(onlyHere.path), false);
    assert.equal(fs.existsSync(alsoOutside.path), true);
    assert.equal((await app.fetchFile(alsoOutside.url, admin)).status, 200, 'and opens through the page outside');
  } finally {
    assert.equal((await setMode(null)).status, 200);
  }
});

test('REVIEW 675-1 closed org, 30 days on: a flow history entry that cannot be unpacked does not stop the deletion; a kept file a task of the workspace names still goes', async () => {
  const ws = (await app.call('POST', '/workspaces', solo.token, { name: 'Closes with a damaged history' })).data.id as string;
  db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, mapped_by) VALUES (?, ?, 'Closes', ?, 'team', 'kept')").run(ws, ws, new Date().toISOString());
  // A file kept earlier (uploaded outside the org, marked directly), named only by a task of the workspace.
  const r = await fetch(`${app.origin}/api/uploads`, {
    method: 'POST',
    headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/octet-stream', 'x-filename': 'note.txt' },
    body: new Uint8Array(Buffer.from(`file ${crypto.randomUUID()}`)),
  });
  assert.equal(r.status, 200, 'upload');
  const kept = (await r.json()) as { id: string; url: string };
  db.prepare('UPDATE files SET detached_at = ? WHERE id = ? AND workspace_id IS NULL AND page_id IS NULL').run(new Date().toISOString(), kept.id);
  assert.equal((await app.call('POST', `/workspaces/${ws}/tasks`, solo.token, { title: `see ${kept.url}` })).status, 200);
  const g = await app.call('POST', `/workspaces/${ws}/flow/graphs`, solo.token, { name: 'Graph', description: '' });
  assert.equal(g.status, 200, JSON.stringify(g.data));
  const b = await app.call('POST', `/flow/graphs/${g.data.id}/batch`, solo.token, { ops: [{ op: 'create_node', ref: '$n', node: { name: 'Service', type: 'service', description: 'x' } }] });
  assert.equal(b.status, 200, JSON.stringify(b.data));
  assert.ok(db.prepare('UPDATE flow_revisions SET snapshot = ? WHERE graph_id = ?').run(Buffer.from('not gzip at all'), g.data.id).changes > 0, 'a history entry with a snapshot');

  assert.equal((await setMode('core')).data.mode, 'core');
  try {
    core.directory.upsertOrg({ id: ws, kind: 'team', status: 'closed' }); // the retention job asks the core again
    db.prepare("UPDATE org_workspaces SET org_status = 'closed', closed_at = ? WHERE org_id = ?").run(new Date().toISOString(), ws);
    const done = await retention();
    assert.deepEqual(done, [ws]);
    assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', ws), 0, 'the workspace is deleted');
    assert.equal(n('SELECT COUNT(*) AS n FROM files WHERE id = ?', kept.id), 0, 'the kept file only the workspace named is gone: the collection went on past the damaged entry');
  } finally {
    // Not to disturb later tests: while the entry is there, every file search fails.
    db.prepare('DELETE FROM flow_revisions WHERE graph_id = ?').run(g.data.id);
    assert.equal((await setMode(null)).status, 200);
  }
});
