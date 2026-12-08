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

test('native: code + PKCE with the public client, custom-scheme redirect, link, API call, offline refresh', async () => {
  const acct = core.addAccount({ email: `n-${crypto.randomUUID().slice(0, 8)}@church.example`, org: 'org-9', role: 'member', ent: ['notivelo.pro'] });
  // PKCE is required.
  const noPkce = await authorize({ client_id: core.nativeClientId, response_type: 'code', redirect_uri: NATIVE_REDIRECT, scope: 'openid email', login_hint: acct.sub, state: 's' }, NATIVE_REDIRECT);
  assert.equal(noPkce.searchParams.get('error'), 'invalid_request');

  const { verifier, challenge } = pkce();
  const cb = await authorize(
    {
      client_id: core.nativeClientId,
      response_type: 'code',
      redirect_uri: NATIVE_REDIRECT,
      scope: 'openid email profile offline_access',
      prompt: 'consent',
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
  const t = await coreToken({ grant_type: 'authorization_code', client_id: core.nativeClientId, code: cb.searchParams.get('code')!, redirect_uri: NATIVE_REDIRECT, code_verifier: verifier });
  assert.equal(t.status, 200, JSON.stringify(t.data));
  assert.ok(t.data.refresh_token, 'offline_access + consent → refresh token');
  assert.equal(t.data.expires_in, 900, '15 min native access tokens');
  const header = JSON.parse(Buffer.from(t.data.access_token.split('.')[0], 'base64url').toString());
  assert.equal(header.alg, 'ES256');
  const claims = JSON.parse(Buffer.from(t.data.access_token.split('.')[1], 'base64url').toString());
  assert.equal(claims.aud, 'notivelo');
  assert.equal(claims.sub, acct.sub);
  assert.equal(claims.org, 'org-9');
  assert.deepEqual(claims.ent, ['notivelo.pro']);
  const idClaims = JSON.parse(Buffer.from(t.data.id_token.split('.')[1], 'base64url').toString());
  assert.equal(idClaims.acr, 'urn:core:loa:pwd');
  assert.deepEqual(idClaims.amr, ['pwd']);

  assert.equal((await app.call('GET', '/me', t.data.access_token)).data.code, 'account_not_linked');
  const link = await app.call('POST', '/auth/oidc/link', t.data.access_token, { idToken: t.data.id_token });
  assert.equal(link.status, 200, JSON.stringify(link.data));
  assert.equal((await app.call('GET', '/me', t.data.access_token)).data.email, acct.email);

  const r = await coreToken({ grant_type: 'refresh_token', client_id: core.nativeClientId, refresh_token: t.data.refresh_token });
  assert.equal(r.status, 200);
  assert.notEqual(r.data.refresh_token, t.data.refresh_token, 'rotated');
  assert.equal((await app.call('GET', '/me', r.data.access_token)).status, 200);
});

test('MCP: the core is the AS (DCR + resource indicator); /mcp accepts its JWT and maps scopes', async () => {
  // Protected-resource metadata points at the core first, our own AS second (AUTH_MODE=both).
  const prm = await (await fetch(`${app.origin}/.well-known/oauth-protected-resource/mcp`)).json();
  assert.equal(prm.resource, `${PUBLIC}/mcp`);
  assert.deepEqual(prm.authorization_servers, [core.issuer, PUBLIC]);

  const acct = core.addAccount({ email: `mcp-${crypto.randomUUID().slice(0, 8)}@church.example` });
  const user = await app.signUp('Connie', acct.email); // has a Notivelo account already; the token carries no email
  const { linkHelper } = { linkHelper: async () => {
    const idToken = core.sign({ sub: acct.sub, aud: core.nativeClientId, email: acct.email, email_verified: true }, { expiresIn: 600 });
    return app.call('POST', '/auth/oidc/link', core.accessToken(acct), { idToken });
  } };
  assert.equal((await linkHelper()).data.outcome, 'linked');

  const redirect = 'https://chatgpt.example/connector/callback';
  const reg = await fetch(`${core.issuer}/reg`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'ChatGPT-like', redirect_uris: [redirect], token_endpoint_auth_method: 'none', grant_types: ['authorization_code'], response_types: ['code'] }) });
  const client = await reg.json();
  assert.equal(reg.status, 201, JSON.stringify(client));

  async function connect(scope: string) {
    const { verifier, challenge } = pkce();
    const cb = await authorize({ client_id: client.client_id, response_type: 'code', redirect_uri: redirect, scope, resource: `${PUBLIC}/mcp`, code_challenge: challenge, code_challenge_method: 'S256', login_hint: acct.sub, state: 'x' }, redirect);
    const t = await coreToken({ grant_type: 'authorization_code', client_id: client.client_id, code: cb.searchParams.get('code')!, redirect_uri: redirect, code_verifier: verifier, resource: `${PUBLIC}/mcp` });
    assert.equal(t.status, 200, JSON.stringify(t.data));
    return t.data.access_token as string;
  }
  const mcp = (token: string, body: object) =>
    fetch(`${app.origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(body) });

  const rw = await connect('notes:write');
  const aud = JSON.parse(Buffer.from(rw.split('.')[1], 'base64url').toString()).aud;
  assert.equal(aud, `${PUBLIC}/mcp`);
  const list = await mcp(rw, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_workspaces', arguments: {} } });
  assert.equal(list.status, 200);
  const out = await list.json();
  assert.ok(!out.result.isError, JSON.stringify(out));
  assert.match(out.result.content[0].text, new RegExp(user.wsId));
  // write implies read; a write tool works with notes:write.
  const create = await mcp(rw, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'create_task', arguments: { workspace_id: user.wsId, title: 'From the core' } } });
  assert.equal(create.status, 200);

  // A read-only token: write tools get 403 insufficient_scope.
  const ro = await connect('notes:read');
  const denied = await mcp(ro, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'create_task', arguments: { workspace_id: user.wsId, title: 'nope' } } });
  assert.equal(denied.status, 403);
  assert.match(denied.headers.get('www-authenticate') ?? '', /insufficient_scope/);

  // A core token for the API audience is not an MCP token, and vice versa.
  assert.equal((await mcp(core.accessToken(acct), { jsonrpc: '2.0', id: 4, method: 'tools/list' })).status, 401);
  assert.equal((await app.call('GET', '/me', rw)).status, 401);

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
