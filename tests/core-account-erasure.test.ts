// Core account erasure (docs/design/core-account-erasure.md; account contract v0.10 §2.5, §1.2, T6), end to end
// against the mock core: account.deleted is recorded (idempotent on the deletion id), the account and everything
// Notivelo holds about the sub are erased in one transaction, then the confirm goes to
// POST /v1/accounts/{sub}/deletions/{id}/confirm (Idempotency-Key = the deletion id) with the lifecycle-scoped
// notivelo-core token; retries with the same body, 409 terminal, 404 failed, the GET /v1/deletions safety net, and
// the CORE_ACCOUNT_ERASURE=off kill switch.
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nv-core-erasure-'));
const KEY_FILE = path.join(tmp, 'notivelo-core.key');
const SECRET_FILE = path.join(tmp, 'core_webhook_secret');
const SECRET = crypto.randomBytes(32).toString('hex');

let core: MockCore;
let app: TestApp;
let db: typeof import('../server/db.ts').db;

before(async () => {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  fs.writeFileSync(KEY_FILE, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  const jwk = { ...(crypto.createPublicKey(privateKey).export({ format: 'jwk' }) as Record<string, string>), kid: 'notivelo-core-2026-12', alg: 'ES256', use: 'sig' };
  fs.writeFileSync(SECRET_FILE, `${SECRET}\n`);
  core = await startMockCore({ appOrigin: PUBLIC, serviceJwk: jwk, unknownSubEmpty: true });
  Object.assign(process.env, {
    AUTH_MODE: 'both',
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
  await app.signUp('Admin'); // the first account: instance admin (not part of these tests)
});
after(async () => {
  await app.close();
  await core.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const erasure = () => import('../server/identity/accountErasure.ts');
const send = (ev: ReturnType<MockCore['webhookEvent']> | Record<string, unknown>) => core.sendWebhook(`${app.origin}/api/core/webhooks`, SECRET, ev);
const task = (id: string) =>
  db.prepare('SELECT * FROM core_account_deletions WHERE deletion_id = ?').get(id) as
    | { status: string; sub: string | null; result: string | null; counts: string | null; attempts: number; next_attempt_at: string | null; last_error: string | null; source: string }
    | undefined;
const n = (sql: string, ...args: unknown[]) => Number((db.prepare(sql).get(...args) as { n: number }).n);
const confirmsFor = (id: string) => core.lifecycle.confirms.filter((c) => c.id === id);
async function until(fn: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}
const ts = () => new Date().toISOString();
/** The core's own answer for a personal org (GET /v1/orgs/{id}): closed. The erasure asks before it deletes its workspace. */
const closedAtCore = (org: string) => core.directory.upsertOrg({ id: org, name: 'Personal', kind: 'personal', status: 'closed' });
/** The task's kept: entries: workspaces the erasure keeps, and why the task is not confirmed. */
const keptOf = (id: string) => (JSON.parse((db.prepare('SELECT org_ids FROM core_account_deletions WHERE deletion_id = ?').get(id) as { org_ids: string | null } | undefined)?.org_ids ?? '[]') as string[]).filter((e) => e.startsWith('kept:'));

/** A Notivelo account linked to a fresh core sub. */
async function linked(name: string): Promise<{ u: TestUser; sub: string }> {
  const u = await app.signUp(name);
  const sub = crypto.randomUUID();
  db.prepare('UPDATE users SET external_sub = ? WHERE id = ?').run(sub, u.user.id);
  return { u, sub };
}

test('account.deleted: the account and everything about the sub is erased, then confirmed "erased" with counts', async () => {
  const { u: erin, sub } = await linked('Erin');
  const frank = await app.signUp('Frank');
  const PERSONAL = crypto.randomUUID();
  const TEAM = crypto.randomUUID();
  // Erin's personal workspace (mapped to her personal org) with a notebook, and a team workspace she created that
  // Frank also uses (mapped to a team org: stays, Erin's membership goes).
  const nb = (await app.call('POST', `/workspaces/${erin.wsId}/notebooks`, erin.token, { name: 'Mine', visibility: 'shared' })).data.id as string;
  const sec = (await app.call('POST', `/notebooks/${nb}/sections`, erin.token, { name: 'Sec' })).data.id as string;
  await app.call('POST', `/sections/${sec}/pages`, erin.token, { title: 'Private thoughts' });
  const team = (await app.call('POST', '/workspaces', erin.token, { name: 'Team E' })).data.id as string;
  await app.call('POST', `/workspaces/${team}/members`, erin.token, { email: frank.user.email, role: 'member' });
  assert.equal(n('SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ? AND user_id = ?', team, frank.user.id), 1);
  db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, mapped_by) VALUES (?, ?, 'Erin', ?, 'personal', 'kept')").run(PERSONAL, erin.wsId, ts());
  db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, mapped_by) VALUES (?, ?, 'Team E', ?, 'team', 'kept')").run(TEAM, team, ts());
  // Core mirrors and inbox rows about the sub and its personal org.
  for (const org of [PERSONAL, TEAM])
    db.prepare("INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at) VALUES (?, ?, 'team', 'x', 'active', 'owner', '[]', 1, ?)").run(sub, org, ts());
  db.prepare("INSERT INTO core_membership_syncs (sub, synced_at) VALUES (?, ?)").run(sub, ts());
  db.prepare("INSERT INTO core_webhook_events (id, type, received_at, subject, status, attempts) VALUES (?, 'membership.added', ?, ?, 'applied', 1)").run(`evt_${crypto.randomUUID()}`, ts(), sub);
  db.prepare("INSERT INTO core_webhook_events (id, type, received_at, org_id, subject, status, attempts) VALUES (?, 'entitlement.changed', ?, ?, ?, 'applied', 1)").run(`evt_${crypto.randomUUID()}`, ts(), PERSONAL, PERSONAL);

  closedAtCore(PERSONAL); // the mirror names Erin as its owner, and the core says it is closed
  const d = core.addDeletion(sub, { former_member_ids: { [TEAM]: crypto.randomUUID() } });
  const ev = core.deletionEvent(d);
  assert.equal(await send(ev), 202, 'received');
  await until(() => task(d.id)?.status === 'confirmed');

  // The confirm: Idempotency-Key = the deletion id; result erased; ints only; nothing retained.
  const [c] = confirmsFor(d.id);
  assert.equal(c.status, 200);
  assert.equal(c.key, d.id);
  assert.equal(c.sub, sub);
  const body = c.body as { result: string; counts: Record<string, number>; retained: unknown[] };
  assert.equal(body.result, 'erased');
  assert.deepEqual(body.retained, []);
  assert.equal(body.counts.accounts_deleted, 1);
  assert.equal(body.counts.workspaces_deleted, 1, 'the personal workspace');
  assert.ok(body.counts.notebooks_deleted >= 1 && body.counts.pages_deleted >= 1, JSON.stringify(body.counts));
  assert.ok(body.counts.core_records_deleted >= 4, JSON.stringify(body.counts));
  for (const v of Object.values(body.counts)) assert.ok(Number.isInteger(v));
  assert.equal(core.lifecycle.deletions.get(d.id)?.status, 'confirmed');

  // Nothing left that references the sub, the user or the personal org.
  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id = ? OR external_sub = ?', erin.user.id, sub), 0);
  assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', erin.wsId), 0);
  assert.equal(n('SELECT COUNT(*) AS n FROM org_workspaces WHERE org_id = ?', PERSONAL), 0);
  assert.equal(n('SELECT COUNT(*) AS n FROM core_memberships WHERE sub = ? OR org_id = ?', sub, PERSONAL), 0);
  assert.equal(n('SELECT COUNT(*) AS n FROM core_membership_syncs WHERE sub = ?', sub), 0);
  assert.equal(n('SELECT COUNT(*) AS n FROM core_webhook_events WHERE subject = ? OR org_id = ? OR subject = ?', sub, PERSONAL, PERSONAL), 0);
  assert.equal(n('SELECT COUNT(*) AS n FROM feed_access WHERE user_id = ?', erin.user.id), 0);
  assert.equal(n('SELECT COUNT(*) AS n FROM core_account_deletions WHERE sub = ?', sub), 0, 'the task forgets the sub once confirmed');
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM core_account_deletions WHERE deletion_id = ?').get(d.id)).includes(sub));
  // The team workspace Frank uses stays, without Erin; Frank still works in it.
  assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', team), 1);
  assert.equal(n('SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ? AND user_id = ?', team, frank.user.id), 1);
  assert.equal(n('SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ? AND user_id = ?', team, erin.user.id), 0);
  assert.equal(n('SELECT COUNT(*) AS n FROM org_workspaces WHERE org_id = ?', TEAM), 1);
  // Erin's sign-in no longer works.
  assert.equal((await app.call('GET', '/me', erin.token)).status, 401);

  // A redelivered webhook is the same task: 200 duplicate, no second erasure or confirm.
  assert.equal(await send(ev), 200);
  const { runDeletions } = await erasure();
  await runDeletions();
  assert.equal(confirmsFor(d.id).length, 1);
});

/**
 * A personal workspace (mapped to a personal org) holding a shared notebook with a page, a task on that page and a
 * standalone task, plus a team workspace (mapped to a team org) the account is the only member of.
 */
async function withPersonalAndSoloTeam(name: string) {
  const { u, sub } = await linked(name);
  const PERSONAL = crypto.randomUUID();
  const TEAM = crypto.randomUUID();
  const nb = (await app.call('POST', `/workspaces/${u.wsId}/notebooks`, u.token, { name: 'Mine', visibility: 'shared' })).data.id as string;
  const sec = (await app.call('POST', `/notebooks/${nb}/sections`, u.token, { name: 'Sec' })).data.id as string;
  const page = (await app.call('POST', `/sections/${sec}/pages`, u.token, { title: 'Diary' })).data.id as string;
  await app.call('POST', `/sections/${sec}/pages`, u.token, { title: 'Plans' });
  assert.equal((await app.call('POST', `/workspaces/${u.wsId}/tasks`, u.token, { title: 'on page', pageId: page })).status, 200);
  assert.equal((await app.call('POST', `/workspaces/${u.wsId}/tasks`, u.token, { title: 'standalone' })).status, 200);
  const team = (await app.call('POST', '/workspaces', u.token, { name: `Team ${name}` })).data.id as string;
  const tnb = (await app.call('POST', `/workspaces/${team}/notebooks`, u.token, { name: 'Team notes', visibility: 'shared' })).data.id as string;
  const tsec = (await app.call('POST', `/notebooks/${tnb}/sections`, u.token, { name: 'S' })).data.id as string;
  await app.call('POST', `/sections/${tsec}/pages`, u.token, { title: 'Team page' });
  db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, org_status, mapped_by) VALUES (?, ?, ?, ?, 'personal', 'active', 'auto')").run(PERSONAL, u.wsId, name, ts());
  db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, org_status, mapped_by) VALUES (?, ?, ?, ?, 'team', 'active', 'created')").run(TEAM, team, `Team ${name}`, ts());
  for (const [org, kind] of [[PERSONAL, 'personal'], [TEAM, 'team']])
    db.prepare("INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at) VALUES (?, ?, ?, 'x', 'active', 'owner', '[]', 1, ?)").run(sub, org, kind, ts());
  const content = {
    notebooks: n('SELECT COUNT(*) AS n FROM notebooks WHERE workspace_id = ?', u.wsId),
    pages: n('SELECT COUNT(*) AS n FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks b ON b.id = s.notebook_id WHERE b.workspace_id = ?', u.wsId),
    tasks: n('SELECT COUNT(*) AS n FROM tasks WHERE workspace_id = ?', u.wsId),
  };
  assert.ok(content.notebooks >= 1 && content.pages >= 2 && content.tasks >= 2, JSON.stringify(content));
  return { u, sub, PERSONAL, TEAM, team, content };
}

/** What the core does first for an account deletion (org.closed for the personal org, membership.removed for both). */
function coreClosedPersonalOrg(sub: string, userId: string, personal: string, personalWs: string, team: string, teamWs: string) {
  db.prepare("UPDATE org_workspaces SET org_status = 'closed', closed_at = ? WHERE org_id = ?").run(ts(), personal);
  closedAtCore(personal);
  db.prepare('DELETE FROM core_memberships WHERE sub = ? AND org_id IN (?, ?)').run(sub, personal, team);
  db.prepare('DELETE FROM workspace_members WHERE user_id = ? AND workspace_id IN (?, ?)').run(userId, personalWs, teamWs);
  assert.equal(n('SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ?', personalWs), 0, 'the personal workspace has no member left');
}

test('core order (org.closed + membership.removed, then account.deleted): the closed, member-less personal workspace is erased and counted; the team org stays', async () => {
  const { u, sub, PERSONAL, TEAM, team, content } = await withPersonalAndSoloTeam('Olga');
  coreClosedPersonalOrg(sub, u.user.id, PERSONAL, u.wsId, TEAM, team);

  const d = core.addDeletion(sub, { former_member_ids: { [PERSONAL]: crypto.randomUUID(), [TEAM]: crypto.randomUUID() } });
  assert.equal(await send(core.deletionEvent(d)), 202);
  await until(() => task(d.id)?.status === 'confirmed');

  const body = confirmsFor(d.id)[0].body as { result: string; counts: Record<string, number>; retained: unknown[] };
  assert.equal(body.result, 'erased');
  assert.deepEqual(body.retained, []);
  assert.equal(body.counts.accounts_deleted, 1);
  assert.equal(body.counts.workspaces_deleted, 1, `only the personal workspace: ${JSON.stringify(body.counts)}`);
  assert.equal(body.counts.notebooks_deleted, content.notebooks, JSON.stringify(body.counts));
  assert.equal(body.counts.pages_deleted, content.pages, JSON.stringify(body.counts));
  assert.equal(body.counts.tasks_deleted, content.tasks, JSON.stringify(body.counts));
  assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', u.wsId), 0, 'personal workspace erased now, not after the 30-day retention');
  assert.equal(n('SELECT COUNT(*) AS n FROM org_workspaces WHERE org_id = ?', PERSONAL), 0);
  assert.equal(n('SELECT COUNT(*) AS n FROM tasks WHERE workspace_id = ?', u.wsId), 0);
  // The team org's workspace is not erased by account.deleted (contract §5.3): org.closed and its retention decide.
  assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', team), 1);
  assert.equal(n('SELECT COUNT(*) AS n FROM org_workspaces WHERE org_id = ?', TEAM), 1);
  assert.ok(n('SELECT COUNT(*) AS n FROM notebooks WHERE workspace_id = ?', team) >= 1);
  // Nothing about the sub or its org ids is left on the task.
  const row = db.prepare('SELECT * FROM core_account_deletions WHERE deletion_id = ?').get(d.id) as { org_ids: string | null };
  assert.equal(row.org_ids, null);
  assert.ok(!JSON.stringify(row).includes(sub) && !JSON.stringify(row).includes(PERSONAL));
});

/** Upload a file into a workspace, attached to a page; the row id, its link and where its object is stored. */
async function uploadTo(u: TestUser, ws: string, pageId: string) {
  const r = await fetch(`${app.origin}/api/workspaces/${ws}/files?pageId=${pageId}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${u.token}`, 'content-type': 'application/octet-stream', 'x-filename': 'note.txt' },
    body: new Uint8Array(Buffer.from(`file ${crypto.randomUUID()}`)),
  });
  assert.equal(r.status, 200, 'upload');
  const data = (await r.json()) as { id: string; url: string };
  return { id: data.id, url: data.url, path: await storedPath(data.id) };
}
/** Put text (a file's link) on a page. */
async function writeOn(pageId: string, text: string) {
  const Y = await import('yjs');
  (await import('../server/collab.ts')).editPageDoc(pageId, (doc) => {
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText(text)]);
    doc.getXmlFragment('default').push([p]);
  });
}

