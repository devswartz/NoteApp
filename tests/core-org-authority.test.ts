// The identity core as the authority for workspaces, memberships and roles (docs/design/core-org-authority.md), end
// to end against the mock core (tests/fixtures/mockCore.ts + mockCoreDirectory.ts): the WORKSPACE_AUTHORITY flag, the
// notivelo-core service token (private_key_jwt), the delta sweep (pages, sync token, 410 → full read, orgs_complete),
// the webhook inbox (file secrets, rotation, de-duplication), shadow compare, core mode (rebuild, point lookup with
// TTL, role mapping, removal, Q7, auto-create Q12), the cutover helpers and the rollback to local; plus the mock's
// write semantics (Idempotency-Key, If-Match, §4.1 matrix).
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { startMockCore, type MockCore } from './fixtures/mockCore.ts';

const PUBLIC = 'http://localhost:5173';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nv-core-authority-'));
const KEY_FILE = path.join(tmp, 'notivelo-core.key');
const SECRET_FILE = path.join(tmp, 'core_webhook_secret');
const SECRET = crypto.randomBytes(32).toString('hex');

let core: MockCore;
let app: TestApp;
let db: typeof import('../server/db.ts').db;
let alice: TestUser, bob: TestUser, carol: TestUser, dave: TestUser;
let W: string; // alice's workspace, mapped to the core org with the same id (a kept-id team org)
const DANA = crypto.randomUUID(); // a core member who never signed in to Notivelo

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
  alice = await app.signUp('Alice'); // the first account: instance admin
  bob = await app.signUp('Bob');
  carol = await app.signUp('Carol');
  dave = await app.signUp('Dave');
  // As the v1.1 import left them: sub = users.id, team org id = workspace id.
  for (const u of [alice, bob, carol, dave]) db.prepare('UPDATE users SET external_sub = ? WHERE id = ?').run(u.user.id, u.user.id);
  W = alice.wsId;
  db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, mapped_by) VALUES (?, ?, 'Alpha', ?, 'team', 'kept')").run(W, W, new Date().toISOString());
  process.env.AUTH_MODE = 'oidc';
  // The core's view of W: Alice owner, Bob member, Dana (no Notivelo account) member.
  core.directory.upsertOrg({ id: W, name: 'Alpha', kind: 'team' });
  core.directory.setMember(W, alice.user.id, { org_role: 'owner', display_name: 'Alice A' });
  core.directory.setMember(W, bob.user.id, { org_role: 'member', display_name: 'Bob B' });
  core.directory.setMember(W, DANA, { org_role: 'member', display_name: 'Dana D' });
});
after(async () => {
  await app.close();
  await core.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const setMode = (mode: string | null) => app.call('PUT', '/admin/workspace-authority', alice.token, { mode });
const member = (ws: string, userId: string) => db.prepare('SELECT role, via_org, membership_version FROM workspace_members WHERE workspace_id = ? AND user_id = ?').get(ws, userId) as { role: string; via_org: string | null; membership_version: number | null } | undefined;
const cached = (sub: string, org: string) => db.prepare('SELECT status, org_role, membership_version, display_name FROM core_memberships WHERE sub = ? AND org_id = ?').get(sub, org) as { status: string; org_role: string; membership_version: number; display_name: string | null } | undefined;
const hook = (ev: Parameters<MockCore['webhookEvent']>[0], secrets: string | string[] = SECRET, opt: { signature?: string } = {}) =>
  core.sendWebhook(`${app.origin}/api/core/webhooks`, secrets, core.webhookEvent(ev), opt);
const sweep = async () => (await import('../server/identity/orgSync.ts')).runDeltaSweep();
const inbox = async () => (await import('../server/identity/webhookInbox.ts')).processInbox();
async function until(fn: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}

test('local is the default; shadow/core are refused without the notivelo-core key; local reads nothing from the core', async () => {
  const st = await app.call('GET', '/admin/workspace-authority', alice.token);
  assert.equal(st.status, 200);
  assert.equal(st.data.mode, 'local');
  assert.equal(st.data.problem, null);
  const { resetServiceKeyCache } = await import('../server/identity/serviceToken.ts');
  process.env.CORE_SERVICE_KEY_FILE = path.join(tmp, 'missing.key');
  resetServiceKeyCache();
  const refused = await setMode('shadow');
  assert.equal(refused.status, 409);
  assert.equal(refused.data.code, 'authority_unavailable');
  assert.ok(!JSON.stringify(refused.data).includes('BEGIN'), 'no key material in answers');
  process.env.CORE_SERVICE_KEY_FILE = KEY_FILE;
  resetServiceKeyCache();
  assert.equal((await app.call('PUT', '/admin/workspace-authority', bob.token, { mode: 'core' })).status, 403, 'admins only');
  assert.equal((await setMode('sideways')).status, 400);
  const calls = core.apiCalls.length;
  assert.deepEqual(await sweep(), { changes: 0, full: false });
  assert.equal(core.apiCalls.length, calls);
});

test('service token: notivelo-core with private_key_jwt, reused, and a 401 gets one new token then fails closed', async () => {
  // shadow/core use the notivelo-core key; local keeps today's client_secret_basic token even with the key file present.
  assert.equal((await setMode('shadow')).status, 200);
  const { fetchOrg } = await import('../server/identity/coreDirectory.ts');
  const { CoreError } = await import('../server/identity/core.ts');
  const t0 = core.tokenCalls.count;
  const o = await fetchOrg(W);
  assert.equal(o?.name, 'Alpha');
  assert.equal(core.tokenCalls.count, t0 + 1, 'one token request');
  await fetchOrg(W);
  assert.equal(core.tokenCalls.count, t0 + 1, 'the token is reused');
  core.fail401.next = 1;
  assert.equal((await fetchOrg(W))?.id, W, 'one 401: a new token and one retry');
  assert.equal(core.tokenCalls.count, t0 + 2);
  core.fail401.next = 2;
  await assert.rejects(fetchOrg(W), (e: unknown) => e instanceof CoreError && e.status === 401);
  core.fail401.next = 0;
  assert.equal(await fetchOrg(crypto.randomUUID()), null, '404 = not visible');
});

test('shadow: the sweep fills core_memberships only; access checks are compared and differences logged', async () => {
  const r = await setMode('shadow');
  assert.equal(r.status, 200);
  assert.equal(r.data.mode, 'shadow');
  const s = await sweep();
  assert.ok(s.changes >= 3 && s.full, JSON.stringify(s));
  assert.equal(cached(bob.user.id, W)?.org_role, 'member');
  assert.equal(cached(DANA, W)?.display_name, 'Dana D');
  const token = db.prepare("SELECT sync_token, last_full_at FROM core_sync_state WHERE name = 'memberships'").get() as { sync_token: string; last_full_at: string };
  assert.equal(token.sync_token, core.directory.currentToken());
  assert.ok(token.last_full_at);
  assert.equal(member(W, bob.user.id), undefined, 'shadow never changes local access');
  // Bob asks for W: local says no, the core says member → core_only. Alice agrees on both sides → nothing.
  assert.ok([403, 404].includes((await app.call('GET', `/workspaces/${W}/members`, bob.token)).status));
  assert.equal((await app.call('GET', `/workspaces/${W}/members`, alice.token)).status, 200);
  await until(() => !!db.prepare("SELECT 1 FROM workspace_authority_mismatches WHERE workspace_id = ? AND user_id = ? AND kind = 'core_only'").get(W, bob.user.id));
  assert.equal(Number((db.prepare('SELECT COUNT(*) AS n FROM workspace_authority_mismatches WHERE user_id = ?').get(alice.user.id) as { n: number }).n), 0);
  const st = await app.call('GET', '/admin/workspace-authority', alice.token);
  assert.equal(st.data.mismatches.core_only, 1);
});

test('delta: incremental, a refused token (410) → full read from s_0 that ends unlisted rows, orgs_complete:false → orgs re-read', async () => {
  core.directory.setMember(W, bob.user.id, { org_role: 'admin' });
  const s = await sweep();
  assert.equal(s.full, false);
  assert.equal(cached(bob.user.id, W)?.org_role, 'admin');
  // A row the core no longer lists (e.g. an org Notivelo lost) ends at the next full read.
  db.prepare("INSERT INTO core_memberships (sub, org_id, status, org_role, roles, membership_version, synced_at) VALUES ('ghost-sub', ?, 'active', 'member', '[]', 1, '2000-01-01T00:00:00.000Z')").run(W);
  core.directory.state.minToken = 1e9;
  const full = await sweep();
  core.directory.state.minToken = 0;
  assert.equal(full.full, true);
  assert.equal(cached('ghost-sub', W)?.status, 'ended');
  assert.equal(cached(bob.user.id, W)?.status, 'active', 'listed rows stay');
  // The orgs[] list was cut: every mapped org is re-read with GET /v1/orgs/{id}.
  core.directory.state.orgsCap = 0;
  core.directory.upsertOrg({ id: W, name: 'Alpha 2' });
  const calls = core.apiCalls.length;
  await sweep();
  core.directory.state.orgsCap = 1000;
  assert.ok(core.apiCalls.slice(calls).includes(`/v1/orgs/${W}`), core.apiCalls.slice(calls).join(' '));
  assert.equal((db.prepare('SELECT org_name FROM org_workspaces WHERE org_id = ?').get(W) as { org_name: string }).org_name, 'Alpha 2');
  assert.notEqual((db.prepare('SELECT name FROM workspaces WHERE id = ?').get(W) as { name: string }).name, 'Alpha 2', 'shadow: the workspace name stays local');
});

test('webhook inbox: file secret, rotation (.next), de-duplication on id, 2xx at once, then applied by the worker', async () => {
  assert.equal(await hook({ type: 'membership.removed', subject: bob.user.id, org: W, data: { membership_version: 99, reason: 'removed' } }, SECRET, { signature: 't=1,v1=00' }), 401);
  assert.equal(await hook({ type: 'membership.removed', subject: bob.user.id, org: W, data: {} }, 'not-the-secret'), 401);
  const removed = core.directory.endMember(W, bob.user.id);
  const ev = core.webhookEvent({ type: 'membership.removed', subject: bob.user.id, org: W, data: { membership_version: removed.version, reason: 'removed' } });
  assert.equal(await core.sendWebhook(`${app.origin}/api/core/webhooks`, SECRET, ev), 202);
  assert.equal(await core.sendWebhook(`${app.origin}/api/core/webhooks`, SECRET, ev), 200, 'the same id again: a duplicate');
  await inbox();
  assert.equal(cached(bob.user.id, W)?.status, 'ended');
  assert.equal((db.prepare('SELECT status FROM core_webhook_events WHERE id = ?').get(ev.id) as { status: string }).status, 'applied');
  // Rotation: the new secret in core_webhook_secret.next; the core signs v1=<new>,v1=<old>, or only <new> later.
  const next = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(`${SECRET_FILE}.next`, next);
  (await import('../server/identity/webhookSecrets.ts')).resetWebhookSecrets();
  const added = core.directory.setMember(W, bob.user.id, { org_role: 'member' });
  assert.equal(await hook({ type: 'membership.added', subject: bob.user.id, org: W, data: { membership_version: added.version } }, [next]), 202);
  await inbox();
  assert.equal(cached(bob.user.id, W)?.status, 'active');
  assert.equal(member(W, bob.user.id), undefined, 'shadow: still not a local member');
  // Unknown types: 202 and ignored; app.webhook_test: queued, ignored.
  assert.equal(await hook({ type: 'something.new', subject: 'x', data: {} }), 202);
  const test1 = core.webhookEvent({ type: 'app.webhook_test', subject: 'notivelo', data: {} });
  assert.equal(await core.sendWebhook(`${app.origin}/api/core/webhooks`, SECRET, test1), 202);
  await inbox();
  assert.equal((db.prepare('SELECT status FROM core_webhook_events WHERE id = ?').get(test1.id) as { status: string }).status, 'ignored');
});

test('cutover: snapshot, rebuild check (counts only), rebuild; then core mode lists core-only members by display name', async () => {
  const { snapshotPreCore, rebuildCheck } = await import('../server/identity/cutover.ts');
  const snap = await snapshotPreCore();
  assert.ok(snap.rows >= 4);
  await assert.rejects(snapshotPreCore(), /already holds/);
  const check = await rebuildCheck();
  assert.equal(check.applied, false);
  assert.equal(check.onlyInRebuild, 1, JSON.stringify(check)); // Bob
  assert.equal(check.onlyInSnapshot, 0);
  assert.deepEqual(check.differingWorkspaces, [W]);
  assert.ok(!JSON.stringify(check).includes('@'));
  assert.equal(member(W, bob.user.id), undefined, 'the check rolls nothing in');
  assert.equal((await setMode('core')).data.mode, 'core');
  const leftSeq = () => (db.prepare("SELECT seq FROM feed_access WHERE user_id = ? AND scope_kind = 'left' AND scope_id = ?").get(alice.user.id, W) as { seq: number } | undefined)?.seq ?? null;
  const leftBefore = leftSeq();
  const applied = await rebuildCheck({ apply: true });
  assert.equal(applied.applied, true);
  // A diff, not delete-then-insert: Alice's unchanged row tells the change feed nothing (no 'left', so native apps
  // don't forget the workspace).
  assert.equal(leftSeq(), leftBefore, 'no left row for a member the rebuild kept');
  assert.equal(member(W, bob.user.id)?.role, 'member');
  assert.equal(member(W, bob.user.id)?.via_org, W);
  assert.equal(member(W, alice.user.id)?.role, 'owner');
  const list = await app.call('GET', `/workspaces/${W}/members`, alice.token);
  assert.equal(list.status, 200);
  const dana = list.data.members.find((m: { coreOnly?: boolean }) => m.coreOnly);
  const { sub: danaSub, membershipVersion: danaVersion, displayName: danaDisplay, ...danaRest } = dana;
  assert.equal(danaDisplay, 'Dana D');
  assert.deepEqual(danaRest, { id: null, email: null, name: 'Dana D', color: '#9ca3af', role: 'member', coreOnly: true });
  assert.equal(danaSub, DANA, 'core-only members carry their sub (N3: member routes take sub:<sub>)');
  assert.equal(typeof danaVersion, 'number');
});

test('core: role changes, org rename, removal via webhooks; point lookup on a stale row; Q7 owners-only for admins', async () => {
  // membership.role_changed → point lookup → guest = viewer.
  const v = core.directory.setMember(W, bob.user.id, { org_role: 'guest' });
  assert.equal(await hook({ type: 'membership.role_changed', subject: bob.user.id, org: W, data: { membership_version: v.version } }), 202);
  await inbox();
  assert.equal(member(W, bob.user.id)?.role, 'viewer');
  assert.equal((await app.call('GET', '/workspaces', bob.token)).data.find((w: { id: string }) => w.id === W).role, 'viewer');
  // Carol becomes an admin at the core (the sweep brings her in).
  core.directory.setMember(W, carol.user.id, { org_role: 'admin' });
  await sweep();
  assert.equal(member(W, carol.user.id)?.role, 'admin');
  // Q7: an admin may not make admins in core mode; member ↔ viewer is fine.
  const q7 = await app.call('PATCH', `/workspaces/${W}/members/${bob.user.id}`, carol.token, { role: 'admin' });
  assert.equal(q7.status, 403);
  assert.equal(q7.data.code, 'forbidden_role');
  // N3: membership writes go to the core with the web session's user token; a password/native token can't.
  const noSession = await app.call('PATCH', `/workspaces/${W}/members/${bob.user.id}`, carol.token, { role: 'member' });
  assert.equal(noSession.status, 409);
  assert.equal(noSession.data.code, 'manage_at_core', 'native/password sessions manage at the core (ADR-081)');
  // org.updated → GET /v1/orgs/{id} → the name becomes the workspace name.
  const o = core.directory.upsertOrg({ id: W, name: 'Beta' });
  assert.equal(await hook({ type: 'org.updated', subject: W, org: W, data: { org_version: o.version, fields: ['name'] } }), 202);
  await inbox();
  assert.equal((db.prepare('SELECT name FROM workspaces WHERE id = ?').get(W) as { name: string }).name, 'Beta');
  // membership.removed → applyMembershipEnded at once.
  const gone = core.directory.endMember(W, carol.user.id);
  assert.equal(await hook({ type: 'membership.removed', subject: carol.user.id, org: W, data: { membership_version: gone.version, reason: 'removed' } }), 202);
  await inbox();
  assert.equal(member(W, carol.user.id), undefined);
  // A stale row (older than the TTL) is checked with GET /v1/orgs/{org}/members/{sub} on next use; 404 removes it.
  core.directory.endMember(W, bob.user.id); // no webhook: only the lookup can notice
  db.prepare("UPDATE workspace_members SET synced_at = '2000-01-01T00:00:00.000Z' WHERE workspace_id = ? AND user_id = ?").run(W, bob.user.id);
  const calls = core.apiCalls.length;
  const res = await app.call('GET', `/workspaces/${W}/members`, bob.token);
  assert.ok(core.apiCalls.slice(calls).includes(`/v1/orgs/${W}/members/${bob.user.id}`));
  assert.ok([403, 404].includes(res.status), String(res.status));
  assert.equal(member(W, bob.user.id), undefined);
  // Sign-in (?sub=) brings him back when the core says so.
  core.directory.setMember(W, bob.user.id, { org_role: 'member' });
  const { syncMembershipsForSub } = await import('../server/identity/memberships.ts');
  await syncMembershipsForSub(bob.user.id, bob.user.id);
  assert.equal(member(W, bob.user.id)?.role, 'member');
});

test('core: auto-create for unmapped visible team orgs (Q12); never for ignored orgs, personal orgs or a taken id', async () => {
  const X = crypto.randomUUID();
  core.directory.upsertOrg({ id: X, name: 'Gamma', kind: 'team' });
  core.directory.setMember(X, dave.user.id, { org_role: 'member' });
  core.directory.setMember(X, carol.user.id, { org_role: 'owner' });
  const Y = crypto.randomUUID();
  db.prepare("INSERT INTO core_ignored_orgs (org_id, reason, created_at) VALUES (?, 'leftover kept-id org', ?)").run(Y, new Date().toISOString());
  core.directory.upsertOrg({ id: Y, name: 'Ignored', kind: 'team' });
  core.directory.setMember(Y, carol.user.id, { org_role: 'owner' });
  const P = crypto.randomUUID();
  core.directory.upsertOrg({ id: P, name: 'Personal', kind: 'personal' });
  core.directory.setMember(P, carol.user.id, { org_role: 'owner' });
  core.directory.upsertOrg({ id: dave.wsId, name: 'Same id', kind: 'team' }); // dave's unmapped workspace id
  core.directory.setMember(dave.wsId, dave.user.id, { org_role: 'owner' });
  await sweep();
  const map = db.prepare('SELECT workspace_id, mapped_by, kind FROM org_workspaces WHERE org_id = ?').get(X) as { workspace_id: string; mapped_by: string; kind: string };
  assert.deepEqual(map, { workspace_id: X, mapped_by: 'auto', kind: 'team' });
  assert.equal((db.prepare('SELECT name FROM workspaces WHERE id = ?').get(X) as { name: string }).name, 'Gamma');
  assert.equal(member(X, carol.user.id)?.role, 'owner');
  assert.equal(member(X, dave.user.id)?.role, 'member');
  for (const id of [Y, P]) assert.equal(db.prepare('SELECT 1 FROM workspaces WHERE id = ?').get(id), undefined, id);
  assert.equal(db.prepare('SELECT 1 FROM org_workspaces WHERE org_id = ?').get(dave.wsId), undefined);
  assert.ok(db.prepare("SELECT 1 FROM workspace_authority_mismatches WHERE kind = 'workspace_id_taken' AND workspace_id = ?").get(dave.wsId));
});

test('full diff: local vs core, counts and workspace ids only', async () => {
  const { fullDiff } = await import('../server/identity/cutover.ts');
  const d = await fullDiff();
  assert.ok(d.workspaces >= 5);
  const w = d.differing.find((x) => x.workspaceId === W)!;
  assert.equal(w.coreOnlyNoAccount, 1, JSON.stringify(w)); // Dana
  assert.equal(w.localOnly, 0);
  assert.ok(d.totals.notVisible >= 1, 'personal workspaces not imported yet are not visible');
  const text = JSON.stringify(d);
  assert.ok(!text.includes('@') && !text.includes('Dana') && !text.includes(DANA));
});

test('rollback: core → local keeps the tables; the member route works as before', async () => {
  const r = await setMode('local');
  assert.equal(r.data.mode, 'local');
  assert.equal(member(W, bob.user.id)?.role, 'member', 'the cache is the local truth again');
  assert.equal((await app.call('DELETE', `/workspaces/${W}/members/${bob.user.id}`, alice.token)).status, 200);
  assert.equal(member(W, bob.user.id), undefined);
  // local: a core event changes nothing locally (the inbox is not used).
  const calls = core.apiCalls.length;
  assert.deepEqual(await sweep(), { changes: 0, full: false });
  assert.equal(core.apiCalls.length, calls);
  assert.equal((await setMode('shadow')).data.mode, 'shadow', 'and forward again');
  assert.equal((await setMode(null)).data.mode, 'local');
});

test('mock core writes: Idempotency-Key required and replayed, If-Match 428/412, the §4.1 matrix and last_owner', async () => {
  const X = crypto.randomUUID();
  core.directory.upsertOrg({ id: X, name: 'Writes', kind: 'team' });
  core.directory.setMember(X, carol.user.id, { org_role: 'owner' });
  core.directory.setMember(X, dave.user.id, { org_role: 'admin' });
  core.directory.setMember(X, bob.user.id, { org_role: 'member' });
  const call = (sub: string, method: string, p: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${core.coreApi}${p}`, { method, headers: { authorization: `Bearer ${core.userCoreToken(sub)}`, 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  assert.equal((await call(carol.user.id, 'PATCH', `/orgs/${X}`, { name: 'N' })).status, 400, 'no Idempotency-Key');
  assert.equal((await call(carol.user.id, 'PATCH', `/orgs/${X}`, { name: 'N' }, { 'idempotency-key': 'notivelo:a' })).status, 428);
  const stale = await call(carol.user.id, 'PATCH', `/orgs/${X}`, { name: 'N' }, { 'idempotency-key': 'notivelo:b', 'if-match': '"0"' });
  assert.equal(stale.status, 412);
  const v = (await stale.json()).current_version;
  const ok = await call(carol.user.id, 'PATCH', `/orgs/${X}`, { name: 'N' }, { 'idempotency-key': 'notivelo:c', 'if-match': `"${v}"` });
  assert.equal(ok.status, 200);
  const again = await call(carol.user.id, 'PATCH', `/orgs/${X}`, { name: 'N' }, { 'idempotency-key': 'notivelo:c', 'if-match': `"${v}"` });
  assert.equal(again.status, 200);
  assert.equal(again.headers.get('idempotent-replayed'), 'true');
  assert.equal((await call(carol.user.id, 'PATCH', `/orgs/${X}`, { name: 'M' }, { 'idempotency-key': 'notivelo:c', 'if-match': `"${v + 1}"` })).status, 422);
  // An admin can't make admins; an owner can. The last owner can't leave.
  const bobV = core.directory.members.get(`${X}|${bob.user.id}`)!.version;
  assert.equal((await call(dave.user.id, 'PATCH', `/orgs/${X}/members/${bob.user.id}`, { org_role: 'admin', roles: [] }, { 'idempotency-key': 'notivelo:d', 'if-match': `"${bobV}"` })).status, 403);
  assert.equal((await call(carol.user.id, 'PATCH', `/orgs/${X}/members/${bob.user.id}`, { org_role: 'admin', roles: [] }, { 'idempotency-key': 'notivelo:e', 'if-match': `"${bobV}"` })).status, 200);
  const carolV = core.directory.members.get(`${X}|${carol.user.id}`)!.version;
  const last = await call(carol.user.id, 'DELETE', `/orgs/${X}/members/me`, undefined, { 'idempotency-key': 'notivelo:f', 'if-match': `"${carolV}"` });
  assert.equal(last.status, 409);
  assert.equal((await last.json()).code, 'last_owner');
  // A user token on a read is refused; a non-member gets 404.
  assert.equal((await call(carol.user.id, 'GET', `/orgs/${X}`)).status, 401);
  assert.equal((await call(alice.user.id, 'PATCH', `/orgs/${X}`, { name: 'Z' }, { 'idempotency-key': 'notivelo:g', 'if-match': '"1"' })).status, 404);
  const created = await call(carol.user.id, 'POST', '/orgs', { name: 'New team' }, { 'idempotency-key': 'notivelo:h' });
  assert.equal(created.status, 201);
  assert.match(created.headers.get('location') ?? '', /^\/v1\/orgs\//);
});
