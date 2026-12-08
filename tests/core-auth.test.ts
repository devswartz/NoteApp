// Universal Core sign-in against the mock core (tests/fixtures/mockCore.ts, panva oidc-provider):
// web BFF login, linking by verified email, native core tokens on REST and sockets, back-channel logout,
// org → workspace sync and membership webhooks, AUTH_MODE rollback. docs/design/core-auth-migration.md §8.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { WebSocket } from 'ws';
import { startTestApp, type TestApp } from './helpers/app.ts';
import { Browser, startMockCore, type MockCore } from './fixtures/mockCore.ts';

const PUBLIC = 'http://localhost:5173'; // PUBLIC_URL outside production
const WEBHOOK_SECRET = 'test-core-webhook-secret';
let core: MockCore;
let app: TestApp;
let db: typeof import('../server/db.ts').db;

before(async () => {
  core = await startMockCore({ appOrigin: PUBLIC });
  Object.assign(process.env, {
    AUTH_MODE: 'both',
    OIDC_ISSUER: core.issuer,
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
  // The password still works too (AUTH_MODE=both).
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

test('native: core access token on REST after linking with the ID token; WS connect, re-auth and back-channel logout', async () => {
  const acct = core.addAccount({ email: `native-${crypto.randomUUID().slice(0, 8)}@church.example`, org: 'org-1', role: 'member', ent: ['notivelo.pro'] });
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
  assert.equal((await app.call('GET', '/me', core.accessToken(acct, {}, 'someone-else'))).status, 401);
  const forged = (await import('jsonwebtoken')).default.sign({ iss: core.issuer, sub: acct.sub, aud: 'notivelo' }, crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey, { algorithm: 'ES256', keyid: 'x', expiresIn: 600 });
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

test('orgs: memberships from the core map to workspaces; membership webhooks add and remove', async () => {
  const owner = await app.signUp('Olga');
  const ws = owner.wsId;
  const { mapOrgToWorkspace } = await import('../server/identity/users.ts');
  mapOrgToWorkspace('org-grace', ws, 'Grace Church');
  const acct = core.addAccount({ email: `m-${crypto.randomUUID().slice(0, 8)}@church.example`, orgs: [{ id: 'org-grace', name: 'Grace Church', role: 'admin' }, { id: 'org-unmapped', name: 'X', role: 'member' }] });
  const { b } = await webLogin(acct.email);
  const list = await cookieCall(b, 'GET', '/workspaces');
  const grace = list.data.find((w: { id: string }) => w.id === ws);
  assert.ok(grace, 'member of the mapped workspace');
  assert.equal(grace.role, 'admin');
  const me = await cookieCall(b, 'GET', '/me');

  const send = async (body: object, sig?: string) => {
    const raw = JSON.stringify(body);
    const res = await fetch(`${app.origin}/api/core/webhooks`, { method: 'POST', headers: { 'content-type': 'application/json', 'core-signature': sig ?? core.signWebhook(WEBHOOK_SECRET, raw) }, body: raw });
    return res.status;
  };
  assert.equal(await send({ id: 'e1', type: 'membership.deleted', data: { sub: acct.sub, org_id: 'org-grace' } }, 't=1,v1=00'), 401, 'bad signature');
  // Removal closes their sockets.
  const sock = new WebSocket(`${app.wsOrigin}/api/events`, ['noteapp.v1'], { headers: { cookie: b.cookieHeader(PUBLIC), origin: PUBLIC } });
  await new Promise((r) => sock.once('message', r));
  const closed = new Promise<number>((r) => sock.once('close', (c) => r(c)));
  assert.equal(await send({ id: 'e2', type: 'membership.deleted', data: { sub: acct.sub, org_id: 'org-grace' } }), 200);
  assert.equal(await closed, 4401);
  assert.ok(!(await cookieCall(b, 'GET', '/workspaces')).data.some((w: { id: string }) => w.id === ws));
  assert.equal(await send({ id: 'e2', type: 'membership.deleted', data: { sub: acct.sub, org_id: 'org-grace' } }), 200, 'duplicate is fine');
  assert.equal(await send({ id: 'e3', type: 'membership.created', data: { sub: acct.sub, org_id: 'org-grace', role: 'viewer' } }), 200);
  const back = (await cookieCall(b, 'GET', '/workspaces')).data.find((w: { id: string }) => w.id === ws);
  assert.equal(back.role, 'viewer');
  assert.equal(await send({ id: 'e4', type: 'something.else', data: {} }), 202);
  // A Notivelo-added membership is never removed by org sync.
  const { syncOrgMemberships } = await import('../server/identity/users.ts');
  const removed = syncOrgMemberships(me.data.id, []).removed;
  assert.deepEqual(removed, [ws]);
  assert.deepEqual(syncOrgMemberships(owner.user.id, []).removed, [], 'owner of the workspace keeps it');
});

test('entitlements gate: default allow, enforced only with ENTITLEMENTS_ENFORCE=1', async () => {
  const { entitled, requireEntitlement } = await import('../server/identity/entitlements.ts');
  assert.equal(entitled('flow', undefined), true, 'no ent claim → allow');
  assert.equal(entitled('flow', ['notivelo.pro']), true);
  assert.equal(entitled('flow', ['notivelo.free']), false);
  assert.equal(entitled('not-a-gated-feature', []), true);
  const run = (ent: string[] | undefined) => {
    let status = 0;
    let passed = false;
    const res = { status: (s: number) => ((status = s), { json: () => undefined }) };
    requireEntitlement('flow')({ identity: { claims: { ent } }, user: { id: 'u' } } as never, res as never, () => (passed = true));
    return passed ? 'next' : status;
  };
  assert.equal(run(['notivelo.free']), 'next', 'not enforced: logs and allows');
  process.env.ENTITLEMENTS_ENFORCE = '1';
  try {
    assert.equal(run(['notivelo.free']), 403);
    assert.equal(run(['notivelo.team']), 'next');
    assert.equal(run(undefined), 'next');
  } finally {
    delete process.env.ENTITLEMENTS_ENFORCE;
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
    // Our connector AS takes no new connections in oidc mode (old ones still refresh: tests/core-auth-mcp.test.ts).
    assert.equal((await fetch(`${app.origin}/oauth/register`, { method: 'POST' })).status, 404);
    assert.equal((await fetch(`${app.origin}/oauth/authorize?client_id=x`, { redirect: 'manual' })).status, 404);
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
