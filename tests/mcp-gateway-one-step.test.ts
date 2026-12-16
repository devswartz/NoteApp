// One-step Suite consent (MCP_GATEWAY_ONE_STEP, docs/design/one-step-suite-consent.md): the AI connector's own consent
// page also offers the Suite apps (one pre-ticked checkbox each). Allow with apps ticked → the gateway's core
// authorization for the ticked apps only → the callback answers the pending Notivelo request and goes back to the AI
// app with Notivelo's code, whatever happened at the core. A fake core like tests/mcp-gateway.test.ts.
import { before, after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';

type Access = 'read' | 'write';
type Reply = { status: number; body: Record<string, unknown> | null };

const RES = (a: string) => `https://${a}-staging.notiveloapp.com/mcp`;
const appOfResource = (r: string) => /^https:\/\/([a-z]+)-staging\./.exec(r)?.[1] ?? '';
const REDIRECT = 'https://client.example/callback';
const TOKEN = 'https://core.test/token';

// ── The fake core (rotating refresh tokens) ──

const fake = {
  live: new Map<string, { sub: string; apps: Record<string, Access> }>(),
  codes: new Map<string, { sub: string; apps: Record<string, Access>; challenge: string }>(),
  refreshed: [] as string[],
  subOverride: undefined as string | undefined,
  seq: 0,
};
function issue(sub: string, apps: Record<string, Access>, a: string): Reply {
  const rt = `rt-${++fake.seq}`;
  fake.live.set(rt, { sub, apps });
  return { status: 200, body: { access_token: `at.${a}.${sub}.${fake.seq}.${apps[a]}`, token_type: 'Bearer', expires_in: 900, scope: `${a}:${apps[a]}`, refresh_token: rt } };
}
const fakeCore = {
  async endpoints() {
    return { authorization_endpoint: 'https://core.test/auth', token_endpoint: TOKEN, revocation_endpoint: 'https://core.test/revoke' };
  },
  async post(url: string, form: Record<string, string>): Promise<Reply> {
    if (url !== TOKEN) return { status: 200, body: null };
    const a = appOfResource(form.resource ?? '');
    if (form.grant_type === 'authorization_code') {
      const c = fake.codes.get(form.code);
      fake.codes.delete(form.code);
      if (!c || crypto.createHash('sha256').update(form.code_verifier).digest('base64url') !== c.challenge) return { status: 400, body: { error: 'invalid_grant' } };
      return issue(c.sub, c.apps, a);
    }
    fake.refreshed.push(a);
    const g = fake.live.get(form.refresh_token);
    if (!g) return { status: 400, body: { error: 'invalid_grant' } };
    if (!g.apps[a]) return { status: 400, body: { error: 'invalid_target' } };
    fake.live.delete(form.refresh_token);
    return issue(g.sub, g.apps, a);
  },
  async subOf(accessToken: string, resource: string) {
    const [, a, sub] = accessToken.split('.');
    if (a !== appOfResource(resource)) return null;
    return fake.subOverride ?? sub ?? null;
  },
};

// ── Mock Suite apps: one read tool each ──

const appServer = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const a = (req.url ?? '').replace(/^\//, '').replace(/\/mcp$/, '');
    const msg = JSON.parse(raw) as { id: number; method: string };
    if (!(req.headers.authorization ?? '').startsWith(`Bearer at.${a}.`)) return void res.writeHead(401).end();
    const result = msg.method === 'tools/list' ? { tools: [{ name: 'list', description: 'List', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] } : {};
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
  });
});

const stubIssuer = http.createServer((_q, s) => void s.writeHead(404).end());
let app: TestApp;
const mcpTokens = new Map<string, { userId: string; scopes: string[]; clientId: string; clientName: string }>();
let T: typeof import('../server/mcpGateway/tokens.ts');
let W: typeof import('../server/mcpGateway/tools.ts');
let repo: typeof import('../server/data/mcpGateway/repo.ts');
let db: typeof import('../server/data/db.ts');

