// Universal Core sign-in against the mock core (tests/fixtures/mockCore.ts, panva oidc-provider):
// web BFF login, linking by verified email, native core tokens on REST and sockets, back-channel logout,
// org → workspace sync and membership webhooks, AUTH_MODE rollback. docs/design/core-auth-migration.md §8.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { WebSocket } from 'ws';
import { startTestApp, type TestApp } from './helpers/app.ts';
import { Browser, startMockCore, type MockCore } from './fixtures/mockCore.ts';
import { APP_NAME } from '../shared/config.ts';

const PUBLIC = 'http://localhost:5173'; // PUBLIC_URL outside production
const WEBHOOK_SECRET = 'test-core-webhook-secret';
let core: MockCore;
let app: TestApp;
let db: typeof import('../server/db.ts').db;

before(async () => {
  core = await startMockCore({ appOrigin: PUBLIC });
  Object.assign(process.env, {
    AUTH_MODE: 'both',
    CORE_ISSUER: core.issuer,
    OIDC_CLIENT_ID: core.webClientId,
    OIDC_CLIENT_SECRET: core.webClientSecret,
    OIDC_NATIVE_CLIENT_ID: core.nativeClientId,
    OIDC_PROVIDER_NAME: 'Church Platform',
    CORE_WEBHOOK_SECRET: WEBHOOK_SECRET,
  });
  app = await startTestApp();
  db = (await import('../server/db.ts')).db;
});
after(async () => {
  await app.close();
  await core.close();
});

const browserFor = () => new Browser({ [PUBLIC]: app.origin });

/** Web: start at /api/auth/oidc/login and follow redirects through the core back to the app. */
async function webLogin(email: string, ret = '/notes') {
  const b = browserFor();
  const done = await b.navigate(`${PUBLIC}/api/auth/oidc/login?return=${encodeURIComponent(ret)}&login_hint=${encodeURIComponent(email)}`, (u) => u === `${PUBLIC}${ret}` || u.startsWith(`${PUBLIC}/login`));
  return { b, finalUrl: done.url };
}

