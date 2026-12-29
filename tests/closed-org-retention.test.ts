// The closed-org retention job (server/identity/orgRetention.ts) and the clock it runs on (org_workspaces.closed_at),
// against the mock core. A workspace is not deleted on the stored row alone:
//   - the clock follows the status: any change away from closed clears it, a later closing starts a new one, a repeated
//     or older event neither clears nor restarts it;
//   - before deleting, the org is read again at the core: only "closed" (in any letter case) deletes; active is applied,
//     unless its version is below the stored one; 404, no answer, an error or an answer without a status the core has
//     keep the content;
//   - a clock never starts or moves into the future, and a row without a clock starts at the time of the run;
//   - a personal org (by the row or by the core's answer) is deleted only with stored evidence that its owner's account
//     was deleted: the open account.deleted task, or the mark the erasure left on a workspace it kept;
//   - an org reopened, or evidence gone, between the check and the deletion keeps the content;
//   - the operator's hold (CLOSED_ORG_RETENTION_HOLD) stops the deletion and the Trash expiry of the org's workspace,
//     not the erasure of an account; an id in it that matches no org holds every closed org.
// What two real Postgres sessions do to each other is in tests/closed-org-retention-race-pg.test.ts.
import { before, after, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { startMockCore, type MockCore } from './fixtures/mockCore.ts';

const PUBLIC = 'http://localhost:5173';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nv-closed-retention-'));
const KEY_FILE = path.join(tmp, 'notivelo-core.key');
const SECRET_FILE = path.join(tmp, 'core_webhook_secret');
const SECRET = crypto.randomBytes(32).toString('hex');
const DAY = 86_400_000;
const HOLD = 'CLOSED_ORG_RETENTION_HOLD';

let core: MockCore;
let app: TestApp;
let db: typeof import('../server/db.ts').db;
let admin: TestUser, solo: TestUser;
/** Orgs a test made: their rows are removed after it, so one test's kept org is not the next one's due org. */
let made: string[] = [];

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
    CORE_API_URL: core.coreApi,
    CORE_SERVICE_KEY_FILE: KEY_FILE,
    CORE_WEBHOOK_SECRET_FILE: SECRET_FILE,
  });
  delete process.env[HOLD];
  app = await startTestApp();
  db = (await import('../server/db.ts')).db;
  admin = await app.signUp('Admin'); // the first account: instance admin
  solo = await app.signUp('Solo');
  for (const u of [admin, solo]) db.prepare('UPDATE users SET external_sub = ? WHERE id = ?').run(u.user.id, u.user.id);
  process.env.AUTH_MODE = 'oidc';
  assert.equal((await app.call('PUT', '/admin/workspace-authority', admin.token, { mode: 'core' })).data.mode, 'core');
});
after(async () => {
  await app.close();
  await core.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
afterEach(async () => {
  delete process.env[HOLD];
  delete process.env.CORE_ACCOUNT_ERASURE;
  core.directory.state.failOrgReads = 0;
  core.directory.state.orgReads.clear();
  const m = (await import('../server/identity/orgRetention.ts')) as { retentionHooks?: { beforeDelete?: unknown; now?: unknown }; resetRetentionWarnings?: () => void };
  if (m.retentionHooks) {
    delete m.retentionHooks.beforeDelete;
    delete m.retentionHooks.now;
  }
  m.resetRetentionWarnings?.();
  const e = (await import('../server/identity/accountErasure.ts')) as { erasureHooks?: { afterMark?: unknown } };
  if (e.erasureHooks) delete e.erasureHooks.afterMark;
  for (const org of made) db.prepare('DELETE FROM org_workspaces WHERE org_id = ?').run(org);
  made = [];
});

const n = (sql: string, ...args: unknown[]) => Number((db.prepare(sql).get(...args) as { n: number }).n);
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const row = (org: string) => db.prepare('SELECT org_status, closed_at, org_version FROM org_workspaces WHERE org_id = ?').get(org) as { org_status: string | null; closed_at: string | null; org_version: number | null };
const mapping = (org: string) => db.prepare('SELECT kind, mapped_by FROM org_workspaces WHERE org_id = ?').get(org) as { kind: string | null; mapped_by: string | null } | undefined;
const exists = (ws: string) => n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', ws) === 1;
const sync = () => import('../server/identity/orgSync.ts');
const retentionModule = () => import('../server/identity/orgRetention.ts');
/** One run of the job, as the hourly timer makes it (`at`: the job's clock). */
const retention = async (at = Date.now()) => (await retentionModule()).runClosedOrgRetention(at);
/**
 * A personal org past its time, its owner's deletion task on record and nobody else in it: the job never deletes a
 * personal org (the account erasure decides, an operator decides on what it kept). Kept and counted; returns the log.
 */
async function leftToErasure(org: string, at = Date.now() + 400 * 86_400_000) {
  const run = await logged(() => retention(at));
  assert.deepEqual(run.out, [], 'the job never deletes a personal org');
  assert.ok(exists(org));
  const s = (await lastRun()).lastRun;
  assert.deepEqual({ keptShared: s.keptShared, keptPersonal: s.keptPersonal }, { keptShared: 0, keptPersonal: 1 });
  return run.lines;
}
const lastRun = async () => {
  const s = (await app.call('GET', '/admin/workspace-authority', admin.token)).data.closedOrgRetention as { lastRun: Record<string, number>; hold: { malformed: boolean; orgIds: string[]; unknownIds: string[] } };
  assert.ok(s, 'the admin status page reports the job');
  return s;
};
/** The alerts of this job are repeated at most once a day: move that clock. */
const alertClockAt = async (at: number) => {
  (await retentionModule()).retentionHooks.now = () => at;
};
const reads = (org: string) => core.directory.state.orgReadCount.get(org) ?? 0;
async function until(fn: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}
/** Log lines written while `fn` runs (the server logs JSON lines to stdout / stderr). */
async function logged<T>(fn: () => Promise<T>): Promise<{ out: T; lines: string }> {
  const chunks: string[] = [];
  const outW = process.stdout.write.bind(process.stdout);
  const errW = process.stderr.write.bind(process.stderr);
  const tap = (w: typeof outW) =>
    ((chunk: unknown, ...rest: unknown[]) => {
      chunks.push(String(chunk));
      return (w as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof outW;
  process.stdout.write = tap(outW);
  process.stderr.write = tap(errW);
  try {
    return { out: await fn(), lines: chunks.join('') };
  } finally {
    process.stdout.write = outW;
    process.stderr.write = errW;
  }
}

const setMode = (mode: string | null) => app.call('PUT', '/admin/workspace-authority', admin.token, { mode });
/** Fixtures made the local way (a password sign-up, a workspace Notivelo makes itself), then back to the core's authority. */
async function locally<T>(fn: () => Promise<T>): Promise<T> {
  process.env.AUTH_MODE = 'both';
  await setMode(null);
  try {
    return await fn();
  } finally {
    process.env.AUTH_MODE = 'oidc';
    assert.equal((await setMode('core')).data.mode, 'core');
  }
}

/** A team workspace with a page, mapped to a core org that is active at the core (version 1 on both sides). */
async function teamOrg(name: string) {
  const ws = await locally(async () => (await app.call('POST', '/workspaces', solo.token, { name })).data.id as string);
  assert.ok(ws, 'workspace made');
  db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, org_version, org_status, mapped_by) VALUES (?, ?, ?, ?, 'team', 1, 'active', 'kept')").run(ws, ws, name, new Date().toISOString());
  made.push(ws);
  const o = core.directory.upsertOrg({ id: ws, name, kind: 'team' });
  assert.equal(o.version, 1);
  core.directory.setMember(ws, solo.user.id, { org_role: 'owner', display_name: 'Solo S' });
  const nb = (await app.call('POST', `/workspaces/${ws}/notebooks`, solo.token, { name: 'Notes', visibility: 'shared' })).data.id as string;
  const sec = (await app.call('POST', `/notebooks/${nb}/sections`, solo.token, { name: 'Sec' })).data.id as string;
  const page = (await app.call('POST', `/sections/${sec}/pages`, solo.token, { title: 'Kept page' })).data.id as string;
  return { ws, page };
}
/** The core closes the org (its read says closed from now on) and sends org.closed with `closedAt`. */
async function closes(org: string, closedAt: string, opts: { coreSendsClosedAt?: boolean } = {}) {
  const o = core.directory.upsertOrg({ id: org, status: 'closed', closed_at: opts.coreSendsClosedAt ? closedAt : null });
  await (await sync()).markOrgClosed(org, o.version, closedAt);
  return o.version;
}
/** The core reopens the org and Notivelo re-reads it (what org.updated does). Not something the core does today. */
async function reopens(org: string) {
  const o = core.directory.upsertOrg({ id: org, status: 'active', closed_at: null });
  await (await sync()).refreshOrg(org);
  return o.version;
}
/** A team workspace whose org closed `days` ago, at the core and here. */
async function closedTeam(name: string, days = 40) {
  const t = await teamOrg(name);
  await closes(t.ws, ago(days));
  assert.equal(row(t.ws).org_status, 'closed');
  return t;
}

// ── The clock ──

test('close, reopen, close again: reopening clears closed_at and the second closing counts its own 30 days', async () => {
  const { ws } = await teamOrg('Twice closed');
  const first = ago(40);
  await closes(ws, first);
  assert.deepEqual({ ...row(ws), org_version: undefined }, { org_status: 'closed', closed_at: first, org_version: undefined });

  await reopens(ws);
  assert.equal(row(ws).org_status, 'active');
  assert.equal(row(ws).closed_at, null, 'reopened: the clock is cleared');
  assert.deepEqual(await retention(), [], 'an open org is never due');

  const second = ago(1);
  await closes(ws, second);
  assert.equal(row(ws).closed_at, second, 'the second closing starts a new clock, not the one of 40 days ago');
  assert.deepEqual(await retention(), [], 'one day after the second closing nothing is deleted');
  assert.ok(exists(ws));
  assert.deepEqual(await retention(Date.now() + 30 * DAY), [ws], '30 days after the second closing it is');
});

test('a repeated org.closed keeps the clock; an org.closed older than the reopening neither re-closes nor restarts it', async () => {
  const { ws } = await teamOrg('Repeats');
  const first = ago(10);
  const vClosed = await closes(ws, first);
  const { markOrgClosed, applyOrgRead } = await sync();
  await markOrgClosed(ws, vClosed, ago(3)); // the same event again, with another time
  await markOrgClosed(ws, 0, ago(2)); // and one without a version
  assert.equal(row(ws).closed_at, first, 'a repeat does not restart the 30 days');

  const vOpen = await reopens(ws);
  assert.ok(vOpen > vClosed);
  await markOrgClosed(ws, vClosed, first); // the old org.closed arrives late
  assert.deepEqual(row(ws), { org_status: 'active', closed_at: null, org_version: vOpen }, 'an event older than what is stored changes nothing');

  // A read that is older than what is stored (answered before the reopening) does not close it again either.
  await applyOrgRead(ws, { id: ws, kind: 'team', name: 'Repeats', status: 'closed', version: vClosed, installation: 'enabled', closedAt: first });
  assert.deepEqual(row(ws), { org_status: 'active', closed_at: null, org_version: vOpen });
  assert.deepEqual(await retention(Date.now() + 400 * DAY), []);
  assert.ok(exists(ws));
});

test('org.closed and org.updated through the webhook inbox: same clock rules', async () => {
  const { ws } = await teamOrg('By webhook');
  const { processInbox } = await import('../server/identity/webhookInbox.ts');
  const send = async (ev: Record<string, unknown>) => {
    assert.equal(await core.sendWebhook(`${app.origin}/api/core/webhooks`, SECRET, ev), 202);
    await processInbox();
  };
  const closedAt = ago(5);
  const c = core.directory.upsertOrg({ id: ws, status: 'closed' });
  await send(core.webhookEvent({ type: 'org.closed', subject: ws, org: ws, data: { org_version: c.version, closed_at: closedAt } }));
  assert.deepEqual(row(ws), { org_status: 'closed', closed_at: closedAt, org_version: c.version });
  const o = core.directory.upsertOrg({ id: ws, status: 'active' });
  await send(core.webhookEvent({ type: 'org.updated', subject: ws, org: ws, data: { org_version: o.version, fields: ['status'] } }));
  assert.deepEqual(row(ws), { org_status: 'active', closed_at: null, org_version: o.version });
  // The first org.closed again, as a new delivery (a late duplicate with its own event id).
  await send(core.webhookEvent({ type: 'org.closed', subject: ws, org: ws, data: { org_version: c.version, closed_at: closedAt } }));
  assert.deepEqual(row(ws), { org_status: 'active', closed_at: null, org_version: o.version });
});

test('our own markers: the core\'s answer replaces uninstalled / not_visible; a closed org stays closed on a 404 and on app.uninstalled', async () => {
  const { ws } = await teamOrg('Markers');
  const { refreshOrg, markAppUninstalled } = await sync();
  db.prepare("UPDATE org_workspaces SET org_status = 'uninstalled' WHERE org_id = ?").run(ws);
  await refreshOrg(ws);
  assert.equal(row(ws).org_status, 'active', 'a marker without a version is replaced by the read, as before');

  const closedAt = ago(40);
  await closes(ws, closedAt);
  core.directory.uninstall(ws); // from now on the core answers 404 for it
  assert.equal(await refreshOrg(ws), 'not_visible');
  assert.deepEqual({ s: row(ws).org_status, c: row(ws).closed_at }, { s: 'closed', c: closedAt }, 'still closed, clock kept: not silently out of the retention job');
  await markAppUninstalled(ws);
  assert.deepEqual({ s: row(ws).org_status, c: row(ws).closed_at }, { s: 'closed', c: closedAt });
});

test('an org seen closed only in the delta sweep gets a clock', async () => {
  const { ws } = await teamOrg('Closed in a delta');
  const { runDeltaSweep } = await sync();
  await runDeltaSweep();
  const t0 = Date.now();
  core.directory.upsertOrg({ id: ws, status: 'closed' });
  await runDeltaSweep();
  const r = row(ws);
  assert.equal(r.org_status, 'closed');
  assert.ok(r.closed_at && Date.parse(r.closed_at) >= t0 - 1000, `the clock starts when it is seen closed: ${r.closed_at}`);
});

test('a row already closed without a clock gets one from the job: always the time of that run, never an older closed_at of the core', async () => {
  const a = await teamOrg('No clock, closed long ago at the core');
  const b = await teamOrg('No clock, core has no time');
  const c = await teamOrg('No clock, active at the core');
  core.directory.upsertOrg({ id: a.ws, status: 'closed', closed_at: ago(45) }); // older than the 30 days
  core.directory.upsertOrg({ id: b.ws, status: 'closed' });
  for (const t of [a, b, c]) db.prepare("UPDATE org_workspaces SET org_status = 'closed', closed_at = NULL, created_at = ?, synced_at = ? WHERE org_id = ?").run(ago(300), ago(200), t.ws);
  const t0 = Date.now();
  assert.deepEqual(await retention(), [], 'nothing is deleted in the run that starts the clocks (the first run after a deployment)');
  for (const t of [a, b]) {
    const started = row(t.ws).closed_at;
    assert.ok(started && Date.parse(started) >= t0 - 1000 && Date.parse(started) <= Date.now() + 1000, `the time of the run, not the core's and not one taken from other columns: ${started}`);
  }
  assert.deepEqual({ s: row(c.ws).org_status, c: row(c.ws).closed_at }, { s: 'active', c: null }, 'not closed at the core: its status is applied');
  assert.equal((await lastRun()).lastRun.clocksStarted, 2);
  const startedA = row(a.ws).closed_at;
  assert.deepEqual(await retention(Date.now() + 29 * DAY), [], '29 days after that run: not yet, whatever the core\'s closed_at says');
  assert.equal(row(a.ws).closed_at, startedA, 'and the core\'s older time does not move the clock back at a later re-read either');
  assert.ok(exists(a.ws) && exists(b.ws));
  assert.deepEqual((await retention(Date.now() + 30 * DAY + 60_000)).sort(), [a.ws, b.ws].sort(), '30 days after the run that first saw them');
});

test('a row without a clock while the core gives no usable answer: no clock in this run, counted apart from due orgs', async () => {
  const { ws } = await teamOrg('No clock, core down');
  db.prepare("UPDATE org_workspaces SET org_status = 'closed', closed_at = NULL WHERE org_id = ?").run(ws);
  core.directory.state.failOrgReads = 503;
  assert.deepEqual(await retention(Date.now() + 400 * DAY), []);
  assert.equal(row(ws).closed_at, null);
  const s = (await lastRun()).lastRun;
  assert.deepEqual({ clockFailed: s.clockFailed, clocksStarted: s.clocksStarted, keptCoreUnavailable: s.keptCoreUnavailable }, { clockFailed: 1, clocksStarted: 0, keptCoreUnavailable: 0 });
  core.directory.state.failOrgReads = 0;
  core.directory.upsertOrg({ id: ws, status: 'closed' });
  assert.deepEqual(await retention(), []);
  assert.ok(row(ws).closed_at, 'the next run starts it');
  assert.equal((await lastRun()).lastRun.clockFailed, 0);
});

test('a closed_at in the future never starts a clock in the future: on the event and on the re-read it counts as now', async () => {
  const future = new Date(Date.now() + 3650 * DAY).toISOString();
  const byEvent = await teamOrg('Future closed_at in the event');
  await closes(byEvent.ws, future);
  const c = row(byEvent.ws).closed_at!;
  assert.ok(Date.parse(c) <= Date.now() + 1000, `org.closed with a closed_at ten years ahead: the clock starts now (${c})`);

  const byRead = await closedTeam('Future closed_at in the re-read');
  core.directory.upsertOrg({ id: byRead.ws, closed_at: future });
  const run = await logged(() => retention());
  assert.deepEqual(run.out, []);
  const moved = row(byRead.ws).closed_at!;
  assert.ok(Date.parse(moved) <= Date.now() + 1000, `the re-read does not push the deletion out of sight (${moved})`);
  assert.match(run.lines, /closed_org_future_closed_at/, 'and an alert says what the core answered');
  assert.equal((await lastRun()).lastRun.waiting, 1);
});

// ── Team orgs: the re-read at the core ──

test('team org, closed at the core: deleted 30 days after closed_at, never created again', async () => {
  const { ws } = await closedTeam('Really closed', 31);
  const before = reads(ws);
  assert.deepEqual(await retention(), [ws]);
  assert.equal(reads(ws), before + 1, 'the core was asked once');
  assert.ok(!exists(ws));
  assert.equal(n('SELECT COUNT(*) AS n FROM core_ignored_orgs WHERE org_id = ?', ws), 1);
  assert.equal((await lastRun()).lastRun.deleted, 1);
});

test('team org, closed here but active at the core: not deleted, the fresh status is applied', async () => {
  const { ws, page } = await closedTeam('Active at the core');
  core.directory.upsertOrg({ id: ws, status: 'active' }); // no event reached us
  assert.deepEqual(await retention(), []);
  assert.ok(exists(ws));
  assert.equal(n('SELECT COUNT(*) AS n FROM pages WHERE id = ?', page), 1);
  assert.deepEqual({ s: row(ws).org_status, c: row(ws).closed_at }, { s: 'active', c: null });
  assert.equal((await lastRun()).lastRun.notClosedAtCore, 1);
  assert.deepEqual(await retention(Date.now() + 400 * DAY), [], 'and it is no longer due');
});

test('team org, the core answers 404: content kept, never read as closed, counted on every run, alerted at most once a day', async () => {
  const { ws } = await closedTeam('Not visible');
  core.directory.uninstall(ws);
  const first = await logged(() => retention());
  assert.deepEqual(first.out, []);
  assert.ok(exists(ws));
  assert.deepEqual({ s: row(ws).org_status, c: row(ws).closed_at !== null }, { s: 'closed', c: true }, 'the row stays as it is');
  assert.match(first.lines, /closed_org_not_visible/, 'an alert an operator can match');
  assert.match(first.lines, /"level":"warn"[^\n]*needs a look|WARN closed org retention: content kept past its 30 days, needs a look/, 'the run\'s summary is a warning: this does not end by itself');
  assert.equal((await lastRun()).lastRun.keptNotVisible, 1);
  const second = await logged(() => retention(Date.now() + 400 * DAY));
  assert.deepEqual(second.out, []);
  assert.doesNotMatch(second.lines, /closed_org_not_visible/, 'not one alert per hour');
  assert.match(second.lines, /needs a look/, 'the summary is written on every run');
  assert.equal((await lastRun()).lastRun.keptNotVisible, 1, 'and it is counted on the status page on every run');
  await alertClockAt(Date.now() + 25 * 3600_000);
  const nextDay = await logged(() => retention());
  assert.match(nextDay.lines, /closed_org_not_visible/, 'a day later the alert is repeated: not once per process life');
  assert.ok(exists(ws));
});

test('team org, the core is down or answers nonsense: content kept, the next run tries again', async () => {
  const { ws } = await closedTeam('Core down');
  core.directory.state.failOrgReads = 503;
  assert.deepEqual(await retention(), []);
  assert.ok(exists(ws));
  assert.equal((await lastRun()).lastRun.keptCoreUnavailable, 1);
  core.directory.state.failOrgReads = 0;

  core.directory.state.orgReads.set(ws, { status: 200, body: { id: ws, kind: 'team' } }); // no status: not "active", not "closed"
  assert.deepEqual(await retention(), []);
  core.directory.state.orgReads.set(ws, { status: 200, body: { id: crypto.randomUUID(), kind: 'team', status: 'closed' } }); // another org's answer
  assert.deepEqual(await retention(), []);
  core.directory.state.orgReads.set(ws, { status: 403, body: { code: 'forbidden' } });
  assert.deepEqual(await retention(), []);
  // Closed, but no kind or one the core does not have: not a team org's answer, nothing deleted.
  for (const kind of [undefined, '', 'household', 7]) {
    core.directory.state.orgReads.set(ws, { status: 200, body: { id: ws, name: 'x', status: 'closed', version: 99, ...(kind === undefined ? {} : { kind }) } });
    assert.deepEqual(await retention(), [], JSON.stringify(kind));
    assert.equal((await lastRun()).lastRun.keptCoreUnavailable, 1, JSON.stringify(kind));
  }
  // A status the core does not have: not "closed" (nothing deleted) and not "open" either (nothing applied).
  for (const status of ['archived', 'Deleted', '', 7]) {
    core.directory.state.orgReads.set(ws, { status: 200, body: { id: ws, kind: 'team', name: 'x', status, version: 99 } });
    assert.deepEqual(await retention(), [], JSON.stringify(status));
    const s = (await lastRun()).lastRun;
    assert.deepEqual({ kept: s.keptCoreUnavailable, applied: s.notClosedAtCore }, { kept: 1, applied: 0 }, JSON.stringify(status));
  }
  assert.ok(exists(ws));
  assert.deepEqual({ s: row(ws).org_status, c: row(ws).closed_at !== null }, { s: 'closed', c: true }, 'the row is still closed, with its clock: it stays in the job');

  core.directory.state.orgReads.clear();
  assert.deepEqual(await retention(), [ws], 'the core answers "closed" again: deleted');
});

test('team org, purged at the core (short form: id, kind, status, closed_at): still "closed", deleted', async () => {
  const { ws } = await closedTeam('Purged at the core');
  core.directory.uninstall(ws);
  core.directory.state.orgReads.set(ws, { status: 200, body: { id: ws, kind: 'team', status: 'closed', closed_at: ago(200) } });
  assert.deepEqual(await retention(), [ws]);
});

test('the core answers "Closed" or " CLOSED " (another letter case, white space): read as closed', async () => {
  const a = await closedTeam('Status in another case');
  const b = await closedTeam('Status with white space');
  core.directory.state.orgReads.set(a.ws, { status: 200, body: { id: a.ws, kind: 'team', name: 'x', status: 'Closed', version: 9 } });
  core.directory.state.orgReads.set(b.ws, { status: 200, body: { id: b.ws, kind: 'Team', name: 'x', status: ' CLOSED ', version: 9 } });
  assert.deepEqual((await retention()).sort(), [a.ws, b.ws].sort());
  assert.equal(n('SELECT COUNT(*) AS n FROM org_workspaces WHERE org_status NOT IN (\'active\', \'closed\') AND org_id IN (?, ?)', a.ws, b.ws), 0, 'no row left with a status in another spelling');
});

test('team org, the core answers "Active" in another case: applied as active, lower case', async () => {
  const { ws } = await closedTeam('Active in another case');
  const v = row(ws).org_version! + 1;
  core.directory.state.orgReads.set(ws, { status: 200, body: { id: ws, kind: 'team', name: 'x', status: 'Active', version: v } });
  assert.deepEqual(await retention(), []);
  assert.deepEqual(row(ws), { org_status: 'active', closed_at: null, org_version: v });
});

test('team org, the core answers "active" with a version below the stored one: kept, nothing applied, counted on its own and alerted', async () => {
  const { ws } = await closedTeam('Active, older version');
  const stored = row(ws).org_version! + 10;
  db.prepare('UPDATE org_workspaces SET org_version = ? WHERE org_id = ?').run(stored, ws);
  const closedAt = row(ws).closed_at;
  const o = core.directory.upsertOrg({ id: ws, status: 'active', closed_at: null });
  assert.ok(o.version < stored, 'the core\'s version is below ours');
  const run = await logged(() => retention());
  assert.deepEqual(run.out, []);
  assert.ok(exists(ws));
  const s = (await lastRun()).lastRun;
  assert.deepEqual({ stale: s.keptStaleVersion, applied: s.notClosedAtCore }, { stale: 1, applied: 0 }, 'not counted as "no longer closed": nothing was applied');
  assert.deepEqual(row(ws), { org_status: 'closed', closed_at: closedAt, org_version: stored }, 'the row is as it was');
  assert.match(run.lines, /closed_org_stale_version/);
  assert.match(run.lines, /needs a look/);
});

test('the core reports a later closed_at: the clock moves later; an earlier one never moves it', async () => {
  const later = await closedTeam('Later at the core', 40);
  const earlier = await closedTeam('Earlier at the core', 31);
  const ours = row(earlier.ws).closed_at!;
  const coreLater = ago(10);
  core.directory.upsertOrg({ id: later.ws, closed_at: coreLater });
  core.directory.upsertOrg({ id: earlier.ws, closed_at: ago(300) });

  // Two days ago by the job's clock: `earlier` is 29 days closed by our clock, 298 by the core's.
  assert.deepEqual(await retention(Date.now() - 2 * DAY), [], 'the core\'s earlier time does not make it due');
  assert.equal(row(earlier.ws).closed_at, ours, 'and our clock is not moved back to it');
  assert.equal(row(later.ws).closed_at, coreLater, 'the later core time is adopted');
  assert.equal((await lastRun()).lastRun.waiting, 1);

  assert.deepEqual(await retention(), [earlier.ws], 'due by our own clock');
  assert.ok(exists(later.ws));
  assert.deepEqual(await retention(Date.now() + 21 * DAY), [later.ws], '30 days after the later time');
});

test('reopened between the check and the deletion: nothing is deleted', async () => {
  const { ws, page } = await closedTeam('Reopened mid-run');
  const m = await retentionModule();
  let called = 0;
  m.retentionHooks.beforeDelete = async (d) => {
    assert.equal(d.orgId, ws);
    called++;
    await reopens(ws); // the core answered "closed" a moment ago; now the org is open again
  };
  assert.deepEqual(await retention(), []);
  assert.equal(called, 1, 'the job had decided to delete');
  assert.ok(exists(ws));
  assert.equal(n('SELECT COUNT(*) AS n FROM pages WHERE id = ?', page), 1);
  assert.deepEqual({ s: row(ws).org_status, c: row(ws).closed_at }, { s: 'active', c: null });
  assert.equal((await lastRun()).lastRun.changedMeanwhile, 1);
  assert.equal(n('SELECT COUNT(*) AS n FROM core_ignored_orgs WHERE org_id = ?', ws), 0);

  // Closed again right away (a new clock) between the check and the deletion: the old decision does not carry over.
  const again = await closedTeam('Re-closed mid-run');
  m.retentionHooks.beforeDelete = async () => {
    await reopens(again.ws);
    await closes(again.ws, new Date().toISOString());
  };
  assert.deepEqual(await retention(), []);
  assert.ok(exists(again.ws));
  assert.equal(row(again.ws).org_status, 'closed');
});

test('reopened between the check and the deletion by a read with the SAME version (no version bump at the core): nothing is deleted', async () => {
  const { ws } = await closedTeam('Reopened, same version');
  const m = await retentionModule();
  const v = row(ws).org_version!;
  m.retentionHooks.beforeDelete = async () => {
    await (await sync()).applyOrgRead(ws, { id: ws, kind: 'team', name: 'x', status: 'active', version: v, installation: 'enabled', closedAt: null });
  };
  assert.deepEqual(await retention(), []);
  assert.ok(exists(ws));
  assert.deepEqual({ s: row(ws).org_status, c: row(ws).closed_at }, { s: 'active', c: null });
});

test('the claim compares the stored clock exactly: a closed_at moved by one millisecond since the check leaves the row alone', async () => {
  const { ws } = await closedTeam('Clock moved');
  const m = await retentionModule();
  m.retentionHooks.beforeDelete = async () => {
    const c = row(ws).closed_at!;
    db.prepare('UPDATE org_workspaces SET closed_at = ? WHERE org_id = ?').run(new Date(Date.parse(c) + 1).toISOString(), ws);
  };
  assert.deepEqual(await retention(), []);
  assert.ok(exists(ws));
  assert.equal((await lastRun()).lastRun.changedMeanwhile, 1);
});

test('a mapping that says personal by the time of the deletion (team at the check): nothing is deleted', async () => {
  const { ws } = await closedTeam('Personal by now');
  const m = await retentionModule();
  m.retentionHooks.beforeDelete = () => {
    db.prepare("UPDATE org_workspaces SET kind = 'personal' WHERE org_id = ?").run(ws);
  };
  assert.deepEqual(await retention(), []);
  assert.ok(exists(ws), 'the job never deletes a personal org, also one that became personal after its check');
  assert.equal((await lastRun()).lastRun.changedMeanwhile, 1);
  assert.equal(n('SELECT COUNT(*) AS n FROM core_ignored_orgs WHERE org_id = ?', ws), 0);
});

test('two runs at the same time: each workspace is deleted once, nothing fails', async () => {
  const a = await closedTeam('Twice at once A');
  const b = await closedTeam('Twice at once B');
  const [x, y] = await Promise.all([retention(), retention()]);
  assert.deepEqual([...x, ...y].sort(), [a.ws, b.ws].sort(), 'each workspace reported deleted exactly once');
  assert.equal((await lastRun()).lastRun.failed, 0);
  assert.equal(n('SELECT COUNT(*) AS n FROM core_ignored_orgs WHERE org_id IN (?, ?)', a.ws, b.ws), 2);
});

// ── Personal orgs ──

const ts = () => new Date().toISOString();
/** An account linked to a core sub, with its personal workspace mapped to its personal org (as Notivelo makes it: personal_new). */
async function personalOrg(name: string, mappedBy = 'personal_new') {
  const u = await locally(() => app.signUp(name));
  const sub = crypto.randomUUID();
  db.prepare('UPDATE users SET external_sub = ? WHERE id = ?').run(sub, u.user.id);
  const org = u.wsId;
  db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, org_version, org_status, mapped_by) VALUES (?, ?, ?, ?, 'personal', 1, 'active', ?)").run(org, org, name, ts(), mappedBy);
  made.push(org);
  db.prepare("INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at) VALUES (?, ?, 'personal', 'x', 'active', 'owner', '[]', 1, ?)").run(sub, org, ts());
  core.directory.upsertOrg({ id: org, name, kind: 'personal' });
  core.directory.setMember(org, sub, { org_role: 'owner' });
  return { u, sub, org };
}
/** What the core does when it closes a personal org: org.closed, and the owner's membership ends. */
async function closesPersonal(p: { u: TestUser; sub: string; org: string }, days = 40) {
  await closes(p.org, ago(days));
  core.directory.endMember(p.org, p.sub);
  db.prepare("UPDATE core_memberships SET status = 'ended' WHERE sub = ? AND org_id = ?").run(p.sub, p.org);
  db.prepare('DELETE FROM workspace_members WHERE user_id = ? AND workspace_id = ?').run(p.u.user.id, p.org);
}
const sendDeletion = async (sub: string, orgs: string[]) => {
  const d = core.addDeletion(sub, { former_member_ids: Object.fromEntries(orgs.map((o) => [o, crypto.randomUUID()])) });
  assert.equal(await core.sendWebhook(`${app.origin}/api/core/webhooks`, SECRET, core.deletionEvent(d)), 202);
  return d.id;
};
const taskStatus = (id: string) => (db.prepare('SELECT status FROM core_account_deletions WHERE deletion_id = ?').get(id) as { status: string } | undefined)?.status;

test('personal org closed at the core, no account.deleted, the owner\'s account still here: kept, warned at most once a day', async () => {
  const p = await personalOrg('Wrongly closed');
  await closesPersonal(p);
  const first = await logged(() => retention(Date.now() + 400 * DAY));
  assert.deepEqual(first.out, [], 'org.closed alone never deletes a personal workspace, however long ago');
  assert.ok(exists(p.org));
  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id = ?', p.u.user.id), 1);
  assert.match(first.lines, /closed_personal_org_kept/);
  assert.ok(!first.lines.includes(p.u.user.email) && !first.lines.includes(p.sub), 'the warning names the org and workspace, no person');
  assert.equal((await lastRun()).lastRun.keptPersonal, 1);
  const second = await logged(() => retention(Date.now() + 400 * DAY));
  assert.deepEqual(second.out, []);
  assert.doesNotMatch(second.lines, /closed_personal_org_kept/, 'not one warning per hour');
  assert.match(second.lines, /needs a look/, 'the run\'s summary says it every time');
  assert.equal((await lastRun()).lastRun.keptPersonal, 1, 'counted on the status page on every run');
  await alertClockAt(Date.now() + 25 * 3600_000);
  assert.match((await logged(() => retention(Date.now() + 400 * DAY))).lines, /closed_personal_org_kept/, 'repeated a day later');
  assert.deepEqual({ s: row(p.org).org_status, c: row(p.org).closed_at !== null }, { s: 'closed', c: true });
});

test('personal org: account.deleted recorded before org.closed, then 30 days and long after: not deleted by the job, alerted at most once a day', async () => {
  const p = await personalOrg('Deleted then closed');
  process.env.CORE_ACCOUNT_ERASURE = 'off'; // the task is recorded and held: the erasure itself does not run in this test
  const id = await sendDeletion(p.sub, [p.org]);
  await until(() => taskStatus(id) === 'open');
  await closesPersonal(p);
  assert.ok(exists(p.org), 'held: not erased yet');
  const lines = await leftToErasure(p.org, Date.now());
  assert.match(lines, /closed_personal_org_left_to_erasure/, 'closed for longer than the retention time while its task is not done: alerted');
  assert.ok(lines.includes(p.org) && !lines.includes(p.sub) && !lines.includes(p.u.user.id), 'the alert names the org and workspace, no person');
  assert.doesNotMatch(await leftToErasure(p.org), /closed_personal_org_left_to_erasure/, 'at most once a day');
  await alertClockAt(Date.now() + 25 * 3600_000);
  assert.match(await leftToErasure(p.org), /closed_personal_org_left_to_erasure/, 'repeated a day later');
  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id = ?', p.u.user.id), 1);
  assert.equal(n('SELECT COUNT(*) AS n FROM core_ignored_orgs WHERE org_id = ?', p.org), 0, 'no marker that would keep the org id');
  db.prepare('DELETE FROM core_account_deletions WHERE deletion_id = ?').run(id);
});

test('personal org: org.closed first (kept), account.deleted recorded after: still not deleted by the job', async () => {
  const p = await personalOrg('Closed then deleted');
  await closesPersonal(p);
  assert.deepEqual(await retention(), []);
  assert.ok(exists(p.org));
  process.env.CORE_ACCOUNT_ERASURE = 'off';
  const id = await sendDeletion(p.sub, [p.org]);
  await until(() => taskStatus(id) === 'open');
  await leftToErasure(p.org, Date.now());
  db.prepare('DELETE FROM core_account_deletions WHERE deletion_id = ?').run(id);
});

test('personal org with an account.deleted on record is still read again at the core: active or 404 there keeps it', async () => {
  const p = await personalOrg('Recorded, but active at the core');
  process.env.CORE_ACCOUNT_ERASURE = 'off';
  const id = await sendDeletion(p.sub, [p.org]);
  await until(() => taskStatus(id) === 'open');
  await closesPersonal(p);
  core.directory.state.orgReads.set(p.org, { status: 404, body: { code: 'not_found' } });
  assert.deepEqual(await retention(), []);
  assert.equal((await lastRun()).lastRun.keptNotVisible, 1);
  core.directory.state.orgReads.clear();
  core.directory.upsertOrg({ id: p.org, status: 'active' });
  assert.deepEqual(await retention(), []);
  assert.ok(exists(p.org));
  assert.deepEqual({ s: row(p.org).org_status, c: row(p.org).closed_at }, { s: 'active', c: null });
});

test('the account erasure is not delayed: account.deleted erases a closed personal workspace at once, also under the hold', async () => {
  const p = await personalOrg('Erased at once');
  await closesPersonal(p, 1); // closed yesterday: far from due
  process.env[HOLD] = p.org;
  const id = await sendDeletion(p.sub, [p.org]);
  await until(() => taskStatus(id) === 'confirmed');
  assert.ok(!exists(p.org), 'erased by the account erasure, not by the retention job');
  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id = ?', p.u.user.id), 0);

  // The side effect: the erased org's id is still in the list, matches no org any more, and so holds every closed org
  // until an operator takes it out.
  const other = await closedTeam('Due while a leftover id is in the hold');
  (await retentionModule()).resetRetentionWarnings(); // the hold's line is logged when it changes: have this run log it
  const run = await logged(() => retention());
  assert.deepEqual(run.out, []);
  assert.match(run.lines, /an id matches no org, every closed org is held/);
  const s = await lastRun();
  assert.deepEqual({ malformed: s.hold.malformed, unknown: s.hold.unknownIds, held: s.lastRun.keptHeld }, { malformed: true, unknown: [p.org.toLowerCase()], held: 1 });
  delete process.env[HOLD];
  assert.deepEqual(await retention(), [other.ws]);
});

test('personal org: the job never gets as far as deleting it; with the task gone it is kept for want of a record', async () => {
  const p = await personalOrg('Evidence withdrawn');
  process.env.CORE_ACCOUNT_ERASURE = 'off';
  const id = await sendDeletion(p.sub, [p.org]);
  await until(() => taskStatus(id) === 'open');
  await closesPersonal(p);
  const m = await retentionModule();
  let called = 0;
  m.retentionHooks.beforeDelete = () => void called++;
  await leftToErasure(p.org);
  assert.equal(called, 0, 'a personal org never reaches the point of deletion');
  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id = ?', p.u.user.id), 1);
  assert.equal((await lastRun()).lastRun.changedMeanwhile, 0);
  db.prepare('DELETE FROM core_account_deletions WHERE deletion_id = ?').run(id);
  const run = await logged(() => retention(Date.now() + 400 * DAY));
  assert.deepEqual(run.out, [], 'no record of the owner\'s deletion at all: kept');
  assert.match(run.lines, /"closed_personal_org_kept"/);
  assert.equal((await lastRun()).lastRun.keptPersonal, 1);
  assert.equal(called, 0);
  delete m.retentionHooks.beforeDelete;
});

test('a personal org whose mapping row says "team" (as POST /admin/core-links writes it): personal because the core says so, kept without evidence', async () => {
  const u = await locally(() => app.signUp('Mapped without a kind'));
  const sub = crypto.randomUUID();
  db.prepare('UPDATE users SET external_sub = ? WHERE id = ?').run(sub, u.user.id);
  const org = u.wsId;
  made.push(org);
  core.directory.upsertOrg({ id: org, name: 'Mapped without a kind', kind: 'personal' });
  core.directory.setMember(org, sub, { org_role: 'owner' });
  const res = await app.call('POST', '/admin/core-links', admin.token, { orgs: [{ workspaceId: org }] });
  assert.equal(res.data.orgsMapped, 1, JSON.stringify(res.data));
  assert.equal(mapping(org)?.kind, 'team', 'the mapping the route wrote carries the column\'s default kind');
  db.prepare("INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at) VALUES (?, ?, 'personal', 'x', 'active', 'owner', '[]', 1, ?)").run(sub, org, ts());
  await closesPersonal({ u, sub, org }); // closed at the core with no account.deleted: the owner's account is still here
  assert.deepEqual(await retention(Date.now() + 400 * DAY), [], 'org.closed alone does not delete it: the core said "personal" in the re-read');
  assert.ok(exists(org));
  assert.equal((await lastRun()).lastRun.keptPersonal, 1);
  // Even an account.deleted task on record is no evidence for a row that does not say personal: kept, to be looked at.
  process.env.CORE_ACCOUNT_ERASURE = 'off';
  const id = await sendDeletion(sub, [org]);
  await until(() => taskStatus(id) === 'open');
  assert.deepEqual(await retention(Date.now() + 400 * DAY), []);
  assert.ok(exists(org));
});

// ── Personal orgs: what the account erasure leaves behind ──

/** A closed personal workspace with a guest in it: the erasure of its owner does not delete it (docs/design/core-account-erasure.md). */
async function withGuest(name: string, mappedBy = 'personal_new', days = 40) {
  const p = await personalOrg(name, mappedBy);
  const guest = await locally(() => app.signUp(`${name} guest`));
  db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").run(p.org, guest.user.id, ts());
  await closesPersonal(p, days);
  return { ...p, guest };
}
const keptBy = (id: string) => {
  const r = db.prepare('SELECT org_ids FROM core_account_deletions WHERE deletion_id = ?').get(id) as { org_ids: string | null } | undefined;
  return (JSON.parse(r?.org_ids ?? '[]') as string[]).filter((e) => e.startsWith('kept:'));
};
/**
 * The same after account.deleted for the owner was carried out: the account is gone, the workspace is kept for the
 * guest, and the task holds a kept: entry and is NOT confirmed (docs/design/core-account-erasure.md).
 * `confirmedBefore` (the default) then rewrites the task as a server before the kept: entries left it: confirmed, naming
 * nobody. Such rows exist, and for them the mark and the checks of the retention job are all there is.
 */
async function leftByErasure(name: string, mappedBy = 'personal_new', days = 40, confirmedBefore = true) {
  const p = await withGuest(name, mappedBy, days);
  const id = await sendDeletion(p.sub, [p.org]);
  await until(() => taskStatus(id) === 'erased');
  assert.ok(exists(p.org), 'the erasure leaves a workspace someone else is in');
  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id = ?', p.u.user.id), 0, 'the owner\'s account is gone');
  assert.deepEqual(keptBy(id), [`kept:shared:${p.org}`], 'the task holds the workspace it kept');
  assert.equal(core.lifecycle.confirms.filter((c) => c.id === id).length, 0, 'and is not confirmed at the core');
  assert.equal(n('SELECT COUNT(*) AS n FROM core_memberships WHERE sub = ?', p.sub), 0, 'the mirror holds nothing of the owner');
  if (confirmedBefore) db.prepare("UPDATE core_account_deletions SET status = 'confirmed', confirmed_at = ?, sub = NULL, org_ids = NULL, next_attempt_at = NULL WHERE deletion_id = ?").run(ts(), id);
  return { ...p, deletionId: id };
}
const MARK = 'personal_erased';
/** The guest leaves the workspace (they made nothing in it): nobody who still has an account is in it from then on. */
const leaves = (p: { org: string; guest: TestUser }) => db.prepare('DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?').run(p.org, p.guest.user.id);
const keptCounts = async () => (({ keptByErasure, keptShared, keptPersonal }) => ({ keptByErasure, keptShared, keptPersonal }))((await lastRun()).lastRun);
/** The mark alone never deletes: kept and counted with what an erasure keeps, far past the 30 days. */
async function keptOnTheMark(org: string) {
  const run = await logged(() => retention(Date.now() + 400 * DAY));
  assert.deepEqual(run.out, [], 'the mark alone deletes nothing');
  assert.ok(exists(org));
  assert.deepEqual(await keptCounts(), { keptByErasure: 1, keptShared: 0, keptPersonal: 0 });
  return run.lines;
}

test('personal org an earlier erasure kept and confirmed (a guest is in it): marked in the erasure, and kept on that mark when due, also once the guest has left and their account is deleted', async () => {
  const p = await leftByErasure('Owner erased', 'personal_new', 10);
  assert.equal(mapping(p.org)?.mapped_by, MARK, 'the erasure left its mark on the mapping: a fixed word, no id of the person');
  const r = db.prepare('SELECT * FROM org_workspaces WHERE org_id = ?').get(p.org) as Record<string, unknown>;
  assert.ok(!JSON.stringify(r).includes(p.sub) && !JSON.stringify(r).includes(p.u.user.id), 'nothing on the row names the erased person');
  assert.deepEqual(await retention(), [], '10 days after the closing: not yet');
  assert.deepEqual(await retention(Date.now() + 19 * DAY), [], '29 days: not yet');
  assert.ok(exists(p.org));
  assert.equal((await lastRun()).lastRun.keptPersonal, 0, 'not due is not "kept"');
  assert.equal((await lastRun()).lastRun.keptShared, 0, 'not due is not "kept"');
  // Due, and the mark says its owner was erased. The erasure leaves the mark only on a workspace it kept for other
  // people, so the mark itself says there is, or was, someone else's work here. Nothing deletes that.
  const run = await logged(() => retention(Date.now() + 21 * DAY));
  assert.deepEqual(run.out, [], 'kept');
  assert.ok(exists(p.org));
  assert.match(run.lines, /closed_personal_org_kept_at_erasure/);
  assert.ok(!run.lines.includes(p.guest.user.id) && !run.lines.includes(p.sub), 'the alert names no person');
  assert.deepEqual(await keptCounts(), { keptByErasure: 1, keptShared: 0, keptPersonal: 0 });
  assert.doesNotMatch((await logged(() => retention(Date.now() + 21 * DAY))).lines, /closed_personal_org_kept_at_erasure/, 'alerted at most once a day');
  assert.equal((await lastRun()).lastRun.keptByErasure, 1, 'counted on every run');
  await alertClockAt(Date.now() + 25 * 3600_000);
  assert.match((await logged(() => retention(Date.now() + 21 * DAY))).lines, /closed_personal_org_kept_at_erasure/, 'repeated a day later');
  // The guest leaves, and then deletes their account: what they wrote would name the "Deleted user" stand-in, like the
  // erased owner's own work. No account that still exists is left in the workspace, and it still stays.
  leaves(p);
  await keptOnTheMark(p.org);
  const { deleteAccount } = await import('../server/accounts.ts');
  await locally(async () => assert.ok(await deleteAccount(p.guest.user.id)));
  await keptOnTheMark(p.org);
  // A task that names an owner changes nothing: the mark is asked first.
  const { retentionHooks } = await retentionModule();
  const sub = crypto.randomUUID();
  db.prepare("INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at) VALUES (?, ?, 'personal', 'x', 'ended', 'owner', '[]', 3, ?)").run(sub, p.org, ts());
  db.prepare("INSERT INTO core_account_deletions (deletion_id, sub, deleted_at, erase_by, received_at, source, status) VALUES ('mark-race', ?, ?, ?, ?, 'webhook', 'open')").run(sub, ts(), ts(), ts());
  process.env.CORE_ACCOUNT_ERASURE = 'off';
  await keptOnTheMark(p.org);
  // Unmarked and named by that task: still not deleted, because the job never deletes a personal org.
  db.prepare("UPDATE org_workspaces SET mapped_by = 'auto' WHERE org_id = ?").run(p.org);
  let ran = 0;
  retentionHooks.beforeDelete = () => {
    ran++;
    db.prepare('UPDATE org_workspaces SET mapped_by = ? WHERE org_id = ?').run(MARK, p.org);
  };
  assert.deepEqual(await retention(Date.now() + 400 * DAY), [], 'nothing is deleted');
  assert.ok(exists(p.org));
  assert.equal(ran, 0, 'a personal org never reaches the point of deletion');
  delete retentionHooks.beforeDelete;
  db.prepare("DELETE FROM core_account_deletions WHERE deletion_id = 'mark-race'").run();
  db.prepare('DELETE FROM core_memberships WHERE sub = ?').run(sub);
});

test('personal org the erasure kept, its task unconfirmed: the job leaves it, also when due and the guest has left; with the task gone the mark still keeps it', async () => {
  const p = await leftByErasure('Kept by the task', 'personal_new', 10, false);
  assert.equal(mapping(p.org)?.mapped_by, MARK);
  assert.deepEqual(await retention(Date.now() + 19 * DAY), [], '29 days: not yet');
  assert.equal((await lastRun()).lastRun.keptByErasure, 0, 'not due is not "kept"');
  const run = await logged(() => retention(Date.now() + 21 * DAY));
  assert.deepEqual(run.out, []);
  assert.match(run.lines, /closed_personal_org_kept_by_erasure/);
  assert.ok(!run.lines.includes(p.guest.user.id) && !run.lines.includes(p.sub), 'the alert names no person');
  const counts = keptCounts;
  assert.deepEqual(await counts(), { keptByErasure: 1, keptShared: 0, keptPersonal: 0 });
  assert.doesNotMatch((await logged(() => retention(Date.now() + 21 * DAY))).lines, /closed_personal_org_kept_by_erasure/, 'alerted at most once a day');
  // The guest leaves: the automatic step for "nobody else is left" is off. The entry stays, and so does the workspace.
  leaves(p);
  assert.deepEqual(await retention(Date.now() + 400 * DAY), [], 'still held by the task');
  assert.ok(exists(p.org));
  assert.deepEqual(await counts(), { keptByErasure: 1, keptShared: 0, keptPersonal: 0 });
  assert.deepEqual(keptBy(p.deletionId), [`kept:shared:${p.org}`], 'the entry is not dropped on its own');
  assert.equal(taskStatus(p.deletionId), 'erased');
  // A task that is closed or confirmed holds no entry any more; here the task is taken away by hand. The mark stays.
  db.prepare('DELETE FROM core_account_deletions WHERE deletion_id = ?').run(p.deletionId);
  await alertClockAt(Date.now() + 25 * 3600_000);
  assert.match(await keptOnTheMark(p.org), /closed_personal_org_kept_at_erasure/);
});

test('personal org the erasure kept, mapping not made by Notivelo (imported): the mirror named the erased owner, marked, and kept on the mark', async () => {
  const p = await leftByErasure('Imported mapping', 'auto');
  assert.equal(mapping(p.org)?.mapped_by, MARK);
  assert.deepEqual(await retention(), [], 'kept while the guest is in it');
  leaves(p);
  await keptOnTheMark(p.org);
});

test('the erasure rolled back (a failure in its last transaction) leaves no mark; the task erased but not yet confirmed counts too', async () => {
  const p = await withGuest('Erasure interrupted', 'personal_new', 10);
  process.env.CORE_ACCOUNT_ERASURE = 'off'; // the task is recorded; this test runs the erasure itself
  const id = await sendDeletion(p.sub, [p.org]);
  await until(() => taskStatus(id) === 'open');
  const task = () => db.prepare('SELECT * FROM core_account_deletions WHERE deletion_id = ?').get(id) as never;
  const erasure = await import('../server/identity/accountErasure.ts');
  erasure.erasureHooks.afterMark = () => {
    throw new Error('test: the erasure fails after the mark, before its commit');
  };
  await assert.rejects(erasure.eraseTask(task()), /fails after the mark/);
  assert.equal(mapping(p.org)?.mapped_by, 'personal_new', 'rolled back with everything else: no mark');
  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id = ?', p.u.user.id), 1, 'the account is still here');
  assert.equal(taskStatus(id), 'open');

  delete erasure.erasureHooks.afterMark;
  await erasure.eraseTask(task());
  assert.equal(taskStatus(id), 'erased');
  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id = ?', p.u.user.id), 0);
  assert.equal(mapping(p.org)?.mapped_by, MARK, 'the mark is committed with the erasure');
  assert.ok(exists(p.org));
  assert.deepEqual(keptBy(id), [`kept:shared:${p.org}`]);
  // Erased and not confirmed: the task holds the workspace.
  assert.deepEqual(await retention(Date.now() + 19 * DAY), []);
  assert.deepEqual(await retention(Date.now() + 21 * DAY), [], 'due, but the erasure kept it');
  assert.equal((await lastRun()).lastRun.keptByErasure, 1);
  leaves(p);
  assert.deepEqual(await retention(Date.now() + 21 * DAY), [], 'the guest gone changes nothing while the task holds it');
  db.prepare('DELETE FROM core_account_deletions WHERE deletion_id = ?').run(id);
  await keptOnTheMark(p.org);
});

test('account.deleted for a GUEST of a personal workspace does not mark the owner\'s org', async () => {
  // The org is still open and its owner is in the workspace when the guest is erased.
  const p = await personalOrg('Guest erased');
  const guest = await locally(() => app.signUp('Guest erased guest'));
  db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").run(p.org, guest.user.id, ts());
  const guestSub = crypto.randomUUID();
  db.prepare('UPDATE users SET external_sub = ? WHERE id = ?').run(guestSub, guest.user.id);
  const id = await sendDeletion(guestSub, []);
  await until(() => taskStatus(id) === 'confirmed');
  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id = ?', guest.user.id), 0, 'the guest is erased');
  assert.ok(exists(p.org));
  assert.equal(mapping(p.org)?.mapped_by, 'personal_new', 'the workspace is not the guest\'s: no mark');
  await closesPersonal(p);
  assert.deepEqual(await retention(Date.now() + 400 * DAY), [], 'the owner was not deleted: kept');
  assert.equal((await lastRun()).lastRun.keptPersonal, 1);
});

test('personal org with the mark while a live account is tied to an owner of the org ("Owner" in any case): kept, alerted', async () => {
  const p = await leftByErasure('Owner back');
  assert.equal(mapping(p.org)?.mapped_by, MARK);
  const back = await locally(() => app.signUp('Owner back again'));
  const sub = crypto.randomUUID();
  db.prepare('UPDATE users SET external_sub = ? WHERE id = ?').run(sub, back.user.id);
  db.prepare("INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at) VALUES (?, ?, 'personal', 'x', 'ended', 'Owner', '[]', 3, ?)").run(sub, p.org, ts());
  const run = await logged(() => retention(Date.now() + 400 * DAY));
  assert.deepEqual(run.out, []);
  assert.ok(exists(p.org));
  assert.match(run.lines, /closed_personal_org_kept/);
  assert.equal((await lastRun()).lastRun.keptPersonal, 1, 'no proof that the owner was deleted');
  db.prepare('DELETE FROM core_memberships WHERE org_id = ?').run(p.org);
  leaves(p);
  await keptOnTheMark(p.org); // without that owner the mark is the proof again, and the mark keeps
});

/**
 * The owner deletes their Notivelo account HERE (deleteAccount, no account.deleted from the core): the workspace stays
 * for the guest and its creator becomes the "Deleted user" stand-in. The account at the core lives on; the owner may
 * sign in again.
 */
async function deletedOnlyHere(name: string) {
  const p = await withGuest(name);
  const { deleteAccount } = await import('../server/accounts.ts');
  await locally(async () => assert.ok(await deleteAccount(p.u.user.id)));
  assert.ok(exists(p.org), 'the workspace stays for the guest');
  assert.equal((db.prepare('SELECT created_by FROM workspaces WHERE id = ?').get(p.org) as { created_by: string }).created_by, 'deleted-user');
  assert.equal(n('SELECT COUNT(*) AS n FROM core_account_deletions WHERE sub = ?', p.sub), 0, 'no account.deleted was ever recorded');
  assert.equal(mapping(p.org)?.mapped_by, 'personal_new', 'a deletion made only here leaves no mark');
  return p;
}

test('personal org whose owner account was deleted only here, no owner row in the mirror: unknown owner, kept and alerted', async () => {
  const p = await deletedOnlyHere('Deleted here, no owner row');
  db.prepare('DELETE FROM core_memberships WHERE org_id = ?').run(p.org);
  const run = await logged(() => retention(Date.now() + 400 * DAY));
  assert.deepEqual(run.out, [], 'a deleted creator is not proof that the core deleted the owner');
  assert.ok(exists(p.org));
  assert.match(run.lines, /closed_personal_org_kept/);
  assert.equal((await lastRun()).lastRun.keptPersonal, 1);
});

test('personal org whose owner account was deleted only here and who signed in again ("Owner" or "owner" in the mirror): kept', async () => {
  for (const role of ['Owner', 'owner']) {
    const p = await deletedOnlyHere(`Deleted here, back as ${role}`);
    const back = await locally(() => app.signUp(`Back as ${role}`));
    db.prepare('UPDATE users SET external_sub = ? WHERE id = ?').run(p.sub, back.user.id);
    db.prepare('UPDATE core_memberships SET org_role = ? WHERE org_id = ?').run(role, p.org);
    assert.deepEqual(await retention(Date.now() + 400 * DAY), [], role);
    assert.ok(exists(p.org));
    db.prepare('DELETE FROM core_memberships WHERE org_id = ?').run(p.org);
  }
});

test('a personal workspace an erasure kept before the mark existed (no mark, owner unknown): kept', async () => {
  const p = await leftByErasure('Erased before the mark');
  db.prepare("UPDATE org_workspaces SET mapped_by = 'personal_new' WHERE org_id = ?").run(p.org); // as an erasure before this change left it
  assert.deepEqual(await retention(Date.now() + 400 * DAY), []);
  assert.ok(exists(p.org));
  assert.equal((await lastRun()).lastRun.keptPersonal, 1);
});

test('a marked, closed org pointed at another workspace (POST /admin/core-links): the mark, the status and the clock do not carry over', async () => {
  const p = await leftByErasure('Marked, then re-linked');
  assert.equal(mapping(p.org)?.mapped_by, MARK);
  assert.equal(row(p.org).org_status, 'closed');
  // The same pair again (the import is re-runnable): nothing but the name changes.
  let res = await app.call('POST', '/admin/core-links', admin.token, { accounts: [], orgs: [{ workspaceId: p.org, orgId: p.org, name: 'Same pair' }] });
  assert.equal(res.data.orgsMapped, 1, JSON.stringify(res.data));
  assert.deepEqual(mapping(p.org), { kind: 'personal', mapped_by: MARK });
  const before = row(p.org);
  assert.equal(before.org_status, 'closed');
  assert.ok(before.closed_at);
  // Another workspace, of a living user.
  const other = await locally(async () => (await app.call('POST', '/workspaces', solo.token, { name: 'Linked by mistake' })).data.id as string);
  res = await app.call('POST', '/admin/core-links', admin.token, { accounts: [], orgs: [{ workspaceId: other, orgId: p.org }] });
  assert.equal(res.data.orgsMapped, 1, JSON.stringify(res.data));
  assert.deepEqual(mapping(p.org), { kind: 'personal', mapped_by: null }, 'the mark was about the old workspace');
  assert.deepEqual({ ...row(p.org) }, { org_status: null, closed_at: null, org_version: before.org_version }, 'status and clock are unknown until the next read');
  assert.deepEqual(await retention(Date.now() + 400 * DAY), [], 'the job does not see the row');
  assert.ok(exists(other) && exists(p.org));
  // The next read at the core: closed again, with a clock, and no proof for the newly linked workspace.
  assert.equal(await (await sync()).refreshOrg(p.org), 'updated');
  assert.equal(row(p.org).org_status, 'closed');
  assert.ok(row(p.org).closed_at);
  assert.deepEqual(await retention(Date.now() + 400 * DAY), [], 'a closed personal org without the mark: kept');
  assert.ok(exists(other), 'the living user\'s workspace is not deleted on the old mark');
  assert.equal((await lastRun()).lastRun.keptPersonal, 1);
  db.prepare('DELETE FROM workspaces WHERE id IN (?, ?)').run(p.org, other);
});

test('hold: it wins over the erasure\'s mark', async () => {
  const p = await leftByErasure('Marked and held');
  process.env[HOLD] = p.org;
  assert.deepEqual(await retention(Date.now() + 400 * DAY), []);
  assert.ok(exists(p.org));
  assert.equal((await lastRun()).lastRun.keptHeld, 1);
  delete process.env[HOLD];
  leaves(p);
  await keptOnTheMark(p.org);
  assert.equal((await lastRun()).lastRun.keptHeld, 0);
});

// ── Personal orgs: other people in the workspace of an erased owner ──

const others = async (ws: string, mine: string[], gone: 'ignored' | 'counts') => {
  const { withSystemScope } = await import('../server/data/db.ts');
  const { othersInWorkspace } = await import('../server/data/accountDeletions/repo.ts');
  return withSystemScope('test', (d) => othersInWorkspace(d, ws, mine, gone));
};
const sql = (q: string, ...args: unknown[]) => db.prepare(q).run(...args);
/** A notebook, a section and a page, made by the workspace's owner. */
async function ownPage(u: TestUser) {
  return locally(async () => {
    const nb = (await app.call('POST', `/workspaces/${u.wsId}/notebooks`, u.token, { name: 'Own notes', visibility: 'private' })).data.id as string;
    const sec = (await app.call('POST', `/notebooks/${nb}/sections`, u.token, { name: 'Sec' })).data.id as string;
    const page = (await app.call('POST', `/sections/${sec}/pages`, u.token, { title: 'Own page' })).data.id as string;
    assert.ok(nb && sec && page);
    return { nb, sec, page };
  });
}

test('who else is in a workspace: every source is read; the owner\'s own content, seeded content and a second account of theirs are nobody else', async () => {
  const p = await personalOrg('Others by source');
  const { nb, page } = await ownPage(p.u);
  const guest = await locally(() => app.signUp('Others by source guest'));
  const W = p.org;
  const O = p.u.user.id;
  const G = guest.user.id;
  const at = ts();
  const id = () => crypto.randomUUID();
  await (await import('../server/data/db.ts')).withSystemScope('test', async (d) => (await import('../server/data/accounts/repo.ts')).ensureTombstone(d, 'deleted-user'));
  for (const gone of ['ignored', 'counts'] as const) assert.equal(await others(W, [O], gone), null, `the owner alone, with the welcome content and their own page (${gone})`);

  const task = id(), thread = id(), graph = id(), n1 = id(), n2 = id();
  sql('INSERT INTO tasks (id, workspace_id, title, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', task, W, 'Own task', O, at, at);
  sql('INSERT INTO comment_threads (id, workspace_id, page_id, created_by, created_at) VALUES (?, ?, ?, ?, ?)', thread, W, page, O, at);
  sql('INSERT INTO flow_graphs (id, workspace_id, name, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', graph, W, 'Own graph', O, at, at);
  for (const node of [n1, n2]) sql("INSERT INTO flow_nodes (id, graph_id, name, type, updated_by, created_at, updated_at) VALUES (?, ?, 'N', 'service', ?, ?, ?)", node, graph, O, at, at);
  sql("INSERT INTO flow_revisions (graph_id, created_at, user_id, kind, snapshot) VALUES (?, ?, NULL, 'base', ?)", graph, at, Buffer.from('x'));
  for (const gone of ['ignored', 'counts'] as const) assert.equal(await others(W, [O], gone), null, `more of the owner's own, and a graph's authorless first revision (${gone})`);

  const x = id();
  // [what, the reason expected, do it as `who`, undo]
  const cases: [string, 'member' | 'share' | 'work', (who: string | null) => unknown, () => unknown][] = [
    ['a member', 'member', (who) => sql("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)", W, who, at), () => sql('DELETE FROM workspace_members WHERE workspace_id = ? AND user_id <> ?', W, O)],
    ['a page share', 'share', (who) => sql('INSERT INTO page_shares (page_id, user_id, can_edit, created_by, created_at) VALUES (?, ?, 0, ?, ?)', page, who, O, at), () => sql('DELETE FROM page_shares WHERE page_id = ?', page)],
    ['a notebook share (the older table)', 'share', (who) => sql('INSERT INTO notebook_shares (notebook_id, user_id, created_by, created_at) VALUES (?, ?, ?, ?)', nb, who, O, at), () => sql('DELETE FROM notebook_shares WHERE notebook_id = ?', nb)],
    ['a notebook grant', 'share', (who) => sql("INSERT INTO notebook_grants (notebook_id, principal_kind, principal_id, role, created_by, created_at) VALUES (?, 'user', ?, 'view', ?, ?)", nb, who, O, at), () => sql("DELETE FROM notebook_grants WHERE notebook_id = ? AND principal_id <> ?", nb, O)],
    ['a notebook made', 'work', (who) => sql('UPDATE notebooks SET created_by = ? WHERE id = ?', who, nb), () => sql('UPDATE notebooks SET created_by = ? WHERE id = ?', O, nb)],
    ['a page made', 'work', (who) => sql('UPDATE pages SET created_by = ? WHERE id = ?', who, page), () => sql('UPDATE pages SET created_by = ? WHERE id = ?', O, page)],
    ['a page last edited', 'work', (who) => sql('UPDATE pages SET updated_by = ? WHERE id = ?', who, page), () => sql('UPDATE pages SET updated_by = NULL WHERE id = ?', page)],
    ['a page in the Trash', 'work', (who) => sql('UPDATE pages SET created_by = ?, deleted_at = ?, deleted_by = ?, trash_id = id WHERE id = ?', who, at, O, page), () => sql('UPDATE pages SET created_by = ?, deleted_at = NULL, deleted_by = NULL, trash_id = NULL WHERE id = ?', O, page)],
    ['a page version', 'work', (who) => sql('INSERT INTO page_versions (id, page_id, ydoc, author_id, page_updated_at, created_at) VALUES (?, ?, ?, ?, ?, ?)', x, page, Buffer.from('x'), who, at, at), () => sql('DELETE FROM page_versions WHERE id = ?', x)],
    ['a task made', 'work', (who) => sql('UPDATE tasks SET created_by = ? WHERE id = ?', who, task), () => sql('UPDATE tasks SET created_by = ? WHERE id = ?', O, task)],
    ['a task completed', 'work', (who) => sql('UPDATE tasks SET completed_by = ? WHERE id = ?', who, task), () => sql('UPDATE tasks SET completed_by = NULL WHERE id = ?', task)],
    ['a comment thread', 'work', (who) => sql('UPDATE comment_threads SET created_by = ? WHERE id = ?', who, thread), () => sql('UPDATE comment_threads SET created_by = ? WHERE id = ?', O, thread)],
    ['a comment', 'work', (who) => sql("INSERT INTO comments (id, thread_id, author_id, body, created_at) VALUES (?, ?, ?, 'Hello', ?)", x, thread, who, at), () => sql('DELETE FROM comments WHERE id = ?', x)],
    ['a file', 'work', (who) => sql("INSERT INTO files (id, workspace_id, page_id, name, ext, mime, size, created_by, created_at) VALUES (?, ?, ?, 'a.txt', '.txt', 'text/plain', 1, ?, ?)", x, W, page, who, at), () => sql('DELETE FROM files WHERE id = ?', x)],
    ['a file a page elsewhere still shows', 'work', (who) => sql("INSERT INTO files (id, workspace_id, from_workspace_id, name, ext, mime, size, created_by, created_at) VALUES (?, NULL, ?, 'a.txt', '.txt', 'text/plain', 1, ?, ?)", x, W, who, at), () => sql('DELETE FROM files WHERE id = ?', x)],
    ['a template', 'work', (who) => sql("INSERT INTO templates (id, workspace_id, name, content, created_by, created_at, updated_at) VALUES (?, ?, 'T', '{}', ?, ?, ?)", x, W, who, at, at), () => sql('DELETE FROM templates WHERE id = ?', x)],
    ['a private template', 'work', (who) => sql("INSERT INTO templates (id, workspace_id, name, visibility, content, created_by, created_at, updated_at) VALUES (?, ?, 'T', 'private', '{}', ?, ?, ?)", x, W, who, at, at), () => sql('DELETE FROM templates WHERE id = ?', x)],
    ['an edit the collaboration path recorded (page_clients)', 'work', (who) => sql('INSERT INTO page_clients (page_id, client_id, user_id, workspace_id, first_seen_at) VALUES (?, 7, ?, ?, ?)', page, who, W, at), () => sql('DELETE FROM page_clients WHERE page_id = ?', page)],
    ['a Flow graph', 'work', (who) => sql('UPDATE flow_graphs SET created_by = ? WHERE id = ?', who, graph), () => sql('UPDATE flow_graphs SET created_by = ? WHERE id = ?', O, graph)],
    ['a Flow node', 'work', (who) => sql('UPDATE flow_nodes SET updated_by = ? WHERE id = ?', who, n1), () => sql('UPDATE flow_nodes SET updated_by = ? WHERE id = ?', O, n1)],
    ['a Flow edge', 'work', (who) => sql("INSERT INTO flow_edges (id, graph_id, source_id, target_id, type, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'reads', ?, ?, ?)", x, graph, n1, n2, who, at, at), () => sql('DELETE FROM flow_edges WHERE id = ?', x)],
    ['a Flow revision', 'work', (who) => sql("INSERT INTO flow_revisions (graph_id, created_at, user_id, kind, snapshot) VALUES (?, ?, ?, 'edit', ?)", graph, at, who, Buffer.from('x')), () => sql("DELETE FROM flow_revisions WHERE graph_id = ? AND kind = 'edit'", graph)],
  ];
  /** Columns that are emptied when their account is deleted: the others name the "Deleted user" stand-in. */
  const emptied = new Set(['a page version', 'a Flow graph', 'a Flow node', 'a Flow edge', 'a Flow revision']);
  for (const [what, reason, does, undo] of cases) {
    does(G);
    assert.equal(await others(W, [O], 'ignored'), reason, `${what}: someone else's`);
    assert.equal(await others(W, [O], 'counts'), reason, `${what}: someone else's (counts)`);
    assert.equal(await others(W, [O, G], 'ignored'), null, `${what}: of a second account of the same person`);
    assert.equal(await others(W, [O, G], 'counts'), null, `${what}: of a second account of the same person (counts)`);
    undo();
    assert.equal(await others(W, [O], 'counts'), null, `${what}: undone`);
    // The same left by an account that is gone: the stand-in, or no author at all.
    if (reason !== 'work') continue;
    does(emptied.has(what) ? null : 'deleted-user');
    assert.equal(await others(W, [O], 'ignored'), null, `${what}, its account gone: not counted by the closed-org job`);
    assert.equal(await others(W, [O], 'counts'), 'work', `${what}, its account gone: someone else's to a caller that says so`);
    undo();
  }
  // Another workspace's content is never read.
  const far = await ownPage(guest);
  assert.ok(far.page);
  assert.equal(await others(W, [O], 'counts'), null);
  assert.equal(await others(guest.wsId, [O], 'ignored'), 'member');
  sql('DELETE FROM flow_graphs WHERE id = ?', graph);
});

test('personal org of an erased owner, a former member\'s work is in it: kept with the reason while that account exists, and not deleted by the job once it is gone too', async () => {
  const p = await personalOrg('Work left behind');
  const { page } = await ownPage(p.u);
  const guest = await locally(() => app.signUp('Work left behind guest'));
  sql('UPDATE pages SET updated_by = ? WHERE id = ?', guest.user.id, page); // was in the workspace once, edited the owner's page, left
  process.env.CORE_ACCOUNT_ERASURE = 'off'; // the owner's task is recorded and held
  const id = await sendDeletion(p.sub, [p.org]);
  await until(() => taskStatus(id) === 'open');
  await closesPersonal(p);
  assert.equal(n('SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ?', p.org), 0, 'nobody is a member');
  const run = await logged(() => retention());
  assert.deepEqual(run.out, []);
  assert.match(run.lines, /closed_personal_org_shared/);
  assert.match(run.lines, /reason\W+work\b/, 'the alert says why: work');
  assert.equal((await lastRun()).lastRun.keptShared, 1);
  // Once that account is deleted too, its edit is the "Deleted user" stand-in's, like the owner's own work will be.
  const { deleteAccount } = await import('../server/accounts.ts');
  await locally(async () => assert.ok(await deleteAccount(guest.user.id)));
  assert.equal((db.prepare('SELECT updated_by FROM pages WHERE id = ?').get(page) as { updated_by: string }).updated_by, 'deleted-user');
  await leftToErasure(p.org); // whose work that was cannot be told here any more: the erasure and the operator decide
  assert.equal(pageThere(page), true);
  db.prepare('DELETE FROM core_account_deletions WHERE deletion_id = ?').run(id);
});

test('personal org with the owner\'s task on record, a live page share to someone outside it: kept with the reason; without the share still not deleted by the job', async () => {
  const p = await personalOrg('Shared page');
  const { page } = await ownPage(p.u);
  const reader = await locally(() => app.signUp('Shared page reader'));
  sql('INSERT INTO page_shares (page_id, user_id, can_edit, created_by, created_at) VALUES (?, ?, 0, ?, ?)', page, reader.user.id, p.u.user.id, ts());
  process.env.CORE_ACCOUNT_ERASURE = 'off'; // the task is recorded and held
  const id = await sendDeletion(p.sub, [p.org]);
  await until(() => taskStatus(id) === 'open');
  await closesPersonal(p);
  const run = await logged(() => retention());
  assert.deepEqual(run.out, [], 'the reader still has the page');
  assert.match(run.lines, /closed_personal_org_shared/);
  assert.match(run.lines, /reason\W+share\b/, 'the alert says why: share');
  assert.equal((await lastRun()).lastRun.keptShared, 1);
  assert.equal(pageThere(page), true);
  sql('DELETE FROM page_shares WHERE page_id = ?', page);
  await leftToErasure(p.org);
  db.prepare('DELETE FROM core_account_deletions WHERE deletion_id = ?').run(id);
});

test('personal org: the other member has an account.deleted of their own on record: not "someone else"; the job leaves the workspace to the erasure', async () => {
  const p = await withGuest('Both erased');
  const guestSub = crypto.randomUUID();
  sql('UPDATE users SET external_sub = ? WHERE id = ?', guestSub, p.guest.user.id);
  process.env.CORE_ACCOUNT_ERASURE = 'off'; // both tasks recorded and held: both accounts are still here
  const ids = [await sendDeletion(p.sub, [p.org]), await sendDeletion(guestSub, [])];
  await until(() => ids.every((i) => taskStatus(i) === 'open'));
  assert.equal(n('SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ?', p.org), 1, 'the guest is still a member');
  assert.doesNotMatch(await leftToErasure(p.org, Date.now()), /closed_personal_org_shared/, 'not alerted as shared');
  for (const i of ids) db.prepare('DELETE FROM core_account_deletions WHERE deletion_id = ?').run(i);
});

test('personal org: the other member\'s task names their local account id (no shared account): not "someone else" either', async () => {
  const p = await withGuest('Both erased, local id');
  process.env.CORE_ACCOUNT_ERASURE = 'off'; // both tasks recorded and held
  assert.equal((db.prepare('SELECT external_sub FROM users WHERE id = ?').get(p.guest.user.id) as { external_sub: string | null }).external_sub, null);
  const own = await sendDeletion(p.sub, [p.org]);
  await until(() => taskStatus(own) === 'open');
  assert.deepEqual(await retention(), [], 'the guest counts while no task names them');
  const theirs = await sendDeletion(p.guest.user.id, []);
  await until(() => taskStatus(theirs) === 'open');
  assert.equal(n('SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ?', p.org), 1, 'the guest is still a member');
  assert.doesNotMatch(await leftToErasure(p.org, Date.now() + 2 * DAY), /closed_personal_org_shared/, 'not alerted as shared');
  for (const i of [own, theirs]) db.prepare('DELETE FROM core_account_deletions WHERE deletion_id = ?').run(i);
});

test('personal org of an erased owner, a former member wrote into a page and nothing else names them: kept through the editor record', async () => {
  const p = await personalOrg('Typed and left');
  const { page } = await ownPage(p.u);
  const guest = await locally(() => app.signUp('Typed and left guest'));
  sql('INSERT INTO page_clients (page_id, client_id, user_id, workspace_id, first_seen_at) VALUES (?, 11, ?, ?, ?)', page, guest.user.id, p.org, ts());
  const tpl = crypto.randomUUID();
  process.env.CORE_ACCOUNT_ERASURE = 'off';
  const id = await sendDeletion(p.sub, [p.org]);
  await until(() => taskStatus(id) === 'open');
  await closesPersonal(p);
  const run = await logged(() => retention());
  assert.deepEqual(run.out, []);
  assert.match(run.lines, /reason\W+work\b/);
  // The record is pruned; a template the same person made keeps the workspace as well.
  sql('DELETE FROM page_clients WHERE page_id = ?', page);
  sql("INSERT INTO templates (id, workspace_id, name, content, created_by, created_at, updated_at) VALUES (?, ?, 'T', '{}', ?, ?, ?)", tpl, p.org, guest.user.id, ts(), ts());
  assert.deepEqual(await retention(), []);
  assert.equal((await lastRun()).lastRun.keptShared, 1);
  sql('DELETE FROM templates WHERE id = ?', tpl);
  await leftToErasure(p.org);
  db.prepare('DELETE FROM core_account_deletions WHERE deletion_id = ?').run(id);
});

test('personal org with the owner\'s task on record: someone is let in later: the alert names the reason from then on', async () => {
  const p = await withGuest('Let in meanwhile');
  leaves(p);
  process.env.CORE_ACCOUNT_ERASURE = 'off';
  const id = await sendDeletion(p.sub, [p.org]);
  await until(() => taskStatus(id) === 'open');
  await leftToErasure(p.org, Date.now());
  sql("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)", p.org, p.guest.user.id, ts());
  const run = await logged(() => retention());
  assert.deepEqual(run.out, []);
  assert.match(run.lines, /reason\W+member\b/, 'the alert says why: member');
  assert.ok(exists(p.org));
  assert.deepEqual({ shared: (await lastRun()).lastRun.keptShared, changed: (await lastRun()).lastRun.changedMeanwhile }, { shared: 1, changed: 0 });
  db.prepare('DELETE FROM core_account_deletions WHERE deletion_id = ?').run(id);
});

test('a closed TEAM org is not part of this: deleted when due, whoever is in it', async () => {
  const { ws } = await closedTeam('Team with people');
  const other = await locally(() => app.signUp('Team with people member'));
  sql("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)", ws, other.user.id, ts());
  assert.deepEqual(await retention(), [ws]);
  assert.equal((await lastRun()).lastRun.keptShared, 0);
});

// ── The operator's hold ──

/** A page of the workspace that has been in the Trash for 61 days. */
async function oldTrash(ws: string) {
  const nb = (await app.call('POST', `/workspaces/${ws}/notebooks`, solo.token, { name: 'Trash test', visibility: 'shared' })).data.id as string;
  const sec = (await app.call('POST', `/notebooks/${nb}/sections`, solo.token, { name: 'Sec' })).data.id as string;
  const page = (await app.call('POST', `/sections/${sec}/pages`, solo.token, { title: 'In the Trash' })).data.id as string;
  db.prepare('UPDATE pages SET deleted_at = ?, deleted_by = ?, trash_id = id WHERE id = ?').run(ago(61), solo.user.id, page);
  return page;
}
const expiry = async () => {
  const { withSystemScope } = await import('../server/data/db.ts');
  const { purgeExpired } = await import('../server/data/trash/repo.ts');
  return withSystemScope('housekeeping', (d) => purgeExpired(d));
};
const pageThere = (id: string) => n('SELECT COUNT(*) AS n FROM pages WHERE id = ?', id) === 1;

test('hold: a named org is not deleted and its Trash does not expire; others go on; removing the hold deletes what is due', async () => {
  const held = await teamOrg('Held');
  const other = await teamOrg('Not held');
  const heldPage = await oldTrash(held.ws);
  const otherPage = await oldTrash(other.ws);
  await closes(held.ws, ago(40));
  await closes(other.ws, ago(40));
  process.env[HOLD] = ` ,${held.ws.toUpperCase()},\n `; // white space, commas, and the id in another letter case
  const before = reads(held.ws);

  const run = await logged(async () => ({ expired: await expiry(), deleted: await retention() }));
  assert.match(run.lines, /closed-org retention hold active/, 'the log says the hold is active');
  assert.ok(run.lines.includes(held.ws.toLowerCase()), 'and names the org id');
  assert.ok(pageThere(heldPage), 'the held org\'s Trash is left alone');
  assert.ok(!pageThere(otherPage), 'another closed org\'s Trash expires as before');
  assert.deepEqual(run.out.deleted, [other.ws]);
  assert.ok(exists(held.ws));
  assert.equal(reads(held.ws), before, 'the core is not even asked about a held org');
  const s = await lastRun();
  assert.equal(s.lastRun.keptHeld, 1);
  assert.deepEqual({ malformed: s.hold.malformed, has: s.hold.orgIds.includes(held.ws.toLowerCase()), unknown: s.hold.unknownIds }, { malformed: false, has: true, unknown: [] }, 'the status page shows the hold');
  assert.deepEqual(await retention(Date.now() + 400 * DAY), [], 'for as long as it is set');

  delete process.env[HOLD];
  assert.ok((await expiry()) >= 1);
  assert.ok(!pageThere(heldPage), 'hold removed: the Trash expires at the next daily run');
  assert.deepEqual(await retention(), [held.ws], 'and the workspace, whose 30 days passed under the hold, is deleted at the next hourly run');
});

test('hold: a value that cannot be read holds every closed org and its Trash, with a clear log line', async () => {
  const a = await teamOrg('Malformed A');
  const b = await teamOrg('Malformed B');
  const open = await teamOrg('Open org');
  const pageA = await oldTrash(a.ws);
  const pageOpen = await oldTrash(open.ws);
  await closes(a.ws, ago(40));
  await closes(b.ws, ago(40));
  for (const bad of [`${a.ws};${b.ws}`, `${a.ws}, "quoted"`, '*', `${a.ws} org/with/slash`]) {
    process.env[HOLD] = bad;
    (await retentionModule()).resetRetentionWarnings(); // the hold's line is logged when it changes, and again once a day
    const run = await logged(async () => ({ expired: await expiry(), deleted: await retention(Date.now() + 400 * DAY) }));
    assert.deepEqual(run.out.deleted, [], `${JSON.stringify(bad)}: nothing is deleted`);
    assert.match(run.lines, /value not readable, every closed org is held/, JSON.stringify(bad));
    assert.ok(pageThere(pageA), 'no closed org\'s Trash expires');
    assert.ok(exists(a.ws) && exists(b.ws));
    const s = await lastRun();
    assert.equal(s.hold.malformed, true);
    assert.equal(s.lastRun.keptHeld, 2);
  }
  assert.ok(!pageThere(pageOpen), 'the Trash of orgs that are not closed is not affected');
  process.env[HOLD] = `${a.ws}`;
  assert.deepEqual(await retention(), [b.ws], 'a readable value holds only what it names');
});

test('hold: an id that matches no org (a slip, "all", "true") holds every closed org and its Trash, and says so', async () => {
  const a = await teamOrg('Unknown id A');
  const b = await teamOrg('Unknown id B');
  const pageA = await oldTrash(a.ws);
  await closes(a.ws, ago(40));
  await closes(b.ws, ago(40));
  const slip = `${a.ws.slice(0, -1)}${a.ws.endsWith('0') ? '1' : '0'}`;
  for (const value of [slip, `${a.ws}, ${slip}`, 'all', 'TRUE']) {
    process.env[HOLD] = value;
    (await retentionModule()).resetRetentionWarnings();
    const run = await logged(async () => ({ expired: await expiry(), deleted: await retention(Date.now() + 400 * DAY) }));
    assert.deepEqual(run.out.deleted, [], `${JSON.stringify(value)}: nothing is deleted`);
    assert.match(run.lines, /an id matches no org, every closed org is held/, JSON.stringify(value));
    assert.ok(pageThere(pageA), 'no closed org\'s Trash expires');
    const s = await lastRun();
    assert.equal(s.hold.malformed, true, JSON.stringify(value));
    assert.deepEqual(s.hold.unknownIds, [value.split(', ').pop()!.toLowerCase()], 'the status page names the id that matches nothing');
    assert.equal(s.lastRun.keptHeld, 2);
  }
  process.env[HOLD] = ',';
  assert.deepEqual({ ...(await lastRun()).hold }, { malformed: false, orgIds: [], unknownIds: [] }, 'separators only: no hold');
  process.env[HOLD] = b.ws;
  assert.deepEqual(await retention(), [a.ws], 'set between two runs of one process: read on every run');
  assert.equal((await lastRun()).lastRun.keptHeld, 1);
});

test('hold: the parser', async () => {
  const { parseRetentionHold, settleRetentionHold, isHeld } = await import('../server/identity/retentionHold.ts');
  assert.deepEqual(parseRetentionHold(undefined), { orgs: new Set(), malformed: false, unknown: [] });
  assert.deepEqual(parseRetentionHold('  '), { orgs: new Set(), malformed: false, unknown: [] });
  assert.deepEqual(parseRetentionHold(' , ,\n'), { orgs: new Set(), malformed: false, unknown: [] });
  assert.deepEqual(parseRetentionHold('A-1, b_2\nC:3'), { orgs: new Set(['a-1', 'b_2', 'c:3']), malformed: false, unknown: [] }, 'ids are held in lower case');
  assert.deepEqual(parseRetentionHold('a-1, b 2 "c"'), { orgs: new Set(), malformed: true, unknown: [] });
  assert.deepEqual(parseRetentionHold('x'.repeat(201)), { orgs: new Set(), malformed: true, unknown: [] });
  assert.equal(parseRetentionHold(Array.from({ length: 201 }, (_, i) => `id${i}`).join(',')).malformed, true, 'more ids than the limit');
  const some = settleRetentionHold(parseRetentionHold('A-1, b_2'), ['a-1', 'B_2']);
  assert.deepEqual({ malformed: some.malformed, unknown: some.unknown }, { malformed: false, unknown: [] });
  assert.deepEqual([isHeld(some, 'A-1'), isHeld(some, 'b_2'), isHeld(some, 'c')], [true, true, false]);
  const slip = settleRetentionHold(parseRetentionHold('a-1, zz'), ['a-1']);
  assert.deepEqual({ malformed: slip.malformed, unknown: slip.unknown }, { malformed: true, unknown: ['zz'] });
  assert.ok(isHeld(slip, 'anything'), 'an id that matches no org holds every org');
});
