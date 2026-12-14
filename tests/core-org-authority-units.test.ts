// Core org authority, the parts that need no server (docs/design/core-org-authority.md): the role mapping, the
// webhook signature (rotation, ASCII key), the notivelo-core client assertion, the key generator script, the
// WORKSPACE_AUTHORITY flag rules and the shadow mismatch kinds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import jwt from 'jsonwebtoken';

process.env.DB_FILE = ':memory:';
process.env.DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), 'nv-auth-units-'));
const { roleFromCore, coreRoleOf } = await import('../server/identity/coreDirectory.ts');
const { verifyCoreSignature } = await import('../server/identity/routes.ts');
const { clientAssertion, serviceKeyToken, serviceKeyConfig, serviceKeyProblem, resetServiceKeyCache, DEFAULT_SERVICE_KEY_ID } = await import('../server/identity/serviceToken.ts');
const authority = await import('../server/identity/authority.ts');
const { mismatchKind } = await import('../server/identity/shadow.ts');
const { webhookSecrets, resetWebhookSecrets } = await import('../server/identity/webhookSecrets.ts');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nv-core-units-'));
const keyGen = path.join(import.meta.dirname, '..', 'scripts', 'core-key-gen.mjs');

test('role mapping: owner, admin, member as is; guest and anything unknown → viewer; app roles ignored', () => {
  assert.equal(roleFromCore('owner'), 'owner');
  assert.equal(roleFromCore('admin'), 'admin');
  assert.equal(roleFromCore('member'), 'member');
  assert.equal(roleFromCore('guest'), 'viewer');
  assert.equal(roleFromCore('billing'), 'viewer');
  assert.equal(roleFromCore('billing'), 'viewer'); // logged once only
  assert.equal(roleFromCore('OWNER'), 'owner');
  assert.equal(coreRoleOf('viewer'), 'guest');
  assert.equal(coreRoleOf('owner'), 'owner');
});

test('webhook signature: t=,v1= over the raw body, any v1 of any secret, the 64-hex secret used as ASCII, ±300 s', () => {
  const current = crypto.randomBytes(32).toString('hex');
  const next = crypto.randomBytes(32).toString('hex');
  const body = Buffer.from('{"id":"evt_1","type":"membership.added"}');
  const t = Math.floor(Date.now() / 1000);
  const sig = (secret: string, ts = t, raw = body) => crypto.createHmac('sha256', Buffer.from(secret, 'ascii')).update(`${ts}.`).update(raw).digest('hex');
  assert.equal(verifyCoreSignature([current], `t=${t},v1=${sig(current)}`, body), true);
  // Rotation: the core signs with the new and the old secret; we may hold either one.
  assert.equal(verifyCoreSignature([current], `t=${t},v1=${sig(next)},v1=${sig(current)}`, body), true);
  assert.equal(verifyCoreSignature([next, current], `t=${t},v1=${sig(next)}`, body), true);
  // Unknown keys are ignored; a hex-decoded key is wrong.
  assert.equal(verifyCoreSignature([current], `t=${t},v2=abc,v1=${sig(current)}`, body), true);
  const decodedKey = crypto.createHmac('sha256', Buffer.from(current, 'hex')).update(`${t}.`).update(body).digest('hex');
  assert.equal(verifyCoreSignature([current], `t=${t},v1=${decodedKey}`, body), false);
  // Bytes exactly as received; stale or future timestamps refused.
  assert.equal(verifyCoreSignature([current], `t=${t},v1=${sig(current)}`, Buffer.from(`${body} `)), false);
  assert.equal(verifyCoreSignature([current], `t=${t - 301},v1=${sig(current, t - 301)}`, body), false);
  assert.equal(verifyCoreSignature([current], `t=${t},t=${t},v1=${sig(current)}`, body), false);
  assert.equal(verifyCoreSignature([], `t=${t},v1=${sig(current)}`, body), false);
});

test('webhook secret files: CORE_WEBHOOK_SECRET_FILE plus .next and _previous; legacy env too', () => {
  const file = path.join(tmp, 'core_webhook_secret');
  const a = crypto.randomBytes(32).toString('hex');
  const b = crypto.randomBytes(32).toString('hex');
  const c = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(file, `${a}\n`);
  const env = { ...process.env, CORE_WEBHOOK_SECRET_FILE: file };
  resetWebhookSecrets();
  assert.deepEqual(webhookSecrets(env), [a]);
  fs.writeFileSync(`${file}.next`, b);
  fs.writeFileSync(`${file}_previous`, c);
  resetWebhookSecrets();
  assert.deepEqual(webhookSecrets(env), [a, b, c]);
  resetWebhookSecrets();
  assert.deepEqual(webhookSecrets({ ...env, CORE_WEBHOOK_SECRET_FILE: path.join(tmp, 'missing') }), []);
  resetWebhookSecrets();
});