test('core order: a file of the closed personal workspace that a page in another workspace still shows is kept and stays openable; the rest go', async () => {
  const { u, sub, PERSONAL, TEAM, team } = await withPersonalAndSoloTeam('Petra');
  const other = await app.signUp('Quinn');
  const nb = (await app.call('POST', `/workspaces/${other.wsId}/notebooks`, other.token, { name: 'Theirs', visibility: 'shared' })).data.id as string;
  const sec = (await app.call('POST', `/notebooks/${nb}/sections`, other.token, { name: 'Sec' })).data.id as string;
  const theirPage = (await app.call('POST', `/sections/${sec}/pages`, other.token, { title: 'A page that stays' })).data.id as string;
  const page = (db.prepare("SELECT p.id FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks b ON b.id = s.notebook_id WHERE b.workspace_id = ? AND p.title = 'Diary'").get(u.wsId) as { id: string }).id;
  const copied = await uploadTo(u, u.wsId, page);
  const onlyThere = await uploadTo(u, u.wsId, page);
  await writeOn(page, `mine ${copied.url} ${onlyThere.url}`);
  await writeOn(theirPage, `copied here ${copied.url}`);
  assert.equal((await app.fetchFile(copied.url, other)).status, 200, 'before: the other person sees the file through their page');
  coreClosedPersonalOrg(sub, u.user.id, PERSONAL, u.wsId, TEAM, team);

  const d = core.addDeletion(sub, { former_member_ids: { [PERSONAL]: crypto.randomUUID(), [TEAM]: crypto.randomUUID() } });
  assert.equal(await send(core.deletionEvent(d)), 202);
  await until(() => task(d.id)?.status === 'confirmed');

  assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', u.wsId), 0, 'the personal workspace is erased');
  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id = ?', u.user.id), 0, 'the account is erased');
  const kept = db.prepare('SELECT workspace_id, page_id, created_by, detached_at FROM files WHERE id = ?').get(copied.id) as
    | { workspace_id: string | null; page_id: string | null; created_by: string; detached_at: string | null }
    | undefined;
  assert.ok(kept, 'the file a page elsewhere shows stays');
  assert.equal(kept.workspace_id, null);
  assert.equal(kept.page_id, null);
  assert.ok(kept.detached_at, 'marked: it can go later, with the last page that uses it');
  assert.equal(kept.created_by, (await import('../server/db.ts')).DELETED_USER_ID, 'it no longer belongs to the erased person');
  assert.equal(n('SELECT COUNT(*) AS n FROM files WHERE id = ?', onlyThere.id), 0, 'a file only the erased workspace used is gone');
  await settled();
  assert.equal(fs.existsSync(copied.path), true, 'the kept file is still stored');
  assert.equal(fs.existsSync(onlyThere.path), false, 'the other one is not');
  assert.equal((await app.fetchFile(copied.url, other)).status, 200, 'the other person can still open it');
  const body = confirmsFor(d.id)[0].body as { counts: Record<string, number> };
  assert.equal(body.counts.files_deleted, 1, `only the file that went is counted: ${JSON.stringify(body.counts)}`);
});

