// N3: the identity core is the authority for workspace and membership writes (docs/design/core-org-authority.md
// "Writes"), end to end against the mock core (tests/fixtures/mockCore.ts + mockCoreDirectory.ts): the BFF's
// user-bound /v1 token (both resources at sign-in, refresh with resource=<core>/v1, single-flight per session,
// invalid_target → 401 reauth_required → silent re-authorisation), every core-first write route (create, rename,
// delete 409 manage_at_core, invite, list/resend/revoke, role with If-Match and Q7, remove, leave, transfer), the
// Idempotency-Key and core_write_log, the spec §4 error mapping (412, 503), accept-pending and invite extras after
// sign-in, the personal workspace of a new core user, the native fields and capabilities, the org.closed retention
// job, and the rollback drill core → shadow → local.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { Browser, startMockCore, type MockCore, type MockAccount } from './fixtures/mockCore.ts';

const PUBLIC = 'http://localhost:5173';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nv-core-writes-'));
const KEY_FILE = path.join(tmp, 'notivelo-core.key');
const SECRET_FILE = path.join(tmp, 'core_webhook_secret');

let core: MockCore;
let app: TestApp;
let db: typeof import('../server/db.ts').db;
let admin: TestUser;
let owner: MockAccount, mia: MockAccount, ivan: MockAccount, early: MockAccount;
const PERSONAL_OWNER = crypto.randomUUID(); // the owner's core personal org (P0 minted it)
const PERSONAL_MIA = crypto.randomUUID();

