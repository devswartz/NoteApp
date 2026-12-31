// Requests to delete an account, on record (docs/design/shared-account-delete.md "Deletion requests on record";
// server/identity/deletionRequests.ts; migration 051), against the mock core:
//   - the switch: off (the default) answers 202 and stores nothing, exactly as before; `record` stores;
//   - one row per deletion id; a cancel wins for its id in either order; repeats change nothing;
//   - the person's account events are ordered by account_version: an old one replayed after a newer one is ignored,
//     a new request after a cancel (new id, higher version) counts;
//   - nobody here with that id: 202, nothing stored;
//   - an account read sets the planned day, also at the version already stored; a day in the past closes nothing;
//   - a read closes a pending row only by a stated status `active` or `suspended` with no request; `deleting` or
//     `deleted` with none, no status, a 404 and a failed read close nothing; a read below a stored version is ignored;
//   - a late older request never ends the current one; a read reopens an ended row, never a cancelled one;
//   - a request without a usable version is stored only as far as an account read confirms it; one person never has
//     two pending rows;
//   - such a request is read once more when the person's requests changed during the read; only a 403 or 404 about the
//     account drops it, every other failed read answers 503; no log line or alert of these failures names the person;
//   - the 90-day prune never removes a pending row; the erasure and the deletion of the account here remove the
//     person's rows;
//   - on, rows stored, then off: nothing is read or written, and the rows still go with the person;
//   - a request never deletes anything.
// What the account service answers is modelled per core 1.18.1 code (tests/fixtures/mockCore.ts), not tested against it.
import { before, after, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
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
/**
 * Faults made in front of the real fetch: what happens to a read of one person's account, and what the token endpoint
 * answers. `during` runs after the answer was made and before it arrives, with the number of the read.
 */
type Fault = { kind: 'hang' | 'drop' } | { kind: 'during'; run: (n: number) => Promise<unknown> };
const faults = new Map<string, Fault>();
let tokenRefusal: { status: number; error: string } | null = null;
const realFetch = globalThis.fetch;
const sockets = new Set<net.Socket>();
/** Takes a connection and never answers (`/hang`), or closes it once the request is in (`/drop`). */
const badServer = net.createServer((s) => {
  sockets.add(s);
  s.on('error', () => {});
  s.on('data', (d) => {
    if (String(d).startsWith('GET /drop')) s.destroy();
  });
});
before(async () => {
  await new Promise<void>((r) => badServer.listen(0, '127.0.0.1', () => r()));
  const { port } = badServer.address() as net.AddressInfo;
  const reads = new Map<Fault, number>();
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (tokenRefusal && new URL(url).pathname === '/token') return new Response(JSON.stringify({ error: tokenRefusal.error }), { status: tokenRefusal.status });
    const m = /\/v1\/accounts\/([^/?]+)$/.exec(url);
    const f = m && faults.get(m[1]);
    if (!f) return realFetch(input, init);
    if (f.kind !== 'during') return realFetch(`http://127.0.0.1:${port}/${f.kind}`, init);
    const res = await realFetch(input, init);
    reads.set(f, (reads.get(f) ?? 0) + 1);
    await f.run(reads.get(f)!);
    return res;
  }) as typeof fetch;
});
after(() => {
  globalThis.fetch = realFetch;
  for (const s of sockets) s.destroy();
  badServer.close();
});

/** What `fn` printed, to either stream. */
async function captured<T>(fn: () => Promise<T>): Promise<{ out: T; printed: string }> {
  const [stdout, stderr] = [process.stdout.write, process.stderr.write];
  let printed = '';
  process.stdout.write = process.stderr.write = ((c: string | Uint8Array) => ((printed += String(c)), true)) as typeof process.stdout.write;
  try {
    return { out: await fn(), printed };
  } finally {
    process.stdout.write = stdout;
    process.stderr.write = stderr;
  }
}

