// A core-issued MCP token whose sub has no local users.external_sub: /mcp asks GET /v1/accounts/{sub}.
//  - a core without that endpoint (404): 401 invalid_token "Open Notivelo once at <PUBLIC_URL> ...", no alert, no
//    account created, and the 404 is cached per sub for 5 minutes (one core call per sub per window);
//  - with the endpoint ({sub, display_name, status, email, email_verified}): linked by verified email as before,
//    but a missing email, an unverified one or a suspended account gets the same 401.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestApp, type TestApp } from './helpers/app.ts';
import { startMockCore, type MockCore, type MockCoreOptions } from './fixtures/mockCore.ts';

const PUBLIC = 'http://localhost:5173';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nv-mcp-unknown-sub-'));
const KEY_FILE = path.join(tmp, 'notivelo-core.key');
const coreOpts: MockCoreOptions = { appOrigin: PUBLIC, unknownSubEmpty: true, noAccountsEndpoint: true };
let core: MockCore;
let app: TestApp;
const warnings: string[] = [];
const origWarn = console.warn;
const origError = console.error;

before(async () => {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  fs.writeFileSync(KEY_FILE, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  coreOpts.serviceJwk = { ...(crypto.createPublicKey(privateKey).export({ format: 'jwk' }) as Record<string, string>), kid: 'notivelo-core-test', alg: 'ES256', use: 'sig' };
  core = await startMockCore(coreOpts);
  Object.assign(process.env, {
    AUTH_MODE: 'both',
    CORE_ISSUER: core.issuer,
    OIDC_CLIENT_ID: core.webClientId,
    OIDC_CLIENT_SECRET: core.webClientSecret,
    OIDC_NATIVE_CLIENT_ID: core.nativeClientId,
    CORE_API_URL: core.coreApi,
    CORE_SERVICE_KEY_FILE: KEY_FILE,
    CORE_SERVICE_KEY_ID: 'notivelo-core-test',
    CORE_SERVICE_AUTH: 'private_key_jwt',
    MCP_AS: 'both',
  });
  delete process.env.WORKSPACE_AUTHORITY;
  app = await startTestApp();
  const capture = (...a: unknown[]) => void warnings.push(a.map(String).join(' '));
  console.warn = capture;
  console.error = capture;
});
after(async () => {
  console.warn = origWarn;
  console.error = origError;
  delete process.env.CORE_SERVICE_AUTH;
  await app.close();
  await core.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const listTools = (token: string) =>
  fetch(`${app.origin}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
const MESSAGE = `Open Notivelo once at ${PUBLIC} and sign in with your Notivelo account to finish setting up, then connect again.`;
const accountCalls = (sub: string) => core.apiCalls.filter((c) => c === `/v1/accounts/${sub}`).length;

async function expectSetupNeeded(token: string) {
  const r = await listTools(token);
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error.message, MESSAGE);
  const h = r.headers.get('www-authenticate') ?? '';
  assert.match(h, /^Bearer resource_metadata="[^"]+", scope="[^"]*", error="invalid_token", error_description="[^"]+"$/);
  assert.ok(h.includes(`error_description="${MESSAGE}"`), h);
}

test('a core without /v1/accounts: 401 with the setup message, no alert, no account, one core call per sub per window', async () => {
  const { db } = await import('../server/db.ts');
  const users = () => (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  const acct = core.addAccount({ email: `none-${crypto.randomUUID().slice(0, 8)}@church.example` });
  const before = users();
  await expectSetupNeeded(core.mcpAccessToken(acct));
  assert.equal(accountCalls(acct.sub), 1);
  for (let i = 0; i < 3; i++) await expectSetupNeeded(core.mcpAccessToken(acct));
  assert.equal(accountCalls(acct.sub), 1, 'the 404 is cached: a reconnect loop does not reach the core again');
  const other = core.addAccount({ email: `other-${crypto.randomUUID().slice(0, 8)}@church.example` });
  await expectSetupNeeded(core.mcpAccessToken(other));
  assert.equal(accountCalls(other.sub), 1, 'per sub');
  assert.equal(users(), before, 'no local account is created without an email');
  assert.equal(warnings.filter((w) => /account lookup|core account/i.test(w)).length, 0, `no alert: ${warnings.join(' | ')}`);
});

test('the endpoint arrives (core patch): the same sub is linked once the cached 404 expires, and by verified email', async () => {
  coreOpts.noAccountsEndpoint = false;
  const { resetUnknownSubCache } = await import('../server/identity/memberships.ts');
  resetUnknownSubCache(); // stands in for 5 minutes passing
  const email = `later-${crypto.randomUUID().slice(0, 8)}@church.example`;
  const acct = core.addAccount({ email });
  const user = await app.signUp('Later', email);
  const r = await listTools(core.mcpAccessToken(acct));
  assert.equal(r.status, 200);
  const { db } = await import('../server/db.ts');
  assert.equal((db.prepare('SELECT external_sub FROM users WHERE id = ?').get(user.user.id) as { external_sub: string }).external_sub, acct.sub);
});

test('with the endpoint: no email or an unverified email get the setup message', async () => {
  const { resetUnknownSubCache } = await import('../server/identity/memberships.ts');
  for (const p of [{ email: '' }, { email: `unv-${crypto.randomUUID().slice(0, 8)}@church.example`, email_verified: false }]) {
    resetUnknownSubCache();
    const acct = core.addAccount(p);
    if (p.email) await app.signUp('Someone', p.email);
    await expectSetupNeeded(core.mcpAccessToken(acct));
  }
});
