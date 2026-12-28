// "Delete account" for accounts on the shared login (docs/design/shared-account-delete.md): Notivelo never deletes
// them itself. The preview says `shared` and gives the core's page (<issuer>/account/delete?app=…&return_to=…),
// DELETE /auth/account answers 409 delete_at_core, and Notivelo's part goes when the core says the account was
// deleted (account.deleted → server/identity/accountErasure.ts). Accounts with only a local password, and every setup
// without the core or with CORE_ACCOUNT_DELETE_APP=off, delete as before. Against the mock core.
import { before, after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestApp, type TestApp } from './helpers/app.ts';
import { Browser, startMockCore, type MockCore } from './fixtures/mockCore.ts';

const PUBLIC = 'http://localhost:5173'; // PUBLIC_URL outside production
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nv-shared-delete-'));
const KEY_FILE = path.join(tmp, 'notivelo-core.key');
const SECRET_FILE = path.join(tmp, 'core_webhook_secret');
const SECRET = crypto.randomBytes(32).toString('hex');

let core: MockCore;
let app: TestApp;
let db: typeof import('../server/db.ts').db;
let resetRateLimits: () => void;

before(async () => {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  fs.writeFileSync(KEY_FILE, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  const jwk = { ...(crypto.createPublicKey(privateKey).export({ format: 'jwk' }) as Record<string, string>), kid: 'notivelo-core-2026-12', alg: 'ES256', use: 'sig' };
  fs.writeFileSync(SECRET_FILE, `${SECRET}\n`);
  core = await startMockCore({ appOrigin: PUBLIC, serviceJwk: jwk, unknownSubEmpty: true });
  Object.assign(process.env, {
    AUTH_MODE: 'both',
    CORE_ISSUER: core.issuer,
    OIDC_CLIENT_ID: core.webClientId,
    OIDC_CLIENT_SECRET: core.webClientSecret,
    OIDC_NATIVE_CLIENT_ID: core.nativeClientId,
    OIDC_PROVIDER_NAME: 'Notivelo account',
    CORE_API_URL: core.coreApi,
    CORE_SERVICE_KEY_FILE: KEY_FILE,
    CORE_WEBHOOK_SECRET_FILE: SECRET_FILE,
  });
  delete process.env.CORE_ACCOUNT_DELETE_APP;
  delete process.env.CORE_ACCOUNT_DELETE_RETURN_TO;
  app = await startTestApp();
  db = (await import('../server/db.ts')).db;
  resetRateLimits = (await import('../server/ratelimit.ts')).resetRateLimits;
  await app.signUp('Admin'); // the first account: instance admin (not part of these tests)
});
after(async () => {
  await app.close();
  await core.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  process.env.AUTH_MODE = 'both';
  delete process.env.CORE_ACCOUNT_DELETE_APP;
  delete process.env.CORE_ACCOUNT_DELETE_RETURN_TO;
  resetRateLimits();
});

const browserFor = () => new Browser({ [PUBLIC]: app.origin });
const newCoreAccount = (tag: string) => core.addAccount({ email: `${tag}-${crypto.randomUUID().slice(0, 8)}@church.example`, name: `${tag} person` });
const userExists = (id: string) => !!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id);
const sharedUrl = (returnTo: string | null = `${PUBLIC}/`) => `${core.issuer}/account/delete?app=notivelo${returnTo ? `&return_to=${encodeURIComponent(returnTo)}` : ''}`;

/** Web: a core sign-in (reauth: a fresh one) that ends back at `ret`. */
async function webLogin(email: string, o: { ret?: string; reauth?: boolean; b?: Browser } = {}) {
  const ret = o.ret ?? '/notes';
  const b = o.b ?? browserFor();
  const first = await b.fetch(`${PUBLIC}/api/auth/oidc/login?${o.reauth ? 'reauth=1&' : ''}return=${encodeURIComponent(ret)}&login_hint=${encodeURIComponent(email)}`);
  assert.equal(first.status, 302);
  await b.navigate(first.headers.get('location')!, (u) => u === `${PUBLIC}${ret}` || u.startsWith(`${PUBLIC}/login`));
  return b;
}

