// AUTH_MODE=oidc: browsers still on a local (pre-cutover) sign-in are moved onto the web session cookie, which the
// suite modules' BFFs verify (docs/combined-app/session-verify.md "Local sign-ins after the cutover"). The server marks
// their refreshes; native apps and the other shells are never marked. Also: the suite's sign-in link
// (/api/auth/oidc/login?return=/x/<app>/) ends on that module with a session cookie, and silent=1 works without core
// writes. The client's guards (src/lib/authMigration.ts) are unit-tested at the end.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startTestApp, type TestApp } from './helpers/app.ts';
import { Browser, startMockCore, type MockCore } from './fixtures/mockCore.ts';
import { mayTryMigration } from '../src/lib/authMigration.ts';

const PUBLIC = 'http://localhost:5173'; // PUBLIC_URL outside production
let core: MockCore;
let app: TestApp;

before(async () => {
  core = await startMockCore({ appOrigin: PUBLIC });
  Object.assign(process.env, {
    AUTH_MODE: 'both',
    CORE_ISSUER: core.issuer,
    OIDC_CLIENT_ID: core.webClientId,
    OIDC_CLIENT_SECRET: core.webClientSecret,
    OIDC_NATIVE_CLIENT_ID: core.nativeClientId,
    OIDC_PROVIDER_NAME: 'Church Platform',
  });
  app = await startTestApp();
});
after(async () => {
  await app.close();
  await core.close();
});

async function refresh(refreshToken: string, headers: Record<string, string> = {}) {
  const res = await fetch(`${app.origin}/api/auth/refresh`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ refreshToken }),
  });
  return { status: res.status, data: (await res.json()) as { refreshToken: string; accessToken: string; migrate?: string; user: { id: string } } };
}

test('oidc mode: a web refresh of a local sign-in is marked migrate=oidc; it still works, and so does the access token', async () => {
  const u = await app.signUp('Wendy');
  // AUTH_MODE=both: no mark (passwords still work, nothing to move).
  const before = await refresh(u.refreshToken, { origin: PUBLIC, 'user-agent': 'Mozilla/5.0 (Macintosh) Safari/605' });
  assert.equal(before.status, 200);
  assert.equal(before.data.migrate, undefined);
  process.env.AUTH_MODE = 'oidc';
  try {
    const r = await refresh(before.data.refreshToken, { origin: PUBLIC, 'user-agent': 'Mozilla/5.0 (Macintosh) Safari/605' });
    assert.equal(r.status, 200, 'never a forced sign-out');
    assert.equal(r.data.migrate, 'oidc');
    assert.equal(r.data.user.id, u.user.id);
    assert.equal((await app.call('GET', '/me', r.data.accessToken)).status, 200, 'the local sign-in keeps working until the client moves');
    // The client's switch: once it has a web session it ends the local sign-in (POST /auth/logout).
    assert.equal((await app.call('POST', '/auth/logout', undefined, { refreshToken: r.data.refreshToken })).status, 200);
    assert.equal((await refresh(r.data.refreshToken, { origin: PUBLIC })).status, 401);
  } finally {
    process.env.AUTH_MODE = 'both';
  }
});

test('oidc mode: native apps, Capacitor and the old Tauri shells keep their tokens, unmarked', async () => {
  const clients: Record<string, string>[] = [
    { 'user-agent': 'notivelo-core/1.99.300 (macos)' },
    { 'user-agent': 'notivelo-core/1.99.300 (ios)', origin: PUBLIC },
    { origin: 'capacitor://localhost' },
    { origin: 'https://localhost' },
    { origin: 'tauri://localhost' },
    { origin: 'http://tauri.localhost' },
  ];
  const users = [];
  for (let i = 0; i < clients.length; i++) users.push(await app.signUp(`Nat${i}`)); // signed in before the cutover
  process.env.AUTH_MODE = 'oidc';
  try {
    for (const [i, headers] of clients.entries()) {
      const r = await refresh(users[i].refreshToken, headers);
      assert.equal(r.status, 200, JSON.stringify(headers));
      assert.equal(r.data.migrate, undefined, JSON.stringify(headers));
    }
  } finally {
    process.env.AUTH_MODE = 'both';
  }
});

