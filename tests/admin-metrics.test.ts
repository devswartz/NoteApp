// GET /api/admin/metrics (server/routes/metrics.ts, docs/api/admin-metrics.md): only a core client_credentials token
// with scope notivelo:metrics.read is accepted; user tokens, the web session cookie, a wrong aud, scope or client are
// refused. Aggregates only, no PII. Against the mock core (tests/fixtures/mockCore.ts).
import { before, after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { startTestApp, type TestApp } from './helpers/app.ts';
import { Browser, startMockCore, type MockCore } from './fixtures/mockCore.ts';

const PUBLIC = 'http://localhost:5173'; // PUBLIC_URL outside production
const CLIENT = 'stavro-admin-metrics';
let core: MockCore;
let app: TestApp;
let resetRateLimits: () => void;
let db: typeof import('../server/db.ts').db;
let activity: typeof import('../server/metrics/activity.ts');
let metricsAuth: typeof import('../server/identity/metricsAuth.ts');
let routes: typeof import('../server/routes/metrics.ts');

before(async () => {
  core = await startMockCore({ appOrigin: PUBLIC });
  Object.assign(process.env, {
    AUTH_MODE: 'both',
    CORE_ISSUER: core.issuer,
    OIDC_CLIENT_ID: core.webClientId,
    OIDC_CLIENT_SECRET: core.webClientSecret,
    OIDC_NATIVE_CLIENT_ID: core.nativeClientId,
    OIDC_AUDIENCE: core.audience,
    METRICS_API: 'on',
    METRICS_CLIENT_IDS: `${CLIENT}, other-allowed`,
  });
  app = await startTestApp();
  resetRateLimits = (await import('../server/ratelimit.ts')).resetRateLimits;
  db = (await import('../server/db.ts')).db;
  activity = await import('../server/metrics/activity.ts');
  metricsAuth = await import('../server/identity/metricsAuth.ts');
  routes = await import('../server/routes/metrics.ts');
});
after(async () => {
  await app.close();
  await core.close();
});
beforeEach(() => {
  resetRateLimits();
  process.env.METRICS_API = 'on';
});

/** A service token as the core issues it for client_credentials: sub = client_id, no sid, aud = the API resource. */
function serviceToken(over: Record<string, unknown> = {}, typ: string | null = 'at+jwt', expiresIn = 300) {
  return core.sign({ sub: CLIENT, client_id: CLIENT, aud: core.audience, scope: 'notivelo:metrics.read', ...over }, { ...(typ ? { typ } : {}), expiresIn });
}

async function metrics(headers: Record<string, string> = {}) {
  const res = await fetch(`${app.origin}/api/admin/metrics`, { headers });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null, headers: res.headers };
}
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

test('a core service token with notivelo:metrics.read gets the aggregates', async () => {
  const alice = await app.signUp('Alice Metrics');
  const r = await metrics(bearer(serviceToken()));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const m = r.data;
  assert.ok(!Number.isNaN(Date.parse(m.generated_at)));
  assert.equal(typeof m.version, 'string');
  assert.equal(m.signups_daily.length, 90);
  const today = new Date().toISOString().slice(0, 10);
  assert.equal(m.signups_daily.at(-1).date, today);
  assert.ok(m.signups_daily.at(-1).count >= 1);
  for (let i = 1; i < 90; i++) assert.ok(m.signups_daily[i - 1].date < m.signups_daily[i].date, 'oldest first, one per day');
  assert.equal(m.active_users.dau_daily.length, 90);
  for (const k of ['dau', 'wau', 'mau']) assert.equal(typeof m.active_users[k], 'number');
  assert.ok(m.content.users >= 1);
  assert.ok(m.content.workspaces.total >= 1);
  assert.equal(m.content.workspaces.total, m.content.workspaces.team + m.content.workspaces.personal);
  assert.ok(m.content.workspaces.personal >= 1, 'a sign-up workspace with one member is personal');
  for (const k of ['notebooks', 'sections', 'pages']) assert.equal(typeof m.content[k], 'number');
  assert.equal(typeof m.content.tasks.open, 'number');
  assert.equal(typeof m.content.tasks.done, 'number');
  for (const t of ['pages', 'tasks']) for (const d of ['d1', 'd7', 'd30']) assert.equal(typeof m.content.created[t][d], 'number');
  // No PII: no email, name, user id or workspace id/name anywhere in the body.
  const raw = JSON.stringify(m);
  for (const s of [alice.user.email, alice.user.name, alice.user.id, alice.wsId, "Alice's Space", '@']) assert.ok(!raw.includes(s), `body leaks ${s}`);
});

