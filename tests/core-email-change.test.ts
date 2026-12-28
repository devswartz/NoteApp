// The address of a core-linked account follows the core (server/identity/users.ts applyCoreEmail, refreshCoreEmail):
// at sign-in from the verified ID token, and on the webhook `account.email_changed` by re-reading
// GET /v1/accounts/{sub} (the event's own data is not used). Only the address changes: never the link (sub), the
// sessions, memberships or roles, except that invitations waiting for the new address are accepted. Nothing is
// stored without a verified, non-empty address from an active account; an address another account holds is never
// taken; and a newcomer who now owns someone's old address gets in only on the core's word that the holder moved.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { Browser, startMockCore, type MockCore } from './fixtures/mockCore.ts';

const PUBLIC = 'http://localhost:5173';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nv-core-email-'));
const KEY_FILE = path.join(tmp, 'notivelo-core.key');
const SECRET_FILE = path.join(tmp, 'core_webhook_secret');
const SECRET = crypto.randomBytes(32).toString('hex');

let core: MockCore;
let app: TestApp;
let db: typeof import('../server/db.ts').db;
let admin: TestUser;

before(async () => {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  fs.writeFileSync(KEY_FILE, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  const jwk = { ...(crypto.createPublicKey(privateKey).export({ format: 'jwk' }) as Record<string, string>), kid: 'notivelo-core-2026-12', alg: 'ES256', use: 'sig' };
  fs.writeFileSync(SECRET_FILE, `${SECRET}\n`);
  process.env.JWT_SECRET ??= crypto.randomBytes(48).toString('hex'); // known here, to sign a link the old way
  core = await startMockCore({ appOrigin: PUBLIC, serviceJwk: jwk, unknownSubEmpty: true });
  Object.assign(process.env, {
    AUTH_MODE: 'both',
    CORE_ISSUER: core.issuer,
    OIDC_CLIENT_ID: core.webClientId,
    OIDC_CLIENT_SECRET: core.webClientSecret,
    OIDC_NATIVE_CLIENT_ID: core.nativeClientId,
    CORE_API_URL: core.coreApi,
    CORE_SERVICE_KEY_FILE: KEY_FILE,
    CORE_WEBHOOK_SECRET_FILE: SECRET_FILE,
  });
  app = await startTestApp();
  db = (await import('../server/db.ts')).db;
  admin = await app.signUp('Admin'); // the first account: instance admin
});
after(async () => {
  await app.close();
  await core.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const addr = (tag: string) => `${tag}-${crypto.randomUUID().slice(0, 8)}@church.example`;
const browserFor = () => new Browser({ [PUBLIC]: app.origin });
async function webLogin(email: string, ret = '/notes') {
  const b = browserFor();
  const done = await b.navigate(`${PUBLIC}/api/auth/oidc/login?return=${encodeURIComponent(ret)}&login_hint=${encodeURIComponent(email)}`, (u) => u === `${PUBLIC}${ret}` || u.startsWith(`${PUBLIC}/login`));
  return { b, finalUrl: done.url };
}
async function me(b: Browser) {
  const res = await b.fetch(`${PUBLIC}/api/me`, { headers: { origin: PUBLIC } });
  return { status: res.status, data: res.status === 200 ? ((await res.json()) as { id: string; email: string }) : null };
}
const hook = (ev: Parameters<MockCore['webhookEvent']>[0]) => core.sendWebhook(`${app.origin}/api/core/webhooks`, SECRET, core.webhookEvent(ev));
const changed = (sub: string, data: Record<string, unknown> = {}, id?: string) => hook({ type: 'account.email_changed', subject: sub, data, ...(id ? { id } : {}) });
const row = (userId: string) => db.prepare('SELECT email, external_sub, email_verified_at FROM users WHERE id = ?').get(userId) as { email: string; external_sub: string | null; email_verified_at: string | null };
const userOfSub = (sub: string) => (db.prepare('SELECT id FROM users WHERE external_sub = ?').get(sub) as { id: string } | undefined)?.id;
const userOfEmail = (email: string) => (db.prepare('SELECT id FROM users WHERE email = ?').get(email) as { id: string } | undefined)?.id;
/** What must not change: the link, every session, every membership and role. */
const state = (userId: string) =>
  JSON.stringify({
    sub: row(userId).external_sub,
    web: db.prepare('SELECT id, revoked_at FROM bff_sessions WHERE user_id = ? ORDER BY id').all(userId),
    refresh: db.prepare('SELECT COUNT(*) AS n FROM refresh_tokens WHERE user_id = ?').get(userId),
    members: db.prepare('SELECT workspace_id, role FROM workspace_members WHERE user_id = ? ORDER BY workspace_id').all(userId),
  });

/** A person who signed in through the core (account created and linked by sub), still signed in on the web. */
async function person(tag: string) {
  const acct = core.addAccount({ email: addr(tag) });
  const { b, finalUrl } = await webLogin(acct.email);
  assert.equal(finalUrl, `${PUBLIC}/notes`);
  const id = (await me(b)).data!.id;
  assert.equal(row(id).external_sub, acct.sub);
  return { acct, b, id, old: acct.email };
}

async function stderrDuring(fn: () => Promise<void>): Promise<string> {
  const real = process.stderr.write.bind(process.stderr);
  let out = '';
  process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    out += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return (real as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stderr.write;
  try {
    await fn();
  } finally {
    process.stderr.write = real;
  }
  return out;
}

test('webhook: the address is re-read from the core (data.email is not used), also on undo; link, sessions, memberships and roles stay', async () => {
  const p = await person('hook');
  // In a team as a viewer, to see that no role moves.
  assert.equal((await app.call('POST', `/workspaces/${admin.wsId}/members`, admin.token, { email: p.old, role: 'viewer' })).data.status, 'added');
  const before = state(p.id);
  const next = addr('hook-new');
  p.acct.email = next;
  assert.equal(await changed(p.acct.sub, { email: 'someone-else@church.example', account_version: 7, email_verified: true }), 200);
  assert.equal(row(p.id).email, next);
  assert.ok(row(p.id).email_verified_at);
  assert.equal(state(p.id), before, 'nothing but the address changed');
  const still = await me(p.b);
  assert.equal(still.status, 200, 'the web session carries on');
  assert.equal(still.data!.email, next);
  assert.equal((await app.call('GET', '/me', core.accessToken(p.acct))).data.id, p.id, 'a native token still finds the same account');

  // No data at all (a redacted event) works the same; so does the undo.
  const third = addr('hook-third');
  p.acct.email = third;
  assert.equal(await changed(p.acct.sub), 200);
  assert.equal(row(p.id).email, third);
  p.acct.email = p.old;
  assert.equal(await changed(p.acct.sub, { undo: true }), 200);
  assert.equal(row(p.id).email, p.old);
  assert.equal(state(p.id), before);
  // A sub we do not know: acknowledged, nothing created.
  const users = db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number };
  assert.equal(await changed(crypto.randomUUID()), 200);
  assert.deepEqual(db.prepare('SELECT COUNT(*) AS n FROM users').get(), users);
});

test('sign-in: a changed address arrives with the verified ID token; a native access token (no email) changes nothing', async () => {
  const p = await person('signin');
  const before = state(p.id);
  const next = addr('signin-new');
  p.acct.email = next;
  assert.equal((await app.call('GET', '/me', core.accessToken(p.acct))).data.email, p.old, 'access tokens carry no address');
  const again = await webLogin(next);
  assert.equal(again.finalUrl, `${PUBLIC}/notes`);
  const m = await me(again.b);
  assert.equal(m.data!.id, p.id, 'the same account');
  assert.equal(m.data!.email, next);
  assert.equal(JSON.parse(state(p.id)).sub, JSON.parse(before).sub);
  assert.deepEqual(JSON.parse(state(p.id)).members, JSON.parse(before).members);
  assert.equal((await me(p.b)).status, 200, 'the earlier session carries on');
  // Unverified at the core: the sign-in works, the address is not stored.
  p.acct.email = addr('signin-unverified');
  p.acct.email_verified = false;
  const third = await webLogin(p.acct.email);
  assert.equal((await me(third.b)).data!.email, next);
});

test('never stored: an unverified address, no address in the answer (no email scope), an account that is not active', async () => {
  const p = await person('never');
  p.acct.email = addr('never-unverified');
  p.acct.email_verified = false;
  assert.equal(await changed(p.acct.sub, { email: p.acct.email, email_verified: true }), 200);
  assert.equal(row(p.id).email, p.old);

  p.acct.email_verified = true;
  p.acct.email = ''; // what a client without core:members.email gets: no email field
  assert.equal(await changed(p.acct.sub, { email: 'in-the-event@church.example' }), 200);
  assert.equal(row(p.id).email, p.old, 'an empty address is never written, and the event address is not used');

  p.acct.email = addr('never-suspended');
  p.acct.status = 'suspended';
  assert.equal(await changed(p.acct.sub), 200);
  assert.equal(row(p.id).email, p.old);
  // The directory and the service token were not disturbed by any of it.
  assert.equal((await app.call('GET', '/me', admin.token)).status, 200);
});

test('the core cannot be asked: 503 so the core sends the event again; a refused read (403) is acknowledged and not retried', async () => {
  const p = await person('retry');
  const next = addr('retry-new');
  p.acct.email = next;
  const id = `evt_${crypto.randomBytes(10).toString('hex')}`;
  core.failAccounts.status = 500;
  try {
    assert.equal(await changed(p.acct.sub, {}, id), 503);
    assert.equal(row(p.id).email, p.old);
    core.failAccounts.status = 403;
    assert.equal(await changed(p.acct.sub), 200, 'a missing scope fails the same way every time: no retry');
    assert.equal(row(p.id).email, p.old);
  } finally {
    core.failAccounts.status = 0;
  }
  assert.equal(await changed(p.acct.sub, {}, id), 200, 'the retry of the same event is handled');
  assert.equal(row(p.id).email, next);
});

test('another account holds the new address: both stay as they are, one log line with the two ids and no address', async () => {
  const p = await person('held');
  const other = await app.signUp('Holder');
  const before = state(p.id);
  const otherBefore = JSON.stringify(row(other.user.id));
  p.acct.email = other.user.email;
  const logged = await stderrDuring(async () => {
    assert.equal(await changed(p.acct.sub), 200);
  });
  assert.equal(row(p.id).email, p.old);
  assert.equal(state(p.id), before);
  assert.equal(JSON.stringify(row(other.user.id)), otherBefore);
  assert.equal((await app.call('GET', '/me', other.token)).status, 200);
  const lines = logged.split('\n').filter((l) => l.includes('another account holds the address'));
  assert.equal(lines.length, 1, logged);
  assert.ok(lines[0].includes(p.id) && lines[0].includes(other.user.id));
  for (const secret of [p.old, other.user.email, p.acct.sub]) assert.equal(lines[0].includes(secret), false);
  // Signing in changes nothing either, and still works.
  const again = await webLogin(p.acct.email);
  assert.equal((await me(again.b)).data!.id, p.id);
  assert.equal(row(p.id).email, p.old);
});

test('an invitation sent to the new address is accepted when the address arrives; no other membership or role changes', async () => {
  const p = await person('invite');
  const owner = await app.signUp('Inviter');
  const next = addr('invite-new');
  const inv = await app.call('POST', `/workspaces/${owner.wsId}/members`, owner.token, { email: next, role: 'member' });
  assert.equal(inv.data.status, 'invited', 'not recognised yet: a pending invitation');
  const before = JSON.parse(state(p.id));
  p.acct.email = next;
  assert.equal(await changed(p.acct.sub), 200);
  const after = JSON.parse(state(p.id));
  assert.deepEqual(after.members, [...before.members, { workspace_id: owner.wsId, role: 'member' }].sort((a, b) => (a.workspace_id < b.workspace_id ? -1 : 1)));
  assert.equal(after.sub, before.sub);
  assert.deepEqual(after.web, before.web);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM workspace_invites WHERE email = ?').get(next) as { n: number }).n, 0);
});

test('a newcomer with the old address: let in only on the core’s word that the holder moved; otherwise the 409 stays', async () => {
  const p = await person('moved');
  const newcomer = core.addAccount({ email: p.old }); // the core gave the old address to someone new
  const refused = async (why: string) => {
    const r = await webLogin(p.old);
    assert.equal(r.finalUrl, `${PUBLIC}/login?error=account_link_conflict`, why);
    assert.equal(userOfSub(newcomer.sub), undefined, `${why}: no account created`);
    assert.equal(row(p.id).email, p.old, `${why}: the holder keeps the address`);
  };
  // Each of these is a guess, not the core's word. The holder's address at the core differs from the first on.
  p.acct.email = '';
  await refused('no address in the answer');
  p.acct.email = addr('moved-new');
  p.acct.email_verified = false;
  await refused('the new address is not verified');
  p.acct.email_verified = true;
  p.acct.status = 'suspended';
  await refused('the holder is not active');
  p.acct.status = 'active';
  core.failAccounts.status = 500;
  try {
    await refused('the core could not be asked');
  } finally {
    core.failAccounts.status = 0;
  }
  const holderBefore = state(p.id);
  const ok = await webLogin(p.old);
  assert.equal(ok.finalUrl, `${PUBLIC}/notes`);
  const n = await me(ok.b);
  assert.notEqual(n.data!.id, p.id, 'a new account, not the holder’s');
  assert.equal(n.data!.email, p.old);
  assert.equal(userOfSub(newcomer.sub), n.data!.id);
  assert.equal(row(p.id).email, p.acct.email, 'the holder moved to its current address');
  assert.equal(state(p.id), holderBefore, 'and kept its link, sessions and memberships');
  assert.equal((await me(p.b)).data!.id, p.id);
});

test('a real conflict stays: the holder still has the address at the core', async () => {
  const p = await person('real');
  // Same address, another sub, and the holder has not moved.
  const { resolveCoreUser } = await import('../server/identity/users.ts');
  await assert.rejects(resolveCoreUser({ sub: crypto.randomUUID(), email: p.old, emailVerified: true, name: 'X' }), (e: { status?: number; code?: string }) => e.status === 409);
  assert.equal(userOfEmail(p.old), p.id);
});

test('password-reset links are bound to the address: a link mailed to the old address ends with the change', async () => {
  const { signResetToken } = await import('../server/auth.ts');
  const jwt = (await import('jsonwebtoken')).default;
  const hashOf = (id: string) => (db.prepare('SELECT password_hash FROM users WHERE id = ?').get(id) as { password_hash: string }).password_hash;
  const reset = (token: string, password: string) => app.call('POST', '/auth/reset', undefined, { token, password });
  const EXPIRED = 'This reset link is invalid or has expired. Ask for a new one.';

  const p = await person('reset');
  const hash = hashOf(p.id);
  const oldLink = signResetToken(p.id, hash, p.old); // what POST /auth/forgot mails to the old address
  const next = addr('reset-new');
  p.acct.email = next;
  assert.equal(await changed(p.acct.sub), 200);
  const before = state(p.id);
  const refused = await reset(oldLink, 'password456');
  assert.equal(refused.status, 400);
  assert.equal(refused.data.error, EXPIRED);
  assert.equal(hashOf(p.id), hash, 'the password is unchanged');
  assert.equal(state(p.id), before, 'sessions kept');
  assert.equal((await me(p.b)).status, 200);
  assert.equal((await app.call('POST', '/auth/login', undefined, { email: next, password: 'password456' })).status, 401);

  // A fresh link, for the new address, works.
  assert.equal((await reset(signResetToken(p.id, hashOf(p.id), next), 'password789')).status, 200);
  assert.equal((await app.call('POST', '/auth/login', undefined, { email: next, password: 'password789' })).status, 200);

  // No address change: a reset works as before, once.
  const plain = await app.signUp('Plain Reset');
  const link = signResetToken(plain.user.id, hashOf(plain.user.id), plain.user.email.toUpperCase()); // case does not matter
  assert.equal((await reset(link, 'password456')).status, 200);
  assert.equal((await app.call('POST', '/auth/login', undefined, { email: plain.user.email, password: 'password456' })).status, 200);
  assert.equal((await reset(link, 'password000')).status, 400, 'a link works once');

  // A link signed the old way (password hash only): the usual answer, not a 500.
  const oldStyle = (id: string) =>
    jwt.sign({ sub: id, typ: 'reset', pwf: crypto.createHash('sha256').update(hashOf(id)).digest('base64url').slice(0, 16) }, process.env.JWT_SECRET!, { expiresIn: 3600 });
  for (const token of [oldStyle(plain.user.id), jwt.sign({ sub: plain.user.id, typ: 'reset' }, process.env.JWT_SECRET!, { expiresIn: 3600 })]) {
    const r = await reset(token, 'password111');
    assert.equal(r.status, 400);
    assert.equal(r.data.error, EXPIRED);
  }
  assert.equal((await app.call('POST', '/auth/login', undefined, { email: plain.user.email, password: 'password456' })).status, 200);
});

test('shadow/core: the event goes through the inbox; a failed read is retried by the inbox’s own backoff', async () => {
  const p = await person('inbox');
  const next = addr('inbox-new');
  p.acct.email = next;
  const before = state(p.id);
  const { processInbox } = await import('../server/identity/webhookInbox.ts');
  const ev = (id: string) => db.prepare('SELECT status, attempts FROM core_webhook_events WHERE id = ?').get(id) as { status: string; attempts: number } | undefined;
  const until = async (fn: () => boolean) => {
    const end = Date.now() + 5000;
    while (!fn()) {
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  process.env.AUTH_MODE = 'oidc';
  try {
    assert.equal((await app.call('PUT', '/admin/workspace-authority', admin.token, { mode: 'shadow' })).status, 200);
    const id = `evt_${crypto.randomBytes(10).toString('hex')}`;
    core.failAccounts.status = 500;
    assert.equal(await changed(p.acct.sub, {}, id), 202);
    await until(() => ev(id)?.attempts === 1);
    assert.equal(ev(id)!.status, 'received', 'kept for another try');
    assert.equal(row(p.id).email, p.old);
    core.failAccounts.status = 0;
    db.prepare('UPDATE core_webhook_events SET next_attempt_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), id);
    await processInbox();
    await until(() => ev(id)?.status === 'applied');
    assert.equal(row(p.id).email, next);
    assert.equal(state(p.id), before);
  } finally {
    core.failAccounts.status = 0;
    await app.call('PUT', '/admin/workspace-authority', admin.token, { mode: null });
    process.env.AUTH_MODE = 'both';
  }
});