test('core order without former_member_ids (redacted or poll): the personal workspace is found through the owner\'s ended row in the mirror', async () => {
  const { u, sub, PERSONAL, TEAM, team, content } = await withPersonalAndSoloTeam('Pia');
  coreClosedPersonalOrg(sub, u.user.id, PERSONAL, u.wsId, TEAM, team);
  // membership.removed ends the mirror's row, it does not delete it: the role it had is still on it.
  db.prepare("INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at) VALUES (?, ?, 'personal', 'x', 'ended', 'owner', '[]', 2, ?)").run(sub, PERSONAL, ts());
  const d = core.addDeletion(sub, { former_member_ids: {} });
  assert.equal(await send(core.deletionEvent(d)), 202);
  await until(() => task(d.id)?.status === 'confirmed');
  const body = confirmsFor(d.id)[0].body as { counts: Record<string, number> };
  assert.equal(body.counts.workspaces_deleted, 1);
  assert.equal(body.counts.pages_deleted, content.pages);
  assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', u.wsId), 0);
  assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', team), 1);
});

test('core order without former_member_ids and without a mirror row: the creator of the workspace alone does not show whose it is; the account goes, the workspace is kept and the task is not confirmed', async () => {
  const { u, sub, PERSONAL, TEAM, team } = await withPersonalAndSoloTeam('Pia the second');
  coreClosedPersonalOrg(sub, u.user.id, PERSONAL, u.wsId, TEAM, team);
  const d = core.addDeletion(sub, { former_member_ids: {} });
  assert.equal(await send(core.deletionEvent(d)), 202);
  await until(() => task(d.id)?.status === 'erased');
  assert.deepEqual(keptOf(d.id), [`kept:unknown:${PERSONAL}`]);
  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id = ?', u.user.id), 0);
  assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', u.wsId), 1);
  await (await erasure()).runDeletions();
  assert.equal(confirmsFor(d.id).length, 0, 'not confirmed while a workspace is kept');
  core.lifecycle.deletions.get(d.id)!.status = 'cancelled'; // an operator waived it at the core: later tests' lists do not show it
  db.prepare('DELETE FROM core_account_deletions WHERE deletion_id = ?').run(d.id);
});