afterEach(async () => {
  faults.clear();
  tokenRefusal = null;
  core.fail401.next = 0;
  delete process.env.CORE_SERVICE_AUTH;
  delete process.env.CORE_SERVICE_KEY_CLIENT_ID;
  (await import('../server/identity/core.ts')).resetCoreCache();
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
/** `version` undefined: the event carries no account_version at all. */
const requested = (sub: string, id: string, version: unknown, finalAt = inDays(30), more: Record<string, unknown> = {}) =>
  send(core.webhookEvent({ type: 'account.deletion_requested', subject: sub, data: { ...(version === undefined ? {} : { account_version: version }), deletion_id: id, requested_at: new Date().toISOString(), final_at: finalAt, cancellable: true, requested_via: 'self', ...more } }));
const cancelled = (sub: string, id: string, version: unknown) =>
  send(core.webhookEvent({ type: 'account.deletion_cancelled', subject: sub, data: { ...(version === undefined ? {} : { account_version: version }), deletion_id: id, cancelled_at: new Date().toISOString() } }));
const STORED = { status: 202, body: { ok: true, recorded: true } };
const IGNORED = { status: 202, body: { ok: true, ignored: true } };
const pending = (sub: string) => rowsOf(sub).filter((r) => r.status === 'pending').map((r) => r.deletion_id);
/** An account read as fetchAccount returns it. */
const readOf = (sub: string, status: string, deletion: { id: string; final_at: string | null } | null, more: { account_version?: number; status_stated?: boolean } = {}) => ({
  sub,
  status,
  status_stated: true,
  email: null,
  email_verified: false,
  verified_by: null,
  name: null,
  deletion,
  ...more,
});
const accountReads = (sub: string, from: number) => core.apiCalls.slice(from).filter((c) => c.includes(`/accounts/${sub}`)).length;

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
  // The late cancel is what the person did with the earlier request: its row says so. Nothing else changes.
  await cancelled(q.sub, c, 6);
  assert.equal(row(c)!.status, 'cancelled');
  assert.equal(row(d)!.status, 'pending');
  assert.deepEqual(pending(q.sub), [d]);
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
  core.accounts.delete(p.sub);
  await checkPendingRequests();
  assert.equal(row(id)!.check_error, 'not_found');
  assert.equal(row(id)!.planned_at, past);
  assert.equal(row(id)!.status, 'pending');
  assert.equal(row(id)!.closed_at, null);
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

test('record: a read closes a pending row only by a stated status: active or suspended with no request; nothing else closes it', async () => {
  process.env[SWITCH] = 'record';
  const { checkPendingRequests } = await requests();
  const { fetchAccount } = await import('../server/identity/core.ts');
  // Not closed: `deleting` with no request, `deleted` with none (the final erasure has begun: not a cancel), a status
  // this server does not know, and an answer without a status (which fetchAccount reads as `active`).
  for (const answer of [{ status: 'deleting' }, { status: 'deleted' }, { status: 'on_hold_new' }, { statusOmitted: true }] as const) {
    const p = await person('Stays');
    const id = newId();
    await requested(p.sub, id, 5);
    Object.assign(p.account, { ...answer, deletion: null });
    const read = (await fetchAccount(p.sub))!;
    assert.equal(read.deletion, null);
    assert.equal(read.status_stated, !('statusOmitted' in answer));
    const from = Date.now();
    await checkPendingRequests();
    const r = row(id)!;
    assert.equal(r.status, 'pending', JSON.stringify(answer));
    assert.equal(r.closed_at, null);
    assert.equal(r.check_error, null);
    assert.ok(Date.parse(r.checked_at!) >= from - 5, `checked: ${JSON.stringify(answer)}`); // read, so the next pass takes others first
  }
  // Closed: the service says the account is active, or suspended, and names no request.
  for (const status of ['active', 'suspended'] as const) {
    const p = await person('Closes');
    const id = newId();
    await requested(p.sub, id, 5);
    Object.assign(p.account, { status, deletion: null });
    await checkPendingRequests();
    assert.equal(row(id)!.status, 'ended', status);
    assert.ok(row(id)!.closed_at);
    assert.deepEqual(pending(p.sub), []);
    // Not a cancel on record: only the person's own cancel event says `cancelled`, and it still does afterwards.
    assert.deepEqual(await cancelled(p.sub, id, 6), STORED);
    assert.equal(row(id)!.status, 'cancelled');
  }
  // A cancel that was not taken while the switch was off: the next read closes the row.
  const lost = await person('LostCancel');
  const id = newId();
  await requested(lost.sub, id, 5);
  delete process.env[SWITCH];
  assert.deepEqual(await cancelled(lost.sub, id, 6), IGNORED);
  assert.equal(row(id)!.status, 'pending');
  process.env[SWITCH] = 'record';
  Object.assign(lost.account, { status: 'active', deletion: null, account_version: 6 });
  await checkPendingRequests();
  assert.equal(row(id)!.status, 'ended');
});

test('record: a read below a stored version is ignored; at the same version it moves the planned day; a past day changes nothing else; another id replaces the stored one', async () => {
  process.env[SWITCH] = 'record';
  const { applyAccountRead, checkPendingRequests } = await requests();
  const p = await person('Versions');
  const a = newId();
  const day = inDays(30);
  await requested(p.sub, a, 5, day);
  // Lower than stored: an answer from an earlier time. Neither its day nor its "nothing open" is taken.
  assert.equal(await applyAccountRead(readOf(p.sub, 'deleting', { id: a, final_at: inDays(2) }, { account_version: 4 })), 'nothing');
  assert.equal(await applyAccountRead(readOf(p.sub, 'active', null, { account_version: 4 })), 'nothing');
  assert.equal(await applyAccountRead(readOf(p.sub, 'deleting', { id: newId(), final_at: inDays(2) }, { account_version: 4 })), 'nothing');
  assert.equal(row(a)!.planned_at, day);
  assert.deepEqual(pending(p.sub), [a]);
  assert.equal(rowsOf(p.sub).length, 1);
  // The same version: the day moved without an event.
  const moved = inDays(11);
  assert.equal(await applyAccountRead(readOf(p.sub, 'deleting', { id: a, final_at: moved }, { account_version: 5 })), 'updated');
  assert.equal(row(a)!.planned_at, moved);
  // A day in the past (a hold): only the day and the time of the check change.
  const before = row(a)!;
  const past = inDays(-40);
  Object.assign(p.account, { status: 'deleting', deletion: { id: a, final_at: past }, account_version: 5 });
  await checkPendingRequests();
  const after = row(a)!;
  assert.deepEqual({ ...after, planned_at: null, checked_at: null }, { ...before, planned_at: null, checked_at: null });
  assert.equal(after.planned_at, past);
  assert.equal(after.status, 'pending');
  // Another id: the stored request is over and the one read is the person's request. It carries the read's version.
  const b = newId();
  Object.assign(p.account, { deletion: { id: b, final_at: day }, account_version: 7 });
  await checkPendingRequests();
  assert.equal(row(a)!.status, 'ended');
  assert.deepEqual(pending(p.sub), [b]);
  assert.equal(row(b)!.source, 'poll');
  assert.equal(Number(row(b)!.account_version), 7);
  // `deleted` with no request, at a higher version: the erasure has begun. Not a cancel, nothing closes.
  Object.assign(p.account, { status: 'deleted', deletion: null, account_version: 8 });
  await checkPendingRequests();
  assert.deepEqual(pending(p.sub), [b]);
  assert.equal(row(b)!.closed_at, null);
  // 404: changes nothing but the note on the row.
  core.accounts.delete(p.sub);
  const snap = row(b)!;
  await checkPendingRequests();
  assert.deepEqual({ ...row(b)!, checked_at: null, check_error: null }, { ...snap, checked_at: null, check_error: null });
  assert.equal(row(b)!.check_error, 'not_found');
});

test('record: a late older request never ends the current one that an account read stored', async () => {
  process.env[SWITCH] = 'record';
  const { checkPendingRequests } = await requests();
  // At the account service, in order: R0 v3, C0 v4, R1 v5, C1 v6, R2 v7. Only R0 has arrived.
  for (const readHasVersion of [true, false]) {
    const p = await person('LateOld');
    const [id0, id1, id2] = [newId(), newId(), newId()];
    assert.deepEqual(await requested(p.sub, id0, 3), STORED);
    Object.assign(p.account, { status: 'deleting', deletion: { id: id2, final_at: inDays(20) }, ...(readHasVersion ? { account_version: 7 } : {}) });
    await checkPendingRequests();
    assert.deepEqual(pending(p.sub), [id2]);
    // R1 (v5) is delivered late: it is not the person's request any more.
    assert.deepEqual(await requested(p.sub, id1, 5), IGNORED, String(readHasVersion));
    assert.equal(row(id1), undefined);
    assert.deepEqual(pending(p.sub), [id2], String(readHasVersion));
    // C1, then R2 itself: the current request stays pending and takes what its event says.
    assert.deepEqual(await cancelled(p.sub, id1, 6), STORED);
    await requested(p.sub, id2, 7);
    assert.deepEqual(pending(p.sub), [id2]);
    assert.equal(Number(row(id2)!.account_version), 7);
    assert.ok(row(id2)!.requested_at);
    await checkPendingRequests();
    assert.deepEqual(pending(p.sub), [id2]);
  }
});

test('record: a read that names an ended row makes it pending again; a cancelled row stays cancelled; a read older than the last change is not applied', async () => {
  process.env[SWITCH] = 'record';
  const { applyAccountRead } = await requests();
  const p = await person('Reopen');
  const [a, x] = [newId(), newId()];
  await requested(p.sub, a, 5);
  assert.equal(await applyAccountRead(readOf(p.sub, 'deleting', { id: x, final_at: inDays(3) })), 'added');
  assert.equal(row(a)!.status, 'ended');
  assert.ok(row(x)!.checked_at, 'the read that added the row checked it');
  db.prepare('UPDATE core_deletion_requests SET checked_at = NULL WHERE deletion_id = ?').run(a);
  // The service names `a` after all: `ended` was our conclusion, and the read corrects it.
  await new Promise((r) => setTimeout(r, 5));
  const day = inDays(8);
  assert.equal(await applyAccountRead(readOf(p.sub, 'deleting', { id: a, final_at: day })), 'reopened');
  assert.deepEqual(pending(p.sub), [a]);
  assert.equal(row(a)!.closed_at, null);
  assert.equal(row(a)!.planned_at, day);
  assert.ok(row(a)!.checked_at, 'the read that reopened the row checked it');
  assert.equal(row(x)!.status, 'ended');
  // A read that was begun before the last change here may describe the time before it: not applied.
  const early = new Date(Date.now() - 60_000).toISOString();
  assert.equal(await applyAccountRead(readOf(p.sub, 'active', null), early), 'changed');
  assert.equal(await applyAccountRead(readOf(p.sub, 'deleting', { id: x, final_at: day }), early), 'changed');
  assert.deepEqual(pending(p.sub), [a]);
  // The person cancels: `cancelled` is what they did. No read reopens it, with or without a version.
  await cancelled(p.sub, a, 6);
  await new Promise((r) => setTimeout(r, 5));
  for (const more of [{}, { account_version: 6 }, { account_version: 60 }]) assert.equal(await applyAccountRead(readOf(p.sub, 'deleting', { id: a, final_at: day }, more)), 'nothing');
  assert.equal(row(a)!.status, 'cancelled');
  assert.deepEqual(pending(p.sub), []);
  // An ended row that was then cancelled by its event is cancelled too.
  await cancelled(p.sub, x, 4);
  assert.equal(row(x)!.status, 'cancelled');
  // A read that names another person's request changes neither person's rows.
  const other = await person('ReopenOther');
  const theirs = newId();
  await requested(other.sub, theirs, 2);
  const snap = rowsOf(p.sub);
  assert.equal(await applyAccountRead(readOf(p.sub, 'deleting', { id: theirs, final_at: day })), 'nothing');
  assert.deepEqual(rowsOf(p.sub).map((r) => r.status), snap.map((r) => r.status));
  assert.equal(row(theirs)!.sub, other.sub);
  assert.equal(row(theirs)!.status, 'pending');
});

test('record: a request without a usable version is not ordered: the account is read, and only what the read says is stored', async () => {
  process.env[SWITCH] = 'record';
  const unusable = [undefined, null, '5', -1, 1.5, 2 ** 60, true, {}];
  for (const v of unusable) {
    const label = `version ${JSON.stringify(v)}`;
    // (a) A newer request is on record and is the one the service names: the event stores nothing.
    const p = await person('NoVer');
    const [newer, older] = [newId(), newId()];
    await requested(p.sub, newer, 7);
    Object.assign(p.account, { status: 'deleting', deletion: { id: newer, final_at: inDays(9) }, account_version: 7 });
    let calls = core.apiCalls.length;
    assert.deepEqual(await requested(p.sub, older, v), IGNORED, label);
    assert.equal(accountReads(p.sub, calls), 1, label);
    assert.equal(row(older), undefined, label);
    assert.deepEqual(pending(p.sub), [newer], label);
    // (b) Nothing on record, and the service names this request: stored, with the event's dates.
    const q = await person('NoVerNew');
    const id = newId();
    const day = inDays(12);
    Object.assign(q.account, { status: 'deleting', deletion: { id, final_at: day } });
    assert.deepEqual(await requested(q.sub, id, v, inDays(30)), STORED, label);
    assert.equal(row(id)!.status, 'pending');
    assert.equal(row(id)!.planned_at, day); // the day the service says now, not the event's
    assert.ok(row(id)!.requested_at);
    assert.equal(row(id)!.account_version, null);
    // (c) A request with a version cannot be ordered against a row without one: read again. It is not the one named.
    calls = core.apiCalls.length;
    assert.deepEqual(await requested(q.sub, newId(), 5), IGNORED, label);
    assert.equal(accountReads(q.sub, calls), 1);
    assert.deepEqual(pending(q.sub), [id], label);
    // (d) A cancel needs no version: it cancels its own id.
    assert.deepEqual(await cancelled(q.sub, id, v), STORED, label);
    assert.equal(row(id)!.status, 'cancelled');
    assert.equal(rowsOf(q.sub).length, 1);
  }
  // A cancel without a version for a request never seen here leaves the cancelled row, and the late request changes nothing.
  const r = await person('NoVerCancel');
  const never = newId();
  assert.deepEqual(await cancelled(r.sub, never, undefined), STORED);
  assert.deepEqual(await requested(r.sub, never, undefined), IGNORED);
  assert.equal(row(never)!.status, 'cancelled');
});

test('record: when the read for an unordered request is refused nothing is stored; when the service cannot be reached the webhook answers 503 and the event is sent again', async () => {
  process.env[SWITCH] = 'record';
  const p = await person('AskFails');
  const id = newId();
  Object.assign(p.account, { status: 'deleting', deletion: { id, final_at: inDays(6) } });
  // Refused for good (no scope): answered 202, so the service does not send it for ever. Nothing stored.
  core.failAccounts.status = 403;
  assert.deepEqual(await requested(p.sub, id, undefined), IGNORED);
  assert.equal(rowsOf(p.sub).length, 0);
  // Cannot be reached just now: 503, nothing stored; the same event again once the service answers is stored.
  for (const status of [500, 503, 429]) {
    core.failAccounts.status = status;
    assert.equal((await requested(p.sub, id, undefined)).status, 503, String(status));
    assert.equal(rowsOf(p.sub).length, 0);
  }
  core.failAccounts.status = 0;
  assert.deepEqual(await requested(p.sub, id, undefined), STORED);
  assert.deepEqual(pending(p.sub), [id]);
  // The service does not show the account (404): not proof of anything. Nothing stored, nothing closed.
  const q = await person('AskGone');
  const kept = newId();
  await requested(q.sub, kept, 4);
  db.prepare('UPDATE core_deletion_requests SET account_version = NULL WHERE deletion_id = ?').run(kept);
  core.accounts.delete(q.sub);
  assert.deepEqual(await requested(q.sub, newId(), 9), IGNORED);
  assert.deepEqual(pending(q.sub), [kept]);
  assert.equal(rowsOf(q.sub).length, 1);
});

test('one person never has two pending rows: the table refuses a second one', async () => {
  process.env[SWITCH] = 'record';
  const p = await person('OnePending');
  const other = await person('OnePendingOther');
  await requested(p.sub, newId(), 5);
  const insert = (sub: string, status: string) =>
    db.prepare("INSERT INTO core_deletion_requests (deletion_id, sub, status, source, received_at) VALUES (?, ?, ?, 'webhook', ?)").run(newId(), sub, status, new Date().toISOString());
  assert.throws(() => insert(p.sub, 'pending'), /unique|duplicate/i);
  insert(p.sub, 'ended');
  insert(p.sub, 'cancelled');
  insert(other.sub, 'pending'); // another person's
  assert.equal(pending(p.sub).length, 1);
  // Many events for one person at once end the same as one after the other.
  for (let i = 0; i < 5; i++) {
    const q = await person('Race');
    const [a, b] = [newId(), newId()];
    await Promise.all([requested(q.sub, a, 5), cancelled(q.sub, a, 6), requested(q.sub, b, 7), requested(q.sub, a, 5), cancelled(q.sub, a, 6)]);
    assert.equal(row(a)!.status, 'cancelled', `round ${i}`);
    assert.deepEqual(pending(q.sub), [b], `round ${i}`);
  }
});

test('deleting the account here removes the request rows of that person, pending ones too; the prune removes rows nobody here belongs to', async () => {
  process.env[SWITCH] = 'record';
  const { pruneDeletionRequests, checkPendingRequests } = await requests();
  const { deleteAccount } = await import('../server/accounts.ts');
  const p = await person('LocalGone');
  const other = await person('LocalStays');
  const [a, b, keep] = [newId(), newId(), newId()];
  await requested(p.sub, a, 5);
  await cancelled(p.sub, a, 6);
  await requested(p.sub, b, 7);
  await requested(other.sub, keep, 3);
  Object.assign(other.account, { status: 'deleting', deletion: { id: keep, final_at: inDays(5) } });
  // A row stored under the account's own id (an account that signed in before it was linked).
  const own = newId();
  db.prepare("INSERT INTO core_deletion_requests (deletion_id, sub, status, source, received_at, closed_at) VALUES (?, ?, 'ended', 'webhook', ?, ?)").run(own, p.user.id, new Date().toISOString(), new Date().toISOString());
  assert.equal(await deleteAccount(p.user.id), true);
  assert.equal(userExists(p.user.id), false);
  assert.equal(rowsOf(p.sub).length, 0);
  assert.equal(row(own), undefined);
  assert.equal(row(keep)!.status, 'pending');
  // Events after that find nobody; no read is made for the person.
  assert.deepEqual(await cancelled(p.sub, b, 8), IGNORED);
  const calls = core.apiCalls.length;
  await checkPendingRequests();
  assert.equal(accountReads(p.sub, calls), 0);
  assert.equal(rowsOf(p.sub).length, 0);
  // A row whose person is not here (left by an earlier version, or by a path that missed it) goes with the prune,
  // whatever its status and whatever the switch says. Rows of people who are here stay.
  const ghost = crypto.randomUUID();
  db.prepare("INSERT INTO core_deletion_requests (deletion_id, sub, status, source, received_at) VALUES (?, ?, 'pending', 'webhook', ?)").run(newId(), ghost, new Date().toISOString());
  delete process.env[SWITCH];
  await pruneDeletionRequests();
  assert.equal(rowsOf(ghost).length, 0);
  assert.equal(row(keep)!.status, 'pending');
});

test('on, rows stored, then off: no account is read, events and reads change nothing, and the rows still go with the prune, the erasure and the account', async () => {
  process.env[SWITCH] = 'record';
  const { checkPendingRequests, applyAccountRead, pruneDeletionRequests } = await requests();
  const { deleteAccount } = await import('../server/accounts.ts');
  const p = await person('ThenOff');
  const erased = await person('ThenOffErased');
  const local = await person('ThenOffLocal');
  const [open, closed, e1, l1] = [newId(), newId(), newId(), newId()];
  await requested(p.sub, closed, 3);
  await cancelled(p.sub, closed, 4);
  await requested(p.sub, open, 5);
  await requested(erased.sub, e1, 5);
  await requested(local.sub, l1, 5);
  Object.assign(p.account, { status: 'active', deletion: null, account_version: 9 });
  delete process.env[SWITCH];
  const snap = rowsOf(p.sub);
  const calls = core.apiCalls.length;
  assert.equal(await checkPendingRequests(), 0);
  assert.equal(await applyAccountRead(readOf(p.sub, 'active', null)), 'nothing');
  assert.deepEqual(await cancelled(p.sub, open, 6), IGNORED);
  assert.deepEqual(await requested(p.sub, newId(), 7), IGNORED);
  assert.deepEqual(await requested(p.sub, newId(), undefined), IGNORED);
  assert.equal(core.apiCalls.length, calls, 'no call to the account service');
  assert.deepEqual(rowsOf(p.sub), snap);
  // Housekeeping does not depend on the switch.
  await pruneDeletionRequests(Date.now() + 91 * DAY);
  assert.deepEqual(rowsOf(p.sub).map((r) => r.deletion_id), [open]);
  // Nor does the erasure: the rows of an erased person go.
  const d = core.addDeletion(erased.sub);
  assert.equal((await send(core.deletionEvent(d))).status, 202);
  const { runDeletions } = await import('../server/identity/accountErasure.ts');
  await runDeletions();
  const end = Date.now() + 8000;
  while (userExists(erased.user.id) && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
  assert.equal(userExists(erased.user.id), false);
  assert.equal(rowsOf(erased.sub).length, 0);
  // Nor does deleting the account here.
  assert.equal(await deleteAccount(local.user.id), true);
  assert.equal(rowsOf(local.sub).length, 0);
  assert.equal(row(open)!.status, 'pending');
});

test('a cancelled row that was pruned and whose request is replayed is pending only until the next account read', async () => {
  process.env[SWITCH] = 'record';
  const { pruneDeletionRequests, checkPendingRequests } = await requests();
  const p = await person('Replay');
  const a = newId();
  await requested(p.sub, a, 5);
  await cancelled(p.sub, a, 6);
  await pruneDeletionRequests(Date.now() + 91 * DAY);
  assert.equal(row(a), undefined);
  // Known gap: after 90 days nothing here remembers the cancel, so a replay of the request is stored again.
  assert.deepEqual(await requested(p.sub, a, 5), STORED);
  assert.equal(row(a)!.status, 'pending');
  // The account reads active with no request: the row closes.
  Object.assign(p.account, { status: 'active', deletion: null, account_version: 6 });
  await checkPendingRequests();
  assert.equal(row(a)!.status, 'ended');
});

test('the two request events pass the same checks as every webhook: a bad or old signature is 401, a body over the limit 413, nothing stored', async () => {
  process.env[SWITCH] = 'record';
  const p = await person('Signed');
  const post = async (raw: string, signature: string) =>
    (await fetch(`${app.origin}/api/core/webhooks`, { method: 'POST', headers: { 'content-type': 'application/json', 'core-signature': signature }, body: raw })).status;
  for (const type of ['account.deletion_requested', 'account.deletion_cancelled']) {
    const data = { deletion_id: newId(), account_version: 5 };
    const raw = JSON.stringify(core.webhookEvent({ type, subject: p.sub, data }));
    assert.equal(await post(raw, core.signWebhook(crypto.randomBytes(32).toString('hex'), raw)), 401, `${type}: wrong secret`);
    assert.equal(await post(raw, core.signWebhook(SECRET, `${raw} `)), 401, `${type}: signature of another body`);
    assert.equal(await post(raw, core.signWebhook(SECRET, raw, Math.floor(Date.now() / 1000) - 301)), 401, `${type}: too old`);
    const big = JSON.stringify(core.webhookEvent({ type, subject: p.sub, data: { ...data, padding: 'x'.repeat(300 * 1024) } }));
    assert.equal(await post(big, core.signWebhook(SECRET, big)), 413, `${type}: too large`);
  }
  assert.equal(rowsOf(p.sub).length, 0);
});

test('record: a database failure answers 503 so the event is sent again, and the same event is stored once the database works', async () => {
  process.env[SWITCH] = 'record';
  const p = await person('DbDown');
  const [a, b] = [newId(), newId()];
  await requested(p.sub, a, 5);
  const request = core.webhookEvent({ type: 'account.deletion_requested', subject: p.sub, data: { deletion_id: b, account_version: 7 } });
  const cancel = core.webhookEvent({ type: 'account.deletion_cancelled', subject: p.sub, data: { deletion_id: a, account_version: 6 } });
  db.prepare('ALTER TABLE core_deletion_requests RENAME TO core_deletion_requests_away').run();
  try {
    for (const ev of [cancel, request]) assert.equal((await send(ev)).status, 503, ev.type);
  } finally {
    db.prepare('ALTER TABLE core_deletion_requests_away RENAME TO core_deletion_requests').run();
  }
  assert.equal(row(a)!.status, 'pending');
  assert.equal(row(b), undefined);
  assert.deepEqual(await send(cancel), STORED);
  assert.deepEqual(await send(request), STORED);
  assert.equal(row(a)!.status, 'cancelled');
  assert.deepEqual(pending(p.sub), [b]);
});

test('record: a read that changes no status still writes the time of the check, so the same people do not stay first in line', async () => {
  process.env[SWITCH] = 'record';
  const { applyAccountRead } = await requests();
  const p = await person('Checked');
  const [a, gone] = [newId(), newId()];
  await requested(p.sub, gone, 3);
  await cancelled(p.sub, gone, 4);
  await requested(p.sub, a, 5);
  const day = inDays(5);
  const stale = new Date(Date.now() - 60_000).toISOString();
  const reads: [string, () => Promise<string>, string?][] = [
    ['a lower version', () => applyAccountRead(readOf(p.sub, 'active', null, { account_version: 4 }))],
    ['begun before the last change', () => applyAccountRead(readOf(p.sub, 'active', null), stale), 'changed'],
    ['deleting without a request', () => applyAccountRead(readOf(p.sub, 'deleting', null))],
    ['naming a cancelled request', () => applyAccountRead(readOf(p.sub, 'deleting', { id: gone, final_at: day }))],
  ];
  for (const [label, read, answer = 'nothing'] of reads) {
    db.prepare('UPDATE core_deletion_requests SET checked_at = NULL WHERE deletion_id = ?').run(a);
    assert.equal(await read(), answer, label);
    assert.ok(row(a)!.checked_at, label);
    assert.equal(row(a)!.status, 'pending', label);
  }
});

test('record: a read that closes a row keeps its version on it, so an older request arriving later is still old', async () => {
  process.env[SWITCH] = 'record';
  const { checkPendingRequests } = await requests();
  const p = await person('ClosingVersion');
  const [r1, r2] = [newId(), newId()];
  await requested(p.sub, r1, 5);
  Object.assign(p.account, { status: 'active', deletion: null, account_version: 8 });
  await checkPendingRequests();
  assert.equal(row(r1)!.status, 'ended');
  assert.equal(Number(row(r1)!.account_version), 8);
  // R2 (v7) was taken back before that read: delivered late, it is not stored.
  assert.deepEqual(await requested(p.sub, r2, 7), IGNORED);
  assert.deepEqual(pending(p.sub), []);
});

test('record: a request is not lost when another event of the person is stored during the account read: it is read once more', async () => {
  process.env[SWITCH] = 'record';
  const tick = () => new Promise((r) => setTimeout(r, 5));
  // At the account service: R1 v5, C1 v6, R2 v7. R2 is delivered first, and C1 arrives while R2's read is under way.
  // With nothing on record, R2 has no usable version; with R1 stored by a read without a version, it cannot be ordered.
  for (const stored of [false, true]) {
    const p = await person('DuringRead');
    const [r1, r2] = [newId(), newId()];
    if (stored) {
      const { applyAccountRead } = await requests();
      await requested(p.sub, newId(), 3);
      assert.equal(await applyAccountRead(readOf(p.sub, 'deleting', { id: r1, final_at: inDays(30) })), 'added');
      await tick();
    }
    Object.assign(p.account, { status: 'deleting', deletion: { id: r2, final_at: inDays(30) } });
    faults.set(p.sub, {
      kind: 'during',
      run: async (n) => {
        if (n > 1) return;
        await tick();
        assert.deepEqual(await cancelled(p.sub, r1, 6), STORED);
        await tick();
      },
    });
    const calls = core.apiCalls.length;
    assert.deepEqual(await requested(p.sub, r2, stored ? 7 : undefined), STORED, String(stored));
    assert.equal(accountReads(p.sub, calls), 2);
    assert.deepEqual(pending(p.sub), [r2]);
    assert.equal(row(r1)!.status, 'cancelled');
  }
  // Something changes during both reads: 503, so the event is sent again, and then it is stored.
  const q = await person('DuringBothReads');
  const id = newId();
  Object.assign(q.account, { status: 'deleting', deletion: { id, final_at: inDays(30) } });
  faults.set(q.sub, {
    kind: 'during',
    run: async () => {
      await tick();
      await cancelled(q.sub, newId(), 6);
      await tick();
    },
  });
  const calls = core.apiCalls.length;
  assert.equal((await requested(q.sub, id, undefined)).status, 503);
  assert.equal(accountReads(q.sub, calls), 2);
  assert.equal(row(id), undefined);
  faults.clear();
  await tick();
  assert.deepEqual(await requested(q.sub, id, undefined), STORED);
  assert.deepEqual(pending(q.sub), [id]);
});

/** An unordered request whose account read fails as set up by the caller: 503 and nothing stored; later it is stored. */
async function sentAgain(label: string, fail: (sub: string) => unknown) {
  const p = await person('SentAgain');
  const id = newId();
  Object.assign(p.account, { status: 'deleting', deletion: { id, final_at: inDays(30) } });
  const { resetCoreCache } = await import('../server/identity/core.ts');
  resetCoreCache(); // a new service token is asked for
  fail(p.sub);
  const { out, printed } = await captured(() => requested(p.sub, id, undefined));
  assert.equal(out.status, 503, label);
  assert.equal(rowsOf(p.sub).length, 0, label);
  assert.ok(printed.includes('not recorded; the core will retry'), label);
  assert.ok(!printed.includes(p.sub), `${label}: the person's id is printed: ${printed}`);
  faults.clear();
  tokenRefusal = null;
  core.fail401.next = 0;
  core.failAccounts.status = 0;
  delete process.env.CORE_SERVICE_AUTH;
  delete process.env.CORE_SERVICE_KEY_CLIENT_ID;
  resetCoreCache();
  assert.deepEqual(await requested(p.sub, id, undefined), STORED, label);
  return printed;
}

test('record: a refused login is not a refusal of the request: a 401, or any answer of the token endpoint, is 503', async () => {
  process.env[SWITCH] = 'record';
  // /v1 refuses the token, and the new one.
  const alerted = await sentAgain('401 from /v1', () => (core.fail401.next = 2));
  assert.ok(alerted.includes('core_api_unauthorized'));
  assert.ok(alerted.includes('/accounts/{sub}'));
  for (const [status, error] of [[401, 'invalid_client'], [400, 'invalid_scope'], [403, 'access_denied'], [404, 'not_found']] as const)
    await sentAgain(`${status} from the token endpoint`, () => (tokenRefusal = { status, error }));
  // And as the mock core itself refuses a client it does not know.
  await sentAgain('unknown client', () => {
    process.env.CORE_SERVICE_AUTH = 'private_key_jwt';
    process.env.CORE_SERVICE_KEY_CLIENT_ID = 'nobody';
  });
});

test('record: an account read that times out, loses the connection or meets a server error is 503, and nothing printed names the person', async () => {
  process.env[SWITCH] = 'record';
  assert.ok((await sentAgain('500', () => (core.failAccounts.status = 500))).includes('/accounts/{sub}'));
  assert.ok((await sentAgain('lost connection', (sub) => faults.set(sub, { kind: 'drop' }))).includes('unreachable'));
  const from = Date.now();
  assert.ok((await sentAgain('timeout', (sub) => faults.set(sub, { kind: 'hang' }))).includes('unreachable'));
  assert.ok(Date.now() - from >= 9000, 'the read was waited for');
});

test('a failed account.email_changed read is logged without the id of the person', async () => {
  const p = await person('EmailFails');
  core.failAccounts.status = 500;
  const { out, printed } = await captured(() => send(core.webhookEvent({ type: 'account.email_changed', subject: p.sub, data: {} })));
  assert.equal(out.status, 503);
  assert.ok(printed.includes('core webhook not handled; the core will retry'), printed);
  assert.ok(printed.includes('/accounts/{sub}'), printed);
  assert.ok(!printed.includes(p.sub), printed);
});