async function cookieCall(b: Browser, method: string, path: string, body?: unknown, origin: string | null = PUBLIC) {
  const res = await b.fetch(`${PUBLIC}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

test('auth config advertises the core, and passwords still work in AUTH_MODE=both', async () => {
  const c = await app.call('GET', '/auth/config');
  assert.equal(c.data.oidc.name, 'Church Platform');
  assert.equal(c.data.oidc.issuer, core.issuer);
  assert.equal(c.data.oidc.clientId, core.nativeClientId);
  assert.equal(c.data.localPasswords, true);
  const u = await app.signUp('Pat');
  assert.equal((await app.call('GET', '/me', u.token)).status, 200);
});

test('web: BFF login via the core creates an account, an HttpOnly session cookie, and works for REST', async () => {
  const acct = core.addAccount({ email: `new-${crypto.randomUUID().slice(0, 8)}@church.example`, name: 'New Person' });
  const { b, finalUrl } = await webLogin(acct.email);
  assert.equal(finalUrl, `${PUBLIC}/notes`);
  const ck = [...b.cookies(PUBLIC).keys()];
  assert.ok(ck.includes('nv_session'), `session cookie set: ${ck}`);
  assert.ok(!ck.includes('nv_oidc'), 'login-state cookie cleared');
  const me = await cookieCall(b, 'GET', '/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.email, acct.email);
  assert.equal(me.data.emailVerified, true);
  const row = db.prepare('SELECT external_sub FROM users WHERE id = ?').get(me.data.id) as { external_sub: string };
  assert.equal(row.external_sub, acct.sub);
  // CSRF: a cookie-authenticated write needs our Origin.
  assert.equal((await cookieCall(b, 'PATCH', '/me', { name: 'X' }, 'https://evil.example')).status, 403);
  assert.equal((await cookieCall(b, 'PATCH', '/me', { name: 'New Name' })).status, 200);
  // Sign out: the cookie stops working.
  const out = await cookieCall(b, 'POST', '/auth/oidc/logout', {});
  assert.equal(out.status, 200);
  assert.match(out.data.endSessionUrl, /^http:\/\/127\.0\.0\.1:\d+\/session\/end\?/);
  assert.equal((await cookieCall(b, 'GET', '/me')).status, 401);
});

test('web: login state is single use and bound to the browser', async () => {
  const acct = core.addAccount({ email: `csrf-${crypto.randomUUID().slice(0, 8)}@church.example` });
  const a = browserFor();
  // Start in browser A, finish in browser B: refused.
  const start = await a.fetch(`${PUBLIC}/api/auth/oidc/login?login_hint=${encodeURIComponent(acct.email)}`);
  assert.equal(start.status, 302);
  const b = browserFor();
  const done = await b.navigate(start.headers.get('location')!, (u) => u.startsWith(`${PUBLIC}/auth/callback`));
  assert.ok(done.url.startsWith(`${PUBLIC}/auth/callback`));
  const res = await b.fetch(done.url);
  assert.equal(res.headers.get('location'), '/login?error=login_expired');
  // Open redirects are refused: return must be a local path.
  const { finalUrl } = await webLogin(acct.email, '/x');
  assert.equal(finalUrl, `${PUBLIC}/x`);
  const evil = browserFor();
  const r2 = await evil.navigate(`${PUBLIC}/api/auth/oidc/login?return=${encodeURIComponent('//evil.example/')}&login_hint=${encodeURIComponent(acct.email)}`, (u) => !u.startsWith(PUBLIC) && !u.startsWith(core.issuer));
  assert.equal(r2.url, `${PUBLIC}/`);
});

test('linking: a verified core email links the existing password account; an unverified one never does', async () => {
  const pw = await app.signUp('Linda');
  const acct = core.addAccount({ email: pw.user.email, name: 'Linda Core' });
  const { b } = await webLogin(acct.email);
  const me = await cookieCall(b, 'GET', '/me');
  assert.equal(me.data.id, pw.user.id, 'same account');
  const row = db.prepare('SELECT external_sub, external_linked_at FROM users WHERE id = ?').get(pw.user.id) as { external_sub: string; external_linked_at: string };
  assert.equal(row.external_sub, acct.sub);
  assert.ok(row.external_linked_at);
  // The password and the sessions still work too (AUTH_MODE=both): this account had proven its mailbox.
  assert.equal((await app.call('GET', '/me', pw.token)).status, 200);
  assert.equal((await app.call('POST', '/auth/login', undefined, { email: pw.user.email, password: 'password123' })).status, 200);

  const other = await app.signUp('Una');
  const unverified = core.addAccount({ email: other.user.email, email_verified: false });
  const { finalUrl } = await webLogin(unverified.email);
  assert.equal(finalUrl, `${PUBLIC}/login?error=account_not_linked`);
  assert.equal((db.prepare('SELECT external_sub FROM users WHERE id = ?').get(other.user.id) as { external_sub: string | null }).external_sub, null);

  // An account already linked to another sub is never re-linked.
  const impostor = core.addAccount({ email: pw.user.email });
  const r = await webLogin(impostor.sub);
  assert.equal(r.finalUrl, `${PUBLIC}/login?error=account_link_conflict`);
});

test('linking onto an account that never verified its email ends its earlier password, sessions and reset links', async () => {
  const { signResetToken } = await import('../server/auth.ts');
  const squat = await app.signUp('Squatter');
  const id = squat.user.id;
  const login = await app.call('POST', '/auth/login', undefined, { email: squat.user.email, password: 'password123' });
  db.prepare('UPDATE users SET email_verified_at = NULL WHERE id = ?').run(id); // no SMTP in tests: sign-ups start verified
  const hashOf = () => (db.prepare('SELECT password_hash FROM users WHERE id = ?').get(id) as { password_hash: string }).password_hash;
  const before = hashOf();
  const reset = signResetToken(id, before, squat.user.email);
  assert.equal((await app.call('GET', '/me', squat.token)).status, 200);

  const acct = core.addAccount({ email: squat.user.email });
  const { b } = await webLogin(acct.email);
  const me = await cookieCall(b, 'GET', '/me');
  assert.equal(me.data.id, id, 'the mailbox owner has the account');
  assert.equal(me.data.emailVerified, true);

  assert.notEqual(hashOf(), before);
  assert.equal((await app.call('POST', '/auth/login', undefined, { email: squat.user.email, password: 'password123' })).status, 401, 'old password');
  assert.equal((await app.call('POST', '/auth/refresh', undefined, { refreshToken: login.data.refreshToken })).status, 401, 'old session');
  for (const t of [squat.token, login.data.accessToken]) assert.equal((await app.call('GET', '/me', t)).status, 401, 'old access token');
  assert.equal((await app.call('POST', '/auth/reset', undefined, { token: reset, password: 'password456' })).status, 400, 'old reset link');
  // It is on the shared login now, so the whole account is deleted at the core (docs/design/shared-account-delete.md).
  const { deleteConfirmMethod } = await import('../server/identity/accountDelete.ts');
  assert.equal(await deleteConfirmMethod(id), 'shared');
  // With that switched off: it has no usable password, so deleting the account is confirmed with the core.
  process.env.CORE_ACCOUNT_DELETE_APP = 'off';
  try {
    assert.equal(await deleteConfirmMethod(id), 'reauth');
  } finally {
    delete process.env.CORE_ACCOUNT_DELETE_APP;
  }
  // The owner can still set a password of their own by email, and those tokens work.
  await new Promise((r) => setTimeout(r, 1100)); // iat is in whole seconds
  assert.equal((await app.call('POST', '/auth/reset', undefined, { token: signResetToken(id, hashOf(), squat.user.email), password: 'password789' })).status, 200);
  const again = await app.call('POST', '/auth/login', undefined, { email: squat.user.email, password: 'password789' });
  assert.equal(again.status, 200);
  assert.equal((await app.call('GET', '/me', again.data.accessToken)).status, 200);
});

test('native: core access token on REST after linking with the ID token; WS connect, re-auth and back-channel logout', async () => {
  const acct = core.addAccount({ email: `native-${crypto.randomUUID().slice(0, 8)}@church.example` });
  const token = core.accessToken(acct);
  // Not linked yet.
  const before = await app.call('GET', '/me', token);
  assert.equal(before.status, 401);
  assert.equal(before.data.code, 'account_not_linked');
  const idToken = core.sign({ sub: acct.sub, aud: core.nativeClientId, email: acct.email, email_verified: true, name: acct.name }, { expiresIn: 600 });
  const link = await app.call('POST', '/auth/oidc/link', token, { idToken });
  assert.equal(link.status, 200, JSON.stringify(link.data));
  assert.equal(link.data.outcome, 'created');
  const me = await app.call('GET', '/me', token);
  assert.equal(me.status, 200);
  assert.equal(me.data.email, acct.email);
  // A token for another audience, or forged with another key, is refused.
  assert.equal((await app.call('GET', '/me', core.accessToken(acct, {}, 'https://someone-else.example/api'))).status, 401);
  // The old relative audience is refused too (contract §3: absolute URIs only).
  assert.equal((await app.call('GET', '/me', core.accessToken(acct, {}, 'notivelo'))).status, 401);
  const forged = (await import('jsonwebtoken')).default.sign({ iss: core.issuer, sub: acct.sub, aud: core.audience }, crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey, { algorithm: 'ES256', keyid: 'x', expiresIn: 600 });
  assert.equal((await app.call('GET', '/me', forged)).status, 401);

  // Events socket with the core token.
  const ws = new WebSocket(`${app.wsOrigin}/api/events`, ['noteapp.v1', `bearer.${token}`]);
  const msgs: unknown[] = [];
  ws.on('message', (d) => msgs.push(JSON.parse(String(d))));
  await new Promise((r, j) => (ws.once('open', r), ws.once('error', j)));
  await waitFor(() => msgs.some((m) => (m as { type: string }).type === 'hello'));
  // Re-auth with a fresh token for the same user.
  ws.send(JSON.stringify({ type: 'auth', token: core.accessToken(acct) }));
  await waitFor(() => msgs.some((m) => (m as { type: string }).type === 'auth_ok'));
  // Back-channel logout closes it and refuses the token afterwards.
  const closed = new Promise<number>((r) => ws.once('close', (code) => r(code)));
  await new Promise((r) => setTimeout(r, 1100)); // revocation is per second: let the token's iat be strictly earlier
  const res = await fetch(`${app.origin}/api/auth/oidc/backchannel-logout`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ logout_token: core.logoutToken({ sub: acct.sub }) }) });
  assert.equal(res.status, 200);
  assert.equal(await closed, 4401);
  assert.equal((await app.call('GET', '/me', token)).status, 401);
});

test('native: re-auth with another user\'s token closes the socket', async () => {
  const a1 = core.addAccount({ email: `ra-${crypto.randomUUID().slice(0, 8)}@church.example` });
  const a2 = core.addAccount({ email: `rb-${crypto.randomUUID().slice(0, 8)}@church.example` });
  for (const a of [a1, a2]) {
    const idToken = core.sign({ sub: a.sub, aud: core.nativeClientId, email: a.email, email_verified: true }, { expiresIn: 600 });
    assert.equal((await app.call('POST', '/auth/oidc/link', core.accessToken(a), { idToken })).status, 200);
  }
  const ws = new WebSocket(`${app.wsOrigin}/api/events`, ['noteapp.v1', `bearer.${core.accessToken(a1)}`]);
  await new Promise((r, j) => (ws.once('open', r), ws.once('error', j)));
  const closed = new Promise<number>((r) => ws.once('close', (code) => r(code)));
  ws.send(JSON.stringify({ type: 'auth', token: core.accessToken(a2) }));
  assert.equal(await closed, 4401);
});

test('web: cookie session works on the events socket from our origin only', async () => {
  const acct = core.addAccount({ email: `ws-${crypto.randomUUID().slice(0, 8)}@church.example` });
  const { b } = await webLogin(acct.email);
  const cookie = b.cookieHeader(PUBLIC);
  const good = new WebSocket(`${app.wsOrigin}/api/events`, ['noteapp.v1'], { headers: { cookie, origin: PUBLIC } });
  const msgs: { type: string }[] = [];
  good.on('message', (d) => msgs.push(JSON.parse(String(d))));
  await waitFor(() => msgs.some((m) => m.type === 'hello'));
  good.close();
  const bad = new WebSocket(`${app.wsOrigin}/api/events`, ['noteapp.v1'], { headers: { cookie, origin: 'https://evil.example' } });
  const code = await new Promise<number>((r) => bad.once('close', (c) => r(c)));
  assert.equal(code, 4401);
});

test('web: an expired 5-minute core token is refreshed server-side; a refused refresh ends the session', async () => {
  const acct = core.addAccount({ email: `rf-${crypto.randomUUID().slice(0, 8)}@church.example` });
  const { b } = await webLogin(acct.email);
  const me = await cookieCall(b, 'GET', '/me');
  const sess = () => db.prepare('SELECT * FROM bff_sessions WHERE user_id = ? ORDER BY created_at DESC').get(me.data.id) as { id: string; refresh_enc: string; access_expires_at: string; revoked_at: string | null };
  const s0 = sess();
  assert.ok((s0 as unknown as { core_sid: string | null }).core_sid, 'the web session records the core sid (ID token)');
  assert.ok(JSON.parse((db.prepare('SELECT claims FROM bff_sessions WHERE id = ?').get(s0.id) as { claims: string }).claims).sid, 'and the web access token carries it');
  db.prepare('UPDATE bff_sessions SET access_expires_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), s0.id);
  assert.equal((await cookieCall(b, 'GET', '/me')).status, 200);
  const s1 = sess();
  assert.ok(s1.access_expires_at > new Date().toISOString(), 'refreshed');
  assert.notEqual(s1.refresh_enc, s0.refresh_enc, 'core rotated the refresh token');
  // The core revokes the grant (e.g. an admin kill): the next refresh fails and the session ends.
  const { openSecret } = await import('../server/auth.ts');
  const rt = openSecret('bff-refresh', s1.refresh_enc)!;
  const basic = Buffer.from(`${core.webClientId}:${core.webClientSecret}`).toString('base64');
  const rev = await fetch(`${core.issuer}/token/revocation`, { method: 'POST', headers: { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: rt }) });
  assert.equal(rev.status, 200);
  db.prepare('UPDATE bff_sessions SET access_expires_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), s1.id);
  assert.equal((await cookieCall(b, 'GET', '/me')).status, 401);
  assert.ok(sess().revoked_at);
});

test('web: parallel requests on an expired session make exactly one core refresh (single flight; core v1.5 revokes on reuse)', async () => {
  const acct = core.addAccount({ email: `sf-${crypto.randomUUID().slice(0, 8)}@church.example` });
  const { b } = await webLogin(acct.email);
  const me = await cookieCall(b, 'GET', '/me');
  type Row = import('../server/identity/sessions.ts').BffSession;
  const sess = () => db.prepare('SELECT * FROM bff_sessions WHERE user_id = ? ORDER BY created_at DESC').get(me.data.id) as Row;
  const expire = (id: string) => db.prepare('UPDATE bff_sessions SET access_expires_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), id);
  const s0 = sess();
  expire(s0.id);
  const before = core.tokenCalls.count;
  // Several tabs / parallel API calls sharing the cookie, all with the lapsed token.
  const results = await Promise.all(Array.from({ length: 8 }, () => cookieCall(b, 'GET', '/me')));
  assert.deepEqual(results.map((r) => r.status), Array(8).fill(200));
  assert.equal(core.tokenCalls.count - before, 1, 'exactly one /token call');
  const s1 = sess();
  assert.ok(!s1.revoked_at && s1.access_expires_at > new Date().toISOString());
  assert.notEqual(s1.refresh_enc, s0.refresh_enc);

  // A caller holding a row read before that refresh (old refresh token) must not present it again: the core
  // would see a reuse and revoke the grant.
  const { ensureFresh } = await import('../server/identity/sessions.ts');
  expire(s1.id);
  const stale = sess();
  const mid = core.tokenCalls.count;
  const [a, c] = await Promise.all([ensureFresh(stale), ensureFresh(stale)]);
  assert.ok(a && c && a === c);
  assert.equal(core.tokenCalls.count - mid, 1);
  const late = await ensureFresh(stale); // same stale row, after the flight has landed
  assert.ok(late && !late.revoked_at);
  assert.equal(core.tokenCalls.count - mid, 1, 'the stale row reuses the stored result instead of refreshing again');
  assert.equal((await cookieCall(b, 'GET', '/me')).status, 200, 'the grant is still alive');
});

const hook = (ev: Parameters<MockCore['webhookEvent']>[0], opt?: { t?: number; signature?: string; secrets?: string[] }) =>
  core.sendWebhook(`${app.origin}/api/core/webhooks`, opt?.secrets ?? WEBHOOK_SECRET, core.webhookEvent(ev), opt);

test('memberships: the /v1/memberships projection maps orgs to workspaces; webhooks re-fetch and reconcile', async () => {
  const owner = await app.signUp('Olga');
  const ws = owner.wsId;
  const { mapOrgToWorkspace } = await import('../server/identity/users.ts');
  await mapOrgToWorkspace('org-grace', ws, 'Grace Church');
  const acct = core.addAccount({
    email: `m-${crypto.randomUUID().slice(0, 8)}@church.example`,
    memberships: [
      { org: 'org-grace', org_name: 'Grace Church', org_role: 'admin', membership_version: 1 },
      { org: 'org-unmapped', org_name: 'X', org_role: 'member', membership_version: 1 },
      { org: 'org-personal', org_kind: 'personal', org_role: 'owner', membership_version: 1 },
    ],
  });
  const calls = core.apiCalls.length;
  const { b } = await webLogin(acct.email);
  assert.ok(core.apiCalls.slice(calls).some((c) => c.startsWith(`/v1/memberships?sub=${acct.sub}`)), 'login fetched /v1/memberships with the service token');
  const grace = (await cookieCall(b, 'GET', '/workspaces')).data.find((w: { id: string }) => w.id === ws);
  assert.ok(grace, 'member of the mapped workspace');
  assert.equal(grace.role, 'admin');
  const proj = db.prepare('SELECT org_id FROM core_memberships WHERE sub = ? ORDER BY org_id').all(acct.sub) as { org_id: string }[];
  assert.deepEqual(proj.map((r) => r.org_id), ['org-grace', 'org-personal', 'org-unmapped'], 'projection keeps every membership');
  const me = await cookieCall(b, 'GET', '/me');

  // Signature, replay window, unknown and old type names.
  assert.equal(await hook({ type: 'membership.removed', subject: acct.sub, org: 'org-grace', data: { membership_version: 2 } }, { signature: 't=1,v1=00' }), 401, 'bad signature');
  assert.equal(await hook({ type: 'membership.removed', subject: acct.sub, org: 'org-grace', data: { membership_version: 2 } }, { t: Math.floor(Date.now() / 1000) - 301 }), 401, 'outside the 300 s window');
  assert.equal(await hook({ type: 'membership.deleted', subject: acct.sub, org: 'org-grace', data: {} }), 202, 'old type names are unknown now');
  assert.equal(await hook({ type: 'something.else', subject: acct.sub, data: {} }), 202);

  // Removal at the core, then membership.removed: re-fetch, reconcile, sockets closed.
  const sock = new WebSocket(`${app.wsOrigin}/api/events`, ['noteapp.v1'], { headers: { cookie: b.cookieHeader(PUBLIC), origin: PUBLIC } });
  await new Promise((r) => sock.once('message', r));
  const closed = new Promise<number>((r) => sock.once('close', (c) => r(c)));
  const v2 = core.setMembership(acct.sub, 'org-grace', null);
  const removed = core.webhookEvent({ type: 'membership.removed', subject: acct.sub, org: 'org-grace', data: { membership_version: v2, reason: 'ended' } });
  assert.equal(await core.sendWebhook(`${app.origin}/api/core/webhooks`, WEBHOOK_SECRET, removed), 200);
  assert.equal(await closed, 4401);
  assert.ok(!(await cookieCall(b, 'GET', '/workspaces')).data.some((w: { id: string }) => w.id === ws));
  assert.equal(await core.sendWebhook(`${app.origin}/api/core/webhooks`, WEBHOOK_SECRET, removed), 200, 'a retried delivery (same id) is fine');

  // Re-added as a guest: viewer. Secret rotation at the core: `v1=<new>,v1=<old>`, we still hold the old one.
  const v3 = core.setMembership(acct.sub, 'org-grace', { org_name: 'Grace Church', org_role: 'guest', roles: [] });
  assert.equal(await hook({ type: 'membership.added', subject: acct.sub, org: 'org-grace', data: { membership_version: v3 } }, { secrets: ['the-new-secret', WEBHOOK_SECRET] }), 200);
  assert.equal((await cookieCall(b, 'GET', '/workspaces')).data.find((w: { id: string }) => w.id === ws).role, 'viewer');
  // An event at or below the version we hold is acknowledged and skipped (no re-fetch).
  const before = core.apiCalls.length;
  assert.equal(await hook({ type: 'membership.role_changed', subject: acct.sub, org: 'org-grace', data: { membership_version: v3 } }), 200);
  assert.equal(core.apiCalls.length, before, 'stale event: no /v1 call');
  // A suspended membership is not a membership (contract §5 reconcile rule).
  const v4 = core.setMembership(acct.sub, 'org-grace', { org_role: 'admin', status: 'suspended' });
  assert.equal(await hook({ type: 'membership.role_changed', subject: acct.sub, org: 'org-grace', data: { membership_version: v4 } }), 200);
  assert.ok(!(await cookieCall(b, 'GET', '/workspaces')).data.some((w: { id: string }) => w.id === ws));

  // The hourly sweep heals a lost webhook.
  core.setMembership(acct.sub, 'org-grace', { org_role: 'member' });
  const { sweepMemberships } = await import('../server/identity/memberships.ts');
  assert.ok((await sweepMemberships(0)) >= 1);
  assert.equal((await cookieCall(b, 'GET', '/workspaces')).data.find((w: { id: string }) => w.id === ws).role, 'member');

  // A Notivelo-added membership is never removed by org sync; the workspace owner keeps theirs.
  const { syncOrgMemberships } = await import('../server/identity/users.ts');
  assert.deepEqual((await syncOrgMemberships(me.data.id, [])).removed, [ws]);
  assert.deepEqual((await syncOrgMemberships(owner.user.id, [])).removed, [], 'owner of the workspace keeps it');
});

test('webhooks: account.suspended ends every sign-in of the sub, MCP included; a core outage answers 503 so the core retries', async () => {
  const acct = core.addAccount({ email: `susp-${crypto.randomUUID().slice(0, 8)}@church.example` });
  const idToken = core.sign({ sub: acct.sub, aud: core.nativeClientId, email: acct.email, email_verified: true }, { expiresIn: 600 });
  assert.equal((await app.call('POST', '/auth/oidc/link', core.accessToken(acct), { idToken })).status, 200);
  const native = core.accessToken(acct);
  const mcp = core.mcpAccessToken(acct);
  const { b } = await webLogin(acct.email);
  const { verifyMcpToken } = await import('../server/identity/mcpResource.ts');
  assert.ok(await verifyMcpToken(mcp));
  await new Promise((r) => setTimeout(r, 1100)); // revocation is per second: let the tokens' iat be strictly earlier
  assert.equal(await hook({ type: 'account.suspended', subject: acct.sub, data: {} }), 200);
  assert.equal((await app.call('GET', '/me', native)).status, 401);
  assert.equal((await cookieCall(b, 'GET', '/me')).status, 401);
  assert.equal(await verifyMcpToken(mcp), null, 'connector tokens end too');

  // /v1 unreachable: the event is not recorded, and 503 makes the core retry it.
  const other = core.addAccount({ email: `out-${crypto.randomUUID().slice(0, 8)}@church.example` });
  const ev = core.webhookEvent({ type: 'membership.added', subject: other.sub, org: 'org-x', data: { membership_version: 1 } });
  const { resetCoreCache } = await import('../server/identity/core.ts');
  process.env.CORE_API_URL = 'http://127.0.0.1:9/v1';
  try {
    resetCoreCache();
    assert.equal(await core.sendWebhook(`${app.origin}/api/core/webhooks`, WEBHOOK_SECRET, ev), 503);
  } finally {
    delete process.env.CORE_API_URL;
    resetCoreCache();
  }
  assert.equal(await core.sendWebhook(`${app.origin}/api/core/webhooks`, WEBHOOK_SECRET, ev), 200, 'the retry succeeds');
});

test('sid: a back-channel logout of one sign-in ends that one only; MCP tokens (no sid) survive it', async () => {
  const acct = core.addAccount({ email: `sid-${crypto.randomUUID().slice(0, 8)}@church.example` });
  const idToken = core.sign({ sub: acct.sub, aud: core.nativeClientId, email: acct.email, email_verified: true }, { expiresIn: 600 });
  assert.equal((await app.call('POST', '/auth/oidc/link', core.accessToken(acct), { idToken })).status, 200);
  const phone = core.accessToken(acct, { sid: 's-phone' });
  const laptop = core.accessToken(acct, { sid: 's-laptop' });
  const noSid = core.accessToken(acct, { sid: undefined });
  const mcp = core.mcpAccessToken(acct);
  await new Promise((r) => setTimeout(r, 1100));
  const res = await fetch(`${app.origin}/api/auth/oidc/backchannel-logout`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ logout_token: core.logoutToken({ sub: acct.sub, sid: 's-phone', aud: core.nativeClientId }) }),
  });
  assert.equal(res.status, 200);
  assert.equal((await app.call('GET', '/me', phone)).status, 401, 'that sign-in ended');
  assert.equal((await app.call('GET', '/me', laptop)).status, 200, 'another sign-in goes on');
  assert.equal((await app.call('GET', '/me', noSid)).status, 401, 'a first-party token without sid is treated as part of every sign-in');
  const { verifyMcpToken } = await import('../server/identity/mcpResource.ts');
  assert.ok(await verifyMcpToken(mcp), 'a connector grant outlives a browser sign-out');
});

test('entitlements: per workspace from /v1/entitlements; entitlement.changed re-fetches; default allow', async () => {
  const { entitled, requireEntitlement, workspaceEntitlements } = await import('../server/identity/entitlements.ts');
  assert.equal(entitled('webhooks', undefined), true, 'nothing known → allow');
  assert.equal(entitled('webhooks', { 'notivelo.webhooks': true }), true);
  assert.equal(entitled('webhooks', { 'notivelo.webhooks': false }), false);
  assert.equal(entitled('webhooks', {}), false, 'a key missing from known values is false');
  assert.equal(entitled('not-a-gated-feature', {}), true);

  const owner = await app.signUp('Ent');
  const { mapOrgToWorkspace } = await import('../server/identity/users.ts');
  await mapOrgToWorkspace('org-ent', owner.wsId, 'Ent Org');
  const v1 = core.setEntitlements('org-ent', { plan: 'notivelo.plan.free', values: { 'notivelo.webhooks': false } });
  assert.equal(await hook({ type: 'entitlement.changed', subject: 'org-ent', data: { version: v1 } }), 200);
  assert.deepEqual(await workspaceEntitlements(owner.wsId), { 'notivelo.webhooks': false });
  const run = async (wsId: string) => {
    let status = 0;
    let passed = false;
    const res = { status: (s: number) => ((status = s), { json: () => undefined }) };
    await requireEntitlement('webhooks', () => wsId)({ params: {}, user: { id: 'u' } } as never, res as never, () => (passed = true));
    return passed ? 'next' : status;
  };
  assert.equal(await run(owner.wsId), 'next', 'not enforced: logs and allows');
  process.env.ENTITLEMENTS_ENFORCE = '1';
  try {
    assert.equal(await run(owner.wsId), 403);
    assert.equal((await app.call('GET', `/workspaces/${owner.wsId}/webhooks`, owner.token)).status, 403, 'wired on the webhooks routes');
    const v2 = core.setEntitlements('org-ent', { plan: 'notivelo.plan.pro', values: { 'notivelo.webhooks': true, 'notivelo.seats': 10 } });
    assert.equal(await hook({ type: 'entitlement.changed', subject: 'org-ent', data: { version: v2 } }), 200);
    assert.equal(await run(owner.wsId), 'next');
    assert.equal(await hook({ type: 'entitlement.changed', subject: 'org-ent', data: { version: v1 } }), 200, 'an older version is skipped');
    assert.equal(await run(owner.wsId), 'next');
    const other = await app.signUp('Unmapped');
    assert.equal(await run(other.wsId), 'next', 'a workspace not mapped to an org is not gated');
  } finally {
    delete process.env.ENTITLEMENTS_ENFORCE;
  }
});

test('config: audiences must be absolute URIs', async () => {
  const { checkIdentityConfig, oidcSettings } = await import('../server/identity/config.ts');
  assert.equal(oidcSettings()!.audience, `${PUBLIC}/api`, 'default: <PUBLIC_URL>/api');
  const env = { ...process.env, AUTH_MODE: 'both', OIDC_AUDIENCE: 'notivelo' };
  assert.match(checkIdentityConfig(env) ?? '', /OIDC_AUDIENCE must be an absolute/);
  assert.equal(checkIdentityConfig({ ...env, OIDC_AUDIENCE: 'https://app.notiveloapp.com/api' }), null);
});

test('config: OIDC_CLIENT_SECRET_FILE (trimmed first line) wins; both set and different is refused; never in the error', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { checkIdentityConfig, oidcClientSecret, oidcSettings } = await import('../server/identity/config.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nv-oidc-secret-'));
  const file = path.join(dir, 'oidc-client-secret');
  fs.writeFileSync(file, `  ${core.webClientSecret}  \n`);
  const saved = { direct: process.env.OIDC_CLIENT_SECRET, file: process.env.OIDC_CLIENT_SECRET_FILE };
  try {
    const base = { ...process.env, OIDC_CLIENT_SECRET: '', OIDC_CLIENT_SECRET_FILE: file };
    assert.equal(oidcClientSecret(base), core.webClientSecret, 'read and trimmed');
    assert.equal(oidcSettings(base)!.clientSecret, core.webClientSecret);
    assert.equal(oidcSettings(base)!.serviceClientSecret, core.webClientSecret);
    assert.equal(checkIdentityConfig({ ...base, AUTH_MODE: 'oidc' }), null);
    assert.equal(oidcClientSecret({ ...base, OIDC_CLIENT_SECRET: core.webClientSecret }), core.webClientSecret, 'equal values are fine');
    const clash = { ...base, OIDC_CLIENT_SECRET: 'something-else' };
    assert.throws(() => oidcClientSecret(clash), /both set and differ/);
    for (const mode of ['local', 'both']) {
      const msg = checkIdentityConfig({ ...clash, AUTH_MODE: mode }) ?? '';
      assert.match(msg, /OIDC_CLIENT_SECRET and OIDC_CLIENT_SECRET_FILE are both set and differ/, `refused in ${mode}`);
      assert.ok(!msg.includes(core.webClientSecret) && !msg.includes('something-else'), 'the value is never in the message');
    }
    assert.equal(oidcSettings(clash)!.clientSecret, null, 'settings never throw');
    assert.match(checkIdentityConfig({ ...base, OIDC_CLIENT_SECRET_FILE: path.join(dir, 'missing') }) ?? '', /cannot be read \(ENOENT\)/);
    const empty = path.join(dir, 'empty');
    fs.writeFileSync(empty, '\n');
    assert.match(checkIdentityConfig({ ...base, OIDC_CLIENT_SECRET_FILE: empty }) ?? '', /is empty/);
    assert.match(checkIdentityConfig({ ...process.env, AUTH_MODE: 'both', OIDC_CLIENT_SECRET: '', OIDC_CLIENT_SECRET_FILE: '' }) ?? '', /needs OIDC_CLIENT_SECRET_FILE or OIDC_CLIENT_SECRET/);

    // End to end with the file only: the token call authenticates with HTTP Basic (the mock core's notivelo-web is
    // client_secret_basic, like core-v1) and the authorize request asks for consent with offline_access.
    delete process.env.OIDC_CLIENT_SECRET;
    process.env.OIDC_CLIENT_SECRET_FILE = file;
    const res = await fetch(`${app.origin}/api/auth/oidc/login`, { redirect: 'manual' });
    const authorize = new URL(res.headers.get('location')!);
    assert.equal(authorize.searchParams.get('prompt'), 'consent');
    assert.ok(authorize.searchParams.get('scope')!.split(' ').includes('offline_access'));
    const { finalUrl } = await webLogin('secret-file@example.com');
    assert.equal(finalUrl, `${PUBLIC}/notes`, 'sign-in via the core with the secret from the file');
  } finally {
    if (saved.direct === undefined) delete process.env.OIDC_CLIENT_SECRET;
    else process.env.OIDC_CLIENT_SECRET = saved.direct;
    if (saved.file === undefined) delete process.env.OIDC_CLIENT_SECRET_FILE;
    else process.env.OIDC_CLIENT_SECRET_FILE = saved.file;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('domain swap: the issuer is one value; /.well-known/notivelo-auth tells the apps; a runtime swap needs no restart', async () => {
  // What the apps read: issuer, per-platform client ids (rollout order), fixed redirects, audience.
  const wk = await (await fetch(`${app.origin}/.well-known/notivelo-auth`)).json();
  assert.equal(wk.oidc, true);
  assert.equal(wk.issuer, core.issuer);
  assert.equal(wk.audience, `${PUBLIC}/api`);
  assert.deepEqual(Object.keys(wk.clients), ['windows', 'apple', 'android']);
  assert.equal(wk.clients.windows.client_id, core.nativeClientId);
  assert.deepEqual(wk.clients.apple.redirect_uris, ['com.devswartz.notivelo:/oauth/callback']);
  process.env.OIDC_NATIVE_PLATFORMS = 'windows';
  try {
    assert.deepEqual(Object.keys((await (await fetch(`${app.origin}/.well-known/notivelo-auth`)).json()).clients), ['windows'], 'rollout: Windows first');
    assert.deepEqual(Object.keys((await app.call('GET', '/auth/config')).data.oidc.clients), ['windows']);
  } finally {
    delete process.env.OIDC_NATIVE_PLATFORMS;
  }

  // A second core (the "production domain"). Swap at runtime with the admin API; no restart.
  const core2 = await startMockCore({ appOrigin: PUBLIC, webClientId: core.webClientId, webClientSecret: core.webClientSecret });
  const admin = await app.signUp('Swapper');
  process.env.ADMIN_EMAILS = admin.user.email;
  try {
    const acct2 = core2.addAccount({ email: `swap-${crypto.randomUUID().slice(0, 8)}@church.example` });
    const idToken = core2.sign({ sub: acct2.sub, aud: core2.nativeClientId, email: acct2.email, email_verified: true }, { expiresIn: 600 });
    assert.equal((await app.call('POST', '/auth/oidc/link', core2.accessToken(acct2), { idToken })).status, 401, 'before the swap, the other core is a stranger');
    const bad = await app.call('PUT', '/admin/core-issuer', admin.token, { issuer: 'http://127.0.0.1:9' });
    assert.equal(bad.status, 409, 'an unusable issuer is refused before anything changes');
    assert.equal((await app.call('PUT', '/admin/core-issuer', admin.token, { issuer: 'notivelo' })).status, 400);
    const ok = await app.call('PUT', '/admin/core-issuer', admin.token, { issuer: core2.issuer });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.equal((await fetch(`${app.origin}/.well-known/notivelo-auth`).then((r) => r.json())).issuer, core2.issuer);
    assert.equal((await app.call('GET', '/auth/config')).data.oidc.issuer, core2.issuer);
    assert.equal((await app.call('POST', '/auth/oidc/link', core2.accessToken(acct2), { idToken })).status, 200, 'the new core works at once');
    const acct1 = core.addAccount({ email: `old-${crypto.randomUUID().slice(0, 8)}@church.example` });
    assert.equal((await app.call('GET', '/me', core.accessToken(acct1))).status, 401, 'the old core is no longer trusted');
    // A web sign-in goes to the new core (discovery re-read for the new issuer).
    const r = await browserFor().fetch(`${PUBLIC}/api/auth/oidc/login`);
    assert.ok(r.headers.get('location')!.startsWith(`${core2.issuer}/`), r.headers.get('location')!);
  } finally {
    await app.call('PUT', '/admin/core-issuer', admin.token, { issuer: null });
    delete process.env.ADMIN_EMAILS;
    await core2.close();
  }
  assert.equal((await app.call('GET', '/auth/config')).data.oidc.issuer, core.issuer, 'cleared: back to CORE_ISSUER from the env');
});

test('cutover import: POST /admin/core-links links accounts (sub = our user id) and maps orgs (org = workspace id)', async () => {
  const admin = await app.signUp('Importer');
  const pw = await app.signUp('Imported');
  const taken = await app.signUp('Taken');
  assert.equal((await app.call('POST', '/admin/core-links', pw.token, { accounts: [] })).status, 403, 'site admins only');
  process.env.ADMIN_EMAILS = admin.user.email;
  try {
    assert.equal((await app.call('POST', '/admin/core-links', admin.token, { accounts: [{}] })).status, 400);
    const r = await app.call('POST', '/admin/core-links', admin.token, {
      accounts: [{ userId: pw.user.id }, { userId: taken.user.id, sub: 'other-sub' }, { userId: 'no-such-user' }],
      orgs: [{ workspaceId: pw.wsId, name: 'Imported Org' }, { workspaceId: 'no-such-ws' }],
    });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.linked, 2);
    assert.deepEqual(r.data.missingUsers, ['no-such-user']);
    assert.equal(r.data.orgsMapped, 1);
    assert.deepEqual(r.data.missingWorkspaces, ['no-such-ws']);
    const again = await app.call('POST', '/admin/core-links', admin.token, { accounts: [{ userId: pw.user.id }, { userId: taken.user.id, sub: 'third-sub' }] });
    assert.equal(again.data.already, 1, 're-runnable');
    assert.deepEqual(again.data.conflicts, [taken.user.id], 'a user linked to another sub is never overwritten');
    assert.equal((db.prepare('SELECT org_id FROM org_workspaces WHERE workspace_id = ?').get(pw.wsId) as { org_id: string }).org_id, pw.wsId);
    // The core's account for this user has our id as its sub: it signs straight in, whatever its email says.
    const acct = core.addAccount({ sub: pw.user.id, email: `renamed-${crypto.randomUUID().slice(0, 8)}@church.example`, email_verified: false });
    const idToken = core.sign({ sub: acct.sub, aud: core.nativeClientId, email: acct.email, email_verified: false }, { expiresIn: 600 });
    const link = await app.call('POST', '/auth/oidc/link', core.accessToken(acct), { idToken });
    assert.equal(link.status, 200, JSON.stringify(link.data));
    assert.equal(link.data.outcome, 'existing');
    assert.equal((await app.call('GET', '/me', core.accessToken(acct))).data.id, pw.user.id);
  } finally {
    delete process.env.ADMIN_EMAILS;
  }
});

test("oidc-only sign-in pages: the core's reset page and the update sentence, only in AUTH_MODE=oidc", async () => {
  const { corePasswordResetUrl } = await import('../server/identity/config.ts');
  // The core's hosted reset page: <issuer>/recover; a setting wins; off/garbage = none; no core = none.
  const env = { CORE_ISSUER: 'https://id.example.com/' } as NodeJS.ProcessEnv;
  assert.equal(corePasswordResetUrl(env), 'https://id.example.com/recover');
  assert.equal(corePasswordResetUrl({ ...env, CORE_PASSWORD_RESET_URL: 'https://id.example.com/forgot' }), 'https://id.example.com/forgot');
  for (const v of ['', 'off', 'none', '-', 'javascript:alert(1)', 'http://id.example.com/reset', 'not a url']) {
    assert.equal(corePasswordResetUrl({ ...env, CORE_PASSWORD_RESET_URL: v }), null, JSON.stringify(v));
  }
  assert.equal(corePasswordResetUrl({} as NodeJS.ProcessEnv), null);

  // AUTH_MODE=both (today): /auth/config has none of the new fields; a password sign-in works as before.
  const both = (await app.call('GET', '/auth/config')).data;
  assert.equal(both.localPasswords, true);
  assert.ok(!('signupUrl' in both) && !('passwordResetUrl' in both) && !('signup' in both), JSON.stringify(both));
  const pw = await app.signUp('Olga');
  assert.equal((await app.call('POST', '/auth/login', undefined, { email: pw.user.email, password: 'password123' })).status, 200);

  const issuer = core.issuer.replace(/\/+$/, '');
  process.env.AUTH_MODE = 'oidc';
  try {
    const c = (await app.call('GET', '/auth/config')).data;
    assert.equal(c.localPasswords, false);
    assert.ok(!('signupUrl' in c), 'no sign-up link: sign-up starts an authorization');
    assert.equal(c.passwordResetUrl, `${issuer}/recover`);
    assert.equal(c.signup, 'open', 'CORE_SIGNUP defaults to open');
    process.env.CORE_SIGNUP = 'invite';
    assert.equal((await app.call('GET', '/auth/config')).data.signup, 'invite');
    process.env.CORE_SIGNUP = 'garbage';
    assert.equal((await app.call('GET', '/auth/config')).data.signup, 'open');
    delete process.env.CORE_SIGNUP;
    // Old app builds posting a password: same code, a sentence that tells them what to do.
    const r = await app.call('POST', '/auth/login', undefined, { email: pw.user.email, password: 'password123' });
    assert.equal(r.status, 403);
    assert.equal(r.data.code, 'local_auth_disabled');
    assert.equal(r.data.error, `Update the ${APP_NAME} app, then sign in with your Church Platform.`);
    process.env.CORE_PASSWORD_RESET_URL = 'off';
    const off = (await app.call('GET', '/auth/config')).data;
    assert.ok(!('passwordResetUrl' in off), 'off: no link');
  } finally {
    delete process.env.CORE_PASSWORD_RESET_URL;
    delete process.env.CORE_SIGNUP;
    process.env.AUTH_MODE = 'both';
  }
});

test('sign-up entry: signup=1 asks the core for its sign-up page only when the core lists prompt=create, and comes back signed in', async () => {
  const { resetCoreCache } = await import('../server/identity/core.ts');
  const authorize = async (query: string) => {
    const res = await fetch(`${app.origin}/api/auth/oidc/login?${query}`, { redirect: 'manual' });
    assert.equal(res.status, 302);
    return new URL(res.headers.get('location')!);
  };
  process.env.AUTH_MODE = 'oidc';
  try {
    // A core that doesn't list prompt=create (today's): the normal sign-in, whose page offers "Create an account".
    resetCoreCache();
    assert.equal((await authorize('signup=1&return=/notes')).searchParams.get('prompt'), 'consent');
    assert.ok(!('signupDirect' in (await app.call('GET', '/auth/config')).data), 'no direct sign-up advertised');
    const old = core.addAccount({ email: `old-core-${crypto.randomUUID().slice(0, 8)}@church.example` });
    const b0 = browserFor();
    const done0 = await b0.navigate(`${PUBLIC}/api/auth/oidc/login?signup=1&return=%2Fnotes&login_hint=${encodeURIComponent(old.email)}`, (u) => u === `${PUBLIC}/notes` || u.startsWith(`${PUBLIC}/login`));
    assert.equal(done0.url, `${PUBLIC}/notes`, 'still a working sign-in');
    assert.deepEqual(core.signup.seen, []);

    // The core learns prompt=create: discovery says so, the web is told, and "Create account" goes straight there.
    core.signup.promptCreate = true;
    resetCoreCache();
    const u = await authorize('signup=1&return=/notes');
    assert.equal(u.searchParams.get('prompt'), 'create consent', 'sign-up page, and consent for the refresh token');
    for (const k of ['state', 'nonce', 'code_challenge']) assert.ok(u.searchParams.get(k), `${k} as on any sign-in`);
    assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
    assert.equal((await app.call('GET', '/auth/config')).data.signupDirect, true);
    // Sign-in without signup=1 is unchanged; silent and step-up requests never turn into a sign-up.
    assert.equal((await authorize('return=/notes')).searchParams.get('prompt'), 'consent');
    assert.equal((await authorize('signup=1&silent=1')).searchParams.get('prompt'), 'none');
    assert.equal((await authorize('signup=1&reauth=1')).searchParams.get('prompt'), 'login consent');
    assert.equal((await authorize('signup=true')).searchParams.get('prompt'), 'consent');

    // The whole way: Create account -> the core's sign-up -> back in the app, signed in, on the page asked for.
    const acct = core.addAccount({ email: `brand-new-${crypto.randomUUID().slice(0, 8)}@church.example`, name: 'Brand New' });
    const b = browserFor();
    const done = await b.navigate(`${PUBLIC}/api/auth/oidc/login?signup=1&return=%2Fnotes&login_hint=${encodeURIComponent(acct.email)}`, (x) => x === `${PUBLIC}/notes` || x.startsWith(`${PUBLIC}/login`));
    assert.equal(done.url, `${PUBLIC}/notes`);
    assert.deepEqual(core.signup.seen, ['create consent']);
    const me = await cookieCall(b, 'GET', '/me');
    assert.equal(me.status, 200);
    assert.equal(me.data.email, acct.email);
    // The return path is checked exactly as for a sign-in: another site is never the way back.
    const b2 = browserFor();
    const evil = await b2.navigate(`${PUBLIC}/api/auth/oidc/login?signup=1&return=${encodeURIComponent('//evil.example/x')}&login_hint=${encodeURIComponent(acct.email)}`, (x) => x === `${PUBLIC}/` || !x.startsWith('http://') || x.startsWith(`${PUBLIC}/login`));
    assert.equal(evil.url, `${PUBLIC}/`);

    // Sign-up by invitation (CORE_SIGNUP=invite): nothing here opens it.
    process.env.CORE_SIGNUP = 'invite';
    assert.equal((await authorize('signup=1')).searchParams.get('prompt'), 'consent');
    const inv = (await app.call('GET', '/auth/config')).data;
    assert.equal(inv.signup, 'invite');
    assert.ok(!('signupDirect' in inv));
    delete process.env.CORE_SIGNUP;

    // Passwords on (AUTH_MODE=both): the field is not sent; the password sign-up is the way in.
    process.env.AUTH_MODE = 'both';
    assert.ok(!('signupDirect' in (await app.call('GET', '/auth/config')).data));
  } finally {
    delete process.env.CORE_SIGNUP;
    core.signup.promptCreate = false;
    core.signup.seen.length = 0;
    resetCoreCache();
    process.env.AUTH_MODE = 'both';
  }
});

test('sign-up entry: plain create without a refresh token, the off switch, and a core that refuses prompt=create', async () => {
  const { resetCoreCache, DISCOVERY_TTL_MS } = await import('../server/identity/core.ts');
  const authorize = async (query: string) => {
    const res = await fetch(`${app.origin}/api/auth/oidc/login?${query}`, { redirect: 'manual' });
    assert.equal(res.status, 302);
    return new URL(res.headers.get('location')!);
  };
  const config = async () => (await app.call('GET', '/auth/config')).data;
  assert.ok(DISCOVERY_TTL_MS <= 5 * 60_000, 'discovery is re-read within minutes');
  const scopes = process.env.OIDC_SCOPES;
  process.env.AUTH_MODE = 'oidc';
  core.signup.promptCreate = true;
  try {
    // With offline_access the core gives a refresh token only with consent, and drops it for a bare `create`.
    resetCoreCache();
    assert.equal((await authorize('signup=1')).searchParams.get('prompt'), 'create consent');
    // Never with a second-factor demand (a new account can't finish it); none of our sign-ins send one.
    for (const q of ['signup=1', '', 'reauth=1', 'silent=1']) assert.equal((await authorize(q)).searchParams.has('acr_values'), false, q);
    // No refresh token asked for: plain `create`. Never together with `none`.
    process.env.OIDC_SCOPES = 'openid email profile';
    assert.equal((await authorize('signup=1')).searchParams.get('prompt'), 'create');
    assert.equal((await authorize('signup=1&silent=1')).searchParams.get('prompt'), 'none');
    if (scopes === undefined) delete process.env.OIDC_SCOPES;
    else process.env.OIDC_SCOPES = scopes;

    // The off switch: discovery still lists it, nothing sends it, and the apps are told so.
    assert.equal((await config()).signupDirect, true);
    process.env.CORE_PROMPT_CREATE = 'off';
    assert.equal((await authorize('signup=1')).searchParams.get('prompt'), 'consent');
    assert.ok(!('signupDirect' in (await config())));
    process.env.CORE_PROMPT_CREATE = 'auto';
    assert.equal((await config()).signupDirect, true);
    delete process.env.CORE_PROMPT_CREATE;

    // A rolled-back core: lists `create`, refuses it (redirect with invalid_request). The sign-in starts once more
    // without `create`, for the same page, and the person comes back signed in; `create` isn't sent for a while.
    const at = (u: string) => u.startsWith(`${PUBLIC}/login`) || u === `${PUBLIC}/notes`;
    const start = (b: ReturnType<typeof browserFor>, email: string, q = 'signup=1') => b.navigate(`${PUBLIC}/api/auth/oidc/login?${q}&return=%2Fnotes&login_hint=${encodeURIComponent(email)}`, at);
    core.signup.refuse = true;
    core.signup.seen.length = 0;
    const acct = core.addAccount({ email: `refused-${crypto.randomUUID().slice(0, 8)}@church.example` });
    const b = browserFor();
    const done = await start(b, acct.email);
    assert.equal(done.url, `${PUBLIC}/notes`, 'retried once, signed in on the page they wanted');
    assert.deepEqual(core.signup.seen, ['create consent'], 'asked for the sign-up page once');
    assert.equal((await cookieCall(b, 'GET', '/me')).status, 200);
    assert.ok(!('signupDirect' in (await config())), 'the apps stop going straight to sign-up');
    assert.equal((await authorize('signup=1')).searchParams.get('prompt'), 'consent');

    // An answer naming another issuer is not acted on: the usual error, `create` still in use.
    resetCoreCache();
    core.signup.seen.length = 0;
    core.signup.iss = 'https://evil.example';
    assert.equal((await start(browserFor(), acct.email)).url, `${PUBLIC}/login?error=login_failed`);
    assert.deepEqual(core.signup.seen, ['create consent']);
    assert.equal((await config()).signupDirect, true);
    core.signup.iss = '';

    // The retry fails too: the normal sign-in error, and no third request.
    resetCoreCache();
    core.signup.seen.length = 0;
    core.signup.refuse = 'all';
    assert.equal((await start(browserFor(), acct.email)).url, `${PUBLIC}/login?error=login_failed`);
    assert.deepEqual(core.signup.seen, ['create consent', 'consent'], 'one retry, never a second');

    // invalid_request for a sign-in that didn't carry `create`: no retry.
    resetCoreCache();
    core.signup.seen.length = 0;
    assert.equal((await start(browserFor(), acct.email, 'x=1')).url, `${PUBLIC}/login?error=login_failed`);
    assert.deepEqual(core.signup.seen, ['consent']);
    // …and asking for the retry by hand sends no `create` and is never retried either.
    core.signup.seen.length = 0;
    assert.equal((await start(browserFor(), acct.email, 'signup=1&signup_retry=1')).url, `${PUBLIC}/login?error=login_failed`);
    assert.deepEqual(core.signup.seen, ['consent']);
  } finally {
    if (scopes === undefined) delete process.env.OIDC_SCOPES;
    else process.env.OIDC_SCOPES = scopes;
    delete process.env.CORE_PROMPT_CREATE;
    core.signup.promptCreate = false;
    core.signup.refuse = false;
    core.signup.iss = '';
    core.signup.seen.length = 0;
    resetCoreCache();
    process.env.AUTH_MODE = 'both';
  }
});

test('going back from the core (access_denied) shows no error: start screen for sign-in and sign-up, same page for a step-up', async () => {
  const { resetCoreCache } = await import('../server/identity/core.ts');
  const acct = core.addAccount({ email: `back-${crypto.randomUUID().slice(0, 8)}@church.example` });
  const at = (u: string) => u.startsWith(`${PUBLIC}/login`) || u.startsWith(`${PUBLIC}/notes`) || u.startsWith(`${PUBLIC}/settings`);
  const start = (b: ReturnType<typeof browserFor>, q: string, ret = '/notes') =>
    b.navigate(`${PUBLIC}/api/auth/oidc/login?${q}return=${encodeURIComponent(ret)}&login_hint=${encodeURIComponent(acct.email)}`, at);
  // Signed in first, for the step-up below.
  const signedIn = await webLogin(acct.email);
  core.signup.promptCreate = true;
  core.signup.cancel = true;
  resetCoreCache();
  try {
    // Sign in, then back: the plain start screen, no error code, nobody signed in.
    core.signup.seen.length = 0;
    const b1 = browserFor();
    assert.equal((await start(b1, '')).url, `${PUBLIC}/login`);
    assert.equal((await cookieCall(b1, 'GET', '/me')).status, 401);
    assert.deepEqual(core.signup.seen, ['consent']);

    // Create account, then back: the same, and no second try (that is only for a core refusing `create`).
    core.signup.seen.length = 0;
    const b2 = browserFor();
    assert.equal((await start(b2, 'signup=1&')).url, `${PUBLIC}/login`);
    assert.equal((await cookieCall(b2, 'GET', '/me')).status, 401);
    assert.deepEqual(core.signup.seen, ['create consent'], 'sign-up asked once, not retried');
    const next = await fetch(`${app.origin}/api/auth/oidc/login?signup=1`, { redirect: 'manual' });
    assert.equal(new URL(next.headers.get('location')!).searchParams.get('prompt'), 'create consent', '`create` stays in use');

    // The step-up for deleting the account, then back: the page it started from, still signed in, nothing confirmed.
    const back = await start(signedIn.b, 'reauth=1&', '/settings?delete=1');
    assert.equal(back.url, `${PUBLIC}/settings?delete=1`);
    assert.equal((await cookieCall(signedIn.b, 'GET', '/me')).status, 200);

    // The answer can't be replayed, and one naming another issuer is the usual error.
    core.signup.iss = 'https://evil.example';
    assert.equal((await start(browserFor(), '')).url, `${PUBLIC}/login?error=login_failed`);
    core.signup.iss = '';
    const res = await fetch(`${app.origin}/api/auth/oidc/callback?error=access_denied&state=made-up`, { redirect: 'manual' });
    assert.equal(res.headers.get('location'), '/login?error=login_expired');
  } finally {
    core.signup.promptCreate = false;
    core.signup.cancel = false;
    core.signup.iss = '';
    core.signup.seen.length = 0;
    resetCoreCache();
  }
});

test('rollback: AUTH_MODE=oidc refuses passwords; AUTH_MODE=local turns OIDC off; both brings everything back', async () => {
  const pw = await app.signUp('Rolf');
  const acct = core.addAccount({ email: `rb-${crypto.randomUUID().slice(0, 8)}@church.example` });
  const web = await webLogin(acct.email);
  process.env.AUTH_MODE = 'oidc';
  try {
    const login = await app.call('POST', '/auth/login', undefined, { email: pw.user.email, password: 'password123' });
    assert.equal(login.status, 403);
    assert.equal(login.data.code, 'local_auth_disabled');
    assert.equal((await app.call('POST', '/auth/register', undefined, { email: 'x@y.example', name: 'X', password: 'password123' })).status, 403);
    assert.equal((await app.call('GET', '/auth/config')).data.localPasswords, false);
    // Existing app sessions keep working until they end; the core's do too.
    assert.equal((await app.call('GET', '/me', pw.token)).status, 200);
    assert.equal((await cookieCall(web.b, 'GET', '/me')).status, 200);
    // Our connector AS stays open in oidc mode (MCP_AS unset = own, owner decision 2026-12-13; tests/oauth-own-oidc.test.ts).
    assert.notEqual((await fetch(`${app.origin}/oauth/register`, { method: 'POST' })).status, 404);
    assert.equal((await fetch(`${app.origin}/oauth/authorize?client_id=x`, { redirect: 'manual' })).headers.get('location'), '/oauth/consent?error=invalid_client');
  } finally {
    process.env.AUTH_MODE = 'local';
  }
  try {
    assert.equal((await app.call('GET', '/auth/config')).data.oidc, undefined);
    assert.equal((await fetch(`${app.origin}/api/auth/oidc/login`, { redirect: 'manual' })).status, 404, 'no new core sign-ins in local mode');
    // No forced logouts: a web session made through the core is still honoured in local mode…
    assert.equal((await cookieCall(web.b, 'GET', '/me')).status, 200, 'existing web sessions are honoured in local mode');
    assert.equal((await app.call('POST', '/auth/login', undefined, { email: pw.user.email, password: 'password123' })).status, 200);
    // …unless the operator says otherwise.
    process.env.OIDC_HONOUR_IN_LOCAL = '0';
    assert.equal((await cookieCall(web.b, 'GET', '/me')).status, 401, 'OIDC_HONOUR_IN_LOCAL=0: cookies ignored');
  } finally {
    delete process.env.OIDC_HONOUR_IN_LOCAL;
    process.env.AUTH_MODE = 'both';
  }
  assert.equal((await cookieCall(web.b, 'GET', '/me')).status, 200, 'the web session survives a rollback and roll-forward');
});

test('runtime flag: the mode flips at once without a restart, wins over AUTH_MODE, and clears back to it', async () => {
  const { setRuntimeAuthMode, authMode } = await import('../server/identity/config.ts');
  const pw = await app.signUp('Flip');
  const login = () => app.call('POST', '/auth/login', undefined, { email: pw.user.email, password: 'password123' });
  try {
    setRuntimeAuthMode('oidc');
    assert.equal(authMode(), 'oidc');
    assert.equal((await login()).status, 403);
    assert.equal((await app.call('GET', '/me', pw.token)).status, 200, 'existing app sessions are honoured after the switch');
    setRuntimeAuthMode('both'); // instant rollback
    assert.equal((await login()).status, 200);
    setRuntimeAuthMode('local');
    assert.equal((await app.call('GET', '/auth/config')).data.oidc, undefined);
  } finally {
    setRuntimeAuthMode(null);
  }
  assert.equal(authMode(), 'both', 'back to AUTH_MODE');
});

async function waitFor(cond: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('core-v1 profile: CORE_API_URL=off and no webhook secret; sign-in never calls /v1 and memberships stay ours', async () => {
  const { checkIdentityConfig } = await import('../server/identity/config.ts');
  const { sweepMemberships } = await import('../server/identity/memberships.ts');
  const saved = { api: process.env.CORE_API_URL, hook: process.env.CORE_WEBHOOK_SECRET };
  process.env.CORE_API_URL = 'off';
  delete process.env.CORE_WEBHOOK_SECRET;
  const admin = await app.signUp('V1 Admin');
  const member = await app.signUp('V1 Member');
  process.env.ADMIN_EMAILS = admin.user.email;
  try {
    assert.equal(checkIdentityConfig({ ...process.env, NODE_ENV: 'production', AUTH_MODE: 'oidc' }), null, 'starts without /v1 and webhook secret');
    // The admin's workspace, shared with the member, mapped to an org by the cutover import.
    db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").run(admin.wsId, member.user.id, new Date().toISOString());
    const r = await app.call('POST', '/admin/core-links', admin.token, { accounts: [{ userId: admin.user.id }, { userId: member.user.id }], orgs: [{ workspaceId: admin.wsId, name: 'V1 Org' }] });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const before = (await app.call('GET', '/workspaces', member.token)).data.map((w: { id: string }) => w.id).sort();

    // The core account has no memberships at all (core-v1 has no /v1/memberships): nothing is removed.
    const calls = core.apiCalls.length;
    const acct = core.addAccount({ sub: member.user.id, email: member.user.email, memberships: [] });
    const { b, finalUrl } = await webLogin(acct.email);
    assert.equal(finalUrl, `${PUBLIC}/notes`);
    assert.equal((await cookieCall(b, 'GET', '/me')).data.id, member.user.id, 'same account');
    const idToken = core.sign({ sub: acct.sub, aud: core.nativeClientId, email: acct.email, email_verified: true }, { expiresIn: 600 });
    assert.equal((await app.call('POST', '/auth/oidc/link', core.accessToken(acct), { idToken })).status, 200);
    assert.equal(await sweepMemberships(0), 0, 'the hourly sweep does nothing');
    assert.deepEqual(core.apiCalls.slice(calls), [], 'no /v1 call (and no service token)');
    const after = (await cookieCall(b, 'GET', '/workspaces')).data.map((w: { id: string }) => w.id).sort();
    assert.deepEqual(after, before, 'workspace memberships are Notivelo\'s own');
    assert.ok(after.includes(admin.wsId));

    // Webhooks: no secret, so every delivery is refused (and nothing is changed).
    const res = await fetch(`${app.origin}/api/core/webhooks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 401);
  } finally {
    delete process.env.ADMIN_EMAILS;
    if (saved.api === undefined) delete process.env.CORE_API_URL;
    else process.env.CORE_API_URL = saved.api;
    process.env.CORE_WEBHOOK_SECRET = saved.hook;
  }
});