test('account.deleted first, org.closed after: the personal workspace is erased once, the late org.closed is a no-op', async () => {
  const { u, sub, PERSONAL, TEAM, team, content } = await withPersonalAndSoloTeam('Quinn');
  closedAtCore(PERSONAL); // closed at the core already; only its org.closed event is late
  const d = core.addDeletion(sub, { former_member_ids: { [PERSONAL]: crypto.randomUUID(), [TEAM]: crypto.randomUUID() } });
  assert.equal(await send(core.deletionEvent(d)), 202);
  await until(() => task(d.id)?.status === 'confirmed');
  const body = confirmsFor(d.id)[0].body as { result: string; counts: Record<string, number> };
  assert.equal(body.result, 'erased');
  assert.equal(body.counts.workspaces_deleted, 1, JSON.stringify(body.counts));
  assert.equal(body.counts.notebooks_deleted, content.notebooks, JSON.stringify(body.counts));
  assert.equal(body.counts.pages_deleted, content.pages, JSON.stringify(body.counts));
  assert.equal(body.counts.tasks_deleted, content.tasks, JSON.stringify(body.counts));
  assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', u.wsId), 0);
  // The team workspace stays (its only member went; the core closes that org and org.closed starts its retention).
  assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', team), 1);
  assert.equal(n('SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ?', team), 0);

  // The core's org.closed for the personal org arrives late: nothing is mapped any more, nothing happens.
  const { markOrgClosed } = await import('../server/identity/orgSync.ts');
  await markOrgClosed(PERSONAL, 99, ts());
  assert.equal(n('SELECT COUNT(*) AS n FROM org_workspaces WHERE org_id = ?', PERSONAL), 0);
  // And the task is not re-run: one confirm.
  const { runDeletions } = await erasure();
  await runDeletions();
  assert.equal(confirmsFor(d.id).length, 1);
});