test('content counts follow pages and tasks', async () => {
  const was = (await metrics(bearer(serviceToken()))).data.content;
  const u = await app.signUp('Counter');
  const tree = await app.call('GET', `/workspaces/${u.wsId}/tree`, u.token);
  assert.equal(tree.status, 200);
  const t = await app.call('POST', `/workspaces/${u.wsId}/tasks`, u.token, { title: 'Count me' });
  assert.ok(t.status === 200 || t.status === 201, JSON.stringify(t.data));
  resetRateLimits();
  const now = (await metrics(bearer(serviceToken()))).data.content;
  assert.equal(now.users, was.users + 1);
  assert.ok(now.tasks.open >= was.tasks.open + 1);
  assert.ok(now.created.tasks.d1 >= was.created.tasks.d1 + 1);
  assert.ok(now.pages >= was.pages, 'sign-up seeds pages');
});

test('DAU: an authenticated request records the user once per UTC day, as a hash', async () => {
  const u = await app.signUp('Daily User');
  for (let i = 0; i < 3; i++) assert.equal((await app.call('GET', '/me', u.token)).status, 200);
  const today = activity.utcDay();
  const hash = activity.userHash(u.user.id);
  let rows: { day: string; user_hash: string }[] = [];
  for (let i = 0; i < 50 && !rows.length; i++) {
    rows = db.prepare('SELECT day, user_hash FROM user_activity_days WHERE user_hash = ?').all(hash) as typeof rows;
    if (!rows.length) await new Promise((r) => setTimeout(r, 20));
  }
  assert.deepEqual(rows, [{ day: today, user_hash: hash }]);
  assert.notEqual(hash, u.user.id);
  assert.ok(!(db.prepare('SELECT 1 FROM user_activity_days WHERE user_hash = ?').get(u.user.id)), 'never the raw id');
  const m = (await metrics(bearer(serviceToken()))).data;
  assert.ok(m.active_users.dau >= 1);
  assert.ok(m.active_users.wau >= m.active_users.dau);
  assert.ok(m.active_users.mau >= m.active_users.wau);
  assert.equal(m.active_users.dau_daily.at(-1).count, m.active_users.dau);
  assert.ok(m.active_users.tracked_since <= today);
});

test('activity: windows, the 90-day series and pruning after 400 days', async () => {
  const day = (n: number) => activity.utcDay(Date.now() - n * 864e5);
  const ins = db.prepare('INSERT OR IGNORE INTO user_activity_days (day, user_hash) VALUES (?, ?)');
  ins.run(day(3), 'h-window-a'); // in wau and mau
  ins.run(day(3), 'h-window-b');
  ins.run(day(20), 'h-window-a'); // mau only; same person
  ins.run(day(20), 'h-window-c');
  ins.run(day(500), 'h-old');
  const m = await routes.buildMetrics();
  const d3 = m.active_users.dau_daily.find((x: { date: string }) => x.date === day(3));
  assert.ok(d3 && d3.count >= 2);
  assert.ok(m.active_users.mau >= m.active_users.wau + 1, 'h-window-c counts in MAU only');
  assert.equal(m.active_users.tracked_since, day(500));
  await activity.pruneActivity();
  assert.ok(!db.prepare("SELECT 1 FROM user_activity_days WHERE user_hash = 'h-old'").get(), 'older than 400 days: gone');
  assert.ok(db.prepare("SELECT 1 FROM user_activity_days WHERE user_hash = 'h-window-c'").get(), 'recent days stay');
});

