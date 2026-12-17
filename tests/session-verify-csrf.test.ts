// Combined-app plan N6 + N7 against the mock core (tests/fixtures/mockCore.ts):
//   N6  POST /api/internal/session/verify (server/identity/sessionVerify.ts, docs/api/session-verify.md): the per-app
//       BFFs' contract, caller checks, and logout propagation (sign-out, back-channel logout → active:false).
//   N7  CSRF on cookie-authenticated writes (server/identity/csrf.ts, authenticate.ts csrfRefusal): the exact-origin
//       check (a sibling subdomain is refused) and the session-bound __Host- double-submit token.
import { before, after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { startTestApp, type TestApp } from './helpers/app.ts';
import { Browser, startMockCore, type MockCore } from './fixtures/mockCore.ts';

const PUBLIC = 'http://localhost:5173'; // PUBLIC_URL outside production
const CLIENT = 'notivelo-bff-files';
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
    OIDC_AUDIENCE: core.audience,
    SESSION_VERIFY_CLIENT_IDS: `${CLIENT}, notivelo-bff-docs`,
  });
  app = await startTestApp();
});
after(async () => {
  await app.close();
  await core.close();
});
beforeEach(() => {
  process.env.SESSION_VERIFY_CLIENT_IDS = `${CLIENT}, notivelo-bff-docs`;
});

const browserFor = () => new Browser({ [PUBLIC]: app.origin });

async function webLogin(email: string) {
  const b = browserFor();
  await b.navigate(`${PUBLIC}/api/auth/oidc/login?return=${encodeURIComponent('/notes')}&login_hint=${encodeURIComponent(email)}`, (u) => u === `${PUBLIC}/notes` || u.startsWith(`${PUBLIC}/login`));
  assert.ok(b.cookies(PUBLIC).get('nv_session'), 'signed in');
  return b;
}
const newAccount = (tag: string) => core.addAccount({ email: `${tag}-${crypto.randomUUID().slice(0, 8)}@church.example` });

async function cookieCall(b: Browser, method: string, path: string, body?: unknown, headers: Record<string, string> = { origin: PUBLIC }) {
  const res = await b.fetch(`${PUBLIC}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null, headers: res.headers };
}

/** A BFF's client_credentials token as the core issues it: sub = client_id, no sid, aud = the API resource. */
const serviceToken = (over: Record<string, unknown> = {}) =>
  core.sign({ sub: CLIENT, client_id: CLIENT, aud: core.audience, scope: 'notivelo:session.verify', ...over }, { typ: 'at+jwt', expiresIn: 300 });

async function verify(body: unknown, token: string | null = serviceToken()) {
  const res = await fetch(`${app.origin}/api/internal/session/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null, headers: res.headers };
}

// ───────────── N6: session verify ─────────────

test('verify: a live web session answers who it is (the BFF contract)', async () => {
  const acct = newAccount('sv');
  const b = await webLogin(acct.email);
  const session = b.cookies(PUBLIC).get('nv_session')!;
  const csrf = b.cookies(PUBLIC).get('nv_csrf')!;
  const r = await verify({ session, csrf });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const d = r.data;
  assert.equal(d.active, true);
  assert.equal(d.sub, acct.sub);
  assert.equal(typeof d.session_id, 'string');
  assert.ok(d.sid === null || typeof d.sid === 'string');
  assert.equal(d.user.email, acct.email);
  assert.equal(typeof d.user.id, 'string');
  assert.equal(d.user.email_verified, true);
  assert.ok(Array.isArray(d.amr));
  assert.ok(d.auth_time === null || typeof d.auth_time === 'number');
  assert.ok(Date.parse(d.expires_at) > Date.now());
  assert.ok(Array.isArray(d.workspaces));
  for (const w of d.workspaces) {
    assert.equal(typeof w.workspace_id, 'string');
    assert.equal(typeof w.org_id, 'string', 'Phase 1: only workspaces with a core org');
    assert.equal(w.id, w.org_id, 'the id suite modules use is the core org id');
    assert.ok(['owner', 'admin', 'member', 'viewer'].includes(w.role));
    assert.ok(['personal', 'team'].includes(w.kind));
    assert.ok(['active', 'closing'].includes(w.status));
  }
  assert.ok(d.default_org_id === null || typeof d.default_org_id === 'string');
  assert.equal(d.csrf_valid, true, "the browser's CSRF token belongs to this session");
  assert.equal(d.cache_ttl_s, 30);
  // The same user as the app's own /me.
  const me = await cookieCall(b, 'GET', '/me');
  assert.equal(me.data.id, d.user.id);
  // Without `csrf` the field is absent; a wrong one is false.
  assert.equal('csrf_valid' in (await verify({ session })).data, false);
  assert.equal((await verify({ session, csrf: 'abc.def' })).data.csrf_valid, false);
});