test('a resumed erasure still finds the closed personal workspace (org ids recorded on the task before erasing)', async () => {
  const { u, sub, PERSONAL, TEAM, team } = await withPersonalAndSoloTeam('Rhea');
  coreClosedPersonalOrg(sub, u.user.id, PERSONAL, u.wsId, TEAM, team);
  // The task as recorded from a webhook whose map names the personal org; a first run found the org (recorded on the
  // task) and deleted the account, then crashed before its last commit. The stored "clear" is asked again in full
  // (whose it is, a fresh read at the core), so the map's key is what still shows it to be the sub's.
  const d = core.addDeletion(sub, { former_member_ids: { [PERSONAL]: crypto.randomUUID() } });
  const repo = await import('../server/data/accountDeletions/repo.ts');
  const { withSystemScope } = await import('../server/data/db.ts');
  await withSystemScope('test', async (h) => {
    await repo.insertDeletion(h, { id: d.id, sub, deletedAt: d.deleted_at, eraseBy: d.erase_by, source: 'webhook' }, ts());
    await repo.addMapKeys(h, d.id, [PERSONAL], null);
    await repo.addOrgIds(h, d.id, (await repo.personalOrgsOf(h, sub, [u.user.id])).map((o) => o.org_id));
    // What that run decided, written before it deleted anything: the sub's own, and nobody else in it.
    await repo.addOwnedOrgIds(h, d.id, [PERSONAL]);
    await repo.addEntries(h, d.id, [repo.clearEntry(PERSONAL)]);
  });
  const { deleteAccount } = await import('../server/accounts.ts');
  assert.equal(await deleteAccount(u.user.id), true);
  assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', u.wsId), 1, 'no membership: the account deletion left it');
  assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ? AND created_by = ?', u.wsId, u.user.id), 0, 'its creator is no longer known');
  const { eraseTask } = await erasure();
  await eraseTask(db.prepare('SELECT * FROM core_account_deletions WHERE deletion_id = ?').get(d.id) as never);
  assert.equal(task(d.id)?.status, 'erased');
  assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', u.wsId), 0);
  assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', team), 1);
  assert.equal(JSON.parse(task(d.id)!.counts!).workspaces_deleted, 1);
  const { runDeletions } = await erasure();
  await runDeletions();
  await until(() => task(d.id)?.status === 'confirmed');
});

test('no account for the sub: confirmed "no_data"', async () => {
  const d = core.addDeletion(crypto.randomUUID());
  assert.equal(await send(core.deletionEvent(d)), 202);
  await until(() => task(d.id)?.status === 'confirmed');
  assert.deepEqual(confirmsFor(d.id).map((c) => c.body), [{ result: 'no_data' }]);
  assert.equal(task(d.id)?.result, 'no_data');
});

test('confirm failures are retried later with the same body; 409 is terminal; 404 fails with an alert', async () => {
  const { runDeletions } = await erasure();
  const due = (id: string) => db.prepare("UPDATE core_account_deletions SET next_attempt_at = '2000-01-01T00:00:00.000Z' WHERE deletion_id = ?").run(id);

  // 500, then success: the erasure is not repeated, the stored body is sent again.
  const { sub } = await linked('Gina');
  const d = core.addDeletion(sub);
  core.lifecycle.failConfirm.push(500);
  assert.equal(await send(core.deletionEvent(d)), 202);
  await until(() => task(d.id)?.attempts === 1);
  let t = task(d.id)!;
  assert.equal(t.status, 'erased');
  assert.ok(t.next_attempt_at && Date.parse(t.next_attempt_at) > Date.now(), 'backoff');
  assert.match(t.last_error ?? '', /500/);
  assert.equal(await runDeletions(), 0, 'not due yet');
  due(d.id);
  await runDeletions();
  t = task(d.id)!;
  assert.equal(t.status, 'confirmed');
  const sent = confirmsFor(d.id);
  assert.deepEqual(sent.map((c) => c.status), [500, 200]);
  assert.deepEqual(sent[0].body, sent[1].body, 'same body on retry');
  assert.equal(sent[1].key, d.id);

  // 409 deletion_not_open: closed, the sub forgotten, never retried.
  const d409 = core.addDeletion(crypto.randomUUID());
  core.lifecycle.failConfirm.push(409);
  await send(core.deletionEvent(d409));
  await until(() => task(d409.id)?.status === 'closed');
  assert.equal(task(d409.id)?.sub, null);
  core.lifecycle.deletions.get(d409.id)!.status = 'cancelled'; // what a 409 means at the core
  due(d409.id);
  await runDeletions();
  assert.equal(confirmsFor(d409.id).length, 1);

  // 404: the core does not know this deletion for us (a webhook for an id it never listed).
  const ghost = { id: `del_${crypto.randomBytes(6).toString('hex')}`, sub: crypto.randomUUID() };
  await send(core.webhookEvent({ type: 'account.deleted', subject: ghost.sub, data: { deletion_id: ghost.id, deleted_at: ts(), erase_by: ts() } }));
  await until(() => task(ghost.id)?.status === 'failed');
  assert.match(task(ghost.id)?.last_error ?? '', /404/);
  due(ghost.id);
  await runDeletions();
  assert.equal(confirmsFor(ghost.id).length, 1, 'failed is terminal');
});

test('the safety net: GET /v1/deletions picks up a deletion whose webhook never arrived, and re-sends a lost confirm', async () => {
  const { pollDeletions, runDeletions } = await erasure();
  const { u: hal, sub } = await linked('Hal');
  const d = core.addDeletion(sub);
  // Earlier tests' deletions are no longer open at the core: only this one is listed.
  assert.equal(await pollDeletions(), 1);
  await until(() => task(d.id)?.status === 'confirmed');
  assert.equal(task(d.id)?.source, 'poll');
  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id = ?', hal.user.id), 0);
  assert.equal(await pollDeletions(), 0, 'nothing open any more');

  // Our confirm's answer was lost: the core still lists it open. The stored confirm is sent again.
  core.lifecycle.deletions.get(d.id)!.status = 'open';
  assert.equal(await pollDeletions(), 1);
  await runDeletions();
  await until(() => task(d.id)?.status === 'confirmed');
  assert.equal(confirmsFor(d.id).filter((c) => c.status === 200).length, 2);
  assert.equal(n('SELECT COUNT(*) AS n FROM core_account_deletions WHERE sub = ?', sub), 0);
  // The list endpoint failing is logged, not thrown.
  core.lifecycle.failList.push(503);
  assert.equal(await pollDeletions(), 0);
});

