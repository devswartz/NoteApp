// The web sign-out names the session it is meant for (server/identity/routes.ts POST /api/auth/oidc/logout `for`,
// GET /api/me `sessionRef`): a sign-out that arrives late ends that session and no other. Against the real server and
// the mock core (tests/fixtures/mockCore.ts). The browser side is tests/sign-out-pending.test.ts.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startTestApp, type TestApp } from './helpers/app.ts';
import { Browser, startMockCore, type MockCore } from './fixtures/mockCore.ts';

const PUBLIC = 'http://localhost:5173'; // PUBLIC_URL outside production
let core: MockCore;
let app: TestApp;

before(async () => {
  core = await startMockCore({ appOrigin: PUBLIC });
  Object.assign(process.env, {
    AUTH_MODE: 'both',
    CORE_ISSUER: core.issuer,
    OIDC_CLIENT_ID: core.webClientId,
    OIDC_CLIENT_SECRET: core.webClientSecret,
    OIDC_NATIVE_CLIENT_ID: core.nativeClientId,
  });
  app = await startTestApp();
});
after(async () => {
  await app.close();
  await core.close();
});

const browserFor = () => new Browser({ [PUBLIC]: app.origin });
/** A second browser object holding the same cookies: what the browser still has when an answer never arrived. */
function copyOf(b: Browser): Browser {
  const c = browserFor();
  c.jar = new Map([...b.jar].map(([host, cookies]) => [host, new Map(cookies)]));
  return c;
}
const newAccount = (tag: string) => core.addAccount({ email: `${tag}-${crypto.randomUUID().slice(0, 8)}@church.example`, name: tag });