before(async () => {
  await new Promise<void>((r) => appServer.listen(0, '127.0.0.1', r));
  await new Promise<void>((r) => stubIssuer.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(appServer.address() as AddressInfo).port}`;
  const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const keyFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-gw1-')), 'gateway.key');
  fs.writeFileSync(keyFile, kp.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  Object.assign(process.env, {
    CORE_ISSUER: `http://127.0.0.1:${(stubIssuer.address() as AddressInfo).port}`,
    MCP_GATEWAY: 'on',
    MCP_GATEWAY_CLIENT_ID: 'notivelo-mcp-gateway-test',
    MCP_GATEWAY_KEY_ID: 'nmg-test',
    MCP_GATEWAY_KEY_FILE: keyFile,
    MCP_GATEWAY_APPS: 'docs,sheets,slides',
    MCP_GATEWAY_RESOURCE_DOCS: RES('docs'),
    MCP_GATEWAY_RESOURCE_SHEETS: RES('sheets'),
    MCP_GATEWAY_RESOURCE_SLIDES: RES('slides'),
    MCP_GATEWAY_URL_DOCS: `${base}/docs/mcp`,
    MCP_GATEWAY_URL_SHEETS: `${base}/sheets/mcp`,
    MCP_GATEWAY_URL_SLIDES: `${base}/slides/mcp`,
  });
  app = await startTestApp();
  const { setMcpTokenVerifier } = await import('../server/mcp/index.ts');
  setMcpTokenVerifier(async (t) => (mcpTokens.get(t) ?? null) as never);
  T = await import('../server/mcpGateway/tokens.ts');
  W = await import('../server/mcpGateway/tools.ts');
  repo = await import('../server/data/mcpGateway/repo.ts');
  db = await import('../server/data/db.ts');
  (await import('../server/mcpGateway/core.ts')).setGatewayCore(fakeCore);
});
after(async () => {
  (await import('../server/mcpGateway/core.ts')).setGatewayCore(undefined);
  await app.close();
  await new Promise((r) => appServer.close(r));
  await new Promise((r) => stubIssuer.close(r));
});
beforeEach(() => {
  process.env.MCP_GATEWAY = 'on';
  process.env.MCP_GATEWAY_ONE_STEP = 'on';
  fake.subOverride = undefined;
  fake.refreshed = [];
  W.resetGatewayTools();
  T.resetGatewayTokens();
});

// ── Helpers ──

const grant = (userId: string) => db.withSystemScope('test', (x) => repo.grantFor(x, userId));

async function user(name: string, linked = true): Promise<{ u: TestUser; sub: string }> {
  const u = await app.signUp(name);
  const sub = crypto.randomUUID();
  if (linked) {
    const { linkUser } = await import('../server/data/identity/repo.ts');
    await db.withSystemScope('test', (x) => linkUser(x, u.user.id, sub, new Date().toISOString()));
  }
  return { u, sub };
}