test('CORE_ACCOUNT_ERASURE=off holds tasks open; nothing is erased until it is unset', async () => {
  const { runDeletions } = await erasure();
  const { u: ivy, sub } = await linked('Ivy');
  const d = core.addDeletion(sub);
  process.env.CORE_ACCOUNT_ERASURE = 'off';
  try {
    assert.equal(await send(core.deletionEvent(d)), 202);
    await runDeletions();
    assert.equal(task(d.id)?.status, 'open');
    assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id = ?', ivy.user.id), 1);
    assert.equal(confirmsFor(d.id).length, 0);
  } finally {
    delete process.env.CORE_ACCOUNT_ERASURE;
  }
  await runDeletions();
  await until(() => task(d.id)?.status === 'confirmed');
  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id = ?', ivy.user.id), 0);
});

test('webhook validation and the lifecycle token guard', async () => {
  assert.equal(await send(core.webhookEvent({ type: 'account.deleted', subject: crypto.randomUUID(), data: {} })), 400, 'no deletion_id');
  assert.equal(await send(core.webhookEvent({ type: 'account.deleted', subject: 'bad sub!', data: { deletion_id: 'del_x' } })), 400);
  const { assertLifecycleRequest } = await import('../server/identity/core.ts');
  assert.doesNotThrow(() => assertLifecycleRequest('GET', '/deletions?status=open&limit=100'));
  assert.doesNotThrow(() => assertLifecycleRequest('POST', '/accounts/abc/deletions/del_1/confirm'));
  assert.throws(() => assertLifecycleRequest('POST', '/orgs'));
  assert.throws(() => assertLifecycleRequest('GET', '/accounts/abc'));
  assert.throws(() => assertLifecycleRequest('DELETE', '/accounts/abc/deletions/del_1/confirm'));
  const { confirmBody } = await erasure();
  assert.deepEqual(confirmBody({ result: 'no_data', counts: null }), { result: 'no_data' });
  assert.deepEqual(confirmBody({ result: 'erased', counts: '{"a":1,"b":"x","c":-1}' }), { result: 'erased', counts: { a: 1 }, retained: [] });
  // Every SQLite migration has its Postgres twin (startup enforces it; checked here for 044 by name).
  assert.ok(fs.existsSync(path.join(import.meta.dirname, '..', 'server', 'migrations', 'pg', '044-core-account-deletions.sql')));
  assert.ok(fs.existsSync(path.join(import.meta.dirname, '..', 'server', 'migrations', 'pg', '045-core-deletion-orgs.sql')));
  // former_member_ids: only the keys (org ids) are kept, never the former-member ids.
  const { formerMemberOrgIds, deletionNotice } = await erasure();
  const org = crypto.randomUUID();
  const former = crypto.randomUUID();
  assert.deepEqual(formerMemberOrgIds({ [org]: former }), [org]);
  assert.deepEqual(formerMemberOrgIds({ [org]: former, 'bad key!': 'x' }), [], 'a malformed map counts as no map');
  assert.deepEqual(formerMemberOrgIds(null), []);
  assert.deepEqual(formerMemberOrgIds([org]), []);
  assert.ok(!JSON.stringify(deletionNotice('del_1', crypto.randomUUID(), null, null, { [org]: former })).includes(former));
});