async function signInto(b: Browser, email: string) {
  const done = await b.navigate(`${PUBLIC}/api/auth/oidc/login?return=%2Fnotes&login_hint=${encodeURIComponent(email)}`, (u) => u === `${PUBLIC}/notes` || u.startsWith(`${PUBLIC}/login`));
  assert.equal(done.url, `${PUBLIC}/notes`);
}
async function webLogin(email: string) {
  const b = browserFor();
  await signInto(b, email);
  return b;
}
async function call(b: Browser, method: string, path: string, body?: unknown, origin: string | null = PUBLIC) {
  const res = await b.fetch(`${PUBLIC}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null, setCookie: res.headers.getSetCookie() };
}
const me = (b: Browser) => call(b, 'GET', '/me');
const refOf = async (b: Browser) => (await me(b)).data.sessionRef as string;

test('GET /me names the web session: the same name every time, another one per session, none for a token sign-in', async () => {
  const acct = newAccount('ref');
  const a = await webLogin(acct.email);
  const first = await refOf(a);
  assert.match(first, /^[0-9a-f]{32}$/);
  assert.equal(await refOf(a), first);
  const b = await webLogin(acct.email);
  assert.notEqual(await refOf(b), first, 'a second sign-in of the same person is another session');
  // The name is not the cookie, the session id or anything they can be worked out from.
  assert.ok(!a.cookieHeader(PUBLIC).includes(first));
  const pw = await app.signUp('Token');
  const viaToken = await app.call('GET', '/me', pw.token);
  assert.equal(viaToken.status, 200);
  assert.equal(viaToken.data.sessionRef, undefined);
});

test('a sign-out for this session ends it, also from a client that names none (older clients)', async () => {
  const acct = newAccount('own');
  const a = await webLogin(acct.email);
  const out = await call(a, 'POST', '/auth/oidc/logout', { for: await refOf(a) });
  assert.equal(out.status, 200);
  assert.equal(out.data.session, 'ended');
  assert.match(out.data.endSessionUrl, /\/session\/end\?/);
  assert.equal((await me(a)).status, 401);

  const old = await webLogin(acct.email);
  const plain = await call(old, 'POST', '/auth/oidc/logout', {});
  assert.equal(plain.status, 200);
  assert.equal(plain.data.session, 'ended');
  assert.equal((await me(old)).status, 401);
});

test('a late sign-out never ends a newer session: signed in again, another person, another browser tab', async () => {
  const acct = newAccount('late');
  const b = await webLogin(acct.email);
  const oldRef = await refOf(b);
  // Signed out without a network (nothing reached the server), then signed in again in the same browser.
  await signInto(b, acct.email);
  const newRef = await refOf(b);
  assert.notEqual(newRef, oldRef);
  // The late sign-out arrives now, with the browser's current cookies, and again (a repeated retry, a second tab).
  for (let i = 0; i < 3; i++) {
    const late = await call(b, 'POST', '/auth/oidc/logout', { for: oldRef });
    assert.equal(late.status, 200);
    assert.deepEqual(late.data, { ok: true, endSessionUrl: null, session: 'other' });
    assert.deepEqual(late.setCookie, [], 'the newer session keeps its cookies');
  }
  const still = await me(b);
  assert.equal(still.status, 200);
  assert.equal(still.data.sessionRef, newRef);
  assert.equal(still.data.email, acct.email);

  // Another person signed in on the device meanwhile: their session stays too.
  const other = newAccount('nextperson');
  const theirs = await webLogin(other.email);
  const lateForOld = await call(theirs, 'POST', '/auth/oidc/logout', { for: oldRef });
  assert.equal(lateForOld.data.session, 'other');
  const them = await me(theirs);
  assert.equal(them.status, 200);
  assert.equal(them.data.email, other.email);

  // The CSRF rules come first, as for any write: a late sign-out from elsewhere is refused, not answered.
  assert.equal((await call(theirs, 'POST', '/auth/oidc/logout', { for: oldRef }, 'https://evil.example')).status, 403);
});

test('the same session with a reissued or missing CSRF token still ends signed out', async () => {
  const acct = newAccount('csrf');
  // Reissued: the cookie went missing (expired, cleared) and the next answer brought a new one for the same session.
  const a = await webLogin(acct.email);
  const ref = await refOf(a);
  const before = a.cookies(PUBLIC).get('nv_csrf');
  a.cookies(PUBLIC).delete('nv_csrf');
  assert.equal(await refOf(a), ref, 'the session keeps its name');
  const after = a.cookies(PUBLIC).get('nv_csrf');
  assert.ok(after && after !== before, 'a new CSRF token for the same session');
  const out = await call(a, 'POST', '/auth/oidc/logout', { for: ref });
  assert.equal(out.data.session, 'ended');
  assert.equal((await me(a)).status, 401);

  // Missing at the moment the sign-out is sent: refused once with a new cookie, then it goes through.
  const b = await webLogin(acct.email);
  const refB = await refOf(b);
  b.cookies(PUBLIC).delete('nv_csrf');
  const refused = await call(b, 'POST', '/auth/oidc/logout', { for: refB });
  assert.equal(refused.status, 403);
  assert.equal(refused.data.code, 'csrf_token');
  assert.equal((await me(b)).status, 200, 'not ended by the refused request');
  const again = await call(b, 'POST', '/auth/oidc/logout', { for: refB });
  assert.equal(again.data.session, 'ended');
  assert.equal((await me(b)).status, 401);

  // A token that belongs to another session does not pass for this one.
  const c = await webLogin(acct.email);
  const d = await webLogin(acct.email);
  c.cookies(PUBLIC).set('nv_csrf', d.cookies(PUBLIC).get('nv_csrf')!);
  assert.equal((await call(c, 'POST', '/auth/oidc/logout', { for: await refOf(d) })).status, 403);
});

test('a sign-out whose answer was lost: sent again it reports no session and gives the core sign-out for that session only', async () => {
  const acct = newAccount('lost');
  const b = await webLogin(acct.email);
  const ref = await refOf(b);
  const kept = copyOf(b); // the browser never saw the answer: it still holds both cookies
  const first = await call(b, 'POST', '/auth/oidc/logout', { for: ref });
  assert.equal(first.data.session, 'ended');
  const hint = new URL(first.data.endSessionUrl).searchParams.get('id_token_hint');
  assert.ok(hint);
  assert.equal((await me(kept)).status, 401, 'the session is over at the server');

  // Without that session's own CSRF token: nothing.
  const noToken = copyOf(kept);
  noToken.cookies(PUBLIC).delete('nv_csrf');
  assert.deepEqual((await call(noToken, 'POST', '/auth/oidc/logout', { for: ref })).data, { ok: true, endSessionUrl: null, session: 'none' });
  // With another session's token: nothing.
  const elsewhere = await webLogin(acct.email);
  const wrongToken = copyOf(kept);
  wrongToken.cookies(PUBLIC).set('nv_csrf', elsewhere.cookies(PUBLIC).get('nv_csrf')!);
  assert.equal((await call(wrongToken, 'POST', '/auth/oidc/logout', { for: ref })).data.endSessionUrl, null);
  // From another origin: nothing.
  assert.equal((await call(copyOf(kept), 'POST', '/auth/oidc/logout', { for: ref }, 'https://evil.example')).data.endSessionUrl, null);
  // Naming another session, or none: nothing.
  assert.equal((await call(copyOf(kept), 'POST', '/auth/oidc/logout', { for: await refOf(elsewhere) })).data.endSessionUrl, null);
  assert.equal((await call(copyOf(kept), 'POST', '/auth/oidc/logout', {})).data.endSessionUrl, null);
  // Someone else's live session asking with this session's name: theirs stays, and they get nothing of it.
  const asOther = await call(elsewhere, 'POST', '/auth/oidc/logout', { for: ref });
  assert.deepEqual(asOther.data, { ok: true, endSessionUrl: null, session: 'other' });
  assert.equal((await me(elsewhere)).status, 200);

  // The browser the sign-out came from, sending it again: no session to end, the core's sign-out for that session.
  const again = await call(kept, 'POST', '/auth/oidc/logout', { for: ref });
  assert.equal(again.status, 200);
  assert.equal(again.data.session, 'none');
  assert.equal(new URL(again.data.endSessionUrl).searchParams.get('id_token_hint'), hint);
  assert.ok(!kept.cookies(PUBLIC).has('nv_session') && !kept.cookies(PUBLIC).has('nv_csrf'), 'the cookies are cleared now');
  // And once more, now without cookies: nothing left to do.
  assert.deepEqual((await call(kept, 'POST', '/auth/oidc/logout', { for: ref })).data, { ok: true, endSessionUrl: null, session: 'none' });
});

test('fresh=1 asks the core for a fresh login, like the account-deletion confirmation does', async () => {
  const b = browserFor();
  const plain = await b.fetch(`${PUBLIC}/api/auth/oidc/login?return=%2F`);
  assert.equal(plain.status, 302);
  const p = new URL(plain.headers.get('location')!).searchParams;
  assert.ok(!(p.get('prompt') ?? '').split(' ').includes('login'));
  assert.equal(p.get('max_age'), null);

  const fresh = await b.fetch(`${PUBLIC}/api/auth/oidc/login?return=%2F&fresh=1`);
  const f = new URL(fresh.headers.get('location')!).searchParams;
  assert.ok((f.get('prompt') ?? '').split(' ').includes('login'));
  assert.equal(f.get('max_age'), '0');
  const reauth = await b.fetch(`${PUBLIC}/api/auth/oidc/login?return=%2F&reauth=1`);
  const r = new URL(reauth.headers.get('location')!).searchParams;
  assert.equal(f.get('prompt'), r.get('prompt'));
  // With "Create account" as well: the fresh login wins (its page offers creating an account).
  const both = await b.fetch(`${PUBLIC}/api/auth/oidc/login?return=%2F&fresh=1&signup=1`);
  assert.ok(!(new URL(both.headers.get('location')!).searchParams.get('prompt') ?? '').includes('create'));
});

test('a fresh login comes back as an ordinary sign-in: a new session, no account-deletion confirmation', async () => {
  const acct = newAccount('fresh');
  const b = await webLogin(acct.email);
  const oldRef = await refOf(b);
  const done = await b.navigate(`${PUBLIC}/api/auth/oidc/login?return=%2Fnotes&fresh=1&login_hint=${encodeURIComponent(acct.email)}`, (u) => u === `${PUBLIC}/notes` || u.startsWith(`${PUBLIC}/login`) || u.includes('/settings'));
  assert.equal(done.url, `${PUBLIC}/notes`);
  const now = await me(b);
  assert.equal(now.status, 200);
  assert.notEqual(now.data.sessionRef, oldRef);
});