test('verify: workspaces carry core org ids only; unmapped workspaces are left out', async () => {
  const owner = await app.signUp('Olga');
  const unmapped = await app.signUp('Uma');
  const { mapOrgToWorkspace } = await import('../server/identity/users.ts');
  const org = `org-${crypto.randomUUID()}`;
  await mapOrgToWorkspace(org, owner.wsId, 'Grace Church');
  const acct = core.addAccount({
    email: `ws-${crypto.randomUUID().slice(0, 8)}@church.example`,
    memberships: [{ org, org_name: 'Grace Church', org_role: 'admin', membership_version: 1 }],
  });
  const b = await webLogin(acct.email);
  const d = (await verify({ session: b.cookies(PUBLIC).get('nv_session')! })).data;
  assert.equal(d.active, true);
  const grace = d.workspaces.find((w: { workspace_id: string }) => w.workspace_id === owner.wsId);
  assert.deepEqual(grace && { id: grace.id, org_id: grace.org_id, role: grace.role }, { id: org, org_id: org, role: 'admin' });
  assert.equal(d.workspaces.some((w: { workspace_id: string }) => w.workspace_id === unmapped.wsId), false);
  for (const w of d.workspaces) assert.equal(w.id, w.org_id);
});

test('verify: workspaces carry the org kind and closing status from the local org map', async () => {
  const { withSystemScope } = await import('../server/data/db.ts');
  const authorityRepo = await import('../server/data/coreAuthority/repo.ts');
  const { mapOrgToWorkspace } = await import('../server/identity/users.ts');
  const a = await app.signUp('Kay');
  const b2 = await app.signUp('Kim');
  const c = await app.signUp('Cleo');
  const orgs = [`org-${crypto.randomUUID()}`, `org-${crypto.randomUUID()}`, `org-${crypto.randomUUID()}`];
  const ts = new Date().toISOString();
  await withSystemScope('test', async (db) => {
    await authorityRepo.insertCreatedMapping(db, { org: orgs[0]!, workspaceId: a.wsId, kind: 'personal', name: 'Personal', version: 1, status: 'active', mappedBy: 'personal' }, ts);
    await authorityRepo.insertCreatedMapping(db, { org: orgs[1]!, workspaceId: b2.wsId, kind: 'team', name: 'Team', version: 1, status: 'active', mappedBy: 'created' }, ts);
  });
  await mapOrgToWorkspace(orgs[2]!, c.wsId, 'Closing'); // no stored kind
  await withSystemScope('test', (db) => authorityRepo.setOrgStatus(db, orgs[2]!, 'closing', ts));
  const acct = core.addAccount({
    email: `kd-${crypto.randomUUID().slice(0, 8)}@church.example`,
    memberships: orgs.map((org) => ({ org, org_name: 'X', org_role: 'admin', membership_version: 1 })),
  });
  const b = await webLogin(acct.email);
  const d = (await verify({ session: b.cookies(PUBLIC).get('nv_session')! })).data;
  const by = (ws: string) => d.workspaces.find((w: { workspace_id: string }) => w.workspace_id === ws);
  assert.deepEqual([by(a.wsId)?.kind, by(a.wsId)?.status], ['personal', 'active']);
  assert.deepEqual([by(b2.wsId)?.kind, by(b2.wsId)?.status], ['team', 'active']);
  assert.deepEqual([by(c.wsId)?.kind, by(c.wsId)?.status], ['team', 'closing'], 'no stored kind counts as team');
});

