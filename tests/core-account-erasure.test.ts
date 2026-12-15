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
});
