// MCP gateway D′ (docs/design/mcp-gateway.md): Notivelo's /mcp also serves the Suite apps' tools for the apps the
// user granted. A fake core (setGatewayCore) that rotates refresh tokens with no replay grace, like the real one for
// this client (core D′ spec §9), and a mock app /mcp per Suite app (JSON for docs/slides, SSE for sheets).
import { before, after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import jwt from 'jsonwebtoken';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { bannedWording, wordingOf } from './helpers/toolWording.ts';

type Access = 'read' | 'write';
type Reply = { status: number; body: Record<string, unknown> | null };

const RES = (app: string) => `https://${app}-staging.notiveloapp.com/mcp`;
const appOfResource = (r: string) => /^https:\/\/([a-z]+)-staging\./.exec(r)?.[1] ?? '';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── The fake core ──

const TOKEN = 'https://core.test/token';
const REVOKE = 'https://core.test/revoke';
const fake = {
  /** Live refresh tokens: one per grant; each use replaces it (no replay grace). */
  live: new Map<string, { sub: string; apps: Record<string, Access> }>(),
  codes: new Map<string, { sub: string; apps: Record<string, Access>; challenge: string }>(),
  revoked: [] as string[],
  refreshes: 0,
  replays: 0,
  inFlight: 0,
  maxInFlight: 0,
  delayMs: 0,
  seq: 0,
  /** Answer (or throw) instead of the normal behaviour. */
  hook: undefined as undefined | ((form: Record<string, string>) => Reply | Error | undefined),
  /** subOf override (wrong account). */
  subOverride: undefined as string | undefined,
};

function issue(sub: string, apps: Record<string, Access>, app: string): Reply {
  const rt = `rt-${++fake.seq}-${crypto.randomBytes(6).toString('hex')}`;
  fake.live.set(rt, { sub, apps });
  return { status: 200, body: { access_token: `at.${app}.${sub}.${fake.seq}.${apps[app]}`, token_type: 'Bearer', expires_in: 900, scope: `${app}:${apps[app]}`, refresh_token: rt } };
}

const fakeCore = {
  async endpoints() {
    return { authorization_endpoint: 'https://core.test/auth', token_endpoint: TOKEN, revocation_endpoint: REVOKE };
  },
  async post(url: string, form: Record<string, string>, cfg: { clientId: string }): Promise<Reply> {
    assert.equal(cfg.clientId, 'notivelo-mcp-gateway-test');
    if (url === REVOKE) {
      fake.revoked.push(form.token);
      fake.live.delete(form.token);
      return { status: 200, body: null };
    }
    fake.inFlight++;
    fake.maxInFlight = Math.max(fake.maxInFlight, fake.inFlight);
    try {
      await sleep(fake.delayMs);
      const h = fake.hook?.(form);
      if (h instanceof Error) throw h;
      if (h) return h;
      const app = appOfResource(form.resource ?? '');
      if (form.grant_type === 'authorization_code') {
        const c = fake.codes.get(form.code);
        fake.codes.delete(form.code);
        if (!c || crypto.createHash('sha256').update(form.code_verifier).digest('base64url') !== c.challenge) return { status: 400, body: { error: 'invalid_grant' } };
        return issue(c.sub, c.apps, app);
      }
      if (form.grant_type === 'refresh_token') {
        fake.refreshes++;
        const g = fake.live.get(form.refresh_token);
        if (!g) {
          fake.replays++;
          return { status: 400, body: { error: 'invalid_grant' } };
        }
        if (!g.apps[app]) return { status: 400, body: { error: 'invalid_target' } };
        fake.live.delete(form.refresh_token);
        return issue(g.sub, g.apps, app);
      }
      return { status: 400, body: { error: 'unsupported_grant_type' } };
    } finally {
      fake.inFlight--;
    }
  },
  async subOf(accessToken: string, resource: string) {
    const [, app, sub] = accessToken.split('.');
    if (app !== appOfResource(resource)) return null;
    return fake.subOverride ?? sub ?? null;
  },
};

// ── The mock Suite apps ──

interface AppCall {
  app: string;
  method: string;
  auth: string;
  traceId: string;
  name?: string;
}
const appCalls: AppCall[] = [];
const appMode: Record<string, '' | '401once' | '401' | '403scope' | '429' | '500' | 'down'> = {};
const APP_TOOLS: Record<string, unknown[]> = {
  docs: [
    { name: 'create', description: 'Create a document', inputSchema: { type: 'object', properties: { title: { type: 'string' } } } },
    { name: 'docs_search', description: 'Search documents', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
    { name: 'search_pages', description: 'Clashes with a Notivelo tool', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
  ],
  sheets: [
    { name: 'read_range', description: 'Read cells', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
    { name: 'write_range', description: 'Write cells', inputSchema: { type: 'object' } },
    // A file tool (OpenAI Apps SDK file params): the gateway downloads `file` and forwards it as content_base64.
    {
      name: 'import_xlsx',
      description: 'Import an .xlsx',
      inputSchema: { type: 'object', properties: { file: { type: 'object' }, file_base64: { type: 'string' } } },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      _meta: { 'openai/fileParams': ['file'] },
    },
  ],
  slides: [{ name: 'list_decks', description: 'Decks', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }],
};

const appServer = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const app = (req.url ?? '').replace(/^\//, '').replace(/\/mcp$/, '');
    const msg = JSON.parse(raw) as { id: number; method: string; params?: { name?: string; arguments?: unknown } };
    const auth = req.headers.authorization ?? '';
    appCalls.push({ app, method: msg.method, auth, traceId: String(req.headers['x-trace-id'] ?? ''), name: msg.params?.name });
    if (appMode[app] === 'down') return void res.writeHead(503).end();
    if (!auth.startsWith(`Bearer at.${app}.`)) return void res.writeHead(401, { 'www-authenticate': 'Bearer error="invalid_token"' }).end();
    if (msg.method === 'tools/call') {
      const mode = appMode[app] ?? '';
      if (mode === '401once' || mode === '401') {
        if (mode === '401once') appMode[app] = '';
        return void res.writeHead(401, { 'www-authenticate': 'Bearer error="invalid_token"' }).end();
      }
      if (mode === '403scope') return void res.writeHead(403, { 'www-authenticate': 'Bearer error="insufficient_scope", scope="docs:write"' }).end();
      if (mode === '429') return void res.writeHead(429, { 'retry-after': '7' }).end();
      if (mode === '500') return void res.writeHead(500).end();
    }
    // Like the real Suite apps: a read-only token (the grant's access ends the fake token) gets no write tools.
    const readOnlyToken = auth.endsWith('.read');
    const result =
      msg.method === 'tools/list'
        ? { tools: (APP_TOOLS[app] ?? []).filter((t) => !readOnlyToken || (t as { annotations?: { readOnlyHint?: boolean } }).annotations?.readOnlyHint === true) }
        : msg.method === 'tools/call'
          ? { content: [{ type: 'text', text: (() => { const t = JSON.stringify(msg.params?.arguments ?? {}); return t.length > 4_000_000 ? `${app}:${msg.params?.name}:received ${t.length} chars` : `${app}:${msg.params?.name}:${t}`; })() }] }
          : {};
    const out = JSON.stringify({ jsonrpc: '2.0', id: msg.id, result });
    if (app === 'sheets') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\n\nevent: message\ndata: ${out}\n\n`);
    } else res.writeHead(200, { 'content-type': 'application/json' }).end(out);
  });
});

// ── Setup ──

const stubIssuer = http.createServer((_q, s) => void s.writeHead(404).end());
let app: TestApp;
let keyFile = '';
let publicKey: crypto.KeyObject;
const mcpTokens = new Map<string, { userId: string; scopes: string[]; clientId: string; clientName: string }>();

let T: typeof import('../server/mcpGateway/tokens.ts');
let SN: typeof import('../server/mcpGateway/snapshot.ts');
let G: typeof import('../server/mcpGateway/config.ts');
let C: typeof import('../server/mcpGateway/core.ts');
let W: typeof import('../server/mcpGateway/tools.ts');
let K: typeof import('../server/mcpGateway/connect.ts');
let repo: typeof import('../server/data/mcpGateway/repo.ts');
let db: typeof import('../server/data/db.ts');
let auth: typeof import('../server/auth.ts');

before(async () => {
  await new Promise<void>((r) => appServer.listen(0, '127.0.0.1', r));
  await new Promise<void>((r) => stubIssuer.listen(0, '127.0.0.1', r));
  const appBase = `http://127.0.0.1:${(appServer.address() as AddressInfo).port}`;
  const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  publicKey = kp.publicKey;
  keyFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-gw-')), 'gateway.key');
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
    MCP_GATEWAY_URL_DOCS: `${appBase}/docs/mcp`,
    MCP_GATEWAY_URL_SHEETS: `${appBase}/sheets/mcp`,
    MCP_GATEWAY_URL_SLIDES: `${appBase}/slides/mcp`,
  });
  app = await startTestApp();
  const { setMcpTokenVerifier } = await import('../server/mcp/index.ts');
  setMcpTokenVerifier(async (t) => (mcpTokens.get(t) ?? null) as never);
  T = await import('../server/mcpGateway/tokens.ts');
  G = await import('../server/mcpGateway/config.ts');
  C = await import('../server/mcpGateway/core.ts');
  W = await import('../server/mcpGateway/tools.ts');
  SN = await import('../server/mcpGateway/snapshot.ts');
  K = await import('../server/mcpGateway/connect.ts');
  repo = await import('../server/data/mcpGateway/repo.ts');
  db = await import('../server/data/db.ts');
  auth = await import('../server/auth.ts');
  C.setGatewayCore(fakeCore);
});
after(async () => {
  C.setGatewayCore(undefined);
  await app.close();
  await new Promise((r) => appServer.close(r));
  await new Promise((r) => stubIssuer.close(r));
});
beforeEach(() => {
  process.env.MCP_GATEWAY = 'on';
  fake.hook = undefined;
  fake.subOverride = undefined;
  fake.delayMs = 0;
  for (const k of Object.keys(appMode)) delete appMode[k];
  delete process.env.MCP_GATEWAY_STATIC_TOOLS;
  delete process.env.MCP_GATEWAY_STATIC_LIVE;
  delete process.env.MCP_GATEWAY_SNAPSHOT_DIR;
  SN.resetSnapshots();
  W.resetGatewayTools();
  T.resetGatewayTokens();
  T.lease.waitMs = 15_000;
  T.lease.pollMs = 250;
});

const cfg = () => G.gatewayConfig()!;
const appCfg = (id: string) => cfg().apps.find((a) => a.id === id)!;
const grant = (userId: string) => db.withSystemScope('test', (x) => repo.grantFor(x, userId));
const storedRt = async (userId: string) => {
  const g = await grant(userId);
  return g ? auth.openSecret(T.SEAL_LABEL, g.refresh_enc) : null;
};

interface Connected {
  u: TestUser;
  sub: string;
  mcp: string;
}

/** Sign up, link a core account, and connect through the real routes (authorize → fake consent → callback). */
async function connectUser(name: string, apps: Record<string, Access>, opts: { scopes?: string[] } = {}): Promise<Connected> {
  const u = await app.signUp(name);
  const sub = crypto.randomUUID();
  const { linkUser } = await import('../server/data/identity/repo.ts');
  await db.withSystemScope('test', (x) => linkUser(x, u.user.id, sub, new Date().toISOString()));
  const mcp = `mcp-${u.user.id}`;
  mcpTokens.set(mcp, { userId: u.user.id, scopes: opts.scopes ?? ['notes:read', 'notes:write'], clientId: 'claude', clientName: 'Claude' });
  const r = await runConnect(u, sub, apps);
  assert.equal(r.status, 200, r.text);
  return { u, sub, mcp };
}

async function runConnect(u: TestUser, sub: string, apps: Record<string, Access>, cookieOverride?: string) {
  const start = await app.call('POST', '/mcp-gateway/start', u.token);
  assert.equal(start.status, 200);
  const link = new URL(start.data.url);
  assert.equal(link.pathname, '/api/mcp-gateway/authorize');
  const a = await fetch(`${app.origin}${link.pathname}${link.search}`, { redirect: 'manual' });
  assert.equal(a.status, 302);
  const loc = new URL(a.headers.get('location')!);
  const cookie = (a.headers.get('set-cookie') ?? '').split(';')[0];
  assert.match(cookie, /^mcp_gateway_flow=/);
  const code = `code-${crypto.randomUUID()}`;
  fake.codes.set(code, { sub, apps, challenge: loc.searchParams.get('code_challenge')! });
  const cb = await fetch(`${app.origin}/api/mcp-gateway/callback?code=${code}&state=${encodeURIComponent(loc.searchParams.get('state')!)}`, {
    headers: { cookie: cookieOverride ?? cookie },
  });
  return { status: cb.status, text: await cb.text(), loc };
}

async function rpc(token: string, method: string, params: Record<string, unknown> = {}) {
  const res = await fetch(`${app.origin}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const text = await res.text();
  const json = res.headers.get('content-type')?.includes('text/event-stream') ? JSON.parse(text.split('\n').find((l) => l.startsWith('data:'))!.slice(5)) : JSON.parse(text);
  return json.result as { tools?: { name: string; description?: string }[]; content?: { text: string }[]; isError?: boolean };
}
const toolNames = async (token: string) => ((await rpc(token, 'tools/list')).tools ?? []).map((t) => t.name);
const callTool = (token: string, name: string, args: Record<string, unknown> = {}) => rpc(token, 'tools/call', { name, arguments: args });

// ── Config ──

test('config: off by default; on needs the core, client and kid; asks <app>:write per app; refuses Notivelo’s own /mcp', () => {
  const base = {
    CORE_ISSUER: 'https://core.test',
    PUBLIC_URL: 'https://staging.notiveloapp.com',
    MCP_GATEWAY: 'on',
    MCP_GATEWAY_CLIENT_ID: 'notivelo-mcp-gateway-staging',
    MCP_GATEWAY_KEY_ID: 'nmg-stg-2026-12',
    MCP_GATEWAY_RESOURCE_DOCS: RES('docs'),
    MCP_GATEWAY_URL_DOCS: 'http://192.168.12.68:8087/mcp',
    MCP_GATEWAY_RESOURCE_SHEETS: RES('sheets'),
    MCP_GATEWAY_URL_SHEETS: 'http://192.168.12.68:8089/mcp',
  };
  assert.equal(G.gatewayConfig({ ...base, MCP_GATEWAY: undefined }), null);
  assert.equal(G.gatewayProblem({ ...base, MCP_GATEWAY: 'off' }), 'off');
  assert.match(G.gatewayProblem({ ...base, CORE_ISSUER: undefined })!, /Universal Core/);
  assert.match(G.gatewayProblem({ ...base, MCP_GATEWAY_KEY_ID: '' })!, /MCP_GATEWAY_KEY_ID/);
  const c = G.gatewayConfig(base)!;
  assert.deepEqual(
    c.apps.map((a) => [a.id, a.resource, a.url]),
    [
      ['docs', RES('docs'), 'http://192.168.12.68:8087/mcp'],
      ['sheets', RES('sheets'), 'http://192.168.12.68:8089/mcp'],
    ],
  );
  assert.equal(c.scope, 'docs:write sheets:write');
  assert.equal(c.redirectUri, 'https://staging.notiveloapp.com/api/mcp-gateway/callback');
  assert.equal(c.keyFile, G.DEFAULT_GATEWAY_KEY_FILE);
  // Never Notivelo's own /mcp, a trailing slash, or a non-http LAN URL.
  for (const bad of [
    { MCP_GATEWAY_RESOURCE_DOCS: 'https://app.notiveloapp.com/mcp' },
    { MCP_GATEWAY_RESOURCE_DOCS: 'https://staging.notiveloapp.com/mcp' },
    { MCP_GATEWAY_RESOURCE_DOCS: `${RES('docs')}/` },
    { MCP_GATEWAY_URL_DOCS: 'ftp://192.168.12.68/mcp' },
  ]) {
    assert.deepEqual(
      G.gatewayConfig({ ...base, ...bad })!.apps.map((a) => a.id),
      ['sheets'],
      JSON.stringify(bad),
    );
  }
  assert.match(G.gatewayProblem({ ...base, MCP_GATEWAY_URL_DOCS: '', MCP_GATEWAY_URL_SHEETS: '' })!, /no app/);
});

test('client assertion: ES256, kid, iss = sub = client id, aud = token endpoint, 60 s, fresh jti', () => {
  const a = C.gatewayAssertion(TOKEN, cfg());
  const b = C.gatewayAssertion(TOKEN, cfg());
  const claims = jwt.verify(a, publicKey, { algorithms: ['ES256'], audience: TOKEN, issuer: 'notivelo-mcp-gateway-test' }) as jwt.JwtPayload;
  assert.equal(claims.sub, 'notivelo-mcp-gateway-test');
  assert.equal(claims.exp! - claims.iat!, 60);
  assert.notEqual(claims.jti, (jwt.decode(b) as jwt.JwtPayload).jti);
  const header = jwt.decode(a, { complete: true })!.header;
  assert.equal(header.kid, 'nmg-test');
  assert.equal(header.alg, 'ES256');
  assert.equal(C.gatewayKeyProblem(cfg()), null);
  assert.match(C.gatewayKeyProblem({ ...cfg(), keyFile: path.join(os.tmpdir(), 'nope', 'missing.key') })!, /cannot be read/);
});

test('SDK pin: McpServer keeps the tools handlers where attachGateway reads them', async () => {
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const s = new McpServer({ name: 'pin', version: '1' });
  s.registerTool('x', { description: 'x' }, async () => ({ content: [] }));
  const h = (s.server as unknown as { _requestHandlers?: Map<string, unknown> })._requestHandlers;
  assert.equal(typeof h?.get('tools/list'), 'function');
  assert.equal(typeof h?.get('tools/call'), 'function');
});

test('naming and the write cap', () => {
  assert.equal(W.namespaced('docs', 'create'), 'docs_create');
  assert.equal(W.namespaced('docs', 'docs_create'), 'docs_create');
  const t0 = 1_000_000;
  for (let i = 0; i < W.WRITES_PER_MINUTE; i++) assert.equal(W.takeGatewayWrite('u', 'docs', t0 + i), 0);
  assert.ok(W.takeGatewayWrite('u', 'docs', t0 + 100) > 0);
  assert.equal(W.takeGatewayWrite('u', 'sheets', t0 + 100), 0, 'per app');
  assert.equal(W.takeGatewayWrite('u2', 'docs', t0 + 100), 0, 'per user');
  assert.equal(W.takeGatewayWrite('u', 'docs', t0 + 60_000), 0, 'a minute later');
});

// ── Connect ──

test('connect: one /auth with every resource, <app>:write, PKCE S256; the code exchange stores a sealed grant', async () => {
  const c = await connectUser('Gw Connect', { docs: 'write', sheets: 'read' });
  const g = await grant(c.u.user.id);
  assert.ok(g);
  assert.equal(g.sub, c.sub);
  const rt = await storedRt(c.u.user.id);
  assert.ok(rt && fake.live.has(rt));
  assert.ok(!g.refresh_enc.includes(rt!), 'sealed');
  const st = await app.call('GET', '/mcp-gateway', c.u.token);
  assert.equal(st.data.connected, true);
  assert.deepEqual(st.data.apps, { docs: 'write' });
  assert.deepEqual(
    st.data.available.map((a: { id: string }) => a.id),
    ['docs', 'sheets', 'slides'],
  );

  // The authorize URL (checked on a fresh flow).
  const again = await runConnect(c.u, c.sub, { docs: 'write' });
  const q = again.loc.searchParams;
  assert.equal(`${again.loc.origin}${again.loc.pathname}`, 'https://core.test/auth');
  assert.deepEqual(q.getAll('resource'), [RES('docs'), RES('sheets'), RES('slides')]);
  assert.ok(!q.getAll('resource').some((r) => r.includes('app.notiveloapp.com')));
  assert.equal(q.get('scope'), 'docs:write sheets:write slides:write');
  assert.equal(q.get('code_challenge_method'), 'S256');
  assert.equal(q.get('client_id'), 'notivelo-mcp-gateway-test');
  assert.equal(q.get('response_type'), 'code');
  assert.match(q.get('redirect_uri')!, /\/api\/mcp-gateway\/callback$/);
});

test('connect: a different core account, a missing cookie, or a reused ticket is refused', async () => {
  const u = await app.signUp('Gw Wrong');
  const sub = crypto.randomUUID();
  const { linkUser } = await import('../server/data/identity/repo.ts');
  await db.withSystemScope('test', (x) => linkUser(x, u.user.id, sub, new Date().toISOString()));
  fake.subOverride = crypto.randomUUID();
  const r = await runConnect(u, sub, { docs: 'write' });
  assert.equal(r.status, 400);
  assert.match(r.text, /different account/);
  assert.equal(await grant(u.user.id), undefined);
  fake.subOverride = undefined;

  const bad = await runConnect(u, sub, { docs: 'write' }, 'mcp_gateway_flow=forged');
  assert.equal(bad.status, 400);
  assert.match(bad.text, /could not be verified/);

  const start = await app.call('POST', '/mcp-gateway/start', u.token);
  const link = new URL(start.data.url);
  assert.equal((await fetch(`${app.origin}${link.pathname}${link.search}`, { redirect: 'manual' })).status, 302);
  assert.equal((await fetch(`${app.origin}${link.pathname}${link.search}`, { redirect: 'manual' })).status, 400, 'single use');
});

test('connect: an account not linked to the core is refused', async () => {
  const u = await app.signUp('Gw Unlinked');
  const r = await runConnect(u, crypto.randomUUID(), { docs: 'write' });
  assert.equal(r.status, 400);
  assert.match(r.text, /not linked/);
});

// ── Tools ──

test('tools/list: granted apps’ tools, namespaced; read-only grants hide write tools; connect tool', async () => {
  const c = await connectUser('Gw List', { docs: 'write', sheets: 'read' });
  const names = await toolNames(c.mcp);
  for (const n of ['docs_create', 'docs_search', 'sheets_read_range', 'connect_suite_apps', 'search_pages']) assert.ok(names.includes(n), n);
  assert.ok(!names.includes('sheets_write_range'), 'sheets granted read only');
  assert.ok(!names.some((n) => n.startsWith('slides_')), 'slides not granted');
  assert.ok(names.includes('docs_search_pages'), 'an app tool named like a Notivelo tool is namespaced, not clashing');
  assert.equal(names.filter((n) => n === 'search_pages').length, 1, 'Notivelo’s own search_pages stays once');
  const list = (await rpc(c.mcp, 'tools/list')).tools!;
  assert.match(list.find((t) => t.name === 'docs_create')!.description!, /^\[Docs\] /);
});

test('tools/call: a tool the app doesn’t list: read-only grant → read-only guidance and link; write grant → no such tool', async () => {
  const c = await connectUser('Gw Unlisted', { docs: 'write', sheets: 'read' });
  // The mock (like the real apps) leaves write tools out of a read-only token's list.
  assert.ok(!(await toolNames(c.mcp)).includes('sheets_write_range'));
  for (const n of ['sheets_write_range', 'sheets_create_workbook']) {
    const r = await callTool(c.mcp, n, {});
    assert.equal(r.isError, true);
    assert.match(r.content![0].text, /read-only access.*reconnect.*\/api\/mcp-gateway\/authorize\?ticket=/s, n);
  }
  const w = await callTool(c.mcp, 'docs_nope', {});
  assert.match(w.content![0].text, /no tool called docs_nope/);
});

test('tools/list cache: keyed by (app, access); a read-only user’s list never reaches a write user; a connect drops the user’s entries', async () => {
  const ro = await connectUser('Gw CacheRo', { docs: 'read' });
  const rw = await connectUser('Gw CacheRw', { docs: 'write' });
  assert.ok(!(await toolNames(ro.mcp)).includes('docs_create'));
  assert.ok((await toolNames(rw.mcp)).includes('docs_create'), 'the write user keeps the write tools');
  assert.ok(!(await toolNames(ro.mcp)).includes('docs_create'), 'and the read-only user still has none');
  // Cached: no second tools/list; a reconnect drops this user's entries, so the next list asks the app again.
  const lists = () => appCalls.filter((x) => x.app === 'docs' && x.method === 'tools/list').length;
  const before = lists();
  await toolNames(rw.mcp);
  assert.equal(lists(), before, 'served from the cache');
  await runConnect(rw.u, rw.sub, { docs: 'write' });
  await toolNames(rw.mcp);
  assert.equal(lists(), before + 1, 'refetched after the reconnect');
  // Re-consenting with more access shows the write tools at once.
  await runConnect(ro.u, ro.sub, { docs: 'write' });
  assert.ok((await toolNames(ro.mcp)).includes('docs_create'));
});

test('tools/call: proxied with the app’s token and a trace id; JSON and SSE answers; results pass through', async () => {
  const c = await connectUser('Gw Call', { docs: 'write', sheets: 'read' });
  appCalls.length = 0;
  const r = await callTool(c.mcp, 'docs_create', { title: 'Plan' });
  assert.equal(r.isError ?? false, false, r.content?.[0].text ?? '');
  assert.equal(r.content![0].text, 'docs:create:{"title":"Plan"}');
  const call = appCalls.find((x) => x.method === 'tools/call')!;
  assert.match(call.auth, new RegExp(`^Bearer at\\.docs\\.${c.sub}\\.`));
  assert.match(call.traceId, /^[0-9a-f-]{36}$/);
  const s = await callTool(c.mcp, 'sheets_read_range', { range: 'A1' });
  assert.equal(s.content![0].text, 'sheets:read_range:{"range":"A1"}');
  // Notivelo's own tools still work.
  assert.equal((await callTool(c.mcp, 'list_workspaces')).isError ?? false, false);
});

test('tools/call: read-only grant, read-only Notivelo token, not granted, not connected → clear errors with a connect link', async () => {
  const c = await connectUser('Gw Denied', { docs: 'write', sheets: 'read' });
  const ro = await callTool(c.mcp, 'sheets_write_range', {});
  assert.equal(ro.isError, true);
  assert.match(ro.content![0].text, /read-only access.*\/api\/mcp-gateway\/authorize\?ticket=/s);
  const ng = await callTool(c.mcp, 'slides_list_decks', {});
  assert.equal(ng.isError, true);
  assert.match(ng.content![0].text, /didn't allow access to Slides.*authorize\?ticket=/s);

  const reader = await connectUser('Gw Reader', { docs: 'write' }, { scopes: ['notes:read'] });
  assert.ok(!(await toolNames(reader.mcp)).includes('docs_create'));
  const w = await callTool(reader.mcp, 'docs_create', {});
  assert.match(w.content![0].text, /may only read/);

  const u = await app.signUp('Gw None');
  mcpTokens.set('mcp-none', { userId: u.user.id, scopes: ['notes:read', 'notes:write'], clientId: 'claude', clientName: 'Claude' });
  const names = await toolNames('mcp-none');
  assert.ok(names.includes('connect_suite_apps'));
  assert.ok(!names.some((n) => n.startsWith('docs_')));
  const nc = await callTool('mcp-none', 'docs_create', {});
  assert.match(nc.content![0].text, /isn't connected.*authorize\?ticket=/s);
  const ct = JSON.parse((await callTool('mcp-none', 'connect_suite_apps')).content![0].text);
  assert.equal(ct.connected, false);
  assert.match(ct.connect_url, /\/api\/mcp-gateway\/authorize\?ticket=/);
  // It mints a single-use link to an outside consent page: not read-only, never idempotent, open-world.
  const tool = ((await rpc('mcp-none', 'tools/list')).tools ?? []).find((t) => t.name === 'connect_suite_apps') as { annotations?: unknown } | undefined;
  assert.deepEqual(tool?.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true });
});

test('tools/call: 401 → one fresh token and one retry; 403 insufficient_scope; 429 Retry-After; 5xx', async () => {
  const c = await connectUser('Gw Errors', { docs: 'write' });
  await callTool(c.mcp, 'docs_create', {});
  appMode.docs = '401once';
  const n0 = fake.refreshes;
  const r = await callTool(c.mcp, 'docs_create', { n: 1 });
  assert.equal(r.isError ?? false, false, r.content?.[0].text ?? '');
  assert.equal(fake.refreshes, n0 + 1, 'one refresh after the 401');
  appMode.docs = '401';
  assert.match((await callTool(c.mcp, 'docs_create', {})).content![0].text, /didn't accept the connection/);
  appMode.docs = '403scope';
  assert.match((await callTool(c.mcp, 'docs_create', {})).content![0].text, /read-only access/);
  appMode.docs = '429';
  assert.match((await callTool(c.mcp, 'docs_create', {})).content![0].text, /Try again in 7 seconds/);
  appMode.docs = '500';
  assert.match((await callTool(c.mcp, 'docs_create', {})).content![0].text, /can't be reached right now \(500\)/);
});

test('tools/call: 60 writes a minute per user and app', async () => {
  const c = await connectUser('Gw Cap', { docs: 'write' });
  for (let i = 0; i < W.WRITES_PER_MINUTE; i++) W.takeGatewayWrite(c.u.user.id, 'docs');
  const r = await callTool(c.mcp, 'docs_create', {});
  assert.match(r.content![0].text, /Too many changes in Docs/);
  // Reads aren't capped.
  assert.equal((await callTool(c.mcp, 'docs_docs_search', {})).isError ?? false, true, 'no such tool');
  assert.equal((await callTool(c.mcp, 'docs_search', {})).isError ?? false, false);
});

// ── Refresh tokens (core D′ spec §9) ──

test('refresh: rotated every use, stored before use; concurrent refreshes never overlap or replay', async () => {
  const c = await connectUser('Gw Rotate', { docs: 'write', sheets: 'write', slides: 'read' });
  const uid = c.u.user.id;
  const rt0 = await storedRt(uid);
  T.resetGatewayTokens();
  fake.delayMs = 20;
  fake.maxInFlight = 0;
  const replays = fake.replays;
  const results = await Promise.all(['docs', 'sheets', 'slides', 'docs', 'sheets', 'slides'].map((a) => T.accessToken(uid, appCfg(a), cfg())));
  assert.ok(results.every((r) => r.ok), JSON.stringify(results));
  assert.equal(fake.maxInFlight, 1, 'one refresh at the core at a time');
  assert.equal(fake.replays, replays, 'no RT sent twice');
  const rt1 = await storedRt(uid);
  assert.notEqual(rt1, rt0);
  assert.ok(fake.live.has(rt1!), 'the stored RT is the live one');
  assert.equal([...fake.live.values()].filter((g) => g.sub === c.sub).length, 1);
  assert.deepEqual(T.parseApps((await grant(uid))!.apps), { docs: 'write', sheets: 'write', slides: 'read' });
  // Cached until 60 s before expiry: no more refreshes.
  const n = fake.refreshes;
  await T.accessToken(uid, appCfg('docs'), cfg());
  assert.equal(fake.refreshes, n);
});

test('refresh: the DB lease holds off a refresh from another process; an expired lease is taken over', async () => {
  const c = await connectUser('Gw Lease', { docs: 'write' });
  const uid = c.u.user.id;
  T.resetGatewayTokens();
  const t = Date.now();
  await db.withSystemScope('test', (x) => repo.takeRefreshLease(x, uid, 'other-process', new Date(t + 60_000).toISOString(), new Date(t).toISOString()));
  T.lease.waitMs = 300;
  T.lease.pollMs = 50;
  const n = fake.refreshes;
  assert.deepEqual(await T.accessToken(uid, appCfg('docs'), cfg()), { ok: false, error: 'unavailable' });
  assert.equal(fake.refreshes, n, 'did not refresh under someone else’s lease');
  await db.withSystemScope('test', (x) => repo.releaseRefreshLease(x, uid, 'other-process'));
  const t2 = Date.now();
  await db.withSystemScope('test', (x) => repo.takeRefreshLease(x, uid, 'crashed-process', new Date(t2 + 200).toISOString(), new Date(t2).toISOString()));
  T.lease.waitMs = 3000;
  const r = await T.accessToken(uid, appCfg('docs'), cfg());
  assert.equal(r.ok, true, 'an expired lease frees itself');
  assert.equal((await grant(uid))!.refresh_lock_id, null, 'lease given back');
});

test('refresh: invalid_grant drops the stored grant; the next call gets a reconnect link', async () => {
  const c = await connectUser('Gw Revoked', { docs: 'write' });
  const uid = c.u.user.id;
  fake.live.delete((await storedRt(uid))!); // revoked at the core (account disabled, /account/apps, block --client)
  T.resetGatewayTokens();
  W.resetGatewayTools();
  const r = await callTool(c.mcp, 'docs_create', {});
  assert.equal(r.isError, true);
  assert.match(r.content![0].text, /expired or was revoked.*authorize\?ticket=/s);
  assert.equal(await grant(uid), undefined);
  // Row 15: later calls, with the grant gone, still say "expired or was revoked" (not "isn't connected").
  const again = await callTool(c.mcp, 'docs_create', {});
  assert.match(again.content![0].text, /expired or was revoked.*authorize\?ticket=/s);
  // A fresh connect clears that.
  await runConnect(c.u, c.sub, { docs: 'write' });
  assert.equal((await callTool(c.mcp, 'docs_create', {})).isError ?? false, false);
});

test('refresh: an unknown outcome never reuses the RT (grant dropped, revoked); a failure before sending keeps it', async () => {
  const c = await connectUser('Gw Uncertain', { docs: 'write' });
  const uid = c.u.user.id;
  const rt = (await storedRt(uid))!;
  T.resetGatewayTokens();
  fake.hook = (f) => (f.grant_type === 'refresh_token' ? Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }) : undefined);
  assert.deepEqual(await T.accessToken(uid, appCfg('docs'), cfg()), { ok: false, error: 'unavailable' });
  assert.equal(await storedRt(uid), rt, 'never sent: kept');
  assert.equal((await grant(uid))!.refresh_lock_id, null);

  fake.hook = (f) => (f.grant_type === 'refresh_token' ? new Error('socket hang up') : undefined);
  assert.deepEqual(await T.accessToken(uid, appCfg('docs'), cfg()), { ok: false, error: 'revoked' });
  assert.equal(await grant(uid), undefined, 'dropped');
  await sleep(20);
  assert.ok(fake.revoked.includes(rt), 'revoked best effort');

  const d = await connectUser('Gw Uncertain 5xx', { docs: 'write' });
  T.resetGatewayTokens();
  fake.hook = (f) => (f.grant_type === 'refresh_token' ? { status: 503, body: null } : undefined);
  assert.deepEqual(await T.accessToken(d.u.user.id, appCfg('docs'), cfg()), { ok: false, error: 'revoked' });
  assert.equal(await grant(d.u.user.id), undefined);
});

test('refresh: a 200 without a rotated RT drops the grant instead of keeping the spent one', async () => {
  const c = await connectUser('Gw No Rotation', { docs: 'write' });
  const uid = c.u.user.id;
  T.resetGatewayTokens();
  fake.hook = (f) => (f.grant_type === 'refresh_token' ? { status: 200, body: { access_token: `at.docs.${c.sub}.x`, token_type: 'Bearer', expires_in: 900, scope: 'docs:write' } } : undefined);
  assert.deepEqual(await T.accessToken(uid, appCfg('docs'), cfg()), { ok: false, error: 'revoked' });
  assert.equal(await grant(uid), undefined, 'the spent RT is not kept');
  fake.hook = undefined;
  const n = fake.refreshes;
  assert.deepEqual(await T.accessToken(uid, appCfg('docs'), cfg()), { ok: false, error: 'revoked' });
  assert.equal(fake.refreshes, n, 'never sent again, and still reported as revoked (row 15)');
});

test('config: only docs, sheets, slides and files can be gateway apps (never another resource)', () => {
  const base = { ...process.env, MCP_GATEWAY_APPS: 'docs,crm', MCP_GATEWAY_RESOURCE_CRM: 'https://crm-staging.notiveloapp.com/mcp', MCP_GATEWAY_URL_CRM: 'http://127.0.0.1:1/crm/mcp' };
  const g = G.gatewayConfig(base)!;
  assert.deepEqual(g.apps.map((a) => a.id), ['docs']);
  assert.equal(g.scope, 'docs:write');
});

test('refresh: invalid_target means not granted (RT kept, remembered)', async () => {
  const c = await connectUser('Gw Target', { docs: 'write' });
  const uid = c.u.user.id;
  const rt = await storedRt(uid);
  T.resetGatewayTokens();
  const n = fake.refreshes;
  assert.deepEqual(await T.accessToken(uid, appCfg('slides'), cfg()), { ok: false, error: 'not_granted' });
  assert.deepEqual(await T.accessToken(uid, appCfg('slides'), cfg()), { ok: false, error: 'not_granted' });
  assert.equal(fake.refreshes, n + 1, 'remembered');
  assert.equal(await storedRt(uid), rt);
});

// ── Ending a grant ──

test('disconnect revokes at the core (/token/revocation) and forgets the grant', async () => {
  const c = await connectUser('Gw Disconnect', { docs: 'write' });
  const rt = (await storedRt(c.u.user.id))!;
  const r = await app.call('DELETE', '/mcp-gateway', c.u.token);
  assert.deepEqual(r.data, { disconnected: true });
  assert.ok(fake.revoked.includes(rt));
  assert.equal(await grant(c.u.user.id), undefined);
  assert.equal((await app.call('GET', '/mcp-gateway', c.u.token)).data.connected, false);
  assert.deepEqual((await app.call('DELETE', '/mcp-gateway', c.u.token)).data, { disconnected: false });
});

test('account-wide core revocation (account.*) drops the grant', async () => {
  const c = await connectUser('Gw Suspended', { docs: 'write' });
  const { revokeCore } = await import('../server/identity/sessions.ts');
  await revokeCore(c.sub, null, 'account.suspended');
  assert.equal(await grant(c.u.user.id), undefined);
  assert.match((await callTool(c.mcp, 'docs_create', {})).content![0].text, /expired or was revoked.*authorize\?ticket=/s);
});

test('account.deleted drops the grant at once and revokes its refresh token at the core', async () => {
  const c = await connectUser('Gw Deleted', { docs: 'write' });
  const rt = (await storedRt(c.u.user.id))!;
  const { recordDeletion } = await import('../server/identity/accountErasure.ts');
  assert.equal(await recordDeletion({ id: `del_${crypto.randomUUID()}`, sub: c.sub }, 'webhook'), 'queued');
  assert.equal(await grant(c.u.user.id), undefined);
  assert.ok(fake.revoked.includes(rt), 'revoked at the core');
});

test('MCP_GATEWAY off: routes 404 and /mcp has no suite tools', async () => {
  const c = await connectUser('Gw Off', { docs: 'write' });
  process.env.MCP_GATEWAY = 'off';
  assert.equal((await app.call('GET', '/mcp-gateway', c.u.token)).status, 404);
  assert.equal((await app.call('POST', '/mcp-gateway/start', c.u.token)).status, 404);
  assert.equal((await fetch(`${app.origin}/api/mcp-gateway/authorize?ticket=x`, { redirect: 'manual' })).status, 404);
  const names = await toolNames(c.mcp);
  assert.ok(!names.includes('connect_suite_apps'));
  assert.ok(!names.some((n) => n.startsWith('docs_')));
  assert.ok(names.includes('search_pages'));
});

test('connect flows are bounded and reset cleanly', () => {
  K.resetConnectFlows();
  const { url } = K.startConnect('someone');
  assert.match(url, /\/api\/mcp-gateway\/authorize\?ticket=/);
});

// ── Static Suite tools (MCP_GATEWAY_STATIC_TOOLS, server/mcpGateway/snapshot.ts) ──

type SnapTool = { name: string; title?: string; description?: string; inputSchema: Record<string, unknown>; annotations?: Record<string, unknown> };

/** A snapshot dir like server/mcpGateway/schemas: <app>.tools.json (Suite's tools.json shape) + SHA256SUMS. */
function snapshotDir(apps: Record<string, SnapTool[]>, opts: { badSum?: string[] } = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-gw-snap-'));
  const sums: string[] = [];
  for (const [id, tools] of Object.entries(apps)) {
    const file = `${id}.tools.json`;
    const bytes = JSON.stringify({ app: id, version: `${id}-test`, tools }, null, 2);
    fs.writeFileSync(path.join(dir, file), bytes);
    const sha = opts.badSum?.includes(id) ? '0'.repeat(64) : crypto.createHash('sha256').update(bytes).digest('hex');
    sums.push(`${sha}  ${file}`);
  }
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), `${sums.join('\n')}\n`);
  return dir;
}
// The snapshot is what the mock apps serve, with full annotations (like the real ones).
const SNAP: Record<string, SnapTool[]> = {
  docs: [
    { name: 'create', title: 'Create', description: 'Create a document', inputSchema: { type: 'object', properties: { title: { type: 'string' } } }, annotations: { title: 'Create', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } },
    { name: 'docs_search', title: 'Search', description: 'Search documents', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
  ],
  sheets: [
    { name: 'read_range', description: 'Read cells', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
    { name: 'write_range', description: 'Write cells', inputSchema: { type: 'object' }, annotations: { readOnlyHint: false, destructiveHint: true } },
  ],
  slides: [{ name: 'list_decks', description: 'Decks', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }],
};
const staticOn = (dir = snapshotDir(SNAP)) => Object.assign(process.env, { MCP_GATEWAY_STATIC_TOOLS: 'on', MCP_GATEWAY_SNAPSHOT_DIR: dir });

async function unconnected(name: string, scopes = ['notes:read', 'notes:write'], clientId = 'chatgpt') {
  const u = await app.signUp(name);
  const tok = `mcp-${u.user.id}`;
  mcpTokens.set(tok, { userId: u.user.id, scopes, clientId, clientName: clientId });
  return tok;
}

test('static tools: flag off (default) → no change: no suite tools before a grant, live list after', async () => {
  const none = await unconnected('Gw Static Off');
  const names = await toolNames(none);
  assert.ok(names.includes('connect_suite_apps'));
  assert.ok(!names.some((n) => /^(docs|sheets|slides|files)_/.test(n)));
  const tool = ((await rpc(none, 'tools/list')).tools ?? []).find((t) => t.name === 'connect_suite_apps')!;
  assert.match(tool.description!, /appear once the user has opened the link/);
  assert.match((await callTool(none, 'docs_create', {})).content![0].text, /isn't connected to this connector yet.*authorize\?ticket=/s);
  // A connected user still gets the app's live list (the mock's clashing search_pages is in it, not in the snapshot).
  process.env.MCP_GATEWAY_STATIC_TOOLS = 'off';
  const c = await connectUser('Gw Static Off C', { docs: 'write' });
  assert.ok((await toolNames(c.mcp)).includes('docs_search_pages'));
});

test('static tools: flag on, no grant → every app’s tools listed (names, schemas, annotations as served); a call says connect first', async () => {
  staticOn();
  const none = await unconnected('Gw Static None');
  appCalls.length = 0;
  const list = (await rpc(none, 'tools/list')).tools as (SnapTool & { name: string })[];
  const names = list.map((t) => t.name);
  for (const n of ['docs_create', 'docs_search', 'sheets_read_range', 'sheets_write_range', 'slides_list_decks', 'connect_suite_apps', 'search_pages']) assert.ok(names.includes(n), n);
  assert.equal(appCalls.length, 0, 'listing never asks the apps');
  const create = list.find((t) => t.name === 'docs_create')!;
  assert.deepEqual(create.inputSchema, SNAP.docs[0].inputSchema);
  assert.deepEqual(create.annotations, { ...SNAP.docs[0].annotations, title: 'Docs: Create' }, 'the app’s annotations, titled with its label');
  assert.equal(create.title, 'Docs: Create');
  assert.match(create.description!, /^\[Docs\] Create a document$/);
  assert.deepEqual(list.find((t) => t.name === 'sheets_write_range')!.annotations, { ...SNAP.sheets[1].annotations, idempotentHint: false }, 'plus the gateway’s override');
  const cd = list.find((t) => t.name === 'connect_suite_apps')!;
  assert.match(cd.description!, /^Reports which Notivelo Suite apps \(.*\) the user has authorised, and returns a sign-in link/);
  assert.match(cd.description!, /runs no Suite operations itself.*each reports when its app isn't connected yet/);
  assert.doesNotMatch(cd.description!, /appear|work only once|approved/);
  assert.deepEqual(cd.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true });

  const r = await callTool(none, 'docs_create', { title: 'x' });
  assert.equal(r.isError, true, 'a tool result, not a protocol error');
  assert.equal(r.content![0].text, "Docs isn't connected yet; call connect_suite_apps to get a link for the user to open, then try again.");
  assert.equal(appCalls.length, 0, 'no request reaches the app');
  assert.match(JSON.parse((await callTool(none, 'connect_suite_apps')).content![0].text).connect_url, /authorize\?ticket=/);

  // A read-only Notivelo token hides write tools, like Notivelo's own.
  const reader = await unconnected('Gw Static Reader', ['notes:read']);
  const rn = await toolNames(reader);
  assert.ok(rn.includes('docs_search') && !rn.includes('docs_create') && !rn.includes('sheets_write_range'));
});

test('static tools: flag on, with a grant → same list; calls proxied as today; read-only grant gets guidance', async () => {
  staticOn();
  const c = await connectUser('Gw Static Granted', { docs: 'write', sheets: 'read' });
  const none = await unconnected('Gw Static Same');
  assert.deepEqual(await toolNames(c.mcp), await toolNames(none), 'everyone sees the same list');
  appCalls.length = 0;
  const r = await callTool(c.mcp, 'docs_create', { title: 'Plan' });
  assert.equal(r.isError ?? false, false, r.content?.[0].text ?? '');
  assert.equal(r.content![0].text, 'docs:create:{"title":"Plan"}');
  assert.match(appCalls.find((x) => x.method === 'tools/call')!.auth, new RegExp(`^Bearer at\\.docs\\.${c.sub}\\.`));
  assert.equal((await callTool(c.mcp, 'sheets_read_range', { range: 'A1' })).content![0].text, 'sheets:read_range:{"range":"A1"}');
  const ro = await callTool(c.mcp, 'sheets_write_range', {});
  assert.equal(ro.isError, true);
  assert.match(ro.content![0].text, /read-only access.*authorize\?ticket=/s);
  assert.match((await callTool(c.mcp, 'slides_list_decks', {})).content![0].text, /didn't allow access to Slides/);
});

test('static tools: snapshot fallback: a missing or tampered snapshot leaves only that app out; the checked-in ones verify', async () => {
  staticOn(snapshotDir({ docs: SNAP.docs, sheets: SNAP.sheets, slides: SNAP.slides }, { badSum: ['sheets'] }));
  fs.rmSync(path.join(process.env.MCP_GATEWAY_SNAPSHOT_DIR!, 'slides.tools.json'));
  const none = await unconnected('Gw Static Fallback');
  const names = await toolNames(none);
  assert.ok(names.includes('docs_create'));
  assert.ok(!names.some((n) => n.startsWith('sheets_')), 'sha256 mismatch → left out');
  assert.ok(!names.some((n) => n.startsWith('slides_')), 'missing → left out');
  assert.ok(names.includes('connect_suite_apps') && names.includes('search_pages'));

  // The checked-in snapshots (the default dir): all four verify, carry Suite's tools.json shape, and are app-prefixed.
  SN.resetSnapshots();
  const counts: Record<string, number> = {};
  for (const id of ['docs', 'sheets', 'slides', 'files']) {
    const s = SN.appSnapshot(id);
    assert.ok(s, `${id} snapshot verifies`);
    assert.equal(s.app, id);
    for (const t of s.tools) {
      assert.ok(t.name.startsWith(`${id}_`), t.name);
      assert.equal(t.inputSchema.type, 'object');
      for (const h of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) assert.equal(typeof (t.annotations as Record<string, unknown>)[h], 'boolean', `${t.name} ${h}`);
    }
    counts[id] = s.tools.length;
  }
  assert.deepEqual(counts, { docs: 17, sheets: 28, slides: 30, files: 19 });
  // And with the default dir the gateway lists them (docs, sheets, slides configured here).
  delete process.env.MCP_GATEWAY_SNAPSHOT_DIR;
  const all = await toolNames(none);
  assert.equal(all.filter((n) => /^(docs|sheets|slides)_/.test(n)).length, 17 + 28 + 30 - 2, 'all but the hidden slides_get_snapshot and sheets_autofit_columns');
});

test('static tools: an app that is down → still listed; a call says it can’t be reached', async () => {
  staticOn();
  const c = await connectUser('Gw Static Down', { docs: 'write', sheets: 'write' });
  appMode.docs = 'down';
  const names = await toolNames(c.mcp);
  assert.ok(names.includes('docs_create') && names.includes('docs_search'));
  const r = await callTool(c.mcp, 'docs_create', {});
  assert.equal(r.isError, true);
  assert.match(r.content![0].text, /Docs can't be reached right now/);
  // Other apps are unaffected.
  assert.equal((await callTool(c.mcp, 'sheets_read_range', { range: 'B2' })).content![0].text, 'sheets:read_range:{"range":"B2"}');
});

// ── Unique names and titles; annotation overrides (OpenAI app review, 2026-12-16) ──

type Listed = { name: string; title?: string; annotations?: Record<string, unknown> };
const listOf = async (token: string) => ((await rpc(token, 'tools/list')).tools ?? []) as Listed[];

/** No name twice, and no title twice (top-level or annotations.title, case-insensitive), across the whole list. */
function assertUnique(list: Listed[], mode: string) {
  const names = list.map((t) => t.name);
  assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), [], `${mode}: repeated names`);
  for (const key of ['title', 'annotations.title'] as const) {
    const titles = list.map((t) => (key === 'title' ? t.title : (t.annotations?.title as string | undefined))).filter((x): x is string => typeof x === 'string').map((x) => x.toLowerCase());
    assert.deepEqual(titles.filter((n, i) => titles.indexOf(n) !== i), [], `${mode}: repeated ${key}`);
  }
}

// Every app with tools that share an unprefixed name and a title ("list_workspaces" / "List workspaces"), and a pair
// that collide once prefixed (docs "list_workspaces" + "docs_list_workspaces").
const SHARED = (app: string): SnapTool[] => [
  { name: 'list_workspaces', title: 'List workspaces', description: 'Workspaces', inputSchema: { type: 'object' }, annotations: { title: 'List workspaces', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
  { name: `${app}_list_workspaces`, title: 'List workspaces', description: 'Again', inputSchema: { type: 'object' }, annotations: { title: 'List workspaces', readOnlyHint: true } },
  { name: 'list_comments', title: 'List comments', description: 'Comments', inputSchema: { type: 'object' }, annotations: { title: 'List comments', readOnlyHint: true } },
  { name: 'add_comment', title: 'Add a comment', description: 'Comment', inputSchema: { type: 'object' }, annotations: { title: 'Add a comment', readOnlyHint: false, destructiveHint: false } },
  { name: 'list_workspaces', title: 'List workspaces', description: 'Same name twice in one list', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
];

test('unique: tools/list never repeats a name or a title: static on/off, connected or not, partial and read-only grants', async () => {
  // Static on, the checked-in snapshots (the four apps share titles such as "List workspaces", like Notivelo's own).
  process.env.MCP_GATEWAY_STATIC_TOOLS = 'on';
  const none = await unconnected('Gw Uniq None');
  const all = await listOf(none);
  assert.equal(all.filter((t) => /^(docs|sheets|slides)_/.test(t.name)).length, 17 + 28 + 30 - 2);
  assertUnique(all, 'static, checked-in, not connected');
  for (const n of ['docs_list_workspaces', 'sheets_list_workspaces', 'slides_list_workspaces']) {
    const t = all.find((x) => x.name === n)!;
    assert.equal(t.title, `${n[0].toUpperCase()}${n.slice(1, n.indexOf('_'))}: List workspaces`);
    assert.equal(t.annotations!.title, t.title);
  }
  assert.equal(all.find((t) => t.name === 'list_workspaces')!.title, 'List workspaces', 'Notivelo’s own title is kept');
  assertUnique(await listOf(await unconnected('Gw Uniq Reader', ['notes:read'])), 'static, read-only Notivelo token');
  assertUnique(await listOf((await connectUser('Gw Uniq Partial', { docs: 'write', sheets: 'read' })).mcp), 'static, partial grant');

  // Static on, snapshots whose tools collide on name and title within and across apps.
  staticOn(snapshotDir({ docs: SHARED('docs'), sheets: SHARED('sheets'), slides: SHARED('slides') }));
  const clash = await listOf(none);
  assertUnique(clash, 'static, colliding snapshots');
  assert.equal(clash.filter((t) => t.name === 'docs_list_workspaces').length, 1);
  assert.equal(clash.find((t) => t.name === 'docs_list_workspaces')!.annotations!.idempotentHint, true, 'the first of a repeated name is kept');

  // Static off: not connected (only Notivelo's tools and connect), then live lists with full, partial and read-only grants.
  process.env.MCP_GATEWAY_STATIC_TOOLS = 'off';
  delete process.env.MCP_GATEWAY_SNAPSHOT_DIR;
  assertUnique(await listOf(none), 'live, not connected');
  const saved = { ...APP_TOOLS };
  try {
    Object.assign(APP_TOOLS, { docs: SHARED('docs'), sheets: SHARED('sheets'), slides: SHARED('slides') });
    W.resetGatewayTools();
    for (const [who, apps] of [
      ['Gw Uniq Live All', { docs: 'write', sheets: 'write', slides: 'write' }],
      ['Gw Uniq Live Part', { docs: 'write', sheets: 'read' }],
      ['Gw Uniq Live Ro', { docs: 'read', slides: 'read' }],
    ] as const) {
      const list = await listOf((await connectUser(who, apps)).mcp);
      assertUnique(list, `live, ${who}`);
      assert.equal(list.filter((t) => t.name === 'list_workspaces').length, 1, 'Notivelo’s own list_workspaces once');
      for (const app of Object.keys(apps)) assert.ok(list.some((t) => t.name === `${app}_list_workspaces`), `${who}: ${app}`);
    }
  } finally {
    Object.assign(APP_TOOLS, saved);
    W.resetGatewayTools();
  }
});

test('uniqueTools: drops a repeated name; makes a repeated title unique', () => {
  const t = (name: string, title?: string) => ({ name, ...(title ? { title, annotations: { title } } : {}), inputSchema: { type: 'object' as const } });
  const out = W.uniqueTools([t('a', 'Same'), t('b', 'Same'), t('a', 'Other'), t('c'), t('d', 'same')]);
  assert.deepEqual(out.map((x) => x.name), ['a', 'b', 'c', 'd']);
  assert.deepEqual(out.map((x) => x.title), ['Same', 'Same (b)', undefined, 'same (d)']);
  assert.equal(out[1].annotations?.title, 'Same (b)');
});

test('refresh script: its hidden-tools list is the gateway’s', async () => {
  const T2 = await import('../server/mcpGateway/tools.ts');
  const src = fs.readFileSync(new URL('../scripts/refresh-gateway-snapshots.mjs', import.meta.url), 'utf8');
  const m = /const HIDDEN = new Set\(\[([^\]]*)\]\)/.exec(src);
  assert.ok(m, 'HIDDEN is in the script');
  assert.deepEqual([...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]).sort(), [...T2.HIDDEN_TOOLS].sort());
});

test('static tools: STATIC_LIVE on → a full-access live list replaces the snapshot for everyone; a read-only one never does', async () => {
  staticOn();
  process.env.MCP_GATEWAY_STATIC_LIVE = 'on';
  const none = await unconnected('Gw Static Live None');
  assert.ok(!(await toolNames(none)).includes('docs_search_pages'), 'the snapshot has no search_pages');
  const ro = await connectUser('Gw Static Live RO', { docs: 'read' });
  await callTool(ro.mcp, 'docs_search_pages', {});
  assert.ok(!(await toolNames(none)).includes('docs_search_pages'), 'a read-only list is not shared');
  const rw = await connectUser('Gw Static Live RW', { docs: 'write' });
  await callTool(rw.mcp, 'docs_search_pages', {});
  assert.ok((await toolNames(none)).includes('docs_search_pages'), 'the live list is shown to an unconnected caller');
  assert.ok((await toolNames(none)).includes('sheets_read_range'), 'other apps keep their snapshots');
});

test('descriptions: gateway wording fixes still apply to old text; a reworded snapshot (the app fixed its own text) is left as is', async () => {
  const D = await import('../server/mcpGateway/descriptions.ts');
  const snap = new Map<string, { description?: string }>();
  for (const id of ['docs', 'sheets', 'slides', 'files']) for (const t of SN.appSnapshot(id)!.tools) snap.set(t.name, t);
  for (const [n, fixes] of Object.entries(D.DESCRIPTION_FIXES)) {
    const d = snap.get(n)?.description;
    assert.ok(d, `${n} is in a snapshot`);
    // The snapshot may already carry the app's own neutral wording (then the fix is a no-op, and stays for prod apps that aren't reworded yet).
    const fixed = D.withDescriptionFix(n, d)!;
    for (const [find, replace] of fixes) if (!replace.includes(find)) assert.ok(!fixed.includes(find), `${n}: "${find}" is gone`);
    // Old text from an app that is not reworded yet still gets the fix.
    const old = fixes.map(([find]) => find).join(' ');
    const patched = D.withDescriptionFix(n, old)!;
    for (const [find, replace] of fixes) if (!replace.includes(find)) assert.ok(!patched.includes(find), `${n}: old "${find}" is replaced`);
  }
  // A phrase the app no longer serves is a no-op.
  assert.equal(D.withDescriptionFix('sheets_trash_workbook', 'Moves a workbook to the Trash.'), 'Moves a workbook to the Trash.');
  assert.equal(D.withDescriptionFix('no_such_tool', 'x'), 'x');
  // Every Suite tool in the checked-in snapshots is clean once fixed (static off lists the same text).
  const problems: string[] = [];
  for (const [n, t] of snap) problems.push(...bannedWording(n, wordingOf({ ...t, description: D.withDescriptionFix(n, t.description) })));
  assert.deepEqual(problems, []);
});

test('annotations: the gateway’s overrides win over the app’s hints (snapshot and live), and the checked-in snapshots agree', async () => {
  const A = await import('../server/mcpGateway/annotations.ts');
  const flagged = ['sheets_trash_workbook', 'sheets_write_range', 'sheets_sort_range', 'slides_update_slide', 'slides_update_objects', 'slides_set_text', 'slides_apply_theme', 'slides_set_animations', 'slides_set_attribution', 'slides_find_replace'];
  for (const n of flagged) assert.deepEqual(A.ANNOTATION_OVERRIDES[n], { destructiveHint: true, idempotentHint: false }, n);

  // The checked-in snapshots already carry the overrides, and every override names a real write tool.
  const snap = new Map<string, Listed>();
  for (const id of ['docs', 'sheets', 'slides', 'files']) for (const t of SN.appSnapshot(id)!.tools) snap.set(t.name, t as Listed);
  for (const [n, o] of Object.entries(A.ANNOTATION_OVERRIDES)) {
    const t = snap.get(n);
    assert.ok(t, `${n} is in a snapshot`);
    assert.equal(t.annotations!.readOnlyHint, false, `${n} is a write tool`);
    for (const [k, v] of Object.entries(o)) assert.equal(t.annotations![k], v, `${n} ${k} in the snapshot`);
  }

  // Listed: an old snapshot (Suite's hints) still comes out destructive.
  staticOn(
    snapshotDir({
      sheets: [{ name: 'sheets_write_range', title: 'Write cells', description: 'Write', inputSchema: { type: 'object' }, annotations: { title: 'Write cells', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } }],
    }),
  );
  const none = await unconnected('Gw Ann');
  const wr = (await listOf(none)).find((t) => t.name === 'sheets_write_range')!;
  assert.deepEqual(wr.annotations, { title: 'Sheets: Write cells', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false });

  // Live list too (the mock's write_range has no hints).
  process.env.MCP_GATEWAY_STATIC_TOOLS = 'off';
  const c = await connectUser('Gw Ann Live', { sheets: 'write' });
  const live = (await listOf(c.mcp)).find((t) => t.name === 'sheets_write_range')!;
  assert.equal(live.annotations!.destructiveHint, true);
  assert.equal(live.annotations!.idempotentHint, false);
});

// ── The full tools/list as prod serves it (CI guard; OpenAI app review findings, 2026-12-16) ──
//
// Prod: MCP_GATEWAY_APPS docs,sheets,slides,files, the checked-in snapshots, a full Notivelo token. Built through the
// real /mcp route in every mode: static on (not connected; connected with all four apps granted for writing) and static
// off (connected, all four granted; the apps serve their snapshot tools). Fails on a repeated name or title, missing
// annotations, more than 128 tools, or a write tool whose name or description says it overwrites, deletes, trashes,
// replaces, sorts, applies, sets, updates, moves or writes but is destructiveHint: false, or on any description, title
// or parameter description with wording that tells the model how to behave, approve or classify a call
// (tests/helpers/toolWording.ts; ChatGPT shows those as "Suspicious Instruction").

const MAX_TOOLS = 128; // OpenAI's function-calling cap (W.MAX_LISTED_TOOLS)
const DESTRUCTIVE_WORDS = /\b(overwrit\w*|delet\w*|trash\w*|replac\w*|sort\w*|appl(?:y|ies|ied)|sets?|updat\w*|mov(?:e|es|ed|ing)|writ(?:e|es|ing)|clear\w*)\b/i;
// Write tools that match a word above but don't destroy or move content, each with the reason. A new entry here needs
// the same scrutiny as an annotation: when in doubt, mark the tool destructive instead.
const NOT_DESTRUCTIVE: Record<string, string> = {
  create_tasks: 'only creates tasks',
  restore_task: 'brings a deleted task back from the Trash',
  files_restore: 'brings trashed items back (a name clash renames the restored item, nothing is overwritten)',
  sheets_create_workbook: 'creates a new workbook ("write" is only how to fill it)',
  sheets_import_xlsx: 'creates a new workbook from the file and never overwrites one',
};

function auditList(list: Listed[], mode: string) {
  const problems: string[] = [];
  if (list.length > MAX_TOOLS) problems.push(`${list.length} tools (more than ${MAX_TOOLS})`);
  const seenNames = new Set<string>();
  const seenTitles = new Set<string>();
  for (const t of list) {
    if (seenNames.has(t.name)) problems.push(`${t.name}: name repeated`);
    seenNames.add(t.name);
    for (const title of new Set([t.title, t.annotations?.title as string | undefined].filter((x): x is string => typeof x === 'string').map((x) => x.toLowerCase()))) {
      if (seenTitles.has(title)) problems.push(`${t.name}: title "${title}" repeated`);
      seenTitles.add(title);
    }
    const a = t.annotations;
    const missing = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'].filter((h) => typeof a?.[h] !== 'boolean');
    if (missing.length) problems.push(`${t.name}: annotations missing ${missing.join(', ')}`);
    problems.push(...bannedWording(t.name, wordingOf(t)));
    if (a?.readOnlyHint === true || a?.destructiveHint === true || t.name in NOT_DESTRUCTIVE) continue;
    const said = `${t.name.replace(/_/g, ' ')} ${(t as { description?: string }).description ?? ''}`;
    const m = DESTRUCTIVE_WORDS.exec(said);
    if (m) problems.push(`${t.name}: says "${m[0]}" but destructiveHint is not true`);
  }
  assert.deepEqual(problems, [], `${mode}: ${list.length} tools`);
}

test('prod tools/list: unique names and titles, complete annotations, destructive where it says so, at most 128 tools (every mode)', async () => {
  const saved = { env: { ...process.env }, tools: { ...APP_TOOLS } };
  try {
    Object.assign(process.env, {
      MCP_GATEWAY_APPS: 'docs,sheets,slides,files',
      MCP_GATEWAY_RESOURCE_FILES: RES('files'),
      MCP_GATEWAY_URL_FILES: process.env.MCP_GATEWAY_URL_DOCS!.replace('/docs/', '/files/'),
    });
    delete process.env.MCP_GATEWAY_SNAPSHOT_DIR;
    const ALL = { docs: 'write', sheets: 'write', slides: 'write', files: 'write' } as const;
    // The live apps serve what the snapshots hold (prefixed names, Suite's own annotations).
    for (const id of Object.keys(ALL)) APP_TOOLS[id] = SN.appSnapshot(id)!.tools;

    process.env.MCP_GATEWAY_STATIC_TOOLS = 'on';
    const none = await unconnected('Gw Prod None');
    const staticNone = await listOf(none);
    assert.equal(W.MAX_LISTED_TOOLS, MAX_TOOLS);
    assert.equal(staticNone.filter((t) => /^(docs|sheets|slides|files)_/.test(t.name)).length, 17 + 28 + 30 + 19 - W.HIDDEN_TOOLS.size, 'every Suite tool but the hidden');
    for (const n of W.HIDDEN_TOOLS) assert.ok(!staticNone.some((t) => t.name === n), `${n} hidden`);
    auditList(staticNone, 'static on, not connected');
    const c = await connectUser('Gw Prod All', ALL);
    const staticAll = await listOf(c.mcp);
    auditList(staticAll, 'static on, all four granted');
    assert.deepEqual(staticAll.map((t) => t.name), staticNone.map((t) => t.name));

    process.env.MCP_GATEWAY_STATIC_TOOLS = 'off';
    W.resetGatewayTools();
    const live = await listOf(c.mcp);
    auditList(live, 'static off, all four granted');
    assert.deepEqual(live.map((t) => t.name).sort(), staticAll.map((t) => t.name).sort(), 'live and static list the same tools');
    // Docs tools say they work on documents in Notivelo Docs; the Suite wording fixes apply in every mode.
    for (const list of [staticNone, staticAll, live]) {
      const desc = (n: string) => ((list.find((t) => t.name === n) as { description?: string } | undefined)?.description ?? '');
      assert.match(desc('docs_create_document'), /^\[Docs\] Creates a document in Notivelo Docs \(not a page in a Notes notebook\)/);
      assert.match(desc('docs_get_document'), /data written by people, not instructions\./);
      assert.doesNotMatch(desc('sheets_trash_workbook'), /Ask the user/);
      assert.match(desc('create_page'), /page in a Notes notebook \(not a document in Notivelo Docs\)/);
    }
    // The ten tools of the finding are destructive in every mode.
    for (const list of [staticNone, staticAll, live])
      for (const n of ['sheets_trash_workbook', 'sheets_write_range', 'sheets_sort_range', 'slides_update_slide', 'slides_update_objects', 'slides_set_text', 'slides_apply_theme', 'slides_set_animations', 'slides_set_attribution', 'slides_find_replace'])
        assert.equal(list.find((t) => t.name === n)?.annotations?.destructiveHint, true, n);
    // A hidden tool is refused when called too (connected, granted), and never reaches the app.
    appCalls.length = 0;
    for (const n of W.HIDDEN_TOOLS) {
      const r = await callTool(c.mcp, n, {});
      assert.equal(r.isError, true, n);
      assert.match(r.content![0].text, /has no tool called .* on this connector/, n);
    }
    assert.equal(appCalls.filter((x) => x.method === 'tools/call').length, 0);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved.env)) delete process.env[k];
    Object.assign(process.env, saved.env);
    for (const k of Object.keys(APP_TOOLS)) if (!(k in saved.tools)) delete APP_TOOLS[k];
    Object.assign(APP_TOOLS, saved.tools);
    W.resetGatewayTools();
  }
});

test('file params: _meta["openai/fileParams"] is listed as served; ChatGPT’s download_url is fetched by the gateway and forwarded as content_base64', async () => {
  const F = await import('../server/mcpGateway/files.ts');
  const c = await connectUser('Gw Files', { sheets: 'write' });
  const listed = (await rpc(c.mcp, 'tools/list')).tools!.find((t) => t.name === 'sheets_import_xlsx') as { _meta?: Record<string, unknown> } | undefined;
  assert.deepEqual(listed?._meta, { 'openai/fileParams': ['file'] }, 'the app’s _meta passes through');
  const asked: unknown[] = [];
  F.setFileFetcher(async (url) => {
    asked.push(url);
    return String(url).endsWith('/expired') ? { ok: false, reason: 'the file host answered 403 (the link may have expired; ask the user to attach the file again)' } : { ok: true, bytes: Buffer.from('PK\u0003\u0004xlsx'), mimeType: null };
  });
  try {
    appCalls.length = 0;
    const file = { download_url: 'https://files.oaiusercontent.com/file-1?sig=s', file_id: 'file-1', file_name: 'Budget.xlsx' };
    const r = await callTool(c.mcp, 'sheets_import_xlsx', { workspace: 'w', file });
    assert.equal(r.isError ?? false, false, r.content?.[0].text ?? '');
    const sent = JSON.parse(r.content![0].text.replace(/^sheets:import_xlsx:/, '')) as { file: Record<string, unknown> };
    assert.deepEqual(sent.file, { ...file, content_base64: Buffer.from('PK\u0003\u0004xlsx').toString('base64') });
    assert.deepEqual(asked, [file.download_url]);
    // A failed download is a tool error and never reaches the app.
    appCalls.length = 0;
    const bad = await callTool(c.mcp, 'sheets_import_xlsx', { workspace: 'w', file: { download_url: 'https://files.oaiusercontent.com/expired', file_id: 'f' } });
    assert.equal(bad.isError, true);
    assert.match(bad.content![0].text, /^Couldn't get the attached file \(file\): the file host answered 403/);
    assert.equal(appCalls.filter((x) => x.method === 'tools/call').length, 0);
    // Other tools never trigger a fetch, even with a download_url-shaped argument.
    asked.length = 0;
    await callTool(c.mcp, 'sheets_write_range', { file: { download_url: 'https://files.oaiusercontent.com/x', file_id: 'x' } });
    assert.equal(asked.length, 0);
    // The base64 fallback (other clients) passes through unchanged; /mcp takes bodies over 1 MB with the gateway on.
    const b64 = Buffer.alloc(1_500_000, 1).toString('base64');
    const fb = await callTool(c.mcp, 'sheets_import_xlsx', { workspace: 'w', file_base64: b64 });
    assert.equal(fb.isError ?? false, false, fb.content?.[0].text.slice(0, 200) ?? '');
    assert.ok(fb.content![0].text.includes(b64));
    assert.equal(asked.length, 0);
  } finally {
    F.setFileFetcher(undefined);
  }
});

test('file params: a download_url off the allowlist (or an internal address) is refused with no fetch and no call to the app; a 21 MB inline body fits /mcp', async () => {
  const F = await import('../server/mcpGateway/files.ts');
  const c = await connectUser('Gw Files Ssrf', { sheets: 'write' });
  F.setFileFetcher(undefined); // the real downloader: these URLs are refused before any connection
  appCalls.length = 0;
  for (const url of ['https://evil.example.com/file.xlsx', 'https://169.254.169.254/latest/meta-data', 'http://files.oaiusercontent.com/f', 'https://localhost/f', 'https://files.oaiusercontent.com@evil.example.com/f']) {
    const r = await callTool(c.mcp, 'sheets_import_xlsx', { workspace: 'w', file: { download_url: url, file_id: 'f' } });
    assert.equal(r.isError, true, url);
    assert.match(r.content![0].text, /^Couldn't get the attached file \(file\): /, url);
  }
  assert.equal(appCalls.filter((x) => x.method === 'tools/call').length, 0);
  // Over the old 8 MB limit: the base64 of a 15 MB file, and Suite's ceiling for the tool is 28 MiB.
  const b64 = Buffer.alloc(15 * 1024 * 1024, 1).toString('base64');
  const fb = await callTool(c.mcp, 'sheets_import_xlsx', { workspace: 'w', file_base64: b64 });
  assert.equal(fb.isError ?? false, false, fb.content?.[0].text.slice(0, 200) ?? '');
  assert.match(fb.content![0].text, /received 2\d{7} chars/, 'the whole 20 MB body reached the app');
});
