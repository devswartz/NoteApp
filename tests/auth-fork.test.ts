// POST /auth/fork: a new app imports another app's sign-in as a NEW, independent token family
// (docs/rewrite/final-release-plan.md §5.4 step 3). The old family is left alone.
import { before, after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type TestApp } from './helpers/app.ts';
import { resetRateLimits } from '../server/ratelimit.ts';

let app: TestApp;
before(async () => {
  app = await startTestApp();
});
after(() => app.close());
beforeEach(() => {
  resetRateLimits();
  delete process.env.AUTH_MODE;
});

const NATIVE_UA = 'notivelo-core/2.0.0 (windows)';
const TAURI_WINDOWS = 'http://tauri.localhost';

async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${app.origin}/api${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, data: (await res.json().catch(() => null)) as Record<string, any> };
}
const fork = (refreshToken: unknown, ua = NATIVE_UA) => post('/auth/fork', { refreshToken }, { 'user-agent': ua });
const refresh = (refreshToken: string) => post('/auth/refresh', { refreshToken });

/** Sign in as the old Tauri Windows app would. */
async function oldAppSession(name: string) {
  const u = await app.signUp(name);
  const r = await post('/auth/login', { email: u.user.email, password: 'password123' }, { origin: TAURI_WINDOWS });
  assert.equal(r.status, 200);
  return { user: u.user, refreshToken: r.data.refreshToken as string };
}

async function familyOf(token: string) {
  const { db } = await import('../server/db.ts');
  const crypto = await import('node:crypto');
  const h = crypto.createHash('sha256').update(token).digest('hex');
  return db.prepare('SELECT family_id, user_agent, used_at, revoked_at FROM refresh_tokens WHERE token_hash = ?').get(h) as {
    family_id: string;
    user_agent: string;
    used_at: string | null;
    revoked_at: string | null;
  };
}