before(async () => {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  fs.writeFileSync(KEY_FILE, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  const jwk = { ...(crypto.createPublicKey(privateKey).export({ format: 'jwk' }) as Record<string, string>), kid: 'notivelo-core-2026-12', alg: 'ES256', use: 'sig' };
  fs.writeFileSync(SECRET_FILE, `${crypto.randomBytes(32).toString('hex')}\n`);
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
    CORE_ORGS_WRITE: '1',
  });
  app = await startTestApp();
  db = (await import('../server/db.ts')).db;
  admin = await app.signUp('Admin'); // instance admin (flips the flag)
  process.env.AUTH_MODE = 'oidc';
  owner = core.addAccount({ email: `owner-${crypto.randomUUID().slice(0, 8)}@church.example`, name: 'Olivia Owner' });
  mia = core.addAccount({ email: `mia-${crypto.randomUUID().slice(0, 8)}@church.example`, name: 'Mia Member' });
  ivan = core.addAccount({ email: `ivan-${crypto.randomUUID().slice(0, 8)}@church.example`, name: 'Ivan Invitee' });
  early = core.addAccount({ email: `early-${crypto.randomUUID().slice(0, 8)}@church.example`, name: 'Early Bird' });
  core.directory.upsertOrg({ id: PERSONAL_OWNER, kind: 'personal', name: 'Personal' });
  core.directory.setMember(PERSONAL_OWNER, owner.sub, { org_role: 'owner', display_name: 'Olivia Owner' });
  core.directory.upsertOrg({ id: PERSONAL_MIA, kind: 'personal', name: 'Personal' });
  core.directory.setMember(PERSONAL_MIA, mia.sub, { org_role: 'owner', display_name: 'Mia Member' });
});
after(async () => {
  await app.close();
  await core.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const setMode = (mode: string | null) => app.call('PUT', '/admin/workspace-authority', admin.token, { mode });
const browserFor = () => new Browser({ [PUBLIC]: app.origin });

async function webLogin(email: string, ret = '/notes', b = browserFor(), extra = '') {
  const done = await b.navigate(`${PUBLIC}/api/auth/oidc/login?return=${encodeURIComponent(ret)}&login_hint=${encodeURIComponent(email)}${extra}`, (u) => u === `${PUBLIC}${ret}` || u.startsWith(`${PUBLIC}/login`));
  assert.equal(done.url, `${PUBLIC}${ret}`, `signed in as ${email.split('@')[0]}`);
  return b;
}

async function cookieCall(b: Browser, method: string, p: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await b.fetch(`${PUBLIC}/api${p}`, {
    method,
    headers: { 'content-type': 'application/json', origin: PUBLIC, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null, headers: res.headers };
}

const userOf = (sub: string) => (db.prepare('SELECT id FROM users WHERE external_sub = ?').get(sub) as { id: string } | undefined)?.id;
const memberRole = (ws: string, userId: string) => (db.prepare('SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?').get(ws, userId) as { role: string } | undefined)?.role;
const logRows = (action: string) => db.prepare('SELECT idempotency_key, workspace_id, core_status, result FROM core_write_log WHERE action = ? ORDER BY created_at').all(action) as { idempotency_key: string; workspace_id: string | null; core_status: number | null; result: string | null }[];
const dirMember = (org: string, sub: string) => core.directory.members.get(`${org}|${sub}`);
const authorizeUrl = async (b: Browser) => {
  const r = await b.fetch(`${PUBLIC}/api/auth/oidc/login?return=/notes`);
  return new URL(r.headers.get('location')!);
};

let ownerB: Browser, miaB: Browser;
let TEAM: string;

test('local: sign-in asks only for the app API; a session from now on has no core grant', async () => {
  const u = await authorizeUrl(browserFor());
  assert.deepEqual(u.searchParams.getAll('resource'), [core.audience]);
  assert.ok(!u.searchParams.get('scope')!.split(' ').includes('core:orgs.manage'));
  // Early Bird signs in before core writes are on: this session later needs a re-authorisation.
  earlyB = await webLogin(early.email);
  const cfg = await app.call('GET', '/auth/config');
  assert.equal(cfg.data.membershipAuthority, 'local');
  assert.equal(cfg.data.workspaceAuthority, 'local');
  assert.equal(cfg.data.coreApiUrl, null);
  assert.equal(cfg.data.coreWrites, false);
  assert.equal(cfg.data.oidc.coreApi, core.coreApi, 'the /v1 resource for native apps');
});
let earlyB: Browser;

test('core: capabilities, both resources at sign-in, and a new user gets the personal workspace with id = personal org id', async () => {
  assert.equal((await setMode('core')).status, 200);
  const cfg = await app.call('GET', '/auth/config');
  assert.equal(cfg.data.membershipAuthority, 'core');
  assert.equal(cfg.data.workspaceAuthority, 'core');
  assert.equal(cfg.data.coreApiUrl, core.coreApi);
  assert.equal(cfg.data.oidc.coreApi, core.coreApi);
  const wk = await (await fetch(`${app.origin}/.well-known/notivelo-auth`)).json();
  assert.equal(wk.membershipAuthority, 'core');
  assert.equal(cfg.data.coreWrites, true);
  const u = await authorizeUrl(browserFor());
  assert.deepEqual(u.searchParams.getAll('resource'), [core.audience, core.coreApi]);
  assert.ok(u.searchParams.get('scope')!.split(' ').includes('core:orgs.manage'));

  ownerB = await webLogin(owner.email);
  const ws = await cookieCall(ownerB, 'GET', '/workspaces');
  assert.equal(ws.status, 200);
  assert.equal(ws.data.length, 1, 'only the personal workspace (no random-id one)');
  assert.equal(ws.data[0].id, PERSONAL_OWNER);
  assert.equal(ws.data[0].orgId, PERSONAL_OWNER);
  assert.equal(ws.data[0].kind, 'personal');
  assert.equal(ws.data[0].role, 'owner');
  const map = db.prepare('SELECT kind, mapped_by FROM org_workspaces WHERE org_id = ?').get(PERSONAL_OWNER) as { kind: string; mapped_by: string };
  assert.equal(map.kind, 'personal');
  // Accept-pending ran after the sign-in (user-bound token, logged).
  assert.ok(core.directory.state.writes.includes('POST /v1/invitations/accept-pending'));
  assert.ok(logRows('accept_pending').some((r) => r.core_status === 200));
});

test('create a team workspace: POST /v1/orgs first, workspace id = org id, mapped_by created; the same Idempotency-Key replays', async () => {
  const key = crypto.randomUUID();
  const r = await cookieCall(ownerB, 'POST', '/workspaces', { name: 'Choir', icon: 'church' }, { 'idempotency-key': key });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  TEAM = r.data.id;
  assert.ok(core.directory.orgs.has(TEAM), 'the org exists at the core with the same id');
  assert.equal(dirMember(TEAM, owner.sub)?.org_role, 'owner');
  const map = db.prepare('SELECT workspace_id, kind, mapped_by FROM org_workspaces WHERE org_id = ?').get(TEAM) as { workspace_id: string; kind: string; mapped_by: string };
  assert.deepEqual(map, { workspace_id: TEAM, kind: 'team', mapped_by: 'created' });
  assert.equal(memberRole(TEAM, userOf(owner.sub)!), 'owner');
  const again = await cookieCall(ownerB, 'POST', '/workspaces', { name: 'Choir', icon: 'church' }, { 'idempotency-key': key });
  assert.equal(again.data.id, TEAM, 'a retry with the same key is the same workspace');
  assert.equal([...core.directory.orgs.values()].filter((o) => o.name === 'Choir').length, 1);
  const rows = logRows('create_workspace');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].idempotency_key, `notivelo:${key}`);
  assert.equal(rows[0].workspace_id, TEAM);
  const listed = (await cookieCall(ownerB, 'GET', '/workspaces')).data.find((w: { id: string }) => w.id === TEAM);
  assert.equal(listed.icon, 'church', 'icon stays local');
  assert.equal(listed.kind, 'team');
  assert.equal(typeof listed.orgVersion, 'number');
});

test('rename goes to the core with If-Match; icon is local; delete answers 409 manage_at_core with the core page', async () => {
  const r = await cookieCall(ownerB, 'PATCH', `/workspaces/${TEAM}`, { name: 'Choir & Band' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(core.directory.orgs.get(TEAM)!.name, 'Choir & Band');
  assert.equal((db.prepare('SELECT name FROM workspaces WHERE id = ?').get(TEAM) as { name: string }).name, 'Choir & Band');
  const writes = core.directory.state.writes.length;
  assert.equal((await cookieCall(ownerB, 'PATCH', `/workspaces/${TEAM}`, { iconColor: '#0ea5e9' })).status, 200);
  assert.equal(core.directory.state.writes.length, writes, 'icon colour: no core call');
  const del = await cookieCall(ownerB, 'DELETE', `/workspaces/${TEAM}`);
  assert.equal(del.status, 409);
  assert.equal(del.data.code, 'manage_at_core');
  assert.equal(del.data.url, `${core.issuer}/orgs/${TEAM}`);
  assert.ok(db.prepare('SELECT 1 FROM workspaces WHERE id = ?').get(TEAM), 'nothing deleted locally');
});

test('invite: the core invites (personal → 409 personal_org), the pending list comes from the core, extras wait in core_invite_grants', async () => {
  const personal = await cookieCall(ownerB, 'POST', `/workspaces/${PERSONAL_OWNER}/members`, { email: mia.email, role: 'member' });
  assert.equal(personal.status, 409);
  assert.equal(personal.data.code, 'personal_org');
  const team = await cookieCall(ownerB, 'POST', `/workspaces/${TEAM}/teams`, { name: 'Altos' });
  assert.equal(team.status, 200, JSON.stringify(team.data));
  const inv = await cookieCall(ownerB, 'POST', `/workspaces/${TEAM}/members`, { email: mia.email, role: 'member', teamIds: [team.data.id] }, { 'idempotency-key': crypto.randomUUID() });
  assert.equal(inv.status, 200, JSON.stringify(inv.data));
  assert.equal(inv.data.status, 'invited');
  const pending = [...core.directory.invitations.values()].filter((i) => i.org === TEAM && i.status === 'pending');
  assert.equal(pending.length, 1);
  assert.equal(pending[0].email, mia.email);
  assert.equal(pending[0].org_role, 'member');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM workspace_invites WHERE workspace_id = ?').get(TEAM) as { n: number }).n, 0, 'no local invite row');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM core_invite_grants WHERE workspace_id = ?').get(TEAM) as { n: number }).n, 1);
  const list = await cookieCall(ownerB, 'GET', `/workspaces/${TEAM}/members`);
  assert.deepEqual(list.data.invites.map((i: { email: string; role: string }) => [i.email, i.role]), [[mia.email, 'member']]);
  assert.equal(list.data.kind, 'team');
  // Resend = DELETE + POST: a new invitation; the extras move with it.
  const re = await cookieCall(ownerB, 'POST', `/workspaces/${TEAM}/invites/${encodeURIComponent(mia.email)}/resend`, {});
  assert.equal(re.status, 200, JSON.stringify(re.data));
  const after = [...core.directory.invitations.values()].filter((i) => i.org === TEAM && i.email === mia.email);
  assert.equal(after.filter((i) => i.status === 'pending').length, 1);
  assert.equal(after.filter((i) => i.status === 'revoked').length, 1);
  const g = db.prepare('SELECT invitation_id FROM core_invite_grants WHERE workspace_id = ?').get(TEAM) as { invitation_id: string };
  assert.equal(g.invitation_id, after.find((i) => i.status === 'pending')!.id);
  (globalThis as { altos?: string }).altos = team.data.id;
});

test('the invitee signs in: accept-pending joins, the reconcile adds the member, the extras are handed out', async () => {
  miaB = await webLogin(mia.email);
  const miaId = userOf(mia.sub)!;
  assert.equal(dirMember(TEAM, mia.sub)?.status, 'active');
  assert.equal(memberRole(TEAM, miaId), 'member');
  const altos = (globalThis as { altos?: string }).altos!;
  assert.ok(db.prepare('SELECT 1 FROM team_members WHERE team_id = ? AND user_id = ?').get(altos, miaId), 'team from the invitation');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM core_invite_grants WHERE workspace_id = ?').get(TEAM) as { n: number }).n, 0);
  // Mia's own personal workspace too.
  const ws = (await cookieCall(miaB, 'GET', '/workspaces')).data.map((w: { id: string }) => w.id).sort();
  assert.deepEqual(ws, [PERSONAL_MIA, TEAM].sort());
  // The members list carries sub and membershipVersion (native apps write at the core, ADR-081).
  const list = await cookieCall(ownerB, 'GET', `/workspaces/${TEAM}/members`);
  const m = list.data.members.find((x: { id: string }) => x.id === miaId);
  assert.equal(m.sub, mia.sub);
  assert.equal(typeof m.membershipVersion, 'number');
});

test('change role: PATCH at the core with If-Match; Q7 only owners make admins; a stale version answers 412', async () => {
  const miaId = userOf(mia.sub)!;
  const r = await cookieCall(ownerB, 'PATCH', `/workspaces/${TEAM}/members/${miaId}`, { role: 'admin' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(dirMember(TEAM, mia.sub)?.org_role, 'admin');
  assert.equal(memberRole(TEAM, miaId), 'admin');
  assert.equal(Number((db.prepare('SELECT membership_version FROM workspace_members WHERE workspace_id = ? AND user_id = ?').get(TEAM, miaId) as { membership_version: number }).membership_version), dirMember(TEAM, mia.sub)!.version);
  // Mia (admin) may not make or unmake admins (Q7): refused before the core is asked.
  const ownerId = userOf(owner.sub)!;
  const q7 = await cookieCall(miaB, 'PATCH', `/workspaces/${TEAM}/members/${ownerId}`, { role: 'admin' });
  assert.equal(q7.status, 403);
  assert.equal(q7.data.code, 'forbidden_role');
  // Someone changed Mia at the core meanwhile (version bump, we didn't hear): 412 → reload.
  core.directory.setMember(TEAM, mia.sub, { org_role: 'member' });
  const stale = await cookieCall(ownerB, 'PATCH', `/workspaces/${TEAM}/members/${miaId}`, { role: 'viewer' });
  assert.equal(stale.status, 412, JSON.stringify(stale.data));
  assert.equal(stale.data.code, 'version_conflict');
  // When the wanted state already holds, the 412 counts as done.
  core.directory.setMember(TEAM, mia.sub, { org_role: 'guest' });
  const settled = await cookieCall(ownerB, 'PATCH', `/workspaces/${TEAM}/members/${miaId}`, { role: 'viewer' });
  assert.equal(settled.status, 200, JSON.stringify(settled.data));
  assert.equal(memberRole(TEAM, miaId), 'viewer');
  assert.ok(logRows('role').length >= 3, 'every role change is in core_write_log');
});

test('503 from the core: 503 with Retry-After, nothing written locally', async () => {
  const miaId = userOf(mia.sub)!;
  core.directory.state.failWrites = 503;
  try {
    const r = await cookieCall(ownerB, 'PATCH', `/workspaces/${TEAM}/members/${miaId}`, { role: 'member' });
    assert.equal(r.status, 503);
    assert.equal(r.data.code, 'core_unavailable');
    assert.ok(Number(r.headers.get('retry-after')) > 0);
    assert.equal(memberRole(TEAM, miaId), 'viewer');
    const inv = await cookieCall(ownerB, 'POST', `/workspaces/${TEAM}/members`, { email: ivan.email, role: 'member' });
    assert.equal(inv.status, 503);
  } finally {
    core.directory.state.failWrites = 0;
  }
});

test('transfer ownership and leave; remove ends the membership through the one removal path', async () => {
  const miaId = userOf(mia.sub)!;
  const ownerId = userOf(owner.sub)!;
  const t = await cookieCall(ownerB, 'POST', `/workspaces/${TEAM}/transfer-ownership`, { userId: miaId, keepAs: 'admin' });
  assert.equal(t.status, 200, JSON.stringify(t.data));
  assert.equal(memberRole(TEAM, miaId), 'owner');
  assert.equal(memberRole(TEAM, ownerId), 'admin');
  // Olivia (now admin) leaves: DELETE …/members/me at the core.
  const leave = await cookieCall(ownerB, 'DELETE', `/workspaces/${TEAM}/members/${ownerId}`);
  assert.equal(leave.status, 200, JSON.stringify(leave.data));
  assert.equal(dirMember(TEAM, owner.sub)?.status, 'ended');
  assert.equal(dirMember(TEAM, owner.sub)?.reason, 'left');
  assert.equal(memberRole(TEAM, ownerId), undefined);
  // Mia (owner) invites Ivan, Ivan joins, Mia removes him.
  assert.equal((await cookieCall(miaB, 'POST', `/workspaces/${TEAM}/members`, { email: ivan.email, role: 'viewer' })).status, 200);
  await webLogin(ivan.email);
  const ivanId = userOf(ivan.sub)!;
  assert.equal(memberRole(TEAM, ivanId), 'viewer');
  const rm = await cookieCall(miaB, 'DELETE', `/workspaces/${TEAM}/members/${ivanId}`);
  assert.equal(rm.status, 200, JSON.stringify(rm.data));
  assert.equal(dirMember(TEAM, ivan.sub)?.reason, 'removed');
  assert.equal(memberRole(TEAM, ivanId), undefined);
  assert.equal(logRows('leave').length, 1);
  assert.equal(logRows('remove').length, 1);
  assert.equal(logRows('transfer').length, 1);
  // The last owner can't leave: the core says last_owner.
  const last = await cookieCall(miaB, 'DELETE', `/workspaces/${TEAM}/members/${miaId}`);
  assert.equal(last.status, 409);
  assert.equal(last.data.code, 'last_owner');
});

test('a core-only member (no Notivelo account) is listed by display name and addressed as sub:<sub>', async () => {
  const dana = crypto.randomUUID();
  core.directory.setMember(TEAM, dana, { org_role: 'member', display_name: 'Dana D' });
  await (await import('../server/identity/orgSync.ts')).runDeltaSweep();
  const list = await cookieCall(miaB, 'GET', `/workspaces/${TEAM}/members`);
  const d = list.data.members.find((m: { sub?: string }) => m.sub === dana);
  assert.equal(d.name, 'Dana D');
  assert.equal(d.displayName, 'Dana D');
  assert.equal(d.coreOnly, true);
  assert.equal(d.id, null);
  assert.equal(typeof d.membershipVersion, 'number');
  const r = await cookieCall(miaB, 'PATCH', `/workspaces/${TEAM}/members/sub:${dana}`, { role: 'viewer' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(dirMember(TEAM, dana)?.org_role, 'guest');
});

test('legacy invite links answer 410 "check your email"; native token writes answer 409 manage_at_core', async () => {
  const { upsertInvite } = await import('../server/workspaces.ts');
  const token = await upsertInvite(TEAM, `old-${crypto.randomUUID().slice(0, 6)}@example.com`, 'member', userOf(mia.sub)!);
  const info = await app.call('GET', `/invites/${token}`);
  assert.equal(info.status, 410);
  assert.equal(info.data.code, 'invite_moved');
  const native = core.accessToken(mia);
  const r = await app.call('PATCH', `/workspaces/${TEAM}`, native, { name: 'From native' });
  assert.equal(r.status, 409);
  assert.equal(r.data.code, 'manage_at_core');
  assert.match(r.data.error, /web app/);
  const inv = await app.call('POST', `/workspaces/${TEAM}/members`, native, { email: 'x@example.com', role: 'member' });
  assert.equal(inv.data.code, 'manage_at_core');
  const role = await app.call('PATCH', `/workspaces/${TEAM}/members/${userOf(mia.sub)}`, native, { role: 'member' });
  assert.equal(role.data.code, 'manage_at_core');
  assert.equal(core.directory.orgs.get(TEAM)!.name !== 'From native', true);
});

test('a session from before core writes: invalid_target → 401 reauth_required → silent re-authorisation, then the write works', async () => {
  const earlyId = userOf(early.sub)!;
  // Early Bird gets a team workspace made for them at the core, mapped by the sweep (auto-create, Q12).
  const ORG = crypto.randomUUID();
  core.directory.upsertOrg({ id: ORG, name: 'Early team' });
  core.directory.setMember(ORG, early.sub, { org_role: 'owner' });
  await (await import('../server/identity/orgSync.ts')).runDeltaSweep();
  assert.equal(memberRole(ORG, earlyId), 'owner');
  const r = await cookieCall(earlyB, 'PATCH', `/workspaces/${ORG}`, { name: 'Early birds' });
  assert.equal(r.status, 401, JSON.stringify(r.data));
  assert.equal(r.data.code, 'reauth_required');
  assert.equal((await cookieCall(earlyB, 'GET', '/me')).status, 200, 'the session itself is still good');
  const revocations = core.revocationCalls.count;
  await webLogin(early.email, `/w/${ORG}`, earlyB, '&silent=1');
  // The step-up extended the same grant: revoking the replaced session's refresh token would revoke the new one too.
  assert.equal(core.revocationCalls.count, revocations, 'a re-authorisation sends no revocation to the core');
  const again = await cookieCall(earlyB, 'PATCH', `/workspaces/${ORG}`, { name: 'Early birds' });
  assert.equal(again.status, 200, JSON.stringify(again.data));
  assert.equal(core.directory.orgs.get(ORG)!.name, 'Early birds');
});

test('single-flight: an app refresh and a core token refresh at once never present the same refresh token twice', async () => {
  const miaId = userOf(mia.sub)!;
  const { dropCoreUserToken } = await import('../server/identity/sessions.ts');
  for (const row of db.prepare('SELECT id FROM bff_sessions WHERE user_id = ? AND revoked_at IS NULL').all(userOf(owner.sub)!) as { id: string }[]) {
    // Both tokens lapse: the next calls need two refreshes of the same grant.
    db.prepare("UPDATE bff_sessions SET access_expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(row.id);
    dropCoreUserToken(row.id);
  }
  void miaId;
  const calls = await Promise.all([
    cookieCall(ownerB, 'GET', '/me'),
    cookieCall(ownerB, 'PATCH', `/workspaces/${PERSONAL_OWNER}`, { name: 'Olivia home' }),
    cookieCall(ownerB, 'GET', '/workspaces'),
    cookieCall(ownerB, 'PATCH', `/workspaces/${PERSONAL_OWNER}`, { name: 'Olivia home' }),
  ]);
  for (const c of calls) assert.equal(c.status, 200, JSON.stringify(c.data));
  assert.equal(core.directory.orgs.get(PERSONAL_OWNER)!.name, 'Olivia home');
  // The grant survived: later refreshes still work.
  for (const row of db.prepare('SELECT id FROM bff_sessions WHERE user_id = ? AND revoked_at IS NULL').all(userOf(owner.sub)!) as { id: string }[]) {
    db.prepare("UPDATE bff_sessions SET access_expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(row.id);
    dropCoreUserToken(row.id);
  }
  assert.equal((await cookieCall(ownerB, 'GET', '/me')).status, 200);
  assert.equal((await cookieCall(ownerB, 'PATCH', `/workspaces/${PERSONAL_OWNER}`, { name: 'Olivia at home' })).status, 200);
});

test('a re-authorisation extends the same core grant: the old row ends locally, nothing is revoked at the core; only sign-out revokes', async () => {
  const { coreUserToken, dropCoreUserToken } = await import('../server/identity/sessions.ts');
  const stepper = core.addAccount({ email: `stepper-${crypto.randomUUID().slice(0, 8)}@church.example`, name: 'Step Up' });
  const b = await webLogin(stepper.email);
  const stepperId = userOf(stepper.sub)!;
  const live = () => db.prepare('SELECT id FROM bff_sessions WHERE user_id = ? AND revoked_at IS NULL').all(stepperId) as { id: string }[];
  const [first] = live();
  assert.ok(first);
  const revocations = core.revocationCalls.count;
  // prompt=none with the core session still there: the core reuses (extends) the grant of the first sign-in.
  await webLogin(stepper.email, '/notes', b, '&silent=1');
  assert.equal(core.revocationCalls.count, revocations, 'no revocation at the core for the replaced session');
  const rows = live();
  assert.equal(rows.length, 1, 'the replaced session row ended locally');
  assert.notEqual(rows[0].id, first.id);
  // The grant is alive: the new session refreshes both the app token and the /v1 token, twice (rotation).
  for (let i = 0; i < 2; i++) {
    db.prepare("UPDATE bff_sessions SET access_expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(rows[0].id);
    dropCoreUserToken(rows[0].id);
    assert.equal((await cookieCall(b, 'GET', '/me')).status, 200);
    assert.equal(typeof (await coreUserToken(rows[0].id)), 'string');
  }
  // A real sign-out is the one place that revokes at the core.
  const out = await cookieCall(b, 'POST', '/auth/oidc/logout', {});
  assert.equal(out.status, 200, JSON.stringify(out.data));
  assert.equal(core.revocationCalls.count, revocations + 1, 'sign-out revokes the refresh token at the core');
  assert.equal(live().length, 0);
});

test('org.closed: read-only at once, content deleted 30 days after closed_at (core mode only)', async () => {
  const ORG = crypto.randomUUID();
  core.directory.upsertOrg({ id: ORG, name: 'Closing' });
  core.directory.setMember(ORG, mia.sub, { org_role: 'owner' });
  const { runDeltaSweep, markOrgClosed } = await import('../server/identity/orgSync.ts');
  await runDeltaSweep();
  const miaId = userOf(mia.sub)!;
  assert.equal(memberRole(ORG, miaId), 'owner');
  const closedAt = new Date(Date.now() - 31 * 86_400_000).toISOString();
  await markOrgClosed(ORG, 99, closedAt);
  assert.equal(memberRole(ORG, miaId), 'viewer', 'read-only at once');
  const { runClosedOrgRetention } = await import('../server/identity/orgRetention.ts');
  await setMode('shadow');
  assert.deepEqual(await runClosedOrgRetention(), [], 'off unless core');
  await setMode('core');
  assert.deepEqual(await runClosedOrgRetention(), [ORG]);
  assert.equal(db.prepare('SELECT 1 FROM workspaces WHERE id = ?').get(ORG), undefined);
  assert.ok(db.prepare('SELECT 1 FROM core_ignored_orgs WHERE org_id = ?').get(ORG), 'never re-created');
  // A recently closed one stays.
  const RECENT = crypto.randomUUID();
  core.directory.upsertOrg({ id: RECENT, name: 'Recent' });
  core.directory.setMember(RECENT, mia.sub, { org_role: 'owner' });
  await runDeltaSweep();
  await markOrgClosed(RECENT, 99, new Date().toISOString());
  assert.deepEqual(await runClosedOrgRetention(), []);
  assert.ok(db.prepare('SELECT 1 FROM workspaces WHERE id = ?').get(RECENT));
});

test('service-token guard: a membership, role or invite write with the service token is refused unsent; create uses owner_sub = actor', async () => {
  assert.equal((await setMode('core')).status, 200);
  const { coreWrite } = await import('../server/identity/coreWrites.ts');
  const ownerId = userOf(owner.sub)!;
  const n = core.directory.state.writes.length;
  const logged = (db.prepare('SELECT COUNT(*) AS n FROM core_write_log').get() as { n: number }).n;
  const tries = [
    { action: 'role', method: 'PATCH' as const, path: `/orgs/${TEAM}/members/${mia.sub}`, body: { org_role: 'admin', roles: [] } },
    { action: 'remove', method: 'DELETE' as const, path: `/orgs/${TEAM}/members/${mia.sub}` },
    { action: 'invite', method: 'POST' as const, path: `/orgs/${TEAM}/invitations`, body: { email: 'x@example.com', org_role: 'member', roles: [] } },
    { action: 'create_workspace', method: 'POST' as const, path: '/orgs', body: { kind: 'team', name: 'Not mine', owner_sub: mia.sub } },
    { action: 'create_workspace', method: 'POST' as const, path: '/orgs', body: { kind: 'team', name: 'No owner' } },
  ];
  for (const t of tries)
    await assert.rejects(
      coreWrite({ ...t, workspaceId: TEAM, actorUserId: ownerId, token: 'service', key: `notivelo:${crypto.randomUUID()}` }),
      (e: { status?: number; code?: string }) => e.status === 500 && e.code === 'service_write_refused',
      `${t.method} ${t.path}`,
    );
  assert.equal(core.directory.state.writes.length, n, 'nothing reached the core');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM core_write_log').get() as { n: number }).n, logged, 'nothing logged');
  // The route's create passes owner_sub = the acting user's sub (the core made them the owner).
  const made = await cookieCall(ownerB, 'POST', '/workspaces', { name: 'Guarded' });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  assert.equal(dirMember(made.data.id, owner.sub)?.org_role, 'owner');
});

test('personal workspace: a user who already owns team workspaces still gets one for an unmapped personal org (once)', async () => {
  assert.equal((await setMode('core')).status, 200);
  const tara = core.addAccount({ email: `tara-${crypto.randomUUID().slice(0, 8)}@church.example`, name: 'Tara Team' });
  const taraB = await webLogin(tara.email);
  const made = await cookieCall(taraB, 'POST', '/workspaces', { name: 'Tara team' });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  const taraId = userOf(tara.sub)!;
  assert.ok((db.prepare('SELECT COUNT(*) AS n FROM workspaces WHERE created_by = ?').get(taraId) as { n: number }).n >= 1, 'owns a team workspace');
  // The core mints her personal org (P0); it is not mapped (e.g. her solo workspace was imported as a team).
  const PERSONAL_TARA = crypto.randomUUID();
  core.directory.upsertOrg({ id: PERSONAL_TARA, kind: 'personal', name: 'Personal' });
  core.directory.setMember(PERSONAL_TARA, tara.sub, { org_role: 'owner', display_name: 'Tara Team' });
  await webLogin(tara.email, '/notes', taraB);
  const map = db.prepare('SELECT workspace_id, kind, mapped_by FROM org_workspaces WHERE org_id = ?').get(PERSONAL_TARA) as { workspace_id: string; kind: string; mapped_by: string } | undefined;
  assert.deepEqual(map, { workspace_id: PERSONAL_TARA, kind: 'personal', mapped_by: 'personal_new' });
  assert.equal(memberRole(PERSONAL_TARA, taraId), 'owner');
  // Concurrent and repeated calls never make a second one.
  const { ensurePersonalWorkspace } = await import('../server/identity/orgSync.ts');
  const m = { org: PERSONAL_TARA, org_kind: 'personal', org_name: 'Personal', status: 'active', org_role: 'owner', membership_version: 1, app_installation: 'enabled' };
  await Promise.all([ensurePersonalWorkspace(m, taraId, tara.sub), ensurePersonalWorkspace(m, taraId, tara.sub)]);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM org_workspaces WHERE org_id = ?').get(PERSONAL_TARA) as { n: number }).n, 1);
  // An ignored personal org is never created.
  const IGNORED = crypto.randomUUID();
  db.prepare("INSERT INTO core_ignored_orgs (org_id, reason, created_at) VALUES (?, 'test', ?)").run(IGNORED, new Date().toISOString());
  assert.equal(await ensurePersonalWorkspace({ ...m, org: IGNORED }, taraId, tara.sub), null);
  assert.equal(db.prepare('SELECT 1 FROM workspaces WHERE id = ?').get(IGNORED), undefined);
});

test('account deletion with core writes: refuses while a mapped owned workspace has others; no local handover; invites left alone', async () => {
  assert.equal((await setMode('core')).status, 200);
  const ts = new Date().toISOString();
  const mk = (name: string) => {
    const id = crypto.randomUUID();
    db.prepare("INSERT INTO users (id, email, name, password_hash, color, created_at, email_verified_at) VALUES (?, ?, ?, '!', '#000000', ?, ?)").run(id, `${name.toLowerCase()}-${id.slice(0, 8)}@example.com`, name, ts, ts);
    return id;
  };
  const leaver = mk('Leaver');
  const other = mk('Other');
  const ws = (name: string, mapped: boolean) => {
    const id = crypto.randomUUID();
    db.prepare('INSERT INTO workspaces (id, name, created_by, created_at) VALUES (?, ?, ?, ?)').run(id, name, leaver, ts);
    db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)").run(id, leaver, ts);
    if (mapped) db.prepare('INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at) VALUES (?, ?, ?, ?)').run(id, id, name, ts);
    return id;
  };
  const shared = ws('Shared team', true); // others still use it: blocks
  db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'admin', ?)").run(shared, other, ts);
  const solo = ws('Solo team', true); // only the leaver: deleted as before
  const invited = 'someone@example.com';
  db.prepare("INSERT INTO workspace_invites (workspace_id, email, role, invited_by, created_at) VALUES (?, ?, 'member', ?, ?)").run(shared, invited, leaver, ts);

  const { deleteAccount, deletionPreview } = await import('../server/accounts.ts');
  const preview = await deletionPreview(leaver);
  assert.deepEqual(preview.blockedWorkspaces, [{ id: shared, name: 'Shared team' }]);
  await assert.rejects(deleteAccount(leaver), (e: { status?: number; code?: string }) => e.status === 409 && e.code === 'core_owned_workspaces');
  assert.equal(memberRole(shared, other), 'admin', 'no local promotion to owner');
  assert.equal(memberRole(shared, leaver), 'owner', 'nothing changed (one transaction)');

  // Handed over at the core (the cache now says Other is an owner too): the deletion goes through.
  db.prepare("UPDATE workspace_members SET role = 'owner' WHERE workspace_id = ? AND user_id = ?").run(shared, other);
  assert.equal(await deleteAccount(leaver), true);
  assert.equal(db.prepare('SELECT 1 FROM workspaces WHERE id = ?').get(solo), undefined, 'the sole-member workspace goes as before');
  assert.equal(memberRole(shared, other), 'owner');
  const inv = db.prepare('SELECT invited_by FROM workspace_invites WHERE workspace_id = ? AND email = ?').get(shared, invited) as { invited_by: string } | undefined;
  assert.ok(inv, 'workspace_invites (the rollback copy) is not deleted in core mode');
  assert.equal(inv!.invited_by, 'deleted-user');
});

test('rollback drill core → shadow → local: local tables are current; shadow without CORE_WRITES and local write locally again', async () => {
  const miaId = userOf(mia.sub)!;
  const before = db.prepare('SELECT user_id, role FROM workspace_members WHERE workspace_id = ? ORDER BY user_id').all(TEAM);
  assert.equal((await setMode('shadow')).status, 200);
  assert.deepEqual(db.prepare('SELECT user_id, role FROM workspace_members WHERE workspace_id = ? ORDER BY user_id').all(TEAM), before);
  const list = await cookieCall(miaB, 'GET', `/workspaces/${TEAM}/members`);
  assert.equal(list.status, 200);
  assert.ok(list.data.members.some((m: { id: string; role: string }) => m.id === miaId && m.role === 'owner'));
  // shadow + CORE_WRITES=1: writes still go to the core first (staging rehearsal).
  process.env.CORE_WRITES = '1';
  const n = core.directory.state.writes.length;
  assert.equal((await cookieCall(miaB, 'PATCH', `/workspaces/${TEAM}`, { name: 'Choir (shadow)' })).status, 200);
  assert.equal(core.directory.state.writes.length, n + 1);
  assert.equal((db.prepare('SELECT name FROM workspaces WHERE id = ?').get(TEAM) as { name: string }).name, 'Choir (shadow)', 'shadow: written through locally');
  delete process.env.CORE_WRITES;
  // shadow without CORE_WRITES, then local: local writes, no core call.
  assert.equal((await cookieCall(miaB, 'PATCH', `/workspaces/${TEAM}`, { name: 'Choir (local)' })).status, 200);
  assert.equal(core.directory.state.writes.length, n + 1);
  assert.equal((await setMode('local')).status, 200);
  const inv = await cookieCall(miaB, 'POST', `/workspaces/${TEAM}/members`, { email: 'later@example.com', role: 'member' });
  assert.equal(inv.status, 200, JSON.stringify(inv.data));
  assert.ok(db.prepare('SELECT 1 FROM workspace_invites WHERE workspace_id = ? AND email = ?').get(TEAM, 'later@example.com'), 'a local invite again');
  assert.equal(core.directory.state.writes.length, n + 1);
  const cfg = await app.call('GET', '/auth/config');
  assert.equal(cfg.data.workspaceAuthority, 'local');
  assert.equal(cfg.data.membershipAuthority, 'local');
});