test('verify: unknown, forged or malformed session values are inactive', async () => {
  for (const session of ['nope', crypto.randomBytes(32).toString('base64url'), '', 42, null, 'x'.repeat(500)]) {
    const r = await verify({ session });
    assert.equal(r.status, 200);
    assert.deepEqual(r.data, { active: false });
  }
  assert.deepEqual((await verify({})).data, { active: false });
});

test('verify: logout propagates (sign-out and back-channel logout end the session for every app)', async () => {
  const acct = newAccount('lo');
  const b = await webLogin(acct.email);
  const session = b.cookies(PUBLIC).get('nv_session')!;
  assert.equal((await verify({ session })).data.active, true);
  assert.equal((await cookieCall(b, 'POST', '/auth/oidc/logout', {})).status, 200);
  assert.deepEqual((await verify({ session })).data, { active: false }, 'signed out in Notivelo');
  assert.equal(b.cookies(PUBLIC).get('nv_csrf'), undefined, 'sign-out clears the CSRF cookie');

  const acct2 = newAccount('bc');
  const b2 = await webLogin(acct2.email);
  const session2 = b2.cookies(PUBLIC).get('nv_session')!;
  assert.equal((await verify({ session: session2 })).data.active, true);
  await new Promise((r) => setTimeout(r, 1100)); // logout token iat after the session
  const bc = await fetch(`${app.origin}/api/auth/oidc/backchannel-logout`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ logout_token: core.logoutToken({ sub: acct2.sub }) }),
  });
  assert.equal(bc.status, 200);
  assert.deepEqual((await verify({ session: session2 })).data, { active: false }, 'signed out at the core');
});

test('verify: only an allowed core service client with the scope may ask', async () => {
  const acct = newAccount('cl');
  const b = await webLogin(acct.email);
  const session = b.cookies(PUBLIC).get('nv_session')!;
  const no = await verify({ session }, null);
  assert.equal(no.status, 401);
  assert.equal(no.data.code, 'invalid_token');
  assert.match(no.headers.get('www-authenticate') ?? '', /invalid_token/);
  assert.equal((await verify({ session }, 'not-a-jwt')).status, 401);
  assert.equal((await verify({ session }, serviceToken({ aud: 'https://other.example/api' }))).status, 401, 'wrong audience');
  const scope = await verify({ session }, serviceToken({ scope: 'notivelo:metrics.read' }));
  assert.equal(scope.status, 403);
  assert.equal(scope.data.code, 'insufficient_scope');
  assert.match(scope.headers.get('www-authenticate') ?? '', /scope="notivelo:session.verify"/);
  const other = await verify({ session }, serviceToken({ sub: 'someone-else', client_id: 'someone-else' }));
  assert.equal(other.status, 403);
  assert.equal(other.data.code, 'client_not_allowed');
  // A user's own core access token is not a service token (sub is the account, it has a sid).
  assert.equal((await verify({ session }, core.accessToken(acct))).status, 401);
  // The second allowed client works too.
  assert.equal((await verify({ session }, serviceToken({ sub: 'notivelo-bff-docs', client_id: 'notivelo-bff-docs' }))).data.active, true);
  // The browser's own cookie is no credential here.
  const viaCookie = await cookieCall(b, 'POST', '/internal/session/verify', { session });
  assert.equal(viaCookie.status, 401);
});