test('fork returns a new, independent sign-in; the old token is untouched and still refreshes', async () => {
  const old = await oldAppSession('Fay');
  const before = await familyOf(old.refreshToken);
  const f = await fork(old.refreshToken);
  assert.equal(f.status, 200);
  assert.ok(f.data.accessToken && f.data.refreshToken && f.data.expiresIn && f.data.fileKey);
  assert.equal(f.data.user.id, old.user.id);
  assert.notEqual(f.data.refreshToken, old.refreshToken);
  assert.equal((await app.call('GET', '/me', f.data.accessToken)).data.id, old.user.id);

  const forked = await familyOf(f.data.refreshToken);
  assert.notEqual(forked.family_id, before.family_id, 'a new family');
  assert.match(forked.user_agent, /^\[native\] notivelo-core\//, 'tagged with the new client kind');
  assert.deepEqual(await familyOf(old.refreshToken), before, 'old token not rotated, used or revoked');

  // Both apps keep refreshing independently.
  const o1 = await refresh(old.refreshToken);
  assert.equal(o1.status, 200, 'old app still refreshes');
  const n1 = await refresh(f.data.refreshToken);
  assert.equal(n1.status, 200, 'new app refreshes');
  // Signing out of one leaves the other signed in.
  assert.equal((await post('/auth/logout', { refreshToken: o1.data.refreshToken })).status, 200);
  assert.equal((await refresh(n1.data.refreshToken)).status, 200, 'forked sign-in survives the old app signing out');
});

test('the fork shows in admin clients7d as the native kind', async () => {
  const { withSystemScope } = await import('../server/data/db.ts');
  const adminRepo = await import('../server/data/admin/repo.ts');
  const since = new Date(Date.now() - 864e5).toISOString();
  const count = () => withSystemScope('test', (db) => adminRepo.clientUse(db, since));
  const old = await oldAppSession('Gus');
  const before = await count();
  assert.equal((await fork(old.refreshToken)).status, 200);
  const after = await count();
  assert.equal(after.native.refreshes, before.native.refreshes + 1);
  assert.equal(after['tauri-windows'].refreshes, before['tauri-windows'].refreshes, 'nothing new for the old app');
});

test('revoked, expired, unknown and malformed tokens are refused (401)', async () => {
  const old = await oldAppSession('Hal');
  assert.equal((await post('/auth/logout', { refreshToken: old.refreshToken })).status, 200);
  assert.equal((await fork(old.refreshToken)).status, 401, 'revoked');

  const exp = await oldAppSession('Ida');
  const { db } = await import('../server/db.ts');
  db.prepare('UPDATE refresh_tokens SET expires_at = ? WHERE family_id = ?').run(new Date(Date.now() - 1000).toISOString(), (await familyOf(exp.refreshToken)).family_id);
  assert.equal((await fork(exp.refreshToken)).status, 401, 'expired');

  for (const t of ['nope', '', 42, null, 'x'.repeat(5000)]) assert.equal((await fork(t)).status, 401, `garbage ${String(t).slice(0, 10)}`);
});

test('a token rotated long ago is refused without revoking the old app; within the grace window it forks', async () => {
  const old = await oldAppSession('Jo');
  const r1 = await refresh(old.refreshToken);
  // Just rotated (the old app refreshed a moment ago): still forks.
  assert.equal((await fork(old.refreshToken)).status, 200, 'inside grace');
  const { db } = await import('../server/db.ts');
  db.prepare('UPDATE refresh_tokens SET used_at = ? WHERE token_hash = (SELECT token_hash FROM refresh_tokens WHERE family_id = ? AND used_at IS NOT NULL)').run(
    new Date(Date.now() - 300_000).toISOString(),
    (await familyOf(old.refreshToken)).family_id,
  );
  assert.equal((await fork(old.refreshToken)).status, 401, 'stale');
  assert.equal((await refresh(r1.data.refreshToken)).status, 200, 'the old app is not signed out by a stale fork');
});

test('fork works in AUTH_MODE local, both and oidc (it only continues an existing sign-in)', async () => {
  for (const mode of ['local', 'both', 'oidc']) {
    process.env.AUTH_MODE = 'local';
    const old = await oldAppSession(`Kim ${mode}`);
    process.env.AUTH_MODE = mode;
    const f = await fork(old.refreshToken);
    assert.equal(f.status, 200, mode);
    assert.equal((await refresh(f.data.refreshToken)).status, 200, mode);
  }
});

test('rate limited per user (always) and per IP (behind the proxy)', async () => {
  const old = await oldAppSession('Lou');
  for (let i = 0; i < 5; i++) assert.equal((await fork(old.refreshToken)).status, 200, `fork ${i + 1}`);
  const r = await fork(old.refreshToken);
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers.get('retry-after')) > 0);
  assert.equal((await refresh(old.refreshToken)).status, 200, 'the old app is unaffected');

  resetRateLimits();
  process.env.TRUST_PROXY_HEADER = 'cf';
  try {
    const ip = { 'cf-connecting-ip': '203.0.113.9', 'user-agent': NATIVE_UA };
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await post('/auth/fork', { refreshToken: 'nope' }, ip)).status);
    assert.deepEqual(codes, [...Array(10).fill(401), 429], 'ten per IP, then refused');
  } finally {
    delete process.env.TRUST_PROXY_HEADER;
  }
});

test('the fork never logs the token', async () => {
  const old = await oldAppSession('May');
  const writes: string[] = [];
  const orig = process.stdout.write.bind(process.stdout);
  const origErr = process.stderr.write.bind(process.stderr);
  (process.stdout as any).write = (s: any, ...a: any[]) => (writes.push(String(s)), orig(s, ...a));
  (process.stderr as any).write = (s: any, ...a: any[]) => (writes.push(String(s)), origErr(s, ...a));
  let f;
  try {
    f = await fork(old.refreshToken);
  } finally {
    (process.stdout as any).write = orig;
    (process.stderr as any).write = origErr;
  }
  assert.equal(f.status, 200);
  const all = writes.join('');
  assert.ok(!all.includes(old.refreshToken) && !all.includes(f.data.refreshToken), 'no token in the log');
});
