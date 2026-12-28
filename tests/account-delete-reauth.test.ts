// Account deletion for accounts without a usable password (docs/design/account-deletion-reauth.md): the server picks
// the confirmation per account (password | reauth); reauth needs a recent core authentication bound to the request
// (web session auth_time, core access token auth_time, or a fresh core ID token), never a client flag. Against the
// mock core (tests/fixtures/mockCore.ts), in AUTH_MODE both and oidc. Password accounts keep the password.
// With CORE_ACCOUNT_DELETE_APP=off: by default an account on the shared login is deleted at the core instead.
import { before, after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startTestApp, type TestApp } from './helpers/app.ts';
import { Browser, startMockCore, type MockAccount, type MockCore } from './fixtures/mockCore.ts';

const PUBLIC = 'http://localhost:5173'; // PUBLIC_URL outside production
let core: MockCore;
let app: TestApp;
let db: typeof import('../server/db.ts').db;
let resetRateLimits: () => void;

before(async () => {
  core = await startMockCore({ appOrigin: PUBLIC });
  Object.assign(process.env, {
    AUTH_MODE: 'both',
    CORE_ISSUER: core.issuer,
    OIDC_CLIENT_ID: core.webClientId,
    OIDC_CLIENT_SECRET: core.webClientSecret,
    OIDC_NATIVE_CLIENT_ID: core.nativeClientId,
    OIDC_PROVIDER_NAME: 'Notivelo ID',
    // The confirmations Notivelo does itself; the shared deletion at the core is tests/shared-account-delete.test.ts.
    CORE_ACCOUNT_DELETE_APP: 'off',
  });
  app = await startTestApp();
  db = (await import('../server/db.ts')).db;
  resetRateLimits = (await import('../server/ratelimit.ts')).resetRateLimits;
});
after(async () => {
  await app.close();
  await core.close();
});
beforeEach(() => {
  process.env.AUTH_MODE = 'both';
  resetRateLimits();
});

const nowS = () => Math.floor(Date.now() / 1000);
const browserFor = () => new Browser({ [PUBLIC]: app.origin });
const newCoreAccount = (tag: string) => core.addAccount({ email: `${tag}-${crypto.randomUUID().slice(0, 8)}@church.example`, name: `${tag} person` });

/** Web: a core sign-in (reauth: the step-up for deletion) that ends back at `ret`. */
async function webLogin(email: string, o: { ret?: string; reauth?: boolean; b?: Browser } = {}) {
  const ret = o.ret ?? '/notes';
  const b = o.b ?? browserFor();
  const start = `${PUBLIC}/api/auth/oidc/login?${o.reauth ? 'reauth=1&' : ''}return=${encodeURIComponent(ret)}&login_hint=${encodeURIComponent(email)}`;
  const first = await b.fetch(start);
  assert.equal(first.status, 302);
  const authorize = new URL(first.headers.get('location')!);
  const done = await b.navigate(authorize.toString(), (u) => u === `${PUBLIC}${ret}` || u.startsWith(`${PUBLIC}/login`));
  return { b, finalUrl: done.url, authorize };
}