test('verify: off (404) unless SESSION_VERIFY_CLIENT_IDS is set', async () => {
  process.env.SESSION_VERIFY_CLIENT_IDS = '';
  const r = await verify({ session: 'x' });
  assert.equal(r.status, 404);
});

// ───────────── N7: CSRF ─────────────

test('csrf: sign-in sets a session-bound token cookie (readable, SameSite=Strict, host-only)', async () => {
  const acct = newAccount('ck');
  const b = browserFor();
  let setCookies: string[] = [];
  const orig = b.fetch.bind(b);
  b.fetch = async (url, init) => {
    const res = await orig(url, init);
    setCookies = setCookies.concat(res.headers.getSetCookie());
    return res;
  };
  await b.navigate(`${PUBLIC}/api/auth/oidc/login?return=%2Fnotes&login_hint=${encodeURIComponent(acct.email)}`, (u) => u === `${PUBLIC}/notes`);
  const c = setCookies.find((x) => x.startsWith('nv_csrf='));
  assert.ok(c, `CSRF cookie set at sign-in: ${setCookies.join(' | ')}`);
  assert.match(c!, /SameSite=Strict/);
  assert.match(c!, /Path=\//);
  assert.doesNotMatch(c!, /HttpOnly/i, 'our scripts read it');
  assert.doesNotMatch(c!, /Domain=/i, 'host-only');
});

test('csrf: a cookie write without the token, with a wrong one, or with another session’s is refused', async () => {
  const acct = newAccount('cs');
  const b = await webLogin(acct.email);
  b.csrf = false; // send headers by hand
  const token = b.cookies(PUBLIC).get('nv_csrf')!;
  assert.ok(token);

  const none = await cookieCall(b, 'PATCH', '/me', { name: 'No token' });
  assert.equal(none.status, 403);
  assert.equal(none.data.code, 'csrf_token');
  const wrong = await cookieCall(b, 'PATCH', '/me', { name: 'Wrong' }, { origin: PUBLIC, 'x-csrf-token': `${token}x` });
  assert.equal(wrong.status, 403);
  assert.equal(wrong.data.code, 'csrf_token');

  // Another session's valid token, in both cookie and header (a tossed pair): not this session's.
  const other = await webLogin(newAccount('cs2').email);
  const foreign = other.cookies(PUBLIC).get('nv_csrf')!;
  b.cookies(PUBLIC).set('nv_csrf', foreign);
  const tossed = await cookieCall(b, 'PATCH', '/me', { name: 'Tossed' }, { origin: PUBLIC, 'x-csrf-token': foreign });
  assert.equal(tossed.status, 403);
  assert.equal(tossed.data.code, 'csrf_token');
  // That refusal re-issued this session's token: the retry with it goes through.
  const reissued = b.cookies(PUBLIC).get('nv_csrf')!;
  assert.notEqual(reissued, foreign);

  // Header without the cookie: refused (double submit needs both).
  b.cookies(PUBLIC).delete('nv_csrf');
  const headerOnly = await cookieCall(b, 'PATCH', '/me', { name: 'Header only' }, { origin: PUBLIC, 'x-csrf-token': reissued });
  assert.equal(headerOnly.status, 403);
  assert.equal(headerOnly.data.code, 'csrf_token');

  // Nothing changed.
  assert.equal((await cookieCall(b, 'GET', '/me')).data.name === 'No token', false);

  // The token the server set with the last refusal works.
  const fresh = b.cookies(PUBLIC).get('nv_csrf')!;
  const ok = await cookieCall(b, 'PATCH', '/me', { name: 'With token' }, { origin: PUBLIC, 'x-csrf-token': fresh });
  assert.equal(ok.status, 200);
  assert.equal((await cookieCall(b, 'GET', '/me')).data.name, 'With token');
});

test('csrf: a session from before tokens gets one on its next request and the write retried once succeeds', async () => {
  const acct = newAccount('old');
  const b = await webLogin(acct.email);
  b.cookies(PUBLIC).delete('nv_csrf');
  // A read hands out the token.
  const me = await cookieCall(b, 'GET', '/me');
  assert.equal(me.status, 200);
  assert.ok(me.headers.getSetCookie().some((c) => c.startsWith('nv_csrf=')), 'token issued on a read');
  assert.equal((await cookieCall(b, 'PATCH', '/me', { name: 'After read' })).status, 200);
  // A write first: refused with a token, and the retry (what src/api.ts does) goes through.
  b.cookies(PUBLIC).delete('nv_csrf');
  const first = await cookieCall(b, 'PATCH', '/me', { name: 'Retry' });
  assert.equal(first.status, 403);
  assert.equal(first.data.code, 'csrf_token');
  assert.equal((await cookieCall(b, 'PATCH', '/me', { name: 'Retry' })).status, 200);
  // A read with a good token sets nothing.
  assert.equal((await cookieCall(b, 'GET', '/me')).headers.getSetCookie().some((c) => c.startsWith('nv_csrf=')), false);
});

test('csrf: sign-out needs the token too (no forced sign-out from another site or subdomain)', async () => {
  const acct = newAccount('so');
  const b = await webLogin(acct.email);
  const session = b.cookies(PUBLIC).get('nv_session')!;
  b.csrf = false;
  assert.equal((await cookieCall(b, 'POST', '/auth/oidc/logout', {})).data.code, 'csrf_token');
  assert.equal((await cookieCall(b, 'POST', '/auth/oidc/logout', {}, { origin: 'http://files.localhost:5173', 'x-csrf-token': b.cookies(PUBLIC).get('nv_csrf')! })).data.code, 'csrf');
  assert.equal((await verify({ session })).data.active, true, 'still signed in');
  b.csrf = true;
  assert.equal((await cookieCall(b, 'POST', '/auth/oidc/logout', {})).status, 200);
});

test('csrf: bearer-token clients (native apps, MCP) need no token', async () => {
  const acct = newAccount('br');
  await webLogin(acct.email); // links the account
  const r = await fetch(`${app.origin}/api/me`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${core.accessToken(acct)}` },
    body: JSON.stringify({ name: 'From the phone' }),
  });
  assert.equal(r.status, 200);
});

// ───────────── N7: Origin ─────────────

test('origin: a sibling subdomain, another site or no origin is refused even with a valid token', async () => {
  const acct = newAccount('or');
  const b = await webLogin(acct.email);
  for (const origin of ['http://files.localhost:5173', 'https://files.notiveloapp.com', 'http://localhost:5174', 'https://evil.example']) {
    const r = await cookieCall(b, 'PATCH', '/me', { name: 'X' }, { origin });
    assert.equal(r.status, 403, origin);
    assert.equal(r.data.code, 'csrf', origin);
  }
  const noOrigin = await cookieCall(b, 'PATCH', '/me', { name: 'X' }, {});
  assert.equal(noOrigin.status, 403);
  assert.equal((await cookieCall(b, 'PATCH', '/me', { name: 'Own' })).status, 200);
});

test('origin + csrf units: exact origin match and the __Host- cookie', async () => {
  const { originAllowed } = await import('../server/identity/sessions.ts');
  const csrf = await import('../server/identity/csrf.ts');
  const req = (h: Record<string, string>) => ({ headers: h }) as unknown as IncomingMessage;
  const own = 'https://app.notiveloapp.com';
  assert.equal(originAllowed(req({ origin: own }), own), true);
  for (const o of ['https://files.notiveloapp.com', 'https://notiveloapp.com', 'http://app.notiveloapp.com', 'https://app.notiveloapp.com.evil.example', 'null'])
    assert.equal(originAllowed(req({ origin: o }), own), false, o);
  assert.equal(originAllowed(req({}), own), false);
  // The Referer's origin counts when there is no Origin header.
  assert.equal(originAllowed(req({ referer: `${own}/notes/x` }), own), true);
  assert.equal(originAllowed(req({ referer: 'https://files.notiveloapp.com/x/files/' }), own), false);

  assert.equal(csrf.csrfCookieName(true), '__Host-nv_csrf');
  assert.equal(csrf.csrfCookieName(false), 'nv_csrf');
  const set = csrf.csrfSetCookie('t', true);
  assert.match(set, /^__Host-nv_csrf=t; Path=\/; SameSite=Strict; Max-Age=\d+; Secure$/);
  assert.match(csrf.csrfSetCookie('', true), /Max-Age=0/);

  const t = csrf.newCsrfToken('session-a');
  assert.equal(csrf.csrfTokenFor(t, 'session-a'), true);
  assert.equal(csrf.csrfTokenFor(t, 'session-b'), false);
  assert.equal(csrf.csrfTokenFor('garbage', 'session-a'), false);
  const secureReq = (cookie: string, header?: string) => req({ cookie, ...(header ? { 'x-csrf-token': header } : {}) });
  assert.equal(csrf.csrfValid(secureReq(`__Host-nv_csrf=${t}`, t), 'session-a', true), true);
  assert.equal(csrf.csrfValid(secureReq(`nv_csrf=${t}`, t), 'session-a', true), false, 'without the __Host- prefix a secure site ignores it');
  assert.equal(csrf.csrfValid(secureReq(`__Host-nv_csrf=${t}`), 'session-a', true), false);
});

// ───────────── org members for the suite BFFs (docs/combined-app/org-members.md) ─────────────

async function orgMembers(body: unknown, token: string | null = serviceToken()) {
  const res = await fetch(`${app.origin}/api/internal/org/members`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

test('org members: a member gets the list (sub, name, email, role); an outsider and bad input get 404', async () => {
  const owner = await app.signUp('Olga');
  const { mapOrgToWorkspace } = await import('../server/identity/users.ts');
  const org = `org-${crypto.randomUUID()}`;
  await mapOrgToWorkspace(org, owner.wsId, 'Grace Church');
  const acct = core.addAccount({ email: `om-${crypto.randomUUID().slice(0, 8)}@church.example`, memberships: [{ org, org_name: 'Grace Church', org_role: 'admin', membership_version: 1 }] });
  await webLogin(acct.email);
  const outsider = newAccount('out');
  await webLogin(outsider.email);

  const ok = await orgMembers({ org_id: org, sub: acct.sub });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.org_id, org);
  const me = ok.data.members.find((m: { sub: string | null }) => m.sub === acct.sub);
  assert.ok(me, 'the asking member is in the list');
  assert.equal(me.email, acct.email);
  assert.equal(me.role, 'admin');
  assert.equal(me.avatar_url, null);
  assert.equal(typeof me.name, 'string');
  assert.ok(ok.data.members.length >= 2, 'the owner is listed too');

  for (const body of [{ org_id: org, sub: outsider.sub }, { org_id: org, sub: 'nobody' }, { org_id: 'org-unknown', sub: acct.sub }, { org_id: org }, { sub: acct.sub }, {}]) {
    const r = await orgMembers(body);
    assert.equal(r.status, 404, JSON.stringify(body));
    assert.equal(r.data.code, 'not_a_member');
  }
});

test('org members: same service-token rules as verify', async () => {
  const body = { org_id: 'o', sub: 's' };
  assert.equal((await orgMembers(body, null)).status, 401);
  assert.equal((await orgMembers(body, serviceToken({ scope: 'other' }))).status, 403);
  assert.equal((await orgMembers(body, serviceToken({ sub: 'x', client_id: 'x' }))).status, 403);
  process.env.SESSION_VERIFY_CLIENT_IDS = '';
  assert.equal((await orgMembers(body)).status, 404);
});