test('core order with other people in a team workspace: their content stays whole and nothing of the erased person is left', async () => {
  const { u: tess, sub } = await linked('Tess');
  const uma = await app.signUp('Uma');
  const PERSONAL = crypto.randomUUID();
  const TEAM = crypto.randomUUID();
  const team = (await app.call('POST', '/workspaces', tess.token, { name: 'Team T' })).data.id as string;
  await app.call('POST', `/workspaces/${team}/members`, tess.token, { email: uma.user.email, role: 'member' });
  // Tess: a shared notebook (the team's, with a page each from Tess and Uma) and a private one only she sees.
  const shared = (await app.call('POST', `/workspaces/${team}/notebooks`, tess.token, { name: 'Team notes', visibility: 'shared' })).data.id as string;
  const ssec = (await app.call('POST', `/notebooks/${shared}/sections`, tess.token, { name: 'S' })).data.id as string;
  assert.equal((await app.call('POST', `/sections/${ssec}/pages`, tess.token, { title: 'By Tess' })).status, 200);
  assert.equal((await app.call('POST', `/sections/${ssec}/pages`, uma.token, { title: 'By Uma' })).status, 200);
  const priv = (await app.call('POST', `/workspaces/${team}/notebooks`, tess.token, { name: 'Only Tess', visibility: 'private' })).data.id as string;
  const psec = (await app.call('POST', `/notebooks/${priv}/sections`, tess.token, { name: 'P' })).data.id as string;
  const ppage = (await app.call('POST', `/sections/${psec}/pages`, tess.token, { title: 'Secret' })).data.id as string;
  // Uma: her own notebook, a page and a task.
  const own = (await app.call('POST', `/workspaces/${team}/notebooks`, uma.token, { name: 'Uma notes', visibility: 'shared' })).data.id as string;
  const osec = (await app.call('POST', `/notebooks/${own}/sections`, uma.token, { name: 'O' })).data.id as string;
  assert.equal((await app.call('POST', `/sections/${osec}/pages`, uma.token, { title: 'Hers' })).status, 200);
  assert.equal((await app.call('POST', `/workspaces/${team}/tasks`, uma.token, { title: 'hers' })).status, 200);
  db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, org_status, mapped_by) VALUES (?, ?, 'Tess', ?, 'personal', 'active', 'auto')").run(PERSONAL, tess.wsId, ts());
  db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, org_status, mapped_by) VALUES (?, ?, 'Team T', ?, 'team', 'active', 'created')").run(TEAM, team, ts());
  closedAtCore(PERSONAL); // by the time account.deleted arrives the core has closed the personal org
  for (const [org, kind] of [[PERSONAL, 'personal'], [TEAM, 'team']])
    db.prepare("INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at) VALUES (?, ?, ?, 'x', 'active', 'owner', '[]', 1, ?)").run(sub, org, kind, ts());
  const pagesIn = (nb: string) => n('SELECT COUNT(*) AS n FROM pages p JOIN sections s ON s.id = p.section_id WHERE s.notebook_id = ?', nb);
  const others = () => ({
    sharedPages: pagesIn(shared),
    ownPages: pagesIn(own),
    tasks: n('SELECT COUNT(*) AS n FROM tasks WHERE workspace_id = ? AND created_by = ?', team, uma.user.id),
    notebooks: n('SELECT COUNT(*) AS n FROM notebooks WHERE workspace_id = ? AND id != ?', team, priv),
  });
  const was = others();
  assert.deepEqual({ sharedPages: was.sharedPages, ownPages: was.ownPages, tasks: was.tasks }, { sharedPages: 2, ownPages: 1, tasks: 1 });
  assert.ok(was.notebooks >= 2, String(was.notebooks));

  // What the core does at final_at, before account.deleted: the personal org closes, the team org gets a new owner
  // (Uma, the longest-standing member) and Tess's memberships end with reason account_erased.
  const { markOrgClosed } = await import('../server/identity/orgSync.ts');
  const { applyMembershipEnded } = await import('../server/identity/membershipEnded.ts');
  await markOrgClosed(PERSONAL, 99, ts());
  db.prepare("UPDATE workspace_members SET role = 'owner' WHERE workspace_id = ? AND user_id = ?").run(team, uma.user.id);
  assert.equal(await applyMembershipEnded(team, tess.user.id), true);
  assert.equal(await applyMembershipEnded(tess.wsId, tess.user.id), true);
  db.prepare('DELETE FROM core_memberships WHERE sub = ?').run(sub);
  assert.deepEqual(others(), was, 'the membership end alone takes nothing from the others');
  assert.equal(n('SELECT COUNT(*) AS n FROM notebooks WHERE id = ?', priv), 1, 'her private notebook waits for the erasure');

  const d = core.addDeletion(sub, { former_member_ids: { [PERSONAL]: crypto.randomUUID(), [TEAM]: crypto.randomUUID() } });
  assert.equal(await send(core.deletionEvent(d)), 202);
  await until(() => task(d.id)?.status === 'confirmed');
  assert.equal((confirmsFor(d.id)[0].body as { result: string }).result, 'erased');

  // The others lose nothing: the team workspace, the team notebook with both pages, Uma's notebook, page and task.
  assert.deepEqual(others(), was);
  assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', team), 1);
  assert.equal(n("SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND role = 'owner'", team, uma.user.id), 1);
  assert.equal((await app.call('GET', `/workspaces/${team}/tree`, uma.token)).status, 200);
  assert.equal((await app.call('POST', `/sections/${ssec}/pages`, uma.token, { title: 'After' })).status, 200, 'Uma still writes in the team notebook');
  // Nothing of Tess is left: the account, her personal workspace, her private notebook and its page, any membership or grant.
  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id = ? OR external_sub = ?', tess.user.id, sub), 0);
  assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', tess.wsId), 0);
  assert.equal(n('SELECT COUNT(*) AS n FROM notebooks WHERE id = ?', priv), 0);
  assert.equal(n('SELECT COUNT(*) AS n FROM pages WHERE id = ?', ppage), 0);
  assert.equal(n('SELECT COUNT(*) AS n FROM workspace_members WHERE user_id = ?', tess.user.id), 0);
  assert.equal(n("SELECT COUNT(*) AS n FROM notebook_grants WHERE principal_kind = 'user' AND principal_id = ?", tess.user.id), 0);
  assert.equal(n('SELECT COUNT(*) AS n FROM notebooks WHERE created_by = ?', tess.user.id), 0);
  assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE created_by = ?', tess.user.id), 0);
  assert.equal(n('SELECT COUNT(*) AS n FROM core_memberships WHERE sub = ?', sub), 0);
  assert.equal((await app.call('GET', '/me', tess.token)).status, 401);
});

// ───────── Review round 2 (independent reviewer): the order of the file search and the personal workspace's erasure ─────────
test('REVIEW R1 core order: a file of the erased person that only a page of their own closed personal workspace still names goes with the erasure', async () => {
  const { u, sub, PERSONAL, TEAM, team } = await withPersonalAndSoloTeam('Rosa');
  const pid = (title: string) =>
    (db.prepare('SELECT p.id FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks b ON b.id = s.notebook_id WHERE b.workspace_id = ? AND p.title = ?').get(u.wsId, title) as { id: string }).id;
  const diary = pid('Diary');
  const plans = pid('Plans');
  // Uploaded on Diary, also shown on Plans (copy and paste). Diary is then deleted for good: the file is kept, because Plans uses it.
  const f = await uploadTo(u, u.wsId, diary);
  await writeOn(diary, `scan ${f.url}`);
  await writeOn(plans, `same scan ${f.url}`);
  assert.equal((await app.call('DELETE', `/pages/${diary}`, u.token)).status, 200, 'Diary to the Trash');
  assert.equal((await app.call('DELETE', `/trash/page/${diary}`, u.token)).status, 200, 'Delete forever');
  const before = db.prepare('SELECT workspace_id, page_id, created_by FROM files WHERE id = ?').get(f.id) as { workspace_id: string | null; page_id: string | null; created_by: string };
  assert.deepEqual(before, { workspace_id: null, page_id: null, created_by: u.user.id }, 'kept, loose, still the person\'s own');

  coreClosedPersonalOrg(sub, u.user.id, PERSONAL, u.wsId, TEAM, team);
  const d = core.addDeletion(sub, { former_member_ids: { [PERSONAL]: crypto.randomUUID(), [TEAM]: crypto.randomUUID() } });
  assert.equal(await send(core.deletionEvent(d)), 202);
  await until(() => task(d.id)?.status === 'confirmed');

  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id = ?', u.user.id), 0, 'the account is erased');
  assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', u.wsId), 0, 'the personal workspace is erased');
  assert.equal(n('SELECT COUNT(*) AS n FROM pages WHERE id = ?', plans), 0, 'the only page that named the file is erased');
  await settled();
  const left = db.prepare('SELECT workspace_id, page_id, created_by, detached_at, name FROM files WHERE id = ?').get(f.id);
  assert.equal(left, undefined, `nothing names the file any more and nobody can open it, yet its row stays: ${JSON.stringify(left)}`);
  assert.equal(fs.existsSync(f.path), false, 'and its content is still stored');
});