test('core-key-gen: writes a P-256 PKCS#8 key (0600), prints only the public JWK with the kid, never overwrites', () => {
  const file = path.join(tmp, 'keys', 'notivelo-core.key');
  const r = spawnSync(process.execPath, [keyGen, file], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const jwk = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(jwk).sort(), ['alg', 'crv', 'kid', 'kty', 'use', 'x', 'y']);
  assert.equal(jwk.kid, 'notivelo-core-2026-12');
  assert.equal(jwk.alg, 'ES256');
  assert.ok(!('d' in jwk));
  assert.ok(!r.stdout.includes('PRIVATE KEY'));
  const pem = fs.readFileSync(file, 'utf8');
  assert.match(pem, /^-----BEGIN PRIVATE KEY-----/);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  // The printed JWK is the key's public half.
  const pub = crypto.createPublicKey(crypto.createPrivateKey(pem)).export({ format: 'jwk' }) as { x: string; y: string };
  assert.equal(jwk.x, pub.x);
  assert.equal(jwk.y, pub.y);
  // Refuses to overwrite; --print-public re-prints the same JWK; --kid is honoured.
  const again = spawnSync(process.execPath, [keyGen, file], { encoding: 'utf8' });
  assert.notEqual(again.status, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), pem);
  const pp = spawnSync(process.execPath, [keyGen, file, '--print-public', '--kid', 'notivelo-core-2027-06'], { encoding: 'utf8' });
  assert.equal(pp.status, 0);
  assert.equal(JSON.parse(pp.stdout).x, jwk.x);
  assert.equal(JSON.parse(pp.stdout).kid, 'notivelo-core-2027-06');
});

test('client assertion: ES256 with the kid, iss = sub = notivelo-core, aud = token endpoint, fresh jti, exp ≤ 300 s', () => {
  const file = path.join(tmp, 'assert.key');
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  fs.writeFileSync(file, privateKey.export({ format: 'pem', type: 'pkcs8' }));
  resetServiceKeyCache();
  const cfg = serviceKeyConfig({ CORE_SERVICE_KEY_FILE: file });
  assert.equal(cfg.clientId, 'notivelo-core');
  assert.equal(cfg.kid, DEFAULT_SERVICE_KEY_ID);
  assert.equal(cfg.scopes, 'core:orgs.read core:members.read');
  assert.equal(serviceKeyConfig({ CORE_SERVICE_KEY_FILE: file, CORE_ORGS_WRITE: '1' }).scopes, 'core:orgs.read core:members.read core:orgs.write');
  const a1 = clientAssertion('https://id.example.test/token', cfg);
  const a2 = clientAssertion('https://id.example.test/token', cfg);
  const d = jwt.decode(a1, { complete: true })!;
  assert.equal(d.header.alg, 'ES256');
  assert.equal(d.header.kid, 'notivelo-core-2026-12');
  const c = jwt.verify(a1, publicKey, { algorithms: ['ES256'], audience: 'https://id.example.test/token', issuer: 'notivelo-core' }) as jwt.JwtPayload;
  assert.equal(c.sub, 'notivelo-core');
  assert.ok(c.exp! - c.iat! <= 300 && c.exp! > c.iat!);
  assert.notEqual(c.jti, (jwt.decode(a2) as jwt.JwtPayload).jti);
  // Problems name the file, never its content.
  assert.equal(serviceKeyProblem({ CORE_SERVICE_KEY_FILE: file }), null);
  resetServiceKeyCache();
  assert.match(serviceKeyProblem({ CORE_SERVICE_KEY_FILE: path.join(tmp, 'nope.key') })!, /cannot be read/);
  const rsa = path.join(tmp, 'rsa.key');
  fs.writeFileSync(rsa, crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'pem', type: 'pkcs8' }));
  resetServiceKeyCache();
  assert.match(serviceKeyProblem({ CORE_SERVICE_KEY_FILE: rsa })!, /not an EC P-256/);
  resetServiceKeyCache();
});