async function cookieCall(b: Browser, method: string, path: string, body?: unknown) {
  const res = await b.fetch(`${PUBLIC}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', origin: PUBLIC },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

async function until(fn: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}

test('the core page: <issuer>/account/delete with the app id and our own https origin as return_to; off and odd values', async () => {
  const { coreAccountDeleteUrl } = await import('../server/identity/config.ts');
  const env = (o: Record<string, string>) => ({ CORE_ISSUER: 'https://id.example.com/', PUBLIC_URL: 'https://app.example.com/', ...o }) as NodeJS.ProcessEnv;
  assert.equal(coreAccountDeleteUrl(env({})), 'https://id.example.com/account/delete?app=notivelo&return_to=https%3A%2F%2Fapp.example.com%2F');
  assert.equal(coreAccountDeleteUrl(env({ CORE_ACCOUNT_DELETE_APP: 'other-app' })), 'https://id.example.com/account/delete?app=other-app&return_to=https%3A%2F%2Fapp.example.com%2F');
  assert.equal(
    coreAccountDeleteUrl(env({ CORE_ACCOUNT_DELETE_RETURN_TO: 'https://app.example.com/login?x=1' })),
    'https://id.example.com/account/delete?app=notivelo&return_to=https%3A%2F%2Fapp.example.com%2Flogin%3Fx%3D1',
  );
  // Off, or nothing usable to send: no shared deletion / no return_to. Never a custom scheme or a relative URL.
  for (const off of ['off', 'OFF', 'none', '-']) assert.equal(coreAccountDeleteUrl(env({ CORE_ACCOUNT_DELETE_APP: off })), null);
  assert.equal(coreAccountDeleteUrl(env({ CORE_ACCOUNT_DELETE_APP: 'a b&c=d' })), null);
  assert.equal(coreAccountDeleteUrl(env({ CORE_ISSUER: '' })), null);
  for (const bad of ['off', 'com.example.app:/back', '/settings', 'javascript:alert(1)', `https://app.example.com/${'x'.repeat(2000)}`]) {
    assert.equal(coreAccountDeleteUrl(env({ CORE_ACCOUNT_DELETE_RETURN_TO: bad })), 'https://id.example.com/account/delete?app=notivelo', bad);
  }
});

test('an account created by the shared login: the preview says shared with the core page, and Notivelo refuses to delete it', async () => {
  const acct = newCoreAccount('shared');
  const b = await webLogin(acct.email);
  const userId = (await cookieCall(b, 'GET', '/me')).data.id as string;

  const p = await cookieCall(b, 'GET', '/auth/account/deletion-preview');
  assert.equal(p.status, 200);
  assert.equal(p.data.deleteConfirm, 'shared');
  assert.equal(p.data.sharedDeleteUrl, sharedUrl());
  assert.equal(p.data.reauthUrl, undefined);
  assert.ok(Array.isArray(p.data.deletedWorkspaces)); // what Notivelo's part is, as before

  // Not with a fresh sign-in, a password or a client flag: the account is only deleted at the core.
  await webLogin(acct.email, { ret: '/settings?delete=1', reauth: true, b });
  for (const body of [{}, { password: 'password123' }, { reauthenticated: true }]) {
    const r = await cookieCall(b, 'DELETE', '/auth/account', body);
    assert.equal(r.status, 409);
    assert.equal(r.data.code, 'delete_at_core');
    assert.equal(r.data.deleteConfirm, 'shared');
    assert.equal(r.data.sharedDeleteUrl, sharedUrl());
    assert.match(r.data.error, /deletes the whole account, in every app that uses it/);
  }
  assert.ok(userExists(userId));
  assert.ok(core.accounts.has(acct.sub));
});

test('a password account linked to the shared login is shared too; its password no longer deletes it here', async () => {
  const u = await app.signUp('Lena');
  core.addAccount({ email: u.user.email, name: 'Lena Core' });
  const b = await webLogin(u.user.email);
  assert.equal((await cookieCall(b, 'GET', '/auth/account/deletion-preview')).data.deleteConfirm, 'shared');
  // The password-made session of the same account gets the same answer.
  const viaToken = await app.call('DELETE', '/auth/account', u.token, { password: 'password123' });
  assert.equal(viaToken.status, 409);
  assert.equal(viaToken.data.code, 'delete_at_core');
  assert.ok(userExists(u.user.id));
});