test('lastDays: 90 UTC days ending today, oldest first', () => {
  const now = Date.parse('2026-03-01T23:30:00Z');
  const days = routes.lastDays(90, now);
  assert.equal(days.length, 90);
  assert.equal(days.at(-1), '2026-03-01');
  assert.equal(days[0], '2025-12-02');
  assert.equal(new Set(days).size, 90);
});

test('no token, garbage and our own user tokens are refused (401)', async () => {
  const u = await app.signUp('Admin Wannabe'); // not the first account, but the first one is refused too:
  const first = await app.signUp('Another');
  assert.equal((await metrics()).status, 401);
  const r = await metrics(bearer('nope'));
  assert.equal(r.status, 401);
  assert.equal(r.data.code, 'invalid_token');
  assert.match(r.headers.get('www-authenticate') ?? '', /invalid_token/);
  assert.equal((await metrics(bearer(u.token))).status, 401, 'a Notivelo user access token');
  assert.equal((await metrics(bearer(first.token))).status, 401);
  assert.equal((await metrics({ authorization: `Basic ${Buffer.from('a:b').toString('base64')}` })).status, 401);
});

test('the web session cookie does not work here', async () => {
  const acct = core.addAccount({ email: `m-${crypto.randomUUID().slice(0, 8)}@church.example`, name: 'Cookie Person' });
  const b = new Browser({ [PUBLIC]: app.origin });
  await b.navigate(`${PUBLIC}/api/auth/oidc/login?return=${encodeURIComponent('/notes')}&login_hint=${encodeURIComponent(acct.email)}`, (x) => x === `${PUBLIC}/notes` || x.startsWith(`${PUBLIC}/login`));
  assert.ok([...b.cookies(PUBLIC).keys()].includes('nv_session'), 'signed in with a session cookie');
  assert.equal((await b.fetch(`${PUBLIC}/api/me`, { headers: { origin: PUBLIC } })).status, 200, 'the cookie works for the API');
  const res = await b.fetch(`${PUBLIC}/api/admin/metrics`, { headers: { origin: PUBLIC } });
  assert.equal(res.status, 401);
});

test('a core user token for the same audience is refused, whatever its scope', async () => {
  const acct = core.addAccount({ email: `u-${crypto.randomUUID().slice(0, 8)}@church.example` });
  assert.equal((await metrics(bearer(core.accessToken(acct)))).status, 401);
  assert.equal((await metrics(bearer(core.accessToken(acct, { scope: 'notivelo:metrics.read' })))).status, 401, 'sub is a person, not the client');
  assert.equal((await metrics(bearer(core.accessToken(acct, { scope: 'notivelo:metrics.read', client_id: acct.sub })))).status, 401, 'sid present');
  assert.equal((await metrics(bearer(core.mcpAccessToken(acct, 'notivelo:metrics.read')))).status, 401, 'an MCP token (aud /mcp)');
});

test('wrong scope is 403 insufficient_scope', async () => {
  const r = await metrics(bearer(serviceToken({ scope: 'notivelo:read notivelo:write' })));
  assert.equal(r.status, 403);
  assert.equal(r.data.code, 'insufficient_scope');
  assert.match(r.headers.get('www-authenticate') ?? '', /insufficient_scope/);
  assert.equal((await metrics(bearer(serviceToken({ scope: 'notivelo:metrics.readx' })))).status, 403);
  assert.equal((await metrics(bearer(serviceToken({ scope: 'other notivelo:metrics.read' })))).status, 200, 'among other scopes is fine');
});

