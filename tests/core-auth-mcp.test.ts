// Real code + PKCE flows against the mock core (panva oidc-provider): the native public client (custom-scheme
// redirect, offline refresh) and an AI connector with the core as authorization server (DCR + resource
// indicators → JWT with aud = <app>/mcp) calling Notivelo's /mcp as a resource server.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startTestApp, type TestApp } from './helpers/app.ts';
import { Browser, startMockCore, type MockCore } from './fixtures/mockCore.ts';

const PUBLIC = 'http://localhost:5173';
const NATIVE_REDIRECT = 'com.devswartz.notivelo:/oauth/callback';
let core: MockCore;
let app: TestApp;

before(async () => {
  core = await startMockCore({ appOrigin: PUBLIC });
  Object.assign(process.env, {
    AUTH_MODE: 'both',
    OIDC_ISSUER: core.issuer,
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

const pkce = () => {
  const verifier = crypto.randomBytes(32).toString('base64url');
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
};

async function coreToken(form: Record<string, string>) {
  const res = await fetch(`${core.issuer}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
  return { status: res.status, data: await res.json() };
}

/** Drive /auth at the core for `clientId` and return the code from the redirect. */
async function authorize(params: Record<string, string>, redirect: string) {
  const b = new Browser();
  const u = new URL(`${core.issuer}/auth`);
  u.search = new URLSearchParams(params).toString();
  const done = await b.navigate(u.toString(), (x) => x.startsWith(redirect));
  return new URL(done.url);
}

const claimsOf = (t: string) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString());

test('discovery: bare-origin issuer, both well-known paths; userinfo refuses audience-bound tokens', async () => {
  assert.equal(new URL(core.issuer).pathname, '/');
  const oidc = await (await fetch(`${core.issuer}/.well-known/openid-configuration`)).json();
  const oauth = await (await fetch(`${core.issuer}/.well-known/oauth-authorization-server`)).json();
  assert.equal(oidc.issuer, core.issuer);
  assert.equal(oauth.issuer, core.issuer);
  assert.equal(oidc.client_id_metadata_document_supported, true);
  assert.ok(oidc.grant_types_supported.includes('client_credentials'));
  const acct = core.addAccount({ email: `ui-${crypto.randomUUID().slice(0, 8)}@church.example` });
  const t = await nativeSignIn(acct);
  const ui = await fetch(oidc.userinfo_endpoint, { headers: { authorization: `Bearer ${t.access_token}` } });
  assert.equal(ui.status, 401, 'the library refuses an access token with an aud at userinfo (contract §1 Q5)');
});

async function nativeSignIn(acct: { sub: string }) {
  const { verifier, challenge } = pkce();
  const cb = await authorize(
    {
      client_id: core.nativeClientId,
      response_type: 'code',
      redirect_uri: NATIVE_REDIRECT,
      scope: 'openid email profile offline_access',
      prompt: 'consent',
      resource: core.audience,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'st',
      nonce: 'nn',
      login_hint: acct.sub,
    },
    NATIVE_REDIRECT,
  );
  assert.equal(cb.searchParams.get('state'), 'st');
  assert.equal(cb.searchParams.get('iss'), core.issuer);
  const t = await coreToken({ grant_type: 'authorization_code', client_id: core.nativeClientId, code: cb.searchParams.get('code')!, redirect_uri: NATIVE_REDIRECT, code_verifier: verifier, resource: core.audience });
  assert.equal(t.status, 200, JSON.stringify(t.data));
  return t.data as { access_token: string; refresh_token: string; id_token: string; expires_in: number };
}

test('native: code + PKCE with the public client, absolute-URI audience, sid, link, API call, offline refresh; no reuse grace', async () => {
  const acct = core.addAccount({ email: `n-${crypto.randomUUID().slice(0, 8)}@church.example` });
  // PKCE is required.
  const noPkce = await authorize({ client_id: core.nativeClientId, response_type: 'code', redirect_uri: NATIVE_REDIRECT, scope: 'openid email', login_hint: acct.sub, state: 's' }, NATIVE_REDIRECT);
  assert.equal(noPkce.searchParams.get('error'), 'invalid_request');

  const t = await nativeSignIn(acct);
  assert.ok(t.refresh_token, 'offline_access + consent → refresh token');
  assert.equal(t.expires_in, 900, '15 min native access tokens');
  const header = JSON.parse(Buffer.from(t.access_token.split('.')[0], 'base64url').toString());
  assert.equal(header.alg, 'ES256');
  assert.equal(header.typ, 'at+jwt');
  const claims = claimsOf(t.access_token);
  assert.equal(claims.aud, `${PUBLIC}/api`, 'aud is an absolute URI');
  assert.equal(claims.sub, acct.sub);
  for (const k of ['org', 'org_role', 'role', 'roles', 'ent', 'orgs', 'email', 'name']) assert.equal(claims[k], undefined, `no ${k} in a Notivelo token`);
  const idClaims = claimsOf(t.id_token);
  assert.ok(idClaims.sid, 'sid in the ID token');
  assert.equal(claims.sid, idClaims.sid, 'and the same sid in the native access token');
  assert.equal(idClaims.acr, 'aal1');
  assert.deepEqual(idClaims.amr, ['pwd']);
  assert.equal(idClaims.email, acct.email, 'email comes in the ID token');

  assert.equal((await app.call('GET', '/me', t.access_token)).data.code, 'account_not_linked');
  const link = await app.call('POST', '/auth/oidc/link', t.access_token, { idToken: t.id_token });
  assert.equal(link.status, 200, JSON.stringify(link.data));
  assert.equal((await app.call('GET', '/me', t.access_token)).data.email, acct.email);

  const r = await coreToken({ grant_type: 'refresh_token', client_id: core.nativeClientId, refresh_token: t.refresh_token });
  assert.equal(r.status, 200);
  assert.notEqual(r.data.refresh_token, t.refresh_token, 'rotated');
  assert.equal(claimsOf(r.data.access_token).sid, idClaims.sid, 'refreshed tokens keep the sid');
  assert.equal((await app.call('GET', '/me', r.data.access_token)).status, 200);

  // No reuse grace (contract §4, §8.2): presenting the old refresh token again, even at once, revokes the grant,
  // so the new one dies too. This is why the native client serialises refreshes and persists before use.
  const again = await coreToken({ grant_type: 'refresh_token', client_id: core.nativeClientId, refresh_token: t.refresh_token });
  assert.equal(again.data.error, 'invalid_grant');
  const after = await coreToken({ grant_type: 'refresh_token', client_id: core.nativeClientId, refresh_token: r.data.refresh_token });
  assert.equal(after.data.error, 'invalid_grant', 'the whole grant is gone');
});

test('MCP: DCR with leniency, scope rules, refresh without offline_access; /mcp resolves an unknown sub through /v1/accounts', async () => {
  // AUTH_MODE=both: our own AS is the only one listed (the core can't register new connectors yet)...
  const prm = await (await fetch(`${app.origin}/.well-known/oauth-protected-resource/mcp`)).json();
  assert.equal(prm.resource, `${PUBLIC}/mcp`);
  assert.deepEqual(prm.authorization_servers, [PUBLIC]);
  assert.deepEqual((await (await fetch(`${app.origin}/.well-known/oauth-protected-resource`)).json()).authorization_servers, [PUBLIC]);
  // ...the 401 challenge points at that metadata on our own origin and names no other server...
  const challenge = (await fetch(`${app.origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).headers.get('www-authenticate') ?? '';
  assert.match(challenge, /resource_metadata="http:\/\/localhost:5173\/\.well-known\/oauth-protected-resource\/mcp"/);
  assert.ok(!challenge.includes(core.issuer), challenge);
  // ...and with MCP_CORE_AS=1 (the later ADR-082 migration) the core comes first, our own AS second.
  process.env.MCP_CORE_AS = '1';
  try {
    const prm2 = await (await fetch(`${app.origin}/.well-known/oauth-protected-resource/mcp`)).json();
    assert.deepEqual(prm2.authorization_servers, [core.issuer, PUBLIC]);
  } finally {
    delete process.env.MCP_CORE_AS;
  }

  const acct = core.addAccount({ email: `mcp-${crypto.randomUUID().slice(0, 8)}@church.example` });
  // A Notivelo account that has never signed in with the core: the connector token carries no email, so /mcp asks
  // GET /v1/accounts/{sub} and links by the verified email.
  const user = await app.signUp('Connie', acct.email);

  const redirect = 'https://chatgpt.example/connector/callback';
  // Claude-style registration: extra grant types and a secret method are tolerated and answered with `none`.
  const reg = await fetch(`${core.issuer}/reg`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'ChatGPT-like', redirect_uris: [redirect], token_endpoint_auth_method: 'client_secret_post', grant_types: ['authorization_code', 'urn:ietf:params:oauth:grant-type:jwt-bearer'], response_types: ['code'] }),
  });
  const client = await reg.json();
  assert.equal(reg.status, 201, JSON.stringify(client));
  assert.equal(client.token_endpoint_auth_method, 'none');
  assert.ok(!client.client_secret);

  async function connect(scope: string, clientId = client.client_id as string, cbUrl = redirect) {
    const { verifier, challenge } = pkce();
    const cb = await authorize({ client_id: clientId, response_type: 'code', redirect_uri: cbUrl, scope, resource: `${PUBLIC}/mcp`, code_challenge: challenge, code_challenge_method: 'S256', login_hint: acct.sub, state: 'x' }, cbUrl);
    assert.ok(cb.searchParams.get('code'), cb.toString());
    const t = await coreToken({ grant_type: 'authorization_code', client_id: clientId, code: cb.searchParams.get('code')!, redirect_uri: cbUrl, code_verifier: verifier, resource: `${PUBLIC}/mcp` });
    assert.equal(t.status, 200, JSON.stringify(t.data));
    return t.data as { access_token: string; refresh_token?: string; expires_in: number };
  }
  const mcp = (token: string, body: object) =>
    fetch(`${app.origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(body) });

  const rwSet = await connect('openid profile notes:write');
  const rw = rwSet.access_token;
  const c = claimsOf(rw);
  assert.equal(c.aud, `${PUBLIC}/mcp`);
  assert.equal(c.scope, 'notes:read notes:write', 'unknown scopes ignored; write implies read');
  assert.equal(c.sid, undefined, 'no sid in MCP tokens');
  assert.equal(c.email, undefined, 'no email in MCP tokens');
  assert.equal(rwSet.expires_in, 900);
  assert.ok(rwSet.refresh_token, 'connectors get a refresh token without offline_access');
  const list = await mcp(rw, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_workspaces', arguments: {} } });
  assert.equal(list.status, 200);
  const out = await list.json();
  assert.ok(!out.result.isError, JSON.stringify(out));
  assert.match(out.result.content[0].text, new RegExp(user.wsId));
  const { db } = await import('../server/db.ts');
  assert.equal((db.prepare('SELECT external_sub FROM users WHERE id = ?').get(user.user.id) as { external_sub: string }).external_sub, acct.sub, 'linked through /v1/accounts');
  const create = await mcp(rw, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'create_task', arguments: { workspace_id: user.wsId, title: 'From the core' } } });
  assert.equal(create.status, 200);

  // No recognised scope → notes:read; write tools get 403 insufficient_scope.
  const ro = (await connect('profile')).access_token;
  assert.equal(claimsOf(ro).scope, 'notes:read');
  const denied = await mcp(ro, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'create_task', arguments: { workspace_id: user.wsId, title: 'nope' } } });
  assert.equal(denied.status, 403);
  assert.match(denied.headers.get('www-authenticate') ?? '', /insufficient_scope/);

  // Refresh may narrow, never widen.
  const roSet = await connect('notes:read');
  const wider = await coreToken({ grant_type: 'refresh_token', client_id: client.client_id, refresh_token: roSet.refresh_token!, scope: 'notes:read notes:write' });
  assert.equal(wider.data.error, 'invalid_scope');

  // A core token for the API audience is not an MCP token, and vice versa.
  assert.equal((await mcp(core.accessToken(acct), { jsonrpc: '2.0', id: 4, method: 'tools/list' })).status, 401);
  assert.equal((await app.call('GET', '/me', rw)).status, 401);
  // An unknown sub whose email isn't verified at the core is not linked.
  const unverified = core.addAccount({ email: user.user.email.replace('@', '+x@'), email_verified: false });
  await app.signUp('Una', unverified.email);
  assert.equal((await mcp(core.mcpAccessToken(unverified), { jsonrpc: '2.0', id: 8, method: 'tools/list' })).status, 401);

  // In oidc mode the metadata lists only the core, and the core's tokens still work.
  process.env.AUTH_MODE = 'oidc';
  try {
    const m2 = await (await fetch(`${app.origin}/.well-known/oauth-protected-resource`)).json();
    assert.deepEqual(m2.authorization_servers, [core.issuer]);
    assert.equal((await mcp(rw, { jsonrpc: '2.0', id: 5, method: 'tools/list' })).status, 200);
  } finally {
    process.env.AUTH_MODE = 'both';
  }
  // Rollback to local: metadata points at our own AS again, but connections made through the core keep working
  // (no forced disconnects) unless OIDC_HONOUR_IN_LOCAL=0.
  process.env.AUTH_MODE = 'local';
  try {
    const m3 = await (await fetch(`${app.origin}/.well-known/oauth-protected-resource`)).json();
    assert.deepEqual(m3.authorization_servers, [PUBLIC]);
    assert.equal((await mcp(rw, { jsonrpc: '2.0', id: 6, method: 'tools/list' })).status, 200);
    process.env.OIDC_HONOUR_IN_LOCAL = '0';
    assert.equal((await mcp(rw, { jsonrpc: '2.0', id: 7, method: 'tools/list' })).status, 401);
  } finally {
    delete process.env.OIDC_HONOUR_IN_LOCAL;
    process.env.AUTH_MODE = 'both';
  }
});

test('MCP: a CIMD client (Claude-style document with jwt-bearer) connects without registering', async () => {
  const acct = core.addAccount({ email: `cimd-${crypto.randomUUID().slice(0, 8)}@church.example` });
  await app.signUp('Cim', acct.email);
  const id = 'https://claude.example/oauth/mcp-client-metadata';
  const cb = 'https://claude.example/api/mcp/auth_callback';
  core.addCimdDocument(id, {
    client_name: 'Claude',
    redirect_uris: [cb],
    grant_types: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:jwt-bearer'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  });
  const { verifier, challenge } = pkce();
  const res = await authorize({ client_id: id, response_type: 'code', redirect_uri: cb, scope: 'notes:write', resource: `${PUBLIC}/mcp`, code_challenge: challenge, code_challenge_method: 'S256', login_hint: acct.sub, state: 'c' }, cb);
  assert.ok(res.searchParams.get('code'), res.toString());
  const t = await coreToken({ grant_type: 'authorization_code', client_id: id, code: res.searchParams.get('code')!, redirect_uri: cb, code_verifier: verifier, resource: `${PUBLIC}/mcp` });
  assert.equal(t.status, 200, JSON.stringify(t.data));
  assert.equal(claimsOf(t.data.access_token).client_id, id);
  const r = await fetch(`${app.origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${t.data.access_token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  assert.equal(r.status, 200);
});

test('zero downtime: a connection made with our own AS before the switch keeps working (and refreshing) in oidc mode', async () => {
  const u = await app.signUp('Legacy');
  const redirect = 'https://claude.example/cb';
  const reg = await (await fetch(`${app.origin}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Old AI', redirect_uris: [redirect] }) })).json();
  const { verifier, challenge } = pkce();
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', scope: 'notes:write', state: 's' });
  const a = await fetch(`${app.origin}/oauth/authorize?${q}`, { redirect: 'manual' });
  const requestId = /request=([\w-]+)/.exec(a.headers.get('location') ?? '')![1];
  const d = await app.call('POST', `/oauth/requests/${requestId}`, u.token, { allow: true });
  const code = new URL(d.data.redirect).searchParams.get('code')!;
  const tok = async (form: Record<string, string>) => {
    const res = await fetch(`${app.origin}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
    return { status: res.status, data: await res.json() };
  };
  const t = await tok({ grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: redirect, code_verifier: verifier });
  assert.equal(t.status, 200);
  const mcp = (token: string) => fetch(`${app.origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  process.env.AUTH_MODE = 'oidc';
  try {
    assert.equal((await mcp(t.data.access_token)).status, 200, 'the old access token still works after the switch');
    const r = await tok({ grant_type: 'refresh_token', refresh_token: t.data.refresh_token, client_id: reg.client_id });
    assert.equal(r.status, 200, 'and it still refreshes');
    assert.equal((await mcp(r.data.access_token)).status, 200);
    // But no new connections through our AS.
    assert.equal((await fetch(`${app.origin}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 404);
    assert.equal((await tok({ grant_type: 'authorization_code', code: 'x', client_id: reg.client_id, redirect_uri: redirect, code_verifier: verifier })).data.error, 'unsupported_grant_type');
  } finally {
    process.env.AUTH_MODE = 'both';
  }
});