test('local passwords keep the present behaviour: an account not on the shared login deletes with its password', async () => {
  const u = await app.signUp('Paula');
  const p = await app.call('GET', '/auth/account/deletion-preview', u.token);
  assert.equal(p.data.deleteConfirm, 'password');
  assert.equal(p.data.sharedDeleteUrl, undefined);
  assert.equal((await app.call('DELETE', '/auth/account', u.token, { password: 'not-it-at-all' })).status, 401);
  assert.equal((await app.call('DELETE', '/auth/account', u.token, { password: 'password123' })).status, 200);
  assert.equal(userExists(u.user.id), false);
});

test('AUTH_MODE local, and CORE_ACCOUNT_DELETE_APP=off: nobody is sent to the core', async () => {
  const acct = newCoreAccount('modes');
  const b = await webLogin(acct.email);
  process.env.AUTH_MODE = 'local';
  assert.equal((await cookieCall(b, 'GET', '/auth/account/deletion-preview')).data.deleteConfirm, 'password');
  process.env.AUTH_MODE = 'both';
  process.env.CORE_ACCOUNT_DELETE_APP = 'off';
  const p = await cookieCall(b, 'GET', '/auth/account/deletion-preview');
  assert.equal(p.data.deleteConfirm, 'reauth');
  assert.equal(p.data.sharedDeleteUrl, undefined);
  process.env.AUTH_MODE = 'oidc';
  delete process.env.CORE_ACCOUNT_DELETE_APP;
  assert.equal((await cookieCall(b, 'GET', '/auth/account/deletion-preview')).data.deleteConfirm, 'shared');
  // CORE_ACCOUNT_DELETE_RETURN_TO=off: the page without a way back.
  process.env.CORE_ACCOUNT_DELETE_RETURN_TO = 'off';
  assert.equal((await cookieCall(b, 'GET', '/auth/account/deletion-preview')).data.sharedDeleteUrl, sharedUrl(null));
});

test('nothing happens in Notivelo until the core says the account is deleted: a request event is ignored, account.deleted erases', async () => {
  const acct = newCoreAccount('grace');
  const b = await webLogin(acct.email);
  const userId = (await cookieCall(b, 'GET', '/me')).data.id as string;
  const send = (ev: Record<string, unknown>) => core.sendWebhook(`${app.origin}/api/core/webhooks`, SECRET, ev);

  // The 30-day grace period at the core: an event type Notivelo does not know is acknowledged and changes nothing.
  for (const type of ['account.deletion_requested', 'account.deletion_cancelled']) {
    const status = await send(core.webhookEvent({ type, subject: acct.sub }));
    assert.equal(status, 202, type);
    assert.equal(userExists(userId), true, type);
    assert.equal((await cookieCall(b, 'GET', '/me')).status, 200, type);
  }
  assert.equal(Number((db.prepare('SELECT COUNT(*) AS n FROM core_account_deletions WHERE sub = ?').get(acct.sub) as { n: number }).n), 0);

  // The grace period is over: the core deletes the account and tells us. Notivelo's part goes, and it confirms.
  const d = core.addDeletion(acct.sub);
  assert.equal(await send(core.deletionEvent(d)), 202);
  await until(() => !userExists(userId));
  await until(() => core.lifecycle.confirms.some((c) => c.id === d.id && c.status === 200));
  assert.equal((await cookieCall(b, 'GET', '/me')).status, 401);
});