test('wrong aud, iss, typ, signature, expiry or sub are 401', async () => {
  const bad = [
    serviceToken({ aud: core.mcpResource }),
    serviceToken({ aud: core.coreApi }),
    serviceToken({ aud: [core.audience, core.mcpResource] }),
    serviceToken({ aud: `${core.audience}/` }),
    serviceToken({ iss: 'https://evil.example' }),
    serviceToken({}, null),
    serviceToken({}, 'JWT'),
    serviceToken({ exp: Math.floor(Date.now() / 1000) - 600 }, 'at+jwt', 0),
    serviceToken({ sub: 'someone-else' }),
    serviceToken({ sid: 'abc' }),
    serviceToken({ nonce: 'n' }),
  ];
  for (const [i, t] of bad.entries()) {
    resetRateLimits();
    assert.equal((await metrics(bearer(t))).status, 401, `bad token #${i}`);
  }
  // Signed by a key the core doesn't publish, with the core's kid.
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const kid = JSON.parse(Buffer.from(serviceToken().split('.')[0]!, 'base64url').toString()).kid;
  const forged = jwt.sign({ iss: core.issuer, sub: CLIENT, client_id: CLIENT, aud: core.audience, scope: 'notivelo:metrics.read' }, privateKey, {
    algorithm: 'ES256',
    expiresIn: 300,
    header: { alg: 'ES256', kid, typ: 'at+jwt' },
  });
  assert.equal((await metrics(bearer(forged))).status, 401, 'forged signature');
});

test('METRICS_CLIENT_IDS: another client gets 403', async () => {
  const other = core.sign({ sub: 'someone', client_id: 'someone', aud: core.audience, scope: 'notivelo:metrics.read' }, { typ: 'at+jwt', expiresIn: 300 });
  const r = await metrics(bearer(other));
  assert.equal(r.status, 403);
  assert.equal(r.data.code, 'client_not_allowed');
  const ok = core.sign({ sub: 'other-allowed', client_id: 'other-allowed', aud: core.audience, scope: 'notivelo:metrics.read' }, { typ: 'at+jwt', expiresIn: 300 });
  assert.equal((await metrics(bearer(ok))).status, 200);
});

test('off unless METRICS_API is on: 403 metrics_disabled even with a good token', async () => {
  process.env.METRICS_API = '';
  const r = await metrics(bearer(serviceToken()));
  assert.equal(r.status, 403);
  assert.equal(r.data.code, 'metrics_disabled');
  process.env.METRICS_API = 'off';
  assert.equal((await metrics(bearer(serviceToken()))).status, 403);
  assert.equal(metricsAuth.metricsConfig({ METRICS_API: 'on' }), null, 'no core configured: off');
  assert.deepEqual((await metricsAuth.verifyMetricsRequest(`Bearer ${serviceToken()}`, null)), { ok: false, status: 403, error: 'metrics_disabled' });
});

test('metricsConfig: audience default and override, client list parsing', () => {
  const base = { CORE_ISSUER: core.issuer, METRICS_API: 'on', PUBLIC_URL: 'https://app.example' } as NodeJS.ProcessEnv;
  assert.deepEqual(metricsAuth.metricsConfig(base), { audience: 'https://app.example/api', clientIds: [] });
  assert.equal(metricsAuth.metricsConfig({ ...base, METRICS_AUDIENCE: 'https://api.example/x/' })!.audience, 'https://api.example/x');
  assert.deepEqual(metricsAuth.metricsConfig({ ...base, METRICS_CLIENT_IDS: ' a, b c ,' })!.clientIds, ['a', 'b', 'c']);
});

test('rate limited: 429 with Retry-After, refused requests count too', async () => {
  let last = 0;
  let retry: string | null = null;
  for (let i = 0; i < 15; i++) {
    const r = await metrics(bearer('nope'));
    last = r.status;
    retry = r.headers.get('retry-after');
    if (last === 429) break;
  }
  assert.equal(last, 429);
  assert.ok(Number(retry) >= 1);
  assert.equal((await metrics(bearer(serviceToken()))).status, 429, 'a good token waits too');
});
