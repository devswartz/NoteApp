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
  assert.equal(c.scope, 'notivelo:read notivelo:write', 'the old name maps to the new one; unknown scopes ignored; write implies read');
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

  // No recognised scope → notivelo:read; write tools get 403 insufficient_scope with a step-up in the core's names,
  // and a read-only core token doesn't list them (ADR-082 §4).
  const ro = (await connect('profile')).access_token;
  assert.equal(claimsOf(ro).scope, 'notivelo:read');
  const denied = await mcp(ro, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'create_task', arguments: { workspace_id: user.wsId, title: 'nope' } } });
  assert.equal(denied.status, 403);
  assert.match(denied.headers.get('www-authenticate') ?? '', /error="insufficient_scope"/);
  assert.match(denied.headers.get('www-authenticate') ?? '', /scope="notivelo:read notivelo:write"/, 'the step-up asks the core for its own names');
  assert.match((await denied.json()).error.message, /notivelo:write/);
  const roTools = ((await (await mcp(ro, { jsonrpc: '2.0', id: 31, method: 'tools/list' })).json()).result.tools as { name: string }[]).map((t) => t.name);
  assert.ok(roTools.includes('read_page') && roTools.includes('list_workspaces'), roTools.join());
  assert.ok(!roTools.includes('create_task') && !roTools.includes('flow_batch'), 'write tools hidden from a read-only core token');
  const rwTools = ((await (await mcp(rw, { jsonrpc: '2.0', id: 32, method: 'tools/list' })).json()).result.tools as { name: string }[]).map((t) => t.name);
  assert.ok(rwTools.includes('create_task'), 'and listed with write');

  // Refresh may narrow, never widen.
  const roSet = await connect('notivelo:read');
  const wider = await coreToken({ grant_type: 'refresh_token', client_id: client.client_id, refresh_token: roSet.refresh_token!, scope: 'notivelo:read notivelo:write' });
  assert.equal(wider.data.error, 'invalid_scope');

  // A core token for the API audience is not an MCP token, and vice versa.
  assert.equal((await mcp(core.accessToken(acct), { jsonrpc: '2.0', id: 4, method: 'tools/list' })).status, 401);
  assert.equal((await app.call('GET', '/me', rw)).status, 401);
  // An unknown sub whose email isn't verified at the core is not linked.
  const unverified = core.addAccount({ email: user.user.email.replace('@', '+x@'), email_verified: false });
  await app.signUp('Una', unverified.email);
  const notLinked = await mcp(core.mcpAccessToken(unverified), { jsonrpc: '2.0', id: 8, method: 'tools/list' });
  assert.equal(notLinked.status, 401);
  assert.match((await notLinked.json()).error.message, /^Open .+ once at http:\/\/localhost:5173 and sign in with your .+ account to finish setting up, then connect again\.$/, 'a clear error, not a bare invalid_token');
  assert.match(notLinked.headers.get('www-authenticate') ?? '', /error="invalid_token", error_description="Open /);

  // In oidc mode the metadata still lists only our own AS (MCP_AS unset = own, owner decision 2026-12-13); the core's
  // tokens still work. Only an explicit MCP_AS=core lists the core.
  process.env.AUTH_MODE = 'oidc';
  try {
    const m2 = await (await fetch(`${app.origin}/.well-known/oauth-protected-resource`)).json();
    assert.deepEqual(m2.authorization_servers, [PUBLIC]);
    assert.deepEqual(m2.scopes_supported, ['notes:read', 'notes:write']);
    assert.equal((await mcp(rw, { jsonrpc: '2.0', id: 5, method: 'tools/list' })).status, 200);
    process.env.MCP_AS = 'core';
    const m2c = await (await fetch(`${app.origin}/.well-known/oauth-protected-resource`)).json();
    assert.deepEqual(m2c.authorization_servers, [core.issuer]);
    assert.deepEqual(m2c.scopes_supported, ['notivelo:read', 'notivelo:write'], 'the core names, write up front');
  } finally {
    delete process.env.MCP_AS;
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

test('zero downtime: a connection made with our own AS before the oidc flip keeps working, and new ones are still made (MCP_AS unset = own)', async () => {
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
    // And new connections are still made with our AS (owner decision 2026-12-13): the flip moves sign-in, not connectors.
    assert.deepEqual((await (await fetch(`${app.origin}/.well-known/oauth-protected-resource/mcp`)).json()).authorization_servers, [PUBLIC]);
    const again = await fetch(`${app.origin}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'New AI', redirect_uris: [redirect] }) });
    assert.equal(again.status, 201);
    assert.equal((await tok({ grant_type: 'authorization_code', code: 'x', client_id: reg.client_id, redirect_uri: redirect, code_verifier: verifier })).data.error, 'invalid_grant', 'a bad code is just a bad code, not a refusal');
  } finally {
    process.env.AUTH_MODE = 'both';
  }
});

// ───────── ADR-082 N1 (docs/design/adr-082-notivelo.md) ─────────

const mcpCall = (token: string, body: object) =>
  fetch(`${app.origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(body) });
const listTools = (token: string) => mcpCall(token, { jsonrpc: '2.0', id: 1, method: 'tools/list' });

test('ADR-082: core MCP tokens are checked strictly (typ at+jwt, exactly one aud, claims present, user token)', async () => {
  const acct = core.addAccount({ email: `strict-${crypto.randomUUID().slice(0, 8)}@church.example` });
  await app.signUp('Strict', acct.email);
  assert.equal((await listTools(core.mcpAccessToken(acct))).status, 200, 'a well-formed token works (and links the account)');
  assert.equal((await listTools(core.mcpAccessToken(acct, undefined, undefined, { aud: [core.mcpResource] }))).status, 200, 'an array holding only the resource is fine');
  assert.equal((await listTools(core.mcpAccessToken(acct, 'notes:read notes:write'))).status, 200, 'the old scope names are accepted too');
  const now = Math.floor(Date.now() / 1000);
  const bad: Record<string, string> = {
    'typ JWT': core.mcpAccessToken(acct, undefined, undefined, {}, 'JWT'),
    'typ jwt (default header)': core.mcpAccessToken(acct, undefined, undefined, {}, null),
    'another audience as well': core.mcpAccessToken(acct, undefined, undefined, { aud: [core.mcpResource, 'https://docs.example/mcp'] }),
    'trailing slash': core.mcpAccessToken(acct, undefined, undefined, { aud: `${core.mcpResource}/` }),
    'the API audience': core.mcpAccessToken(acct, undefined, undefined, { aud: core.audience }),
    'no client_id': core.mcpAccessToken(acct, undefined, undefined, { client_id: undefined }),
    'service token (client_id = sub)': core.mcpAccessToken(acct, undefined, acct.sub),
    'no jti': core.mcpAccessToken(acct, undefined, undefined, { jti: undefined }),
    'no scope': core.mcpAccessToken(acct, undefined, undefined, { scope: undefined }),
    'nonce (an ID token)': core.mcpAccessToken(acct, undefined, undefined, { nonce: 'n' }),
    'not yet valid': core.mcpAccessToken(acct, undefined, undefined, { nbf: now + 600 }),
    expired: core.sign({ sub: acct.sub, aud: core.mcpResource, client_id: 'c', scope: 'notivelo:read', exp: now - 600 }, { typ: 'at+jwt' }),
    'no exp': core.sign({ sub: acct.sub, aud: core.mcpResource, client_id: 'c', scope: 'notivelo:read' }, { typ: 'at+jwt' }),
    'another issuer': core.sign({ iss: 'https://evil.example', sub: acct.sub, aud: core.mcpResource, client_id: 'c', scope: 'notivelo:read' }, { typ: 'at+jwt', expiresIn: 600 }),
  };
  for (const [why, token] of Object.entries(bad)) {
    const r = await listTools(token);
    assert.equal(r.status, 401, why);
    assert.match(r.headers.get('www-authenticate') ?? '', /error="invalid_token"/, why);
  }
});

test('ADR-082: client_name from the core token shows in Activity; scopes in either name work for writes', async () => {
  const acct = core.addAccount({ email: `cn-${crypto.randomUUID().slice(0, 8)}@church.example` });
  const u = await app.signUp('Named', acct.email);
  const sectionId = (await app.call('GET', `/workspaces/${u.wsId}/tree`, u.token)).data.sections[0].id as string;
  const token = core.mcpAccessToken(acct, 'notivelo:write', 'https://claude.ai/oauth/mcp-client-metadata', { client_name: 'Claude', client_verified: true });
  const r = await mcpCall(token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_page', arguments: { section_id: sectionId, title: 'From the core' } } });
  assert.equal(r.status, 200);
  assert.ok(!(await r.json()).result.isError);
  // No client_name: the host of the CIMD client id instead of the whole URL.
  const bare = core.mcpAccessToken(acct, 'notes:write', 'https://chatgpt.example/oauth/client.json');
  const r2 = await mcpCall(bare, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'create_page', arguments: { section_id: sectionId, title: 'From a bare client' } } });
  assert.equal(r2.status, 200);
  const feed = (await app.call('GET', `/workspaces/${u.wsId}/activity`, u.token)).data as { summary: string }[];
  const summaries = feed.map((a) => a.summary);
  assert.ok(summaries.includes('created page “From the core” via Claude'), JSON.stringify(summaries));
  assert.ok(summaries.includes('created page “From a bare client” via chatgpt.example'), JSON.stringify(summaries));
});

test('ADR-082: the MCP_AS switch (own / both / core) and the N4 end date', async () => {
  const prm = async () => (await fetch(`${app.origin}/.well-known/oauth-protected-resource/mcp`)).json();
  const challenge = async () => (await fetch(`${app.origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).headers.get('www-authenticate') ?? '';
  const tok = async (form: Record<string, string>) => {
    const res = await fetch(`${app.origin}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
    return { status: res.status, data: await res.json() };
  };
  const register = () => fetch(`${app.origin}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'AI', redirect_uris: ['https://claude.example/cb'] }) });
  /** A connection made with our own /oauth (nvo_ tokens), as every connector today. */
  async function ownConnection(u: { token: string }, scope = 'notivelo:write') {
    const redirect = 'https://claude.example/cb';
    const reg = await (await register()).json();
    const { verifier, challenge: ch } = pkce();
    const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: redirect, code_challenge: ch, code_challenge_method: 'S256', scope, state: 's' });
    const a = await fetch(`${app.origin}/oauth/authorize?${q}`, { redirect: 'manual' });
    const requestId = /request=([\w-]+)/.exec(a.headers.get('location') ?? '')![1];
    const info = await app.call('GET', `/oauth/requests/${requestId}`, u.token);
    const d = await app.call('POST', `/oauth/requests/${requestId}`, u.token, { allow: true });
    const code = new URL(d.data.redirect).searchParams.get('code')!;
    const t = await tok({ grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: redirect, code_verifier: verifier });
    assert.equal(t.status, 200, JSON.stringify(t.data));
    return { clientId: reg.client_id as string, redirect, verifier, info: info.data, ...(t.data as { access_token: string; refresh_token: string; scope: string }) };
  }
  const u = await app.signUp('Switch');
  const me = async () => (await app.call('GET', '/me', u.token)).data.connectorReconnect;

  try {
    // Default (MCP_AS unset, AUTH_MODE=both): exactly as before. Our AS alone, our names, no prompt.
    assert.deepEqual((await prm()).authorization_servers, [PUBLIC]);
    assert.deepEqual((await prm()).scopes_supported, ['notes:read', 'notes:write']);
    assert.match(await challenge(), /scope="notes:read notes:write"/);
    const meta = await (await fetch(`${app.origin}/.well-known/oauth-authorization-server`)).json();
    assert.deepEqual(meta.scopes_supported, ['notes:read', 'notes:write', 'notivelo:read', 'notivelo:write'], 'our AS accepts both names');
    // The core's names at our AS: the consent page and our tokens use ours.
    const conn = await ownConnection(u);
    assert.deepEqual(conn.info.scopes, ['notes:read', 'notes:write'], 'notivelo:write asked = notes:write shown');
    assert.equal(conn.scope, 'notes:read notes:write');
    assert.deepEqual(await me(), { needed: false, endDate: null, appsUrl: null, connectorUrl: `${PUBLIC}/mcp` });
    // A read-only nvo_ token still lists the write tools (unchanged), and steps up in our names.
    const ro = await ownConnection(u, 'notes:read');
    const roList = (await (await listTools(ro.access_token)).json()).result.tools as { name: string }[];
    assert.ok(roList.some((t) => t.name === 'create_task'));
    const up = await mcpCall(ro.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_task', arguments: { workspace_id: u.wsId, title: 'x' } } });
    assert.equal(up.status, 403);
    assert.match(up.headers.get('www-authenticate') ?? '', /scope="notes:read notes:write"/);

    // MCP_AS=notivelo is the same as own, also with AUTH_MODE=oidc (independent of the sign-in mode).
    process.env.MCP_AS = 'notivelo';
    process.env.AUTH_MODE = 'oidc';
    assert.deepEqual((await prm()).authorization_servers, [PUBLIC]);
    assert.equal((await register()).status, 201, 'our /oauth takes new connections whatever AUTH_MODE says');
    process.env.AUTH_MODE = 'both';

    // MCP_AS=both: the core first, then us; every name; both take new connections.
    process.env.MCP_AS = 'both';
    assert.deepEqual((await prm()).authorization_servers, [core.issuer, PUBLIC]);
    assert.deepEqual((await prm()).scopes_supported, ['notivelo:read', 'notivelo:write', 'notes:read', 'notes:write']);
    assert.match(await challenge(), /scope="notivelo:read notivelo:write"/);
    assert.equal((await register()).status, 201);
    assert.equal((await me()).needed, false, 'no prompt before N2');
    assert.equal((await me()).appsUrl, `${core.issuer.replace(/\/$/, '')}/account/apps`);

    // MCP_AS=core (N2): the core alone, its names with write up front; no new connections here; old ones refresh; the prompt shows.
    process.env.MCP_AS = 'core';
    assert.deepEqual((await prm()).authorization_servers, [core.issuer]);
    assert.deepEqual((await prm()).scopes_supported, ['notivelo:read', 'notivelo:write']);
    assert.match(await challenge(), /scope="notivelo:read notivelo:write"/);
    const reg = await register();
    assert.equal(reg.status, 410);
    const regBody = await reg.json();
    assert.equal(regBody.error, 'invalid_request');
    assert.match(regBody.error_description, /add it again with http:\/\/localhost:5173\/mcp/);
    const authz = await fetch(`${app.origin}/oauth/authorize?client_id=${encodeURIComponent(conn.clientId)}&response_type=code`, { redirect: 'manual' });
    assert.equal(authz.status, 302);
    assert.equal(authz.headers.get('location'), '/oauth/consent?error=connector_moved');
    assert.equal((await tok({ grant_type: 'authorization_code', code: 'x', client_id: conn.clientId, redirect_uri: conn.redirect, code_verifier: conn.verifier })).data.error, 'unsupported_grant_type');
    assert.equal((await listTools(conn.access_token)).status, 200, 'the old access token still works');
    const refreshed = await tok({ grant_type: 'refresh_token', refresh_token: conn.refresh_token, client_id: conn.clientId });
    assert.equal(refreshed.status, 200, 'and still refreshes (N3)');
    assert.equal((await (await fetch(`${app.origin}/.well-known/oauth-authorization-server`)).status), 200, 'AS metadata kept for refreshes');
    assert.deepEqual(await me(), { needed: true, endDate: null, appsUrl: `${core.issuer.replace(/\/$/, '')}/account/apps`, connectorUrl: `${PUBLIC}/mcp` });
    const other = await app.signUp('NoConnector');
    assert.equal((await app.call('GET', '/me', other.token)).data.connectorReconnect.needed, false, 'only people with a live connection made here');

    // An announced date in the future: shown, nothing else changes.
    process.env.MCP_OAUTH_END_DATE = '2099-01-31';
    assert.equal((await me()).endDate, '2099-01-31T00:00:00.000Z');
    assert.equal((await listTools(refreshed.data.access_token)).status, 200);

    // N4: the date has passed. Refresh → invalid_grant, our tokens refused, AS metadata gone; revoke still answers.
    process.env.MCP_OAUTH_END_DATE = '2020-01-01T00:00:00Z';
    assert.equal((await listTools(refreshed.data.access_token)).status, 401);
    const dead = await tok({ grant_type: 'refresh_token', refresh_token: refreshed.data.refresh_token, client_id: conn.clientId });
    assert.equal(dead.status, 400);
    assert.equal(dead.data.error, 'invalid_grant');
    assert.equal((await fetch(`${app.origin}/.well-known/oauth-authorization-server`)).status, 404);
    assert.deepEqual((await prm()).authorization_servers, [core.issuer], 'the PRM still points at the core');
    const rv = await fetch(`${app.origin}/oauth/revoke`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: refreshed.data.refresh_token, client_id: conn.clientId }) });
    assert.equal(rv.status, 200);
    // Core tokens keep working.
    const acct = core.addAccount({ email: `n4-${crypto.randomUUID().slice(0, 8)}@church.example` });
    await app.signUp('Later', acct.email);
    assert.equal((await listTools(core.mcpAccessToken(acct))).status, 200);
  } finally {
    delete process.env.MCP_AS;
    delete process.env.MCP_OAUTH_END_DATE;
    process.env.AUTH_MODE = 'both';
  }
});

test('ADR-082: MCP_AS config checks', async () => {
  const { checkIdentityConfig } = await import('../server/identity/config.ts');
  const { checkMcpAsConfig, mcpAs, oauthPhase } = await import('../server/identity/mcpAs.ts');
  const base = { ...process.env, AUTH_MODE: 'local' } as NodeJS.ProcessEnv;
  delete base.MCP_AS;
  delete base.MCP_OAUTH_END_DATE;
  assert.equal(checkMcpAsConfig(base), null);
  assert.match(checkIdentityConfig({ ...base, MCP_AS: 'coreish' }) ?? '', /MCP_AS must be own, both or core/);
  assert.match(checkMcpAsConfig({ ...base, MCP_AS: 'core', OIDC_ISSUER: '', CORE_ISSUER: '', CORE_ISSUER_FILE: '/nonexistent/core-issuer' }) ?? '', /needs CORE_ISSUER/);
  assert.match(checkMcpAsConfig({ ...base, MCP_AS: 'core', MCP_OAUTH_END_DATE: 'soon' }) ?? '', /MCP_OAUTH_END_DATE must be a date/);
  assert.match(checkMcpAsConfig({ ...base, MCP_AS: 'both', MCP_OAUTH_END_DATE: '2027-02-01' }) ?? '', /only applies with MCP_AS=core/);
  assert.equal(checkMcpAsConfig({ ...base, MCP_AS: 'core', MCP_OAUTH_END_DATE: '2027-02-01' }), null);
  // No MCP_AS → own in every AUTH_MODE, oidc included (owner decision 2026-12-13); MCP_CORE_AS=1 with both stays both.
  assert.equal(mcpAs({ ...base, AUTH_MODE: 'local' }), 'own');
  assert.equal(mcpAs({ ...base, AUTH_MODE: 'both' }), 'own');
  assert.equal(mcpAs({ ...base, AUTH_MODE: 'both', MCP_CORE_AS: '1' }), 'both');
  assert.equal(mcpAs({ ...base, AUTH_MODE: 'oidc' }), 'own', 'the oidc flip alone never moves connectors to the core');
  assert.equal(mcpAs({ ...base, AUTH_MODE: 'oidc', MCP_AS: 'own' }), 'own');
  assert.equal(mcpAs({ ...base, AUTH_MODE: 'oidc', MCP_AS: 'core' }), 'core');
  // The end date counts only with an explicit MCP_AS=core.
  const past = { MCP_OAUTH_END_DATE: '2020-01-01' };
  assert.equal(oauthPhase({ ...base, AUTH_MODE: 'oidc', ...past }), 'open');
  assert.equal(oauthPhase({ ...base, MCP_AS: 'core', ...past }), 'off');
  assert.equal(oauthPhase({ ...base, MCP_AS: 'core', MCP_OAUTH_END_DATE: '2099-01-01' }), 'refresh_only');
  assert.equal(oauthPhase({ ...base, MCP_AS: 'both', ...past }), 'open');
});

// ───────── core-v1.12 connector tokens, exactly as the core issues them (Church Platform a3681f9f, @core/auth-rp 0.5.0) ─────────
//
// Header {alg: ES256, typ: "at+jwt"} (+ kid); claims EXACTLY iss, sub (account UUID ≠ client_id), aud (one string =
// the MCP URL), client_id, client_name, client_verified, scope (always), iat, exp (iat + 900), jti, acr, amr, auth_time.
// No sid, org, email or name.

/** A connector token with exactly the core-v1.12 header and claim set; `patch` overrides (undefined removes) claims. */
function v112Token(acct: { sub: string }, patch: Record<string, unknown> = {}, typ: string | null = 'at+jwt') {
  const iat = Math.floor(Date.now() / 1000);
  const claims: Record<string, unknown> = {
    iss: core.issuer,
    sub: acct.sub,
    aud: core.mcpResource,
    client_id: 'https://claude.ai/oauth/mcp-client-metadata',
    client_name: 'Claude',
    client_verified: true,
    scope: 'notivelo:read notivelo:write',
    iat,
    exp: iat + 900,
    jti: crypto.randomUUID(),
    acr: 'aal1',
    amr: ['pwd'],
    auth_time: iat - 30,
    ...patch,
  };
  // Keys set to undefined stay in the object so they override core.sign's own iat/jti defaults; JSON drops them.
  return core.sign(claims, typ ? { typ } : {});
}

test('core-v1.12: a connector token with exactly the core claim set is accepted; client_name and client_verified are read', async () => {
  const acct = core.addAccount({ email: `v112-${crypto.randomUUID().slice(0, 8)}@church.example` });
  const u = await app.signUp('Vee', acct.email);
  const token = v112Token(acct);
  // The token really has that shape (the fixture adds nothing beyond kid).
  const [h, p] = token.split('.').slice(0, 2).map((x) => JSON.parse(Buffer.from(x, 'base64url').toString()));
  assert.deepEqual({ alg: h.alg, typ: h.typ }, { alg: 'ES256', typ: 'at+jwt' });
  assert.deepEqual(Object.keys(p).sort(), ['acr', 'amr', 'aud', 'auth_time', 'client_id', 'client_name', 'client_verified', 'exp', 'iat', 'iss', 'jti', 'scope', 'sub']);
  assert.equal(p.exp - p.iat, 900);
  assert.equal(typeof p.aud, 'string');

  assert.equal((await listTools(token)).status, 200, 'the exact v1.12 token works at /mcp');
  const { verifyMcpToken } = await import('../server/identity/mcpResource.ts');
  const auth = await verifyMcpToken(token);
  assert.ok(auth && !('refused' in auth));
  assert.equal(auth.userId, u.user.id);
  assert.equal(auth.source, 'core');
  assert.equal(auth.clientId, 'https://claude.ai/oauth/mcp-client-metadata');
  assert.equal(auth.clientName, 'Claude');
  assert.equal(auth.clientVerified, true);
  assert.deepEqual([...auth.scopes].sort(), ['notes:read', 'notes:write']);
  const unverified = await verifyMcpToken(v112Token(acct, { client_name: 'Some Tool', client_verified: false, scope: 'notivelo:read' }));
  assert.ok(unverified && !('refused' in unverified));
  assert.equal(unverified.clientName, 'Some Tool');
  assert.equal(unverified.clientVerified, false);
  assert.deepEqual(unverified.scopes, ['notes:read']);

  // Activity names the client from client_name (a write with the exact token).
  const sectionId = (await app.call('GET', `/workspaces/${u.wsId}/tree`, u.token)).data.sections[0].id as string;
  const w = await mcpCall(v112Token(acct, { client_name: 'ChatGPT', client_id: 'https://chatgpt.com/oauth/client.json' }), {
    jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'create_page', arguments: { section_id: sectionId, title: 'v112 write' } },
  });
  assert.equal(w.status, 200);
  assert.ok(!(await w.json()).result.isError);
  const feed = (await app.call('GET', `/workspaces/${u.wsId}/activity`, u.token)).data as { summary: string }[];
  assert.ok(feed.some((a) => a.summary === 'created page “v112 write” via ChatGPT'), JSON.stringify(feed.map((a) => a.summary)));
});

test('core-v1.12: extra claims do not break the check; missing scope/jti/aud, a wrong aud or typ, or sub = client_id are refused', async () => {
  const acct = core.addAccount({ email: `v112x-${crypto.randomUUID().slice(0, 8)}@church.example` });
  await app.signUp('Vex', acct.email);
  const ok: Record<string, string> = {
    'unknown extra claims': v112Token(acct, { cnf: { jkt: 'abc' }, ver: 2, x_future: 'y' }),
    'sid/org present anyway': v112Token(acct, { sid: 's-1', org: crypto.randomUUID() }),
    'no client_name / client_verified': v112Token(acct, { client_name: undefined, client_verified: undefined }),
    'no acr/amr/auth_time': v112Token(acct, { acr: undefined, amr: undefined, auth_time: undefined }),
    'typ application/at+jwt': v112Token(acct, {}, 'application/at+jwt'),
  };
  for (const [why, token] of Object.entries(ok)) assert.equal((await listTools(token)).status, 200, why);

  const bad: Record<string, string> = {
    'missing scope': v112Token(acct, { scope: undefined }),
    'empty scope': v112Token(acct, { scope: '' }),
    'missing jti': v112Token(acct, { jti: undefined }),
    'missing aud': v112Token(acct, { aud: undefined }),
    'aud of another environment': v112Token(acct, { aud: 'https://staging.notiveloapp.com/mcp' }),
    'aud of prod': v112Token(acct, { aud: 'https://app.notiveloapp.com/mcp' }),
    'aud with a trailing slash': v112Token(acct, { aud: `${core.mcpResource}/` }),
    'typ JWT': v112Token(acct, {}, 'JWT'),
    'typ logout+jwt': v112Token(acct, {}, 'logout+jwt'),
    'no typ': v112Token(acct, {}, null),
    'sub = client_id': v112Token(acct, { client_id: acct.sub }),
    'sub not a UUID': v112Token(acct, { sub: 'client-abc' }),
    'missing client_id': v112Token(acct, { client_id: undefined }),
    expired: v112Token(acct, { iat: Math.floor(Date.now() / 1000) - 2000, exp: Math.floor(Date.now() / 1000) - 1100 }),
  };
  for (const [why, token] of Object.entries(bad)) {
    const r = await listTools(token);
    assert.equal(r.status, 401, why);
    assert.match(r.headers.get('www-authenticate') ?? '', /error="invalid_token"/, why);
  }
});

test('core-v1.12: the expected aud is MCP_RESOURCE, else <PUBLIC_URL>/mcp, per environment', async () => {
  const { oidcSettings } = await import('../server/identity/config.ts');
  const base = { CORE_ISSUER: 'https://accounts.example.org' } as NodeJS.ProcessEnv;
  assert.equal(oidcSettings({ ...base, PUBLIC_URL: 'https://app.notiveloapp.com' })!.mcpResource, 'https://app.notiveloapp.com/mcp');
  assert.equal(oidcSettings({ ...base, PUBLIC_URL: 'https://staging.notiveloapp.com/' })!.mcpResource, 'https://staging.notiveloapp.com/mcp');
  assert.equal(
    oidcSettings({ ...base, PUBLIC_URL: 'https://notivelo-staging.internal', MCP_RESOURCE: 'https://staging.notiveloapp.com/mcp' })!.mcpResource,
    'https://staging.notiveloapp.com/mcp',
    'MCP_RESOURCE wins over PUBLIC_URL',
  );
  // The running test server derives it the same way (PUBLIC_URL http://localhost:5173 → the mock core's resource).
  assert.equal(oidcSettings()!.mcpResource, core.mcpResource);
});