async function cookieCall(b: Browser, method: string, path: string, body?: unknown, bearer?: string) {
  const res = await b.fetch(`${PUBLIC}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', origin: PUBLIC, ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

/** Make every web session of `userId` look `ageS` seconds past its sign-in (auth_time). */
function ageSessions(userId: string, ageS: number) {
  const rows = db.prepare('SELECT id, claims FROM bff_sessions WHERE user_id = ?').all(userId) as { id: string; claims: string | null }[];
  for (const r of rows) {
    const c = r.claims ? JSON.parse(r.claims) : {};
    db.prepare('UPDATE bff_sessions SET claims = ? WHERE id = ?').run(JSON.stringify({ ...c, authTime: nowS() - ageS }), r.id);
  }
}

const userExists = (id: string) => !!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id);

test('password accounts keep the password (AUTH_MODE both): preview says password; wrong refused, right deletes', async () => {
  const u = await app.signUp('Paula');
  const p = await app.call('GET', '/auth/account/deletion-preview', u.token);
  assert.equal(p.status, 200);
  assert.equal(p.data.deleteConfirm, 'password');
  assert.equal(p.data.reauthValidUntil, undefined);
  const wrong = await app.call('DELETE', '/auth/account', u.token, { password: 'not-it-at-all' });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.data.error, 'Incorrect password');
  assert.equal((await app.call('DELETE', '/auth/account', u.token, { password: 'password123' })).status, 200);
  assert.equal(userExists(u.user.id), false);
});

test('a password account linked to the core later still confirms with its password (both), on the web session too', async () => {
  const u = await app.signUp('Lena');
  core.addAccount({ email: u.user.email, name: 'Lena Core' });
  const { b } = await webLogin(u.user.email);
  const p = await cookieCall(b, 'GET', '/auth/account/deletion-preview');
  assert.equal(p.data.deleteConfirm, 'password');
  // A fresh core sign-in is not a substitute for the password of a password account.
  assert.equal((await cookieCall(b, 'DELETE', '/auth/account', {})).status, 401);
  assert.equal((await cookieCall(b, 'DELETE', '/auth/account', { password: 'password123' })).status, 200);
  assert.equal(userExists(u.user.id), false);
});

test('core-created account (both): stale or missing re-authentication refused, the step-up sign-in then deletes', async () => {
  const acct = newCoreAccount('created');
  const { b } = await webLogin(acct.email);
  const me = await cookieCall(b, 'GET', '/me');
  const userId = me.data.id as string;

  let p = await cookieCall(b, 'GET', '/auth/account/deletion-preview');
  assert.equal(p.data.deleteConfirm, 'reauth');
  assert.equal(p.data.reauthUrl, '/api/auth/oidc/login?reauth=1');
  assert.equal(p.data.reauthMaxAgeS, 300);

  // Ten minutes later: no longer counts.
  ageSessions(userId, 600);
  p = await cookieCall(b, 'GET', '/auth/account/deletion-preview');
  assert.equal(p.data.reauthValidUntil, null);
  const none = await cookieCall(b, 'DELETE', '/auth/account', {});
  assert.equal(none.status, 403);
  assert.equal(none.data.code, 'delete_reauth_required');
  assert.equal(none.data.deleteConfirm, 'reauth');
  assert.match(none.data.error, /Confirm with your Notivelo ID first/);
  // A client flag proves nothing.
  assert.equal((await cookieCall(b, 'DELETE', '/auth/account', { reauthenticated: true, authTime: nowS() })).status, 403);
  // Its random local password never matches anyway; a password gets the sentence for older apps, not "wrong password".
  const pw = await cookieCall(b, 'DELETE', '/auth/account', { password: 'password123' });
  assert.equal(pw.status, 403);
  assert.equal(pw.data.code, 'delete_reauth_required');
  assert.equal(pw.data.passwordNotUsed, true);
  assert.match(pw.data.error, /not a password\. Delete it in the web app at localhost:5173: Settings → Delete account\./);
  assert.ok(userExists(userId));

  // The step-up: max_age=0 and prompt=login at the core, back to the page that asked.
  const ret = '/w/x/settings?delete=1';
  const { finalUrl, authorize } = await webLogin(acct.email, { ret, reauth: true, b });
  assert.equal(authorize.searchParams.get('max_age'), '0');
  assert.deepEqual(authorize.searchParams.get('prompt')!.split(' ').sort(), ['consent', 'login']);
  assert.equal(finalUrl, `${PUBLIC}${ret}`);
  p = await cookieCall(b, 'GET', '/auth/account/deletion-preview');
  assert.ok(p.data.reauthValidUntil && Date.parse(p.data.reauthValidUntil) > Date.now());
  const ok = await cookieCall(b, 'DELETE', '/auth/account', {});
  assert.equal(ok.status, 200);
  assert.equal(userExists(userId), false);
  assert.equal((await cookieCall(b, 'GET', '/me')).status, 401);
});

test('a token refresh keeps the session auth_time (a refresh is not an authentication)', async () => {
  const acct = newCoreAccount('refresh');
  const { b } = await webLogin(acct.email);
  const userId = (await cookieCall(b, 'GET', '/me')).data.id as string;
  ageSessions(userId, 600);
  // Expire the 5-minute access token so the next request refreshes it at the core.
  db.prepare('UPDATE bff_sessions SET access_expires_at = ? WHERE user_id = ?').run(new Date(Date.now() - 1000).toISOString(), userId);
  assert.equal((await cookieCall(b, 'GET', '/me')).status, 200);
  const row = db.prepare('SELECT claims, access_expires_at FROM bff_sessions WHERE user_id = ? AND revoked_at IS NULL').get(userId) as { claims: string; access_expires_at: string };
  assert.ok(Date.parse(row.access_expires_at) > Date.now(), 'refreshed');
  assert.ok(nowS() - JSON.parse(row.claims).authTime >= 590, 'auth_time unchanged by the refresh');
  assert.equal((await cookieCall(b, 'DELETE', '/auth/account', {})).status, 403);
});

/** Link a native sign-in (core token + ID token), as the apps do. */
async function nativeLink(acct: MockAccount) {
  const idToken = core.sign({ sub: acct.sub, aud: core.nativeClientId, email: acct.email, email_verified: true, name: acct.name }, { expiresIn: 600 });
  const r = await app.call('POST', '/auth/oidc/link', core.accessToken(acct), { idToken });
  assert.equal(r.status, 200);
  return r.data.user.id as string;
}

test('native (core access token): auth_time of the token, or a fresh ID token; stale and missing refused', async () => {
  const acct = newCoreAccount('native');
  const userId = await nativeLink(acct);
  const stale = core.accessToken(acct, { auth_time: nowS() - 900 });
  // Shaped like core.accessToken() but without auth_time.
  const noAuthTime = core.sign(
    { sub: acct.sub, aud: core.audience, client_id: core.nativeClientId, scope: 'openid email profile offline_access', sid: `s-${acct.sub.slice(0, 8)}`, acr: 'aal1', amr: ['pwd'] },
    { typ: 'at+jwt', expiresIn: 900 },
  );

  const p = await app.call('GET', '/auth/account/deletion-preview', stale);
  assert.equal(p.data.deleteConfirm, 'reauth');
  assert.equal(p.data.reauthValidUntil, null);
  assert.equal((await app.call('DELETE', '/auth/account', noAuthTime, {})).status, 403);
  const r = await app.call('DELETE', '/auth/account', stale, {});
  assert.equal(r.status, 403);
  assert.equal(r.data.code, 'delete_reauth_required');
  // An older build sends the password: a clear sentence, not "Incorrect password", and not a 401 (which signs it out).
  const old = await app.call('DELETE', '/auth/account', stale, { password: 'whatever-they-typed' });
  assert.equal(old.status, 403);
  assert.match(old.data.error, /Delete it in the web app at/);
  resetRateLimits(); // keep the per-user bucket (5) out of the way
  // ID tokens that don't count: stale auth_time, another account, not signed by the core.
  const other = newCoreAccount('other');
  const idFor = (sub: string, authTime: number) => core.sign({ sub, aud: core.nativeClientId, auth_time: authTime }, { expiresIn: 300 });
  assert.equal((await app.call('DELETE', '/auth/account', stale, { reauthIdToken: idFor(acct.sub, nowS() - 900) })).status, 403);
  assert.equal((await app.call('DELETE', '/auth/account', stale, { reauthIdToken: idFor(other.sub, nowS()) })).status, 403);
  const forged = idFor(acct.sub, nowS()).split('.');
  forged[2] = Buffer.from('nope').toString('base64url');
  assert.equal((await app.call('DELETE', '/auth/account', stale, { reauthIdToken: forged.join('.') })).status, 403);
  assert.ok(userExists(userId));
  resetRateLimits();
  // A fresh ID token from the app's own re-authentication (system browser, max_age=0) deletes.
  assert.equal((await app.call('DELETE', '/auth/account', stale, { reauthIdToken: idFor(acct.sub, nowS() - 5) })).status, 200);
  assert.equal(userExists(userId), false);

  // A fresh access token (auth_time now) deletes on its own.
  const acct2 = newCoreAccount('native2');
  const user2 = await nativeLink(acct2);
  assert.equal((await app.call('DELETE', '/auth/account', core.accessToken(acct2, { auth_time: nowS() - 10 }), {})).status, 200);
  assert.equal(userExists(user2), false);
});

test('reauth refusals are rate limited like password checks', async () => {
  const acct = newCoreAccount('limited');
  await nativeLink(acct);
  const stale = core.accessToken(acct, { auth_time: nowS() - 900 });
  const codes: number[] = [];
  for (let i = 0; i < 7; i++) codes.push((await app.call('DELETE', '/auth/account', stale, {})).status);
  assert.deepEqual(codes.slice(0, 5), [403, 403, 403, 403, 403]);
  assert.equal(codes[6], 429);
});

test('AUTH_MODE=oidc: every account confirms by re-authentication; a password session plus the core cookie works', async () => {
  // Made while passwords still worked.
  const pwUser = await app.signUp('Olive');
  const created = newCoreAccount('oidc');
  const { b: cb } = await webLogin(created.email);
  const createdId = (await cookieCall(cb, 'GET', '/me')).data.id as string;
  process.env.AUTH_MODE = 'oidc';

  // The password account (its app session still works in oidc): reauth now, and its password no longer deletes.
  const p = await app.call('GET', '/auth/account/deletion-preview', pwUser.token);
  assert.equal(p.data.deleteConfirm, 'reauth');
  const old = await app.call('DELETE', '/auth/account', pwUser.token, { password: 'password123' });
  assert.equal(old.status, 403);
  assert.equal(old.data.passwordNotUsed, true);
  assert.ok(userExists(pwUser.user.id));
  // The web page on the password session goes through the step-up (which links the account by its verified email);
  // the request still carries the old bearer token, and the browser's fresh core session counts for the same user.
  core.addAccount({ email: pwUser.user.email, name: 'Olive Core' });
  const { b } = await webLogin(pwUser.user.email, { ret: '/settings?delete=1', reauth: true });
  // Someone else's fresh core session does not count for this account.
  assert.equal((await cookieCall(cb, 'DELETE', '/auth/account', {}, pwUser.token)).status, 403);
  assert.equal((await cookieCall(b, 'DELETE', '/auth/account', {}, pwUser.token)).status, 200);
  assert.equal(userExists(pwUser.user.id), false);

  // The core-created account: stale refused, step-up deletes.
  ageSessions(createdId, 400);
  const r = await cookieCall(cb, 'DELETE', '/auth/account', {});
  assert.equal(r.status, 403);
  assert.equal(r.data.code, 'delete_reauth_required');
  await webLogin(created.email, { ret: '/settings?delete=1', reauth: true, b: cb });
  assert.equal((await cookieCall(cb, 'DELETE', '/auth/account', {})).status, 200);
  assert.equal(userExists(createdId), false);
});

test('without new core sign-ins (AUTH_MODE local) a core-created account falls back to the password', async () => {
  const acct = newCoreAccount('local');
  const { b } = await webLogin(acct.email);
  process.env.AUTH_MODE = 'local';
  // The core session cookie is still honoured in local (OIDC_HONOUR_IN_LOCAL), but a step-up can't be started.
  const p = await cookieCall(b, 'GET', '/auth/account/deletion-preview');
  assert.equal(p.status, 200);
  assert.equal(p.data.deleteConfirm, 'password');
});