test("the suite's sign-in link: return=/x/<app>/ ends on that module with a web session cookie", async () => {
  process.env.AUTH_MODE = 'oidc';
  try {
    const acct = core.addAccount({ email: `sx-${crypto.randomUUID().slice(0, 8)}@church.example` });
    const b = new Browser({ [PUBLIC]: app.origin });
    const done = await b.navigate(
      `${PUBLIC}/api/auth/oidc/login?return=${encodeURIComponent('/x/sheets/')}&login_hint=${encodeURIComponent(acct.email)}`,
      (u) => u === `${PUBLIC}/x/sheets/` || u.startsWith(`${PUBLIC}/login`),
    );
    assert.equal(done.url, `${PUBLIC}/x/sheets/`);
    assert.ok(b.cookies(PUBLIC).get('nv_session'), 'web session cookie set');
    const me = await b.fetch(`${PUBLIC}/api/me`, {});
    assert.equal(me.status, 200);
  } finally {
    process.env.AUTH_MODE = 'both';
  }
});

test('silent=1 asks the core for prompt=none even without core writes (the migration path)', async () => {
  const res = await fetch(`${app.origin}/api/auth/oidc/login?silent=1&return=${encodeURIComponent('/w/abc')}`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  const to = new URL(res.headers.get('location')!);
  assert.equal(to.searchParams.get('prompt'), 'none');
  const plain = await fetch(`${app.origin}/api/auth/oidc/login?return=%2F`, { redirect: 'manual' });
  assert.notEqual(new URL(plain.headers.get('location')!).searchParams.get('prompt'), 'none');
});

test('silent sign-in (the migration): back on the same page with a web session, silently or through the normal sign-in', async () => {
  process.env.AUTH_MODE = 'oidc';
  try {
    const acct = core.addAccount({ email: `sm-${crypto.randomUUID().slice(0, 8)}@church.example` });
    const b = new Browser({ [PUBLIC]: app.origin });
    // The browser already has a session at the core (as after the suite's own sign-in); no hint, like the client sends.
    await b.navigate(`${PUBLIC}/api/auth/oidc/login?return=%2Fnotes&login_hint=${encodeURIComponent(acct.email)}`, (u) => u === `${PUBLIC}/notes` || u.startsWith(`${PUBLIC}/login`));
    b.cookies(PUBLIC).delete('nv_session'); // this tab had none: it ran on a local token
    assert.equal((await b.fetch(`${PUBLIC}/api/me`, {})).status, 401);
    const done = await b.navigate(
      `${PUBLIC}/api/auth/oidc/login?silent=1&return=${encodeURIComponent('/w/x/sheets')}`,
      (u) => u === `${PUBLIC}/w/x/sheets` || u.startsWith(`${PUBLIC}/login`),
    );
    assert.equal(done.url, `${PUBLIC}/w/x/sheets`, 'no error page, no loop');
    assert.equal((await b.fetch(`${PUBLIC}/api/me`, {})).status, 200);
  } finally {
    process.env.AUTH_MODE = 'both';
  }
});

test('client guards: app start tries every 10 minutes, 3 times a day; a module 401 once a minute', () => {
  const t0 = 1_800_000_000_000;
  let r = mayTryMigration('boot', null, t0);
  assert.equal(r.ok, true);
  assert.deepEqual(r.next, { n: 1, first: t0, last: t0 });
  assert.equal(mayTryMigration('boot', r.next, t0 + 60_000).ok, false, 'no loop on the return from the core');
  assert.equal(mayTryMigration('module', r.next, t0 + 30_000).ok, false);
  assert.equal(mayTryMigration('module', r.next, t0 + 60_000).ok, true);
  r = mayTryMigration('boot', r.next, t0 + 600_000);
  assert.equal(r.ok, true);
  r = mayTryMigration('boot', r.next, t0 + 1_200_000);
  assert.equal(r.ok, true);
  assert.equal(r.next.n, 3);
  assert.equal(mayTryMigration('boot', r.next, t0 + 3_600_000).ok, false, 'gave up for the day');
  assert.equal(mayTryMigration('boot', r.next, t0 + 86_400_000).ok, true, 'a new day');
  assert.equal(mayTryMigration('boot', { n: NaN, first: 0, last: 0 } as never, t0).ok, true, 'junk in storage');
  assert.equal(mayTryMigration('boot', { n: 0, first: t0 + 1e9, last: t0 + 1e9 }, t0).ok, true, 'clock went back');
});
