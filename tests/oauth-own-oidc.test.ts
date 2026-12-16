// Owner decision 2026-12-13 (docs/design/adr-082-notivelo.md): the published AI connectors (Claude, ChatGPT) stay on
// Notivelo's OWN authorization server for good, MCP_AS=own, also once prod signs in only through the identity core
// (AUTH_MODE=oidc). This runs the whole connector flow in exactly that setting against the mock core:
// PRM + AS metadata → DCR → /oauth/authorize → consent page needs a sign-in → the core's web sign-in (passwords are off)
// → back to the consent URL → allow → code → token → /mcp (tools resolve the user) → refresh → revoke.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startTestApp, type TestApp } from './helpers/app.ts';
import { Browser, startMockCore, type MockCore } from './fixtures/mockCore.ts';

const PUBLIC = 'http://localhost:5173'; // PUBLIC_URL outside production
const REDIRECT = 'https://claude.example/api/mcp/auth_callback';
const WEBHOOK_SECRET = 'own-oidc-webhook-secret';
let core: MockCore;
let app: TestApp;

before(async () => {
  core = await startMockCore({ appOrigin: PUBLIC });
  Object.assign(process.env, {
    AUTH_MODE: 'oidc',
    MCP_AS: 'own',
    CORE_ISSUER: core.issuer,
    OIDC_CLIENT_ID: core.webClientId,
    OIDC_CLIENT_SECRET: core.webClientSecret,
    OIDC_NATIVE_CLIENT_ID: core.nativeClientId,
    OIDC_PROVIDER_NAME: 'Notivelo account',
    CORE_WEBHOOK_SECRET: WEBHOOK_SECRET,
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

async function tok(form: Record<string, string>) {
  const res = await fetch(`${app.origin}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
  return { status: res.status, data: await res.json() };
}

const mcpCall = (token: string, body: object) =>
  fetch(`${app.origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(body) });

/** A cookie-session API call from the browser (Origin set: cookie writes need it). */
async function cookieCall(b: Browser, method: string, path: string, body?: unknown) {
  const res = await b.fetch(`${PUBLIC}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', origin: PUBLIC },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

test('MCP_AS=own with AUTH_MODE=oidc: metadata lists only our AS', async () => {
  const prm = await (await fetch(`${app.origin}/.well-known/oauth-protected-resource/mcp`)).json();
  assert.deepEqual(prm.authorization_servers, [PUBLIC], 'only Notivelo’s own AS, never the core');
  assert.equal(prm.resource, `${PUBLIC}/mcp`, 'the resource our AS binds its tokens to');
  assert.deepEqual(prm.scopes_supported, ['notes:read', 'notes:write']);
  const meta = await fetch(`${app.origin}/.well-known/oauth-authorization-server`);
  assert.equal(meta.status, 200);
  const m = await meta.json();
  assert.equal(m.issuer, PUBLIC);
  assert.equal(m.registration_endpoint, `${PUBLIC}/oauth/register`);
  const challenge = (await fetch(`${app.origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).headers.get('www-authenticate') ?? '';
  assert.match(challenge, /resource_metadata="http:\/\/localhost:5173\/\.well-known\/oauth-protected-resource\/mcp"/);
  assert.match(challenge, /scope="notes:read notes:write"/);
  // Sign-in really is core-only here: passwords are refused.
  const reg = await app.call('POST', '/auth/register', undefined, { name: 'Pw', email: 'pw@example.com', password: 'password123' });
  assert.notEqual(reg.status, 200, 'AUTH_MODE=oidc refuses password sign-up');
});

test('MCP_AS=own with AUTH_MODE=oidc: the full connector flow (DCR → authorize → core sign-in → consent → token → /mcp → refresh → revoke)', async () => {
  // 1. Dynamic client registration.
  const regRes = await fetch(`${app.origin}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: [REDIRECT] }) });
  assert.equal(regRes.status, 201, 'DCR is open under AUTH_MODE=oidc with MCP_AS=own');
  const reg = (await regRes.json()) as { client_id: string };

  // 2. /oauth/authorize in the person's browser → the web app's consent page.
  const b = new Browser({ [PUBLIC]: app.origin });
  const { verifier, challenge } = pkce();
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', scope: 'notes:read notes:write', state: 'st-1', resource: `${PUBLIC}/mcp` });
  const a = await b.fetch(`${PUBLIC}/oauth/authorize?${q}`);
  assert.equal(a.status, 302);
  const consentPath = a.headers.get('location') ?? '';
  assert.match(consentPath, /^\/oauth\/consent\?request=[\w-]+$/, `consent page, got ${consentPath}`);
  const requestId = new URL(consentPath, PUBLIC).searchParams.get('request')!;

  // 3. Not signed in yet: the consent API needs a sign-in; passwords are off, so the page sends the person through the
  // core's web sign-in with the consent URL as the return (src/pages/Login.tsx toCore → pendingOAuthPath).
  assert.equal((await cookieCall(b, 'GET', `/oauth/requests/${requestId}`)).status, 401);
  const acct = core.addAccount({ email: `own-as-${crypto.randomUUID().slice(0, 8)}@church.example`, name: 'Connector Person' });
  const login = await b.navigate(
    `${PUBLIC}/api/auth/oidc/login?return=${encodeURIComponent(consentPath)}&login_hint=${encodeURIComponent(acct.email)}`,
    (u) => u === `${PUBLIC}${consentPath}` || u.startsWith(`${PUBLIC}/login`),
  );
  assert.equal(login.url, `${PUBLIC}${consentPath}`, 'the core sign-in comes back to the consent page');

  // 4. Consent, signed in with the core session.
  const me = await cookieCall(b, 'GET', '/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.email, acct.email);
  assert.deepEqual(me.data.connectorReconnect, { needed: false, endDate: null, appsUrl: null, connectorUrl: `${PUBLIC}/mcp` }, 'no reconnect prompt under MCP_AS=own');
  const info = await cookieCall(b, 'GET', `/oauth/requests/${requestId}`);
  assert.equal(info.status, 200, JSON.stringify(info.data));
  assert.equal(info.data.client.name, 'Claude');
  assert.deepEqual(info.data.scopes, ['notes:read', 'notes:write']);
  const decision = await cookieCall(b, 'POST', `/oauth/requests/${requestId}`, { allow: true, scopes: ['notes:read', 'notes:write'] });
  assert.equal(decision.status, 200, JSON.stringify(decision.data));
  const back = new URL(decision.data.redirect);
  assert.equal(`${back.origin}${back.pathname}`, REDIRECT);
  assert.equal(back.searchParams.get('state'), 'st-1');
  assert.equal(back.searchParams.get('iss'), PUBLIC);
  const code = back.searchParams.get('code')!;
  assert.ok(code);

  // 5. Code → nvo_ tokens.
  const t = await tok({ grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: REDIRECT, code_verifier: verifier, resource: `${PUBLIC}/mcp` });
  assert.equal(t.status, 200, `new code exchanges are not refused: ${JSON.stringify(t.data)}`);
  assert.match(t.data.access_token, /^nvo_at_/);
  assert.ok(t.data.refresh_token);
  assert.equal(t.data.scope, 'notes:read notes:write');

  // 6. /mcp accepts the token and the tools act as the signed-in user.
  const list = await mcpCall(t.data.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(list.status, 200);
  const workspaces = await cookieCall(b, 'GET', '/workspaces');
  assert.equal(workspaces.status, 200);
  const wsId = workspaces.data[0].id as string;
  const tree = await cookieCall(b, 'GET', `/workspaces/${wsId}/tree`);
  const sectionId = tree.data.sections[0].id as string;
  const created = await mcpCall(t.data.access_token, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'create_page', arguments: { section_id: sectionId, title: 'Made by the connector' } } });
  assert.equal(created.status, 200);
  assert.ok(!(await created.json()).result.isError, 'create_page works as the user');
  const treeAfter = await cookieCall(b, 'GET', `/workspaces/${wsId}/tree`);
  assert.ok((treeAfter.data.pages as { title: string }[]).some((p) => p.title === 'Made by the connector'), 'the page is in the user’s own workspace');
  const apps = await cookieCall(b, 'GET', '/me/connected-apps');
  assert.ok((apps.data as { clientId?: string; id?: string }[]).length >= 1, 'listed under Settings → Connected apps');

  // 7. Refresh (rotated), the new token works, the old refresh token is spent.
  const r = await tok({ grant_type: 'refresh_token', refresh_token: t.data.refresh_token, client_id: reg.client_id });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.access_token, /^nvo_at_/);
  assert.notEqual(r.data.refresh_token, t.data.refresh_token);
  assert.equal((await mcpCall(r.data.access_token, { jsonrpc: '2.0', id: 3, method: 'tools/list' })).status, 200);

  // 8. Revoke: the connection ends.
  const rv = await fetch(`${app.origin}/oauth/revoke`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: r.data.refresh_token, client_id: reg.client_id }) });
  assert.equal(rv.status, 200);
  assert.equal((await mcpCall(r.data.access_token, { jsonrpc: '2.0', id: 4, method: 'tools/list' })).status, 401, 'revoked with its connection');
});

test('the consent page itself is never answered by the /oauth gate (MCP_AS=core shows connector_moved there)', async () => {
  process.env.MCP_AS = 'core';
  try {
    const authz = await fetch(`${app.origin}/oauth/authorize?client_id=x&response_type=code`, { redirect: 'manual' });
    assert.equal(authz.headers.get('location'), '/oauth/consent?error=connector_moved');
    const page = await fetch(`${app.origin}/oauth/consent?error=connector_moved`, { redirect: 'manual' });
    assert.doesNotMatch(page.headers.get('content-type') ?? '', /json/, 'falls through to the web app (not a 404 JSON from /oauth)');
  } finally {
    process.env.MCP_AS = 'own';
  }
  assert.equal((await fetch(`${app.origin}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Again', redirect_uris: [REDIRECT] }) })).status, 201);
});

// ── The core disables or deletes the account: the connector's own nvo_ tokens end at once ──
// (server/identity/sessions.ts revokeCore; docs/design/mcp-gateway.md "Account-wide revocation")

/** A core account connected through our own AS: DCR → authorize → core sign-in → consent → code → nvo_ tokens. */
async function connectConnector(label: string) {
  const reg = (await (await fetch(`${app.origin}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: label, redirect_uris: [REDIRECT] }) })).json()) as { client_id: string };
  const b = new Browser({ [PUBLIC]: app.origin });
  const { verifier, challenge } = pkce();
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', scope: 'notes:read notes:write', state: 's', resource: `${PUBLIC}/mcp` });
  const consentPath = (await b.fetch(`${PUBLIC}/oauth/authorize?${q}`)).headers.get('location') ?? '';
  const requestId = new URL(consentPath, PUBLIC).searchParams.get('request')!;
  const acct = core.addAccount({ email: `${label.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}@church.example`, name: label });
  const login = await b.navigate(`${PUBLIC}/api/auth/oidc/login?return=${encodeURIComponent(consentPath)}&login_hint=${encodeURIComponent(acct.email)}`, (u) => u === `${PUBLIC}${consentPath}` || u.startsWith(`${PUBLIC}/login`));
  assert.equal(login.url, `${PUBLIC}${consentPath}`);
  const decision = await cookieCall(b, 'POST', `/oauth/requests/${requestId}`, { allow: true, scopes: ['notes:read', 'notes:write'] });
  assert.equal(decision.status, 200, JSON.stringify(decision.data));
  const code = new URL(decision.data.redirect).searchParams.get('code')!;
  const t = await tok({ grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: REDIRECT, code_verifier: verifier, resource: `${PUBLIC}/mcp` });
  assert.equal(t.status, 200, JSON.stringify(t.data));
  // Two live connections (a refreshed pair too), so every grant and token of the user must go, not just one.
  const r = await tok({ grant_type: 'refresh_token', refresh_token: t.data.refresh_token, client_id: reg.client_id });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const list = (token: string) => mcpCall(token, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal((await list(t.data.access_token)).status, 200);
  assert.equal((await list(r.data.access_token)).status, 200);
  return { acct, b, clientId: reg.client_id as string, access: [t.data.access_token as string, r.data.access_token as string], refresh: r.data.refresh_token as string, list };
}

const hook = (ev: Parameters<MockCore['webhookEvent']>[0]) => core.sendWebhook(`${app.origin}/api/core/webhooks`, WEBHOOK_SECRET, core.webhookEvent(ev));

async function assertCutOff(c: Awaited<ReturnType<typeof connectConnector>>) {
  for (const a of c.access) {
    const res = await c.list(a);
    assert.equal(res.status, 401, 'an access token issued before the event is refused at once');
    assert.match(res.headers.get('www-authenticate') ?? '', /^Bearer /);
  }
  const r = await tok({ grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId });
  assert.equal(r.status, 400, 'refresh no longer works');
  assert.equal(r.data.error, 'invalid_grant');
}

test('account.suspended webhook: every nvo_ connection of the user is revoked; /mcp 401 and refresh refused at once; reactivation needs a reconnect', async () => {
  const c = await connectConnector('Suspended');
  const other = await connectConnector('Bystander');
  await new Promise((r) => setTimeout(r, 1100)); // core revocation is per second: the web session's tokens strictly earlier
  assert.equal(await hook({ type: 'account.suspended', subject: c.acct.sub, data: {} }), 200);
  await assertCutOff(c);
  assert.equal((await cookieCall(c.b, 'GET', '/me')).status, 401, 'web sessions end too (revokeCore)');
  // Another user's connection is untouched.
  assert.equal((await other.list(other.access[1])).status, 200);
  assert.equal((await tok({ grant_type: 'refresh_token', refresh_token: other.refresh, client_id: other.clientId })).status, 200);

  // Re-enabled at the core (Notivelo gets no event for it): signing in again works, but the old connection stays
  // revoked. The connector has to reconnect (a new authorization), it never resumes on its own.
  await new Promise((r) => setTimeout(r, 1100));
  const b2 = new Browser({ [PUBLIC]: app.origin });
  const back = await b2.navigate(`${PUBLIC}/api/auth/oidc/login?return=%2Fnotes&login_hint=${encodeURIComponent(c.acct.email)}`, (u) => u === `${PUBLIC}/notes` || u.startsWith(`${PUBLIC}/login`));
  assert.equal(back.url, `${PUBLIC}/notes`);
  assert.equal((await cookieCall(b2, 'GET', '/me')).status, 200, 'signed in again after reactivation');
  assert.deepEqual((await cookieCall(b2, 'GET', '/me/connected-apps')).data, [], 'no connected app left');
  await assertCutOff(c);
});

test('account.deleted webhook: the connection is revoked as soon as the notice arrives, before (held) erasure', async () => {
  process.env.CORE_ACCOUNT_ERASURE = 'off'; // the user row stays: the revocation alone must refuse the tokens
  try {
    const c = await connectConnector('Deleted');
    await new Promise((r) => setTimeout(r, 1100));
    const status = await hook({ type: 'account.deleted', subject: c.acct.sub, data: { deletion_id: `del_${crypto.randomUUID()}` } });
    assert.equal(status, 202);
    await assertCutOff(c);
    assert.equal((await cookieCall(c.b, 'GET', '/me')).status, 401, 'web sessions end with the notice too');
  } finally {
    delete process.env.CORE_ACCOUNT_ERASURE;
  }
});
