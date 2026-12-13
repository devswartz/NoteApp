// CORE_SERVICE_AUTH (server/identity/serviceToken.ts, core.ts apiToken): with WORKSPACE_AUTHORITY=local the /v1 calls
// use the web client's legacy client_credentials token, which a core-v1.13 core (e.g. staging) refuses. Then a
// core-only account's first /mcp call can't be linked (GET /v1/accounts/{sub}) and gets 401 account_not_linked.
// CORE_SERVICE_AUTH=private_key_jwt makes every /v1 call use the notivelo-core key, in local mode too.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestApp, type TestApp } from './helpers/app.ts';
import { startMockCore, type MockCore } from './fixtures/mockCore.ts';

const PUBLIC = 'http://localhost:5173';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nv-core-service-auth-'));
const KEY_FILE = path.join(tmp, 'notivelo-core.key');
let core: MockCore;
let app: TestApp;

before(async () => {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  fs.writeFileSync(KEY_FILE, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  const jwk = { ...(crypto.createPublicKey(privateKey).export({ format: 'jwk' }) as Record<string, string>), kid: 'notivelo-core-staging-2026-12', alg: 'ES256', use: 'sig' };
  // Like the staging core: client_credentials on notivelo-web is refused; notivelo-core (private_key_jwt) is registered.
  core = await startMockCore({ appOrigin: PUBLIC, serviceJwk: jwk, unknownSubEmpty: true, webClientCredentials: false });
  Object.assign(process.env, {
    AUTH_MODE: 'both',
    CORE_ISSUER: core.issuer,
    OIDC_CLIENT_ID: core.webClientId,
    OIDC_CLIENT_SECRET: core.webClientSecret,
    OIDC_NATIVE_CLIENT_ID: core.nativeClientId,
    CORE_API_URL: core.coreApi,
    CORE_SERVICE_KEY_FILE: KEY_FILE,
    CORE_SERVICE_KEY_ID: 'notivelo-core-staging-2026-12',
    MCP_AS: 'both',
  });
  delete process.env.WORKSPACE_AUTHORITY;
  delete process.env.CORE_SERVICE_AUTH;
  app = await startTestApp();
});
after(async () => {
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

async function until(fn: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}

test('local, default switch: the legacy web-client token is refused, so a core-only account gets 401 account_not_linked', async () => {
  const { workspaceAuthority } = await import('../server/identity/authority.ts');
  assert.equal(workspaceAuthority(), 'local');
  const acct = core.addAccount({ email: `only-${crypto.randomUUID().slice(0, 8)}@church.example` });
  const calls = core.apiCalls.length;
  const r = await listTools(core.mcpAccessToken(acct));
  assert.equal(r.status, 401);
  assert.match((await r.json()).error.message, /^Open .+ once at .+ to finish setting up, then connect again\./);
  assert.equal(core.apiCalls.length, calls, 'no /v1 call got through: the token request was refused');
});

test('local + CORE_SERVICE_AUTH=private_key_jwt: /v1 uses notivelo-core; the core-only account is linked and served', async () => {
  process.env.CORE_SERVICE_AUTH = 'private_key_jwt';
  const { resetCoreCache } = await import('../server/identity/core.ts');
  resetCoreCache();
  const acct = core.addAccount({ email: `first-${crypto.randomUUID().slice(0, 8)}@church.example` });
  const from = core.apiClients.length;
  const r = await listTools(core.mcpAccessToken(acct));
  assert.equal(r.status, 200);
  assert.ok((await r.json()).result.tools.length > 0);
  // GET /v1/accounts/{sub} linked it; the follow-up ?sub= membership sync runs in the background.
  await until(() => core.apiCalls.includes(`/v1/memberships?sub=${acct.sub}`));
  assert.ok(core.apiCalls.includes(`/v1/accounts/${acct.sub}`));
  const used = core.apiClients.slice(from);
  assert.ok(used.length >= 2);
  assert.deepEqual([...new Set(used)], ['notivelo-core'], 'only the notivelo-core token reached /v1');
  // The second call is a known sub: no more lookups.
  const n = core.apiCalls.length;
  assert.equal((await listTools(core.mcpAccessToken(acct))).status, 200);
  assert.equal(core.apiCalls.length, n);
});

test('CORE_SERVICE_AUTH start-up check: bad values refused; private_key_jwt needs a readable key when /v1 is configured', async () => {
  const { checkAuthorityConfig } = await import('../server/identity/authority.ts');
  const { resetServiceKeyCache, coreServiceAuth } = await import('../server/identity/serviceToken.ts');
  const base = { CORE_ISSUER: core.issuer, OIDC_CLIENT_SECRET: 'x', CORE_API_URL: core.coreApi, WORKSPACE_AUTHORITY_FILE: path.join(tmp, 'none') } as NodeJS.ProcessEnv;
  assert.equal(coreServiceAuth({}), 'auto');
  assert.equal(coreServiceAuth({ CORE_SERVICE_AUTH: 'AUTO' }), 'auto');
  assert.equal(coreServiceAuth({ CORE_SERVICE_AUTH: ' private_key_jwt ' }), 'private_key_jwt');
  assert.equal(coreServiceAuth({ CORE_SERVICE_AUTH: 'client_secret_basic' }), null);
  assert.match(checkAuthorityConfig({ ...base, CORE_SERVICE_AUTH: 'basic' })!, /CORE_SERVICE_AUTH must be auto or private_key_jwt/);
  resetServiceKeyCache();
  assert.equal(checkAuthorityConfig({ ...base, CORE_SERVICE_AUTH: 'private_key_jwt', CORE_SERVICE_KEY_FILE: KEY_FILE }), null);
  resetServiceKeyCache();
  const missing = checkAuthorityConfig({ ...base, CORE_SERVICE_AUTH: 'private_key_jwt', CORE_SERVICE_KEY_FILE: path.join(tmp, 'gone.key') })!;
  assert.match(missing, /CORE_SERVICE_AUTH=private_key_jwt: CORE_SERVICE_KEY_FILE .* cannot be read/);
  // Default (auto) in local mode: no key needed, exactly as before. /v1 off: nothing to check.
  assert.equal(checkAuthorityConfig({ ...base, CORE_SERVICE_KEY_FILE: path.join(tmp, 'gone.key') }), null);
  assert.equal(checkAuthorityConfig({ ...base, CORE_API_URL: 'off', CORE_SERVICE_AUTH: 'private_key_jwt', CORE_SERVICE_KEY_FILE: path.join(tmp, 'gone.key') }), null);
  resetServiceKeyCache();
});
