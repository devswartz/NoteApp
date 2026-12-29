// The closed-org retention job (server/identity/orgRetention.ts) and the clock it runs on (org_workspaces.closed_at),
// against the mock core. A workspace is not deleted on the stored row alone:
//   - the clock follows the status: any change away from closed clears it, a later closing starts a new one, a repeated
//     or older event neither clears nor restarts it;
//   - before deleting, the org is read again at the core: only "closed" deletes; active is applied; 404, no answer, an
//     error or an answer without a status keep the content;
//   - a personal org is deleted only with stored evidence that its owner's account was deleted;
//   - an org reopened between the check and the deletion keeps its content;
//   - the operator's hold (CLOSED_ORG_RETENTION_HOLD) stops the deletion and the Trash expiry of the org's workspace,
//     not the erasure of an account.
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
  const m = (await import('../server/identity/orgRetention.ts')) as { retentionHooks?: { beforeDelete?: unknown }; resetRetentionWarnings?: () => void };
  if (m.retentionHooks) delete m.retentionHooks.beforeDelete;
  m.resetRetentionWarnings?.();
  for (const org of made) db.prepare('DELETE FROM org_workspaces WHERE org_id = ?').run(org);
  made = [];
});

const n = (sql: string, ...args: unknown[]) => Number((db.prepare(sql).get(...args) as { n: number }).n);
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const row = (org: string) => db.prepare('SELECT org_status, closed_at, org_version FROM org_workspaces WHERE org_id = ?').get(org) as { org_status: string | null; closed_at: string | null; org_version: number | null };
const exists = (ws: string) => n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', ws) === 1;
const sync = () => import('../server/identity/orgSync.ts');
const retentionModule = () => import('../server/identity/orgRetention.ts');
/** One run of the job, as the hourly timer makes it (`at`: the job's clock). */
const retention = async (at = Date.now()) => (await retentionModule()).runClosedOrgRetention(at);
const lastRun = async () => {
  const s = (await app.call('GET', '/admin/workspace-authority', admin.token)).data.closedOrgRetention as { lastRun: Record<string, number>; hold: { malformed: boolean; orgIds: string[] } };
  assert.ok(s, 'the admin status page reports the job');
  return s;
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

test('a row already closed without a clock gets one from the job: the core\'s closed_at when it gives one, else now; never an earlier guess', async () => {
  const a = await teamOrg('No clock, core has the time');
  const b = await teamOrg('No clock, core has no time');
  const c = await teamOrg('No clock, active at the core');
  const coreTime = ago(12);
  core.directory.upsertOrg({ id: a.ws, status: 'closed', closed_at: coreTime });
  core.directory.upsertOrg({ id: b.ws, status: 'closed' });
  for (const t of [a, b, c]) db.prepare("UPDATE org_workspaces SET org_status = 'closed', closed_at = NULL, created_at = ?, synced_at = ? WHERE org_id = ?").run(ago(300), ago(200), t.ws);
  const t0 = Date.now();
  assert.deepEqual(await retention(), [], 'nothing is deleted in the run that starts the clocks');
  assert.equal(row(a.ws).closed_at, coreTime);
  const started = row(b.ws).closed_at;
  assert.ok(started && Date.parse(started) >= t0 - 1000, `now, not a time taken from other columns: ${started}`);
  assert.deepEqual({ s: row(c.ws).org_status, c: row(c.ws).closed_at }, { s: 'active', c: null }, 'not closed at the core: its status is applied');
  assert.equal((await lastRun()).lastRun.clocksStarted, 2);
  assert.deepEqual(await retention(Date.now() + 29 * DAY), [a.ws], 'each from its own clock');
  assert.ok(exists(b.ws));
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

test('team org, the core answers 404: content kept, never read as closed, reported on every run', async () => {
  const { ws } = await closedTeam('Not visible');
  core.directory.uninstall(ws);
  const first = await logged(() => retention());
  assert.deepEqual(first.out, []);
  assert.ok(exists(ws));
  assert.deepEqual({ s: row(ws).org_status, c: row(ws).closed_at !== null }, { s: 'closed', c: true }, 'the row stays as it is');
  assert.match(first.lines, /closed_org_not_visible/, 'an alert an operator can match');
  assert.equal((await lastRun()).lastRun.keptNotVisible, 1);
  const second = await logged(() => retention(Date.now() + 400 * DAY));
  assert.deepEqual(second.out, []);
  assert.doesNotMatch(second.lines, /closed_org_not_visible/, 'one alert per org and process, not one per hour');
  assert.equal((await lastRun()).lastRun.keptNotVisible, 1, 'but counted on the status page on every run');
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
  assert.ok(exists(ws));
  assert.deepEqual({ s: row(ws).org_status, c: row(ws).closed_at !== null }, { s: 'closed', c: true });

  core.directory.state.orgReads.clear();
  assert.deepEqual(await retention(), [ws], 'the core answers "closed" again: deleted');
});

test('team org, purged at the core (short form: id, kind, status, closed_at): still "closed", deleted', async () => {
  const { ws } = await closedTeam('Purged at the core');
  core.directory.uninstall(ws);
  core.directory.state.orgReads.set(ws, { status: 200, body: { id: ws, kind: 'team', status: 'closed', closed_at: ago(200) } });
  assert.deepEqual(await retention(), [ws]);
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

test('personal org closed at the core, no account.deleted, the owner\'s account still here: kept, with one warning', async () => {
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
  assert.doesNotMatch(second.lines, /closed_personal_org_kept/, 'one warning, not one per hour');
  assert.equal((await lastRun()).lastRun.keptPersonal, 1, 'counted on the status page on every run');
  assert.deepEqual({ s: row(p.org).org_status, c: row(p.org).closed_at !== null }, { s: 'closed', c: true });
});

test('personal org: account.deleted recorded before org.closed, then 30 days: deleted', async () => {
  const p = await personalOrg('Deleted then closed');
  process.env.CORE_ACCOUNT_ERASURE = 'off'; // the task is recorded and held: the erasure itself does not run in this test
  const id = await sendDeletion(p.sub, [p.org]);
  await until(() => taskStatus(id) === 'open');
  await closesPersonal(p);
  assert.ok(exists(p.org), 'held: not erased yet');
  assert.deepEqual(await retention(), [p.org]);
  assert.ok(!exists(p.org));
  assert.equal(n('SELECT COUNT(*) AS n FROM core_ignored_orgs WHERE org_id = ?', p.org), 0, 'no marker that would keep the org id');
});

test('personal org: org.closed first (kept), account.deleted recorded after: deleted on the next run', async () => {
  const p = await personalOrg('Closed then deleted');
  await closesPersonal(p);
  assert.deepEqual(await retention(), []);
  assert.ok(exists(p.org));
  process.env.CORE_ACCOUNT_ERASURE = 'off';
  const id = await sendDeletion(p.sub, [p.org]);
  await until(() => taskStatus(id) === 'open');
  assert.deepEqual(await retention(), [p.org]);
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
});

/** A personal workspace someone else is in: the erasure of its owner leaves it (docs/design/core-account-erasure.md). */
async function leftByErasure(name: string, mappedBy: string) {
  const p = await personalOrg(name, mappedBy);
  const other = await locally(() => app.signUp(`${name} guest`));
  db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").run(p.org, other.user.id, ts());
  await closesPersonal(p);
  const id = await sendDeletion(p.sub, [p.org]);
  await until(() => taskStatus(id) === 'confirmed');
  assert.ok(exists(p.org), 'the erasure leaves a workspace someone else is in');
  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id = ?', p.u.user.id), 0, 'the owner\'s account is gone');
  assert.equal(n('SELECT COUNT(*) AS n FROM core_account_deletions WHERE sub IS NOT NULL AND deletion_id = ?', id), 0, 'and the confirmed task no longer names anyone');
  return p;
}

test('personal org whose task is long confirmed: the deleted owner account is the evidence (creator = the "Deleted user" stand-in)', async () => {
  const p = await leftByErasure('Owner erased', 'personal_new');
  assert.equal((db.prepare('SELECT created_by FROM workspaces WHERE id = ?').get(p.org) as { created_by: string }).created_by, 'deleted-user');
  assert.deepEqual(await retention(), [p.org]);
});

test('personal org Notivelo did not make itself (an imported mapping): a deleted creator is not evidence about its owner, kept', async () => {
  const p = await leftByErasure('Imported mapping', 'auto');
  assert.deepEqual(await retention(Date.now() + 400 * DAY), []);
  assert.ok(exists(p.org));
  assert.equal((await lastRun()).lastRun.keptPersonal, 1);
});

test('personal org: a deleted creator while an owner of the org still has an account here: kept', async () => {
  const p = await leftByErasure('Owner back', 'personal_new');
  // An owner of this org with a live account (the mirror names a sub that a user row carries).
  const back = await locally(() => app.signUp('Owner back again'));
  const sub = crypto.randomUUID();
  db.prepare('UPDATE users SET external_sub = ? WHERE id = ?').run(sub, back.user.id);
  db.prepare("INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at) VALUES (?, ?, 'personal', 'x', 'ended', 'owner', '[]', 3, ?)").run(sub, p.org, ts());
  assert.deepEqual(await retention(Date.now() + 400 * DAY), []);
  assert.ok(exists(p.org));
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
  process.env[HOLD] = ` ${held.ws},\n${crypto.randomUUID()} `; // a second id that matches nothing; white space and commas
  const before = reads(held.ws);

  const run = await logged(async () => ({ expired: await expiry(), deleted: await retention() }));
  assert.match(run.lines, /closed-org retention hold active/, 'the log says the hold is active');
  assert.ok(run.lines.includes(held.ws), 'and names the org id');
  assert.ok(pageThere(heldPage), 'the held org\'s Trash is left alone');
  assert.ok(!pageThere(otherPage), 'another closed org\'s Trash expires as before');
  assert.deepEqual(run.out.deleted, [other.ws]);
  assert.ok(exists(held.ws));
  assert.equal(reads(held.ws), before, 'the core is not even asked about a held org');
  const s = await lastRun();
  assert.equal(s.lastRun.keptHeld, 1);
  assert.deepEqual({ malformed: s.hold.malformed, has: s.hold.orgIds.includes(held.ws) }, { malformed: false, has: true }, 'the status page shows the hold');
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

test('hold: the parser', async () => {
  const { parseRetentionHold } = await import('../server/identity/retentionHold.ts');
  assert.deepEqual(parseRetentionHold(undefined), { orgs: new Set(), malformed: false });
  assert.deepEqual(parseRetentionHold('  '), { orgs: new Set(), malformed: false });
  assert.deepEqual(parseRetentionHold('a-1, b_2\nc:3'), { orgs: new Set(['a-1', 'b_2', 'c:3']), malformed: false });
  assert.deepEqual(parseRetentionHold('a-1, b 2 "c"'), { orgs: new Set(), malformed: true });
  assert.deepEqual(parseRetentionHold('x'.repeat(201)), { orgs: new Set(), malformed: true });
});