test('shared preview = the erasure: every kind of owned workspace is listed as what the core erasure does with it', async () => {
  const { deletionPreview, deleteAccountWith } = await import('../server/accounts.ts');
  const { withAccountScope } = await import('../server/data/db.ts');
  const me = await app.signUp('Olga');
  const mate = await app.signUp('Mate');
  const adm = await app.signUp('Adm');
  const co = await app.signUp('Co');
  const at = () => new Date().toISOString();
  const ws = (name: string, others: [string, string][] = [], kind?: 'team' | 'personal') => {
    const id = crypto.randomUUID();
    db.prepare('INSERT INTO workspaces (id, name, created_by, created_at) VALUES (?, ?, ?, ?)').run(id, name, me.user.id, at());
    const add = db.prepare('INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)');
    add.run(id, me.user.id, 'owner', at());
    for (const [userId, role] of others) add.run(id, userId, role, at());
    if (kind) map(id, name, kind);
    return id;
  };
  const map = (id: string, name: string, kind: 'team' | 'personal') => {
    db.prepare('DELETE FROM org_workspaces WHERE workspace_id = ?').run(id);
    db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, mapped_by) VALUES (?, ?, ?, ?, ?, 'kept')").run(crypto.randomUUID(), id, name, at(), kind);
  };
  // Not mapped to the core: the local rules, except that an erasure never deletes one others are in (a member takes over).
  db.prepare('DELETE FROM org_workspaces WHERE workspace_id = ?').run(me.wsId);
  const uAlone = me.wsId;
  const uMembers = ws('Unmapped members', [[mate.user.id, 'member']]);
  const uAdmin = ws('Unmapped admin', [[adm.user.id, 'admin']]);
  // Mapped to a team org.
  const tAlone = ws('Team alone', [], 'team');
  const tMembers = ws('Team members', [[mate.user.id, 'member']], 'team');
  const tAdmin = ws('Team admin', [[adm.user.id, 'admin']], 'team');
  const tCoOwner = ws('Team co-owner', [[co.user.id, 'owner']], 'team');
  // Mapped to a personal org.
  const pAlone = ws('Personal alone', [], 'personal');
  const pShared = ws('Personal shared', [[mate.user.id, 'member']], 'personal');

  const ids = (l: { id: string }[] | undefined) => (l ?? []).map((w) => w.id).sort();
  const p = await deletionPreview(me.user.id, { coreErasure: true });
  assert.deepEqual(ids(p.blockedWorkspaces), [tMembers, tAdmin].sort(), 'refused: only owner of a team org others use, admin or not');
  assert.deepEqual(ids(p.closingWorkspaces), [tAlone], 'a team org of one closes; it is not deleted here');
  assert.deepEqual(ids(p.deletedWorkspaces), [uAlone, pAlone].sort());
  assert.deepEqual(
    Object.fromEntries(p.deletedWorkspaces.map((w) => [w.id, w.hasOthers])),
    { [uAlone]: false, [pAlone]: false },
    'an erasure never deletes a workspace others are in',
  );
  assert.deepEqual(
    Object.fromEntries(p.transferredWorkspaces.map((w) => [w.id, w.newOwnerName])),
    { [uAdmin]: 'Adm', [uMembers]: 'Mate' },
    'an admin takes over, else the longest-standing member',
  );
  assert.deepEqual(ids(p.sharedOwnership), [tCoOwner, pShared].sort());

  // Without the option (password and reauth accounts): the local plan, as before, plus hasOthers.
  const local = await deletionPreview(me.user.id);
  assert.equal(local.closingWorkspaces, undefined);
  assert.deepEqual(ids(local.deletedWorkspaces), [uAlone, uMembers, tAlone, tMembers, pAlone, pShared].sort());
  assert.deepEqual(ids(local.transferredWorkspaces), [uAdmin, tAdmin].sort());
  assert.equal(local.deletedWorkspaces.find((w) => w.id === uMembers)!.hasOthers, true);
  assert.equal(local.deletedWorkspaces.find((w) => w.id === uAlone)!.hasOthers, false);

  // The erasure itself does what the shared preview said.
  assert.ok(await withAccountScope(me.user.id, (d) => deleteAccountWith(d, me.user.id, { coreErasure: true })));
  const exists = (id: string) => !!db.prepare('SELECT 1 FROM workspaces WHERE id = ?').get(id);
  const role = (id: string, userId: string) => (db.prepare('SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?').get(id, userId) as { role: string } | undefined)?.role;
  for (const w of p.deletedWorkspaces) assert.equal(exists(w.id), false, `deleted: ${w.name}`);
  for (const w of [...p.blockedWorkspaces!, ...p.closingWorkspaces!, ...p.sharedOwnership, ...p.transferredWorkspaces]) assert.equal(exists(w.id), true, `stays: ${w.name}`);
  assert.equal(role(uAdmin, adm.user.id), 'owner'); // unmapped: handed over locally
  assert.equal(role(tAdmin, adm.user.id), 'admin'); // mapped: never a local handover
  assert.equal(role(tMembers, mate.user.id), 'member');
  assert.equal(userExists(me.user.id), false);
});

test('the route gives an account on the shared login the erasure lists (blockedWorkspaces always present)', async () => {
  const acct = newCoreAccount('lists');
  const b = await webLogin(acct.email);
  const p = (await cookieCall(b, 'GET', '/auth/account/deletion-preview')).data;
  assert.equal(p.deleteConfirm, 'shared');
  assert.ok(Array.isArray(p.blockedWorkspaces));
  assert.ok(Array.isArray(p.closingWorkspaces));
  for (const w of p.deletedWorkspaces) assert.equal(typeof w.hasOthers, 'boolean');
});