test('WORKSPACE_AUTHORITY: default local; shadow/core need oidc + CORE_API_URL + key; local-only installs are forced local', () => {
  const key = path.join(tmp, 'flag.key');
  fs.writeFileSync(key, crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'pem', type: 'pkcs8' }));
  resetServiceKeyCache();
  authority.resetAuthorityCache();
  const base = { WORKSPACE_AUTHORITY_FILE: path.join(tmp, 'no-flag-file'), CORE_ISSUER: 'https://id.example.test', OIDC_CLIENT_SECRET: 'x', CORE_SERVICE_KEY_FILE: key } as NodeJS.ProcessEnv;
  assert.equal(authority.workspaceAuthority({ ...base }), 'local');
  const full = { ...base, AUTH_MODE: 'oidc', CORE_API_URL: 'https://id.example.test/v1' };
  assert.equal(authority.workspaceAuthority({ ...full, WORKSPACE_AUTHORITY: 'core' }), 'core');
  assert.equal(authority.workspaceAuthority({ ...full, WORKSPACE_AUTHORITY: 'shadow' }), 'shadow');
  assert.equal(authority.checkAuthorityConfig({ ...full, WORKSPACE_AUTHORITY: 'core' }), null);
  // Local-only: AUTH_MODE not oidc, CORE_API_URL unset or off → local, and no start-up error.
  assert.equal(authority.workspaceAuthority({ ...full, AUTH_MODE: 'both', WORKSPACE_AUTHORITY: 'core' }), 'local');
  assert.equal(authority.workspaceAuthority({ ...full, CORE_API_URL: 'off', WORKSPACE_AUTHORITY: 'core' }), 'local');
  assert.equal(authority.workspaceAuthority({ ...full, CORE_API_URL: '', WORKSPACE_AUTHORITY: 'shadow' }), 'local');
  assert.equal(authority.checkAuthorityConfig({ ...full, AUTH_MODE: 'local', WORKSPACE_AUTHORITY: 'core' }), null);
  // A configured core install without a readable key refuses to start.
  resetServiceKeyCache();
  assert.match(authority.checkAuthorityConfig({ ...full, CORE_SERVICE_KEY_FILE: path.join(tmp, 'gone.key'), WORKSPACE_AUTHORITY: 'core' })!, /CORE_SERVICE_KEY_FILE/);
  assert.match(authority.checkAuthorityConfig({ ...full, WORKSPACE_AUTHORITY: 'sideways' })!, /local, shadow or core/);
  resetServiceKeyCache();
});

test('shadow mismatch kinds', () => {
  const a = { workspaceId: 'w', userId: 'u', orgId: 'w', sub: 'u', unanswerable: null } as const;
  assert.equal(mismatchKind({ ...a, local: 'member', core: 'member' }), null);
  assert.equal(mismatchKind({ ...a, local: 'member', core: null }), 'local_only');
  assert.equal(mismatchKind({ ...a, local: null, core: 'viewer' }), 'core_only');
  assert.equal(mismatchKind({ ...a, local: 'admin', core: 'member' }), 'role');
  assert.equal(mismatchKind({ ...a, local: null, core: null }), null);
  assert.equal(mismatchKind({ ...a, local: 'owner', core: null, unanswerable: 'unmapped_workspace' }), 'unmapped_workspace');
  assert.equal(mismatchKind({ ...a, local: null, core: null, unanswerable: 'user_not_linked' }), null);
});

test('service-token guard: reads pass; the only write is POST /orgs with owner_sub = the acting user', async () => {
  const { assertServiceTokenRequest, ServiceWriteRefused, coreApiRequest } = await import('../server/identity/core.ts');
  const me = crypto.randomUUID();
  const other = crypto.randomUUID();
  assertServiceTokenRequest('GET', `/orgs/${other}/members/${me}`, undefined, null);
  assertServiceTokenRequest('POST', '/orgs', { kind: 'team', name: 'X', owner_sub: me }, me);
  const refused = (fn: () => void) => assert.throws(fn, (e) => e instanceof ServiceWriteRefused);
  refused(() => assertServiceTokenRequest('PATCH', `/orgs/${other}/members/${me}`, { org_role: 'admin', roles: [] }, me)); // role
  refused(() => assertServiceTokenRequest('DELETE', `/orgs/${other}/members/${me}`, undefined, me)); // membership
  refused(() => assertServiceTokenRequest('POST', `/orgs/${other}/invitations`, { email: 'a@example.com' }, me)); // invite
  refused(() => assertServiceTokenRequest('PATCH', `/orgs/${other}`, { name: 'Y' }, me)); // rename
  refused(() => assertServiceTokenRequest('POST', '/invitations/accept-pending', undefined, me));
  refused(() => assertServiceTokenRequest('POST', '/orgs', { kind: 'team', name: 'X' }, me)); // no owner_sub
  refused(() => assertServiceTokenRequest('POST', '/orgs', { kind: 'team', name: 'X', owner_sub: other }, me)); // someone else
  refused(() => assertServiceTokenRequest('POST', '/orgs', { kind: 'team', name: 'X', owner_sub: me }, null)); // actor unknown
  // The core client itself refuses before sending (no configuration needed to get there).
  await assert.rejects(coreApiRequest('PATCH', `/orgs/${other}/members/${me}`, { body: { org_role: 'owner' }, actorSub: me }), (e) => e instanceof ServiceWriteRefused);
});