/** Register an AI client and start /oauth/authorize: the pending request id and the PKCE verifier. */
async function aiAuthorize() {
  const reg = await fetch(`${app.origin}/oauth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Test Assistant', redirect_uris: [REDIRECT] }),
  });
  const clientId = ((await reg.json()) as { client_id: string }).client_id;
  const verifier = crypto.randomBytes(32).toString('base64url');
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    scope: 'notes:read notes:write',
    state: 'st-1',
  });
  const a = await fetch(`${app.origin}/oauth/authorize?${q}`, { redirect: 'manual' });
  const m = /request=([\w-]+)$/.exec(a.headers.get('location') ?? '');
  assert.ok(m, a.headers.get('location') ?? '');
  return { clientId, verifier, requestId: m[1] };
}

/**
 * Follow a one-step Allow through the gateway: the authorize link → the (fake) core consent, granting `coreApps` →
 * the callback. `coreError` makes the core answer with an error instead of a code ('bad_code': a code it refuses).
 */
async function throughCore(link: string, sub: string, coreApps: Record<string, Access>, coreError?: string) {
  const l = new URL(link);
  assert.equal(l.pathname, '/api/mcp-gateway/authorize');
  const a = await fetch(`${app.origin}${l.pathname}${l.search}`, { redirect: 'manual' });
  assert.equal(a.status, 302);
  const core = new URL(a.headers.get('location')!);
  const cookie = (a.headers.get('set-cookie') ?? '').split(';')[0];
  const state = encodeURIComponent(core.searchParams.get('state')!);
  let qs: string;
  if (coreError === 'bad_code') qs = `code=unknown-code&state=${state}`;
  else if (coreError) qs = `error=${coreError}&state=${state}`;
  else {
    const code = `code-${crypto.randomUUID()}`;
    fake.codes.set(code, { sub, apps: coreApps, challenge: core.searchParams.get('code_challenge')! });
    qs = `code=${code}&state=${state}`;
  }
  const cb = await fetch(`${app.origin}/api/mcp-gateway/callback?${qs}`, { headers: { cookie }, redirect: 'manual' });
  return { core, status: cb.status, location: cb.headers.get('location') ?? '', text: cb.status === 302 ? '' : await cb.text() };
}

async function exchange(clientId: string, verifier: string, back: URL) {
  const body = new URLSearchParams({ grant_type: 'authorization_code', code: back.searchParams.get('code')!, client_id: clientId, redirect_uri: REDIRECT, code_verifier: verifier });
  const r = await fetch(`${app.origin}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
  return { status: r.status, data: (await r.json()) as Record<string, unknown> };
}

async function toolNames(token: string) {
  const res = await fetch(`${app.origin}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
  const text = await res.text();
  const json = res.headers.get('content-type')?.includes('text/event-stream') ? JSON.parse(text.split('\n').find((x) => x.startsWith('data:'))!.slice(5)) : JSON.parse(text);
  return ((json.result?.tools ?? []) as { name: string }[]).map((t) => t.name);
}

// ── Tests ──

test('one step off: no Suite section, suiteApps ignored, straight back to the AI app', async () => {
  process.env.MCP_GATEWAY_ONE_STEP = 'off';
  const { u } = await user('One Off');
  const { requestId } = await aiAuthorize();
  const info = await app.call('GET', `/oauth/requests/${requestId}`, u.token);
  assert.equal(info.status, 200);
  assert.equal(info.data.suite, undefined);
  const d = await app.call('POST', `/oauth/requests/${requestId}`, u.token, { allow: true, suiteApps: ['docs'] });
  assert.equal(d.status, 200);
  assert.ok(new URL(d.data.redirect).searchParams.get('code'));
  assert.equal(d.data.suite, undefined);
});

test('one step: an account not linked to the core gets no Suite section and a plain grant', async () => {
  const { u } = await user('One Unlinked', false);
  const { requestId } = await aiAuthorize();
  assert.equal((await app.call('GET', `/oauth/requests/${requestId}`, u.token)).data.suite, undefined);
  const d = await app.call('POST', `/oauth/requests/${requestId}`, u.token, { allow: true, suiteApps: ['docs'] });
  assert.equal(new URL(d.data.redirect).origin + new URL(d.data.redirect).pathname, REDIRECT);
});

test('one step: ticked apps only go to the core; then back to the AI app with a working code; unticked apps never get a token', async () => {
  const { u, sub } = await user('One Step');
  const { clientId, verifier, requestId } = await aiAuthorize();
  const info = await app.call('GET', `/oauth/requests/${requestId}`, u.token);
  assert.deepEqual(info.data.suite, {
    apps: [
      { id: 'docs', name: 'Docs' },
      { id: 'sheets', name: 'Sheets' },
      { id: 'slides', name: 'Slides' },
    ],
    connected: false,
  });

  // Slides unticked; "files" isn't configured and "evil" is no app: both ignored.
  const d = await app.call('POST', `/oauth/requests/${requestId}`, u.token, { allow: true, scopes: ['notes:read'], suiteApps: ['docs', 'sheets', 'files', 'evil'] });
  assert.equal(d.status, 200, JSON.stringify(d.data));
  assert.equal(d.data.suite, true);
  // The core grant still covers Slides from an earlier connect: it must not be used.
  const r = await throughCore(d.data.redirect, sub, { docs: 'write', sheets: 'read', slides: 'write' });
  assert.deepEqual(r.core.searchParams.getAll('resource'), [RES('docs'), RES('sheets')]);
  assert.equal(r.core.searchParams.get('scope'), 'docs:write sheets:write');

  assert.equal(r.status, 302, r.text);
  const back = new URL(r.location);
  assert.equal(back.origin + back.pathname, REDIRECT);
  assert.equal(back.searchParams.get('state'), 'st-1');
  assert.ok(back.searchParams.get('iss'));
  const t = await exchange(clientId, verifier, back);
  assert.equal(t.status, 200, JSON.stringify(t.data));
  assert.equal(t.data.scope, 'notes:read', 'Notivelo grant as the user allowed it');

  const g = await grant(u.user.id);
  assert.ok(g);
  assert.equal(JSON.parse(g.apps).slides, 'off');
  const st = await app.call('GET', '/mcp-gateway', u.token);
  assert.deepEqual(st.data.off, ['slides']);

  const mcp = `mcp-one-${u.user.id}`;
  mcpTokens.set(mcp, { userId: u.user.id, scopes: ['notes:read'], clientId, clientName: 'Test Assistant' });
  const names = await toolNames(mcp);
  assert.ok(names.includes('docs_list'));
  assert.ok(names.includes('sheets_list'));
  assert.ok(!names.some((n) => n.startsWith('slides_')));
  assert.ok(!fake.refreshed.includes('slides'), 'no token is ever asked for an unticked app');

  // A later "already connected" consent says so instead of offering the boxes.
  const again = await aiAuthorize();
  assert.equal((await app.call('GET', `/oauth/requests/${again.requestId}`, u.token)).data.suite.connected, true);
});

test('one step: the core is denied, fails, or a different account approves → the Notivelo grant still succeeds, nothing stored', async () => {
  for (const mode of ['denied', 'wrong_account', 'core_error'] as const) {
    const { u, sub } = await user(`One Fail ${mode}`);
    const { clientId, verifier, requestId } = await aiAuthorize();
    const d = await app.call('POST', `/oauth/requests/${requestId}`, u.token, { allow: true, suiteApps: ['docs'] });
    if (mode === 'wrong_account') fake.subOverride = crypto.randomUUID();
    const r =
      mode === 'denied'
        ? await throughCore(d.data.redirect, sub, {}, 'access_denied')
        : await throughCore(d.data.redirect, sub, { docs: 'write' }, mode === 'core_error' ? 'bad_code' : undefined);
    fake.subOverride = undefined;
    assert.equal(r.status, 302, `${mode}: ${r.text}`);
    const t = await exchange(clientId, verifier, new URL(r.location));
    assert.equal(t.status, 200, `${mode}: ${JSON.stringify(t.data)}`);
    assert.equal(t.data.scope, 'notes:read notes:write');
    assert.equal(await grant(u.user.id), undefined, mode);
  }
});

test('one step: a request answered meanwhile (another tab) is not answered twice; the callback says so', async () => {
  const { u, sub } = await user('One Twice');
  const { requestId } = await aiAuthorize();
  const d = await app.call('POST', `/oauth/requests/${requestId}`, u.token, { allow: true, suiteApps: ['docs'] });
  assert.equal(d.data.suite, true);
  const other = await app.call('POST', `/oauth/requests/${requestId}`, u.token, { allow: true });
  assert.equal(other.status, 200);
  const r = await throughCore(d.data.redirect, sub, { docs: 'write' });
  assert.equal(r.status, 400);
  assert.match(r.text, /are connected, but your AI app's connection request expired or was already answered/);
});

test('one step: Deny never goes to the core', async () => {
  const { u } = await user('One Deny');
  const { requestId } = await aiAuthorize();
  const d = await app.call('POST', `/oauth/requests/${requestId}`, u.token, { allow: false, suiteApps: ['docs'] });
  assert.equal(new URL(d.data.redirect).searchParams.get('error'), 'access_denied');
});
