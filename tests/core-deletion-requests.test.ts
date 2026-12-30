// Requests to delete an account, on record (docs/design/shared-account-delete.md "Deletion requests on record";
// server/identity/deletionRequests.ts; migration 051), against the mock core:
//   - the switch: off (the default) answers 202 and stores nothing, exactly as before; `record` stores;
//   - one row per deletion id; a cancel wins for its id in either order; repeats change nothing;
//   - the person's account events are ordered by account_version: an old one replayed after a newer one is ignored,
//     a new request after a cancel (new id, higher version) counts;
//   - nobody here with that id: 202, nothing stored;
//   - an account read sets the planned day whatever the version says; a day in the past closes nothing;
//   - the 90-day prune never removes a pending row; the erasure removes the person's rows;
//   - a request never deletes anything.
import { before, after, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { startMockCore, type MockCore } from './fixtures/mockCore.ts';

const PUBLIC = 'http://localhost:5173';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nv-deletion-requests-'));
const KEY_FILE = path.join(tmp, 'notivelo-core.key');
const SECRET_FILE = path.join(tmp, 'core_webhook_secret');
const SECRET = crypto.randomBytes(32).toString('hex');
const SWITCH = 'SHARED_SPACE_WARNING';
const DAY = 864e5;

let core: MockCore;
let app: TestApp;
let db: typeof import('../server/db.ts').db;
let admin: TestUser;
let seq = 0;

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
  delete process.env[SWITCH];
  app = await startTestApp();
  db = (await import('../server/db.ts')).db;
  admin = await app.signUp('Admin'); // the first account: instance admin
  db.prepare('UPDATE users SET external_sub = ? WHERE id = ?').run(admin.user.id, admin.user.id);
});
after(async () => {
  await app.close();
  await core.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
afterEach(async () => {
  delete process.env[SWITCH];
  delete process.env.CORE_ACCOUNT_ERASURE;
  core.failAccounts.status = 0;
  process.env.AUTH_MODE = 'both';
  await app.call('PUT', '/admin/workspace-authority', admin.token, { mode: null });
});

interface Row {
  deletion_id: string;
  sub: string;
  account_version: number | null;
  requested_at: string | null;
  planned_at: string | null;
  status: string;
  source: string;
  closed_at: string | null;
  checked_at: string | null;
  check_error: string | null;
}
const rowsOf = (sub: string) => db.prepare('SELECT * FROM core_deletion_requests WHERE sub = ? ORDER BY received_at, deletion_id').all(sub) as Row[];
const row = (id: string) => db.prepare('SELECT * FROM core_deletion_requests WHERE deletion_id = ?').get(id) as Row | undefined;
const total = () => Number((db.prepare('SELECT COUNT(*) AS n FROM core_deletion_requests').get() as { n: number }).n);
const userExists = (id: string) => !!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id);
const newId = () => `del_${crypto.randomBytes(8).toString('hex')}`;
const inDays = (d: number) => new Date(Date.now() + d * DAY).toISOString();
const requests = () => import('../server/identity/deletionRequests.ts');

/** A person with an account here that is linked to the account service, and the same person at the mock core. */
async function person(name: string) {
  const u = await app.signUp(`${name}${++seq}`);
  const sub = crypto.randomUUID();
  db.prepare('UPDATE users SET external_sub = ? WHERE id = ?').run(sub, u.user.id);
  const account = core.addAccount({ sub, email: u.user.email });
  return { ...u, sub, account };
}

/** One signed webhook; the status and the answer. */
async function send(ev: Record<string, unknown>) {
  const raw = JSON.stringify(ev);
  const res = await fetch(`${app.origin}/api/core/webhooks`, { method: 'POST', headers: { 'content-type': 'application/json', 'core-signature': core.signWebhook(SECRET, raw) }, body: raw });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
const requested = (sub: string, id: string, version: number, finalAt = inDays(30), more: Record<string, unknown> = {}) =>
  send(core.webhookEvent({ type: 'account.deletion_requested', subject: sub, data: { account_version: version, deletion_id: id, requested_at: new Date().toISOString(), final_at: finalAt, cancellable: true, requested_via: 'self', ...more } }));
const cancelled = (sub: string, id: string, version: number) =>
  send(core.webhookEvent({ type: 'account.deletion_cancelled', subject: sub, data: { account_version: version, deletion_id: id, cancelled_at: new Date().toISOString() } }));

/** The number of rows in every table but the request table itself. */
function everyCount(): Record<string, number> {
  const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((t) => t.name);
  const out: Record<string, number> = {};
  for (const t of names) {
    if (t === 'core_deletion_requests') continue;
    try {
      out[t] = Number((db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get() as { n: number }).n);
    } catch {
      /* a virtual table's shadow that cannot be counted */
    }
  }
  return out;
}

test('the switch is off by default: both events are answered 202 and ignored, nothing is stored, no account is read', async () => {
  const p = await person('Off');
  const { requestRecording, checkPendingRequests, applyAccountRead } = await requests();
  for (const v of [undefined, '', 'off', '0', 'on', '1', 'true', 'notify', 'delete']) {
    if (v === undefined) delete process.env[SWITCH];
    else process.env[SWITCH] = v;
    assert.equal(requestRecording(), 'off', String(v));
    const id = newId();
    assert.deepEqual(await requested(p.sub, id, 5), { status: 202, body: { ok: true, ignored: true } }, String(v));
    assert.deepEqual(await cancelled(p.sub, id, 6), { status: 202, body: { ok: true, ignored: true } }, String(v));
  }
  assert.equal(total(), 0);
  // Off: no account read is made and a read handed in changes nothing.
  const calls = core.apiCalls.length;
  assert.equal(await checkPendingRequests(), 0);
  assert.equal(core.apiCalls.length, calls);
  assert.equal(await applyAccountRead({ sub: p.sub, status: 'deleting', email: null, email_verified: false, verified_by: null, name: null, deletion: { id: newId(), final_at: inDays(3) } }), 'nothing');
  assert.equal(total(), 0);
  process.env[SWITCH] = ' Record ';
  assert.equal(requestRecording(), 'record');
});

test('record: a request is stored under its deletion id with what the event said; a repeat changes nothing', async () => {
  process.env[SWITCH] = 'record';
  const p = await person('Asked');
  const id = newId();
  const finalAt = inDays(30);
  assert.deepEqual(await requested(p.sub, id, 7, finalAt), { status: 202, body: { ok: true, recorded: true } });
  const first = row(id)!;
  assert.equal(first.sub, p.sub);
  assert.equal(first.status, 'pending');
  assert.equal(Number(first.account_version), 7);
  assert.equal(first.planned_at, finalAt);
  assert.equal(first.source, 'webhook');
  assert.equal(first.closed_at, null);
  assert.ok(first.requested_at);
  // The same event again, also as a new delivery with another event id and another date: the row is as it was.
  assert.deepEqual(await requested(p.sub, id, 7, inDays(2)), { status: 202, body: { ok: true, ignored: true } });
  assert.deepEqual(row(id), first);
  assert.equal(rowsOf(p.sub).length, 1);
  assert.equal(userExists(p.user.id), true);
});

test('record: the events are taken in every authority mode', async () => {
  process.env[SWITCH] = 'record';
  const p = await person('Modes');
  process.env.AUTH_MODE = 'oidc';
  let version = 10;
  for (const mode of [null, 'shadow', 'core']) {
    const set = await app.call('PUT', '/admin/workspace-authority', admin.token, { mode });
    assert.equal(set.status, 200, String(mode));
    const id = newId();
    assert.equal((await requested(p.sub, id, ++version)).body.recorded, true, String(mode));
    assert.equal(row(id)!.status, 'pending', String(mode));
    assert.equal((await cancelled(p.sub, id, ++version)).body.recorded, true, String(mode));
    assert.equal(row(id)!.status, 'cancelled', String(mode));
  }
  assert.equal(rowsOf(p.sub).length, 3);
});

test('record: a cancel wins for its deletion id, after the request and before it', async () => {
  process.env[SWITCH] = 'record';
  const p = await person('Cancel');
  // In order: request, then cancel.
  const a = newId();
  await requested(p.sub, a, 5);
  assert.deepEqual(await cancelled(p.sub, a, 6), { status: 202, body: { ok: true, recorded: true } });
  assert.equal(row(a)!.status, 'cancelled');
  assert.ok(row(a)!.closed_at);
  assert.equal(Number(row(a)!.account_version), 6);
  const after = row(a);
  assert.deepEqual(await cancelled(p.sub, a, 6), { status: 202, body: { ok: true, ignored: true } }); // a repeat
  assert.deepEqual(await requested(p.sub, a, 5), { status: 202, body: { ok: true, ignored: true } }); // the request replayed
  assert.deepEqual(row(a), after);

  // Out of order: the cancel of another request arrives first, then its request.
  const q = await person('CancelFirst');
  const b = newId();
  assert.deepEqual(await cancelled(q.sub, b, 9), { status: 202, body: { ok: true, recorded: true } });
  assert.equal(row(b)!.status, 'cancelled');
  assert.equal(row(b)!.requested_at, null);
  const tomb = row(b);
  assert.deepEqual(await requested(q.sub, b, 8), { status: 202, body: { ok: true, ignored: true } });
  assert.deepEqual(row(b), tomb);
  // Also when the late request claims a higher version: the cancel is for this id, and it stays cancelled.
  assert.deepEqual(await requested(q.sub, b, 99), { status: 202, body: { ok: true, ignored: true } });
  assert.deepEqual(row(b), tomb);
  assert.equal(rowsOf(q.sub).length, 1);
});

test('record: request, cancel, request again with a new id: the new one counts; old events replayed after it change nothing', async () => {
  process.env[SWITCH] = 'record';
  const p = await person('Again');
  const a = newId();
  const b = newId();
  await requested(p.sub, a, 5);
  await cancelled(p.sub, a, 6);
  assert.deepEqual(await requested(p.sub, b, 7), { status: 202, body: { ok: true, recorded: true } });
  assert.deepEqual(rowsOf(p.sub).map((r) => [r.deletion_id, r.status]).sort(), [[a, 'cancelled'], [b, 'pending']].sort());
  const snapshot = rowsOf(p.sub);
  // Every earlier event once more, in any order, and a request that was never seen here with a version below the newest.
  const never = newId();
  for (const r of [await cancelled(p.sub, a, 6), await requested(p.sub, a, 5), await requested(p.sub, never, 4), await requested(p.sub, never, 7)])
    assert.deepEqual(r, { status: 202, body: { ok: true, ignored: true } });
  assert.deepEqual(rowsOf(p.sub), snapshot);
  assert.equal(row(never), undefined);

  // The newer request arrives before the cancel of the earlier one: the earlier one has ended, the newer one stands,
  // and the late cancel does not touch the newer one.
  const q = await person('AgainLate');
  const c = newId();
  const d = newId();
  await requested(q.sub, c, 5);
  await requested(q.sub, d, 7);
  assert.equal(row(c)!.status, 'ended');
  assert.ok(row(c)!.closed_at);
  assert.equal(row(d)!.status, 'pending');
  await cancelled(q.sub, c, 6);
  assert.equal(row(c)!.status, 'ended');
  assert.equal(row(d)!.status, 'pending');
  // The version of one person says nothing about another person's events.
  const other = await person('AgainOther');
  assert.equal((await requested(other.sub, newId(), 1)).body.recorded, true);
});

test('record: an event for a person with no account here is answered 202 and stores nothing; so is one without a usable id', async () => {
  process.env[SWITCH] = 'record';
  const before = total();
  const stranger = crypto.randomUUID();
  assert.deepEqual(await requested(stranger, newId(), 3), { status: 202, body: { ok: true, ignored: true } });
  assert.deepEqual(await cancelled(stranger, newId(), 4), { status: 202, body: { ok: true, ignored: true } });
  const p = await person('NoId');
  assert.deepEqual(await send(core.webhookEvent({ type: 'account.deletion_requested', subject: p.sub, data: { account_version: 3 } })), { status: 202, body: { ok: true, ignored: true } });
  assert.deepEqual(await send(core.webhookEvent({ type: 'account.deletion_cancelled', subject: p.sub, data: { deletion_id: 'has spaces' } })), { status: 202, body: { ok: true, ignored: true } });
  assert.equal(total(), before);
  // An id that is another person's row is not taken over and not changed.
  const owner = await person('IdOwner');
  const id = newId();
  await requested(owner.sub, id, 2);
  assert.deepEqual(await cancelled(p.sub, id, 9), { status: 202, body: { ok: true, ignored: true } });
  assert.equal(row(id)!.status, 'pending');
  assert.equal(row(id)!.sub, owner.sub);
  assert.equal(rowsOf(p.sub).length, 0);
});

test('record: an account read sets the planned day at the same version, earlier or in the past, and a past day closes nothing', async () => {
  process.env[SWITCH] = 'record';
  const { checkPendingRequests, pruneDeletionRequests } = await requests();
  const p = await person('Read');
  const id = newId();
  await requested(p.sub, id, 5, inDays(30));
  // The core moved the day earlier: no event, no new version. The read says so.
  const earlier = inDays(4);
  Object.assign(p.account, { status: 'deleting', deletion: { id, final_at: earlier } });
  assert.ok((await checkPendingRequests()) >= 1);
  assert.equal(row(id)!.planned_at, earlier);
  assert.equal(row(id)!.status, 'pending');
  assert.equal(Number(row(id)!.account_version), 5);
  assert.ok(row(id)!.checked_at);
  assert.equal(row(id)!.check_error, null);
  // A day in the past while the account still reads `deleting` (a hold, an erasure that failed): still pending,
  // not closed, and the prune leaves it, today and long after.
  const past = inDays(-200);
  p.account.deletion = { id, final_at: past };
  await checkPendingRequests();
  assert.equal(row(id)!.planned_at, past);
  assert.equal(row(id)!.status, 'pending');
  assert.equal(row(id)!.closed_at, null);
  await pruneDeletionRequests();
  await pruneDeletionRequests(Date.now() + 5 * 365 * DAY);
  assert.equal(row(id)!.status, 'pending');
  // An old request event replayed with its first date does not put the date back.
  await requested(p.sub, id, 5, inDays(30));
  assert.equal(row(id)!.planned_at, past);

  // A read that fails is written on the row and changes nothing else; so is an account the core does not show.
  core.failAccounts.status = 403;
  await checkPendingRequests();
  assert.equal(row(id)!.check_error, 'http_403');
  assert.equal(row(id)!.planned_at, past);
  assert.equal(row(id)!.status, 'pending');
  core.failAccounts.status = 0;
  // A read that names no request (the account reads active) changes no status either.
  Object.assign(p.account, { status: 'active', deletion: undefined });
  await checkPendingRequests();
  assert.equal(row(id)!.status, 'pending');
  assert.equal(row(id)!.check_error, null);
});

test('record: an account read that names a request we never heard of stores it; a cancelled one stays cancelled', async () => {
  process.env[SWITCH] = 'record';
  const { applyAccountRead } = await requests();
  const { fetchAccount } = await import('../server/identity/core.ts');
  const p = await person('ReadNew');
  const old = newId();
  await requested(p.sub, old, 5);
  const id = newId();
  const day = inDays(9);
  Object.assign(p.account, { status: 'deleting', deletion: { id, final_at: day } });
  const read = (await fetchAccount(p.sub))!;
  assert.deepEqual(read.deletion, { id, final_at: day });
  assert.equal(read.status, 'deleting');
  assert.equal(await applyAccountRead(read), 'added');
  assert.equal(row(id)!.status, 'pending');
  assert.equal(row(id)!.source, 'poll');
  assert.equal(row(id)!.planned_at, day);
  assert.equal(row(id)!.account_version, null);
  assert.equal(row(old)!.status, 'ended'); // the account shows one request: the other one is over
  // The request event arrives late: it fills in what the read could not know, and does not move the day.
  await requested(p.sub, id, 8, inDays(30));
  assert.equal(Number(row(id)!.account_version), 8);
  assert.ok(row(id)!.requested_at);
  assert.equal(row(id)!.planned_at, day);
  // Cancelled here, and a read made just before the cancel still names it: it stays cancelled.
  await cancelled(p.sub, id, 9);
  assert.equal(await applyAccountRead(read), 'nothing');
  assert.equal(row(id)!.status, 'cancelled');
  // An account without the field (the usual case) reads as no deletion; a person with no account here stores nothing.
  const q = await person('ReadPlain');
  assert.equal((await fetchAccount(q.sub))!.deletion, null);
  const stranger = crypto.randomUUID();
  assert.equal(await applyAccountRead({ ...read, sub: stranger, deletion: { id: newId(), final_at: day } }), 'nothing');
  assert.equal(rowsOf(stranger).length, 0);
});

test('the prune removes cancelled and ended rows 90 days after they closed, with the switch on or off, and never a pending one', async () => {
  process.env[SWITCH] = 'record';
  const { pruneDeletionRequests } = await requests();
  const p = await person('Prune');
  const [gone, ended, open] = [newId(), newId(), newId()];
  await requested(p.sub, gone, 1);
  await cancelled(p.sub, gone, 2);
  await requested(p.sub, ended, 3);
  await requested(p.sub, open, 5, inDays(-400)); // pending, with a planned day long past
  assert.deepEqual([row(gone)!.status, row(ended)!.status, row(open)!.status], ['cancelled', 'ended', 'pending']);
  delete process.env[SWITCH];
  await pruneDeletionRequests(Date.now() + 89 * DAY);
  assert.equal(rowsOf(p.sub).length, 3);
  await pruneDeletionRequests(Date.now() + 91 * DAY);
  assert.deepEqual(rowsOf(p.sub).map((r) => r.deletion_id), [open]);
  await pruneDeletionRequests(Date.now() + 3650 * DAY);
  assert.equal(row(open)!.status, 'pending');
});

test('a request never deletes anything: every table but the request table has the same rows after requests, cancels, reads and the jobs', async () => {
  process.env[SWITCH] = 'record';
  const { checkPendingRequests, pruneDeletionRequests } = await requests();
  const p = await person('Keeps');
  const friend = await person('KeepsFriend');
  // The person's workspace with someone else in it and a page of theirs.
  assert.equal((await app.call('POST', `/workspaces/${p.wsId}/members`, p.token, { email: friend.user.email, role: 'member' })).status, 200);
  const nb = (await app.call('POST', `/workspaces/${p.wsId}/notebooks`, p.token, { name: 'Kept' })).data.id as string;
  const sec = (await app.call('POST', `/notebooks/${nb}/sections`, p.token, { name: 'S' })).data.id as string;
  const page = (await app.call('POST', `/sections/${sec}/pages`, p.token, { title: 'Kept page' })).data.id as string;
  assert.ok(page);
  const before = everyCount();
  const id = newId();
  // The planned day already passed when the request arrives: still nothing goes.
  await requested(p.sub, id, 5, inDays(-1));
  Object.assign(p.account, { status: 'deleting', deletion: { id, final_at: inDays(-2) } });
  await checkPendingRequests();
  await pruneDeletionRequests(Date.now() + 400 * DAY);
  const { runDeletions } = await import('../server/identity/accountErasure.ts');
  await runDeletions();
  const { runClosedOrgRetention } = await import('../server/identity/orgRetention.ts');
  await runClosedOrgRetention(Date.now() + 400 * DAY);
  await cancelled(p.sub, id, 6);
  await requested(p.sub, newId(), 7, inDays(-1));
  assert.deepEqual(everyCount(), before);
  assert.equal(userExists(p.user.id), true);
  assert.equal((await app.call('GET', `/workspaces/${p.wsId}/tree`, p.token)).status, 200);
  assert.equal((await app.call('GET', `/workspaces/${p.wsId}/tree`, friend.token)).status, 200);
  assert.ok(db.prepare('SELECT 1 FROM pages WHERE id = ?').get(page));
  assert.equal(Number((db.prepare('SELECT COUNT(*) AS n FROM core_account_deletions').get() as { n: number }).n), 0);

  // And by its code: the two files write to the request table only, and do not reach the code that deletes accounts,
  // workspaces or files.
  for (const f of ['server/identity/deletionRequests.ts', 'server/data/deletionRequests/repo.ts']) {
    const src = fs.readFileSync(path.join(process.cwd(), f), 'utf8');
    const writes = [...src.matchAll(/\b(DELETE\s+FROM|UPDATE|INSERT\s+INTO)\s+(\w+)/g)].map((m) => m[2]);
    assert.ok(writes.every((t) => t === 'core_deletion_requests'), `${f}: ${writes.join(', ')}`);
    const imports = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    for (const banned of ['accounts.ts', 'accountErasure.ts', 'orgRetention.ts', 'workspaces', 'files'])
      assert.ok(!imports.some((i) => i.includes(banned)), `${f} imports ${banned}`);
  }
});

test('once the account is deleted the request events are old ones, and the erasure removes the rows of the person', async () => {
  process.env[SWITCH] = 'record';
  const p = await person('Erased');
  const other = await person('ErasedOther');
  const [a, b, keep] = [newId(), newId(), newId()];
  await requested(p.sub, a, 5);
  await cancelled(p.sub, a, 6);
  await requested(p.sub, b, 7);
  await requested(other.sub, keep, 3);
  assert.equal(rowsOf(p.sub).length, 2);
  // The core says the account is deleted; the erasure is held, so the task is open and the account still here.
  process.env.CORE_ACCOUNT_ERASURE = 'off';
  const d = core.addDeletion(p.sub);
  assert.equal((await send(core.deletionEvent(d))).status, 202);
  const snapshot = rowsOf(p.sub);
  assert.deepEqual(await requested(p.sub, newId(), 50), { status: 202, body: { ok: true, ignored: true } });
  assert.deepEqual(await cancelled(p.sub, b, 51), { status: 202, body: { ok: true, ignored: true } });
  assert.deepEqual(rowsOf(p.sub), snapshot);
  assert.equal(userExists(p.user.id), true);
  // The erasure runs: the account goes, and with it every request row of the person. Nobody else's.
  delete process.env.CORE_ACCOUNT_ERASURE;
  const { runDeletions } = await import('../server/identity/accountErasure.ts');
  await runDeletions();
  const end = Date.now() + 8000;
  while (userExists(p.user.id) && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
  assert.equal(userExists(p.user.id), false);
  assert.equal(rowsOf(p.sub).length, 0);
  assert.equal(row(keep)!.status, 'pending');
  // An event replayed after that finds nobody: nothing is stored about the erased person.
  assert.deepEqual(await requested(p.sub, newId(), 60), { status: 202, body: { ok: true, ignored: true } });
  assert.equal(rowsOf(p.sub).length, 0);
});