test('core order: a file kept earlier that only a page of the erased personal workspace names goes with it; one a page elsewhere also shows stays', async () => {
  const { u, sub, PERSONAL, TEAM, team } = await withPersonalAndSoloTeam('Rosa');
  const other = await app.signUp('Sam');
  const nb = (await app.call('POST', `/workspaces/${other.wsId}/notebooks`, other.token, { name: 'Theirs', visibility: 'shared' })).data.id as string;
  const sec = (await app.call('POST', `/notebooks/${nb}/sections`, other.token, { name: 'Sec' })).data.id as string;
  const theirPage = (await app.call('POST', `/sections/${sec}/pages`, other.token, { title: 'A page that stays' })).data.id as string;
  const page = (db.prepare("SELECT p.id FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks b ON b.id = s.notebook_id WHERE b.workspace_id = ? AND p.title = 'Diary'").get(u.wsId) as { id: string }).id;
  // Files kept earlier (no page, no workspace, the mark), uploaded by the other person and marked directly; how files
  // get the mark is covered in tests/account-deletion-files.test.ts.
  const keptEarlier = async () => {
    const r = await fetch(`${app.origin}/api/uploads`, {
      method: 'POST',
      headers: { authorization: `Bearer ${other.token}`, 'content-type': 'application/octet-stream', 'x-filename': 'note.txt' },
      body: new Uint8Array(Buffer.from(`file ${crypto.randomUUID()}`)),
    });
    assert.equal(r.status, 200, 'upload');
    const data = (await r.json()) as { id: string; url: string };
    db.prepare('UPDATE files SET detached_at = ? WHERE id = ? AND workspace_id IS NULL AND page_id IS NULL').run(ts(), data.id);
    return { id: data.id, url: data.url, path: await storedPath(data.id) };
  };
  const onlyThere = await keptEarlier();
  const alsoElsewhere = await keptEarlier();
  await writeOn(page, `${onlyThere.url} ${alsoElsewhere.url}`);
  await writeOn(theirPage, `copied here ${alsoElsewhere.url}`);
  coreClosedPersonalOrg(sub, u.user.id, PERSONAL, u.wsId, TEAM, team);

  const d = core.addDeletion(sub, { former_member_ids: { [PERSONAL]: crypto.randomUUID(), [TEAM]: crypto.randomUUID() } });
  assert.equal(await send(core.deletionEvent(d)), 202);
  await until(() => task(d.id)?.status === 'confirmed');

  assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', u.wsId), 0, 'the personal workspace is erased');
  assert.equal(n('SELECT COUNT(*) AS n FROM files WHERE id = ?', onlyThere.id), 0, 'nothing that is left names it: gone');
  assert.equal(n('SELECT COUNT(*) AS n FROM files WHERE id = ? AND detached_at IS NOT NULL', alsoElsewhere.id), 1, 'still shown elsewhere: stays');
  await settled();
  assert.equal(fs.existsSync(onlyThere.path), false);
  assert.equal(fs.existsSync(alsoElsewhere.path), true);
  assert.equal((await app.fetchFile(alsoElsewhere.url, other)).status, 200, 'and opens through the page that stays');
});

test('REVIEW 675-1 core order: a flow history entry that cannot be unpacked does not stop the erasure; a kept file a task of the erased workspace names still goes', async () => {
  const { u, sub, PERSONAL, TEAM, team } = await withPersonalAndSoloTeam('Wanda');
  // A file kept earlier (somebody else's upload, marked directly), named only by a task of the workspace that goes.
  const other = await app.signUp('Xavi');
  const r = await fetch(`${app.origin}/api/uploads`, {
    method: 'POST',
    headers: { authorization: `Bearer ${other.token}`, 'content-type': 'application/octet-stream', 'x-filename': 'note.txt' },
    body: new Uint8Array(Buffer.from(`file ${crypto.randomUUID()}`)),
  });
  assert.equal(r.status, 200, 'upload');
  const kept = (await r.json()) as { id: string; url: string };
  db.prepare('UPDATE files SET detached_at = ? WHERE id = ? AND workspace_id IS NULL AND page_id IS NULL').run(ts(), kept.id);
  assert.equal((await app.call('POST', `/workspaces/${u.wsId}/tasks`, u.token, { title: `see ${kept.url}` })).status, 200);
  // A flow graph in the personal workspace whose history has an entry that is not gzip.
  const g = await app.call('POST', `/workspaces/${u.wsId}/flow/graphs`, u.token, { name: 'Graph', description: '' });
  assert.equal(g.status, 200, JSON.stringify(g.data));
  const b = await app.call('POST', `/flow/graphs/${g.data.id}/batch`, u.token, { ops: [{ op: 'create_node', ref: '$n', node: { name: 'Service', type: 'service', description: 'x' } }] });
  assert.equal(b.status, 200, JSON.stringify(b.data));
  assert.ok(db.prepare('UPDATE flow_revisions SET snapshot = ? WHERE graph_id = ?').run(Buffer.from('not gzip at all'), g.data.id).changes > 0, 'a history entry with a snapshot');
  coreClosedPersonalOrg(sub, u.user.id, PERSONAL, u.wsId, TEAM, team);

  const d = core.addDeletion(sub, { former_member_ids: { [PERSONAL]: crypto.randomUUID(), [TEAM]: crypto.randomUUID() } });
  assert.equal(await send(core.deletionEvent(d)), 202);
  try {
    await until(() => task(d.id)?.status === 'confirmed');
  } finally {
    // Not to disturb later tests: while the entry is there, every file search fails.
    db.prepare('DELETE FROM flow_revisions WHERE graph_id = ?').run(g.data.id);
  }
  assert.equal(n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', u.wsId), 0, 'the personal workspace is erased');
  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id = ?', u.user.id), 0, 'the account is erased');
  assert.equal(n('SELECT COUNT(*) AS n FROM files WHERE id = ?', kept.id), 0, 'the kept file only the erased workspace named is gone: the collection went on past the damaged entry');
});