test('service token: invalid_scope with core:orgs.write retries once without it (alert, cached); other refusals do not', async () => {
  const { log } = await import('../server/log.ts');
  const file = path.join(tmp, 'scope.key');
  fs.writeFileSync(file, crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'pem', type: 'pkcs8' }));
  const saved = { f: process.env.CORE_SERVICE_KEY_FILE, w: process.env.CORE_ORGS_WRITE };
  const alerts: string[] = [];
  const realError = log.error;
  log.error = ((msg: string, fields?: Record<string, unknown>) => {
    if (fields?.type === 'alert') alerts.push(String(fields.code));
  }) as typeof log.error;
  const s = { issuer: 'https://id.example.test', coreApi: 'https://id.example.test/v1' } as never;
  const endpoint = async () => 'https://id.example.test/token';
  try {
    process.env.CORE_SERVICE_KEY_FILE = file;
    process.env.CORE_ORGS_WRITE = '1';
    // (a) the core stopped granting orgs.write: one retry without it, then the token is cached.
    resetServiceKeyCache();
    const scopes: string[] = [];
    const stale = async (_u: string, body: URLSearchParams) => {
      scopes.push(body.get('scope')!);
      return scopes.length === 1 || body.get('scope')!.includes('core:orgs.write')
        ? { status: 400, body: { error: 'invalid_scope' } }
        : { status: 200, body: { access_token: 'tok-reads', expires_in: 300 } };
    };
    assert.equal(await serviceKeyToken(s, endpoint, stale), 'tok-reads');
    assert.deepEqual(scopes, ['core:orgs.read core:members.read core:orgs.write', 'core:orgs.read core:members.read']);
    assert.deepEqual(alerts, ['core_service_scope_dropped']);
    assert.equal(await serviceKeyToken(s, endpoint, stale), 'tok-reads');
    assert.equal(scopes.length, 2, 'cached like a normal token');
    // The retry fails too: the old behaviour (refused), no third request.
    resetServiceKeyCache();
    alerts.length = 0;
    let n = 0;
    const allRefused = async () => (n++, { status: 400, body: { error: 'invalid_scope' } });
    await assert.rejects(serviceKeyToken(s, endpoint, allRefused), /core service token refused \(400 invalid_scope\)/);
    assert.equal(n, 2);
    assert.deepEqual(alerts, ['core_service_scope_dropped', 'core_service_token_refused']);
    // Other errors: no retry.
    resetServiceKeyCache();
    alerts.length = 0;
    n = 0;
    const other = async () => (n++, { status: 401, body: { error: 'invalid_client' } });
    await assert.rejects(serviceKeyToken(s, endpoint, other), /refused \(401 invalid_client\)/);
    assert.equal(n, 1);
    assert.deepEqual(alerts, ['core_service_token_refused']);
    // (b) invalid_scope without orgs.write in the request: refused as before, no retry.
    delete process.env.CORE_ORGS_WRITE;
    resetServiceKeyCache();
    alerts.length = 0;
    n = 0;
    await assert.rejects(serviceKeyToken(s, endpoint, allRefused), /refused \(400 invalid_scope\)/);
    assert.equal(n, 1);
    assert.deepEqual(alerts, ['core_service_token_refused']);
  } finally {
    log.error = realError;
    if (saved.f === undefined) delete process.env.CORE_SERVICE_KEY_FILE; else process.env.CORE_SERVICE_KEY_FILE = saved.f;
    if (saved.w === undefined) delete process.env.CORE_ORGS_WRITE; else process.env.CORE_ORGS_WRITE = saved.w;
    resetServiceKeyCache();
  }
});
