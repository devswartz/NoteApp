// A core account erasure never deletes a workspace anyone else is still in, viewers included (server/accounts.ts
// coreErasurePlan), linked to a core org or not. Not linked and no other owner: the longest-standing admin becomes
// owner, else the longest-standing member; viewers are never promoted, so with only viewers left the workspace stays
// without an owner and one log line (workspace id only) tells the operator. A workspace nobody else is in is deleted
// as before. The preview shown before deletion (deletionPreview with coreErasure) follows the same rule.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { startMockCore, type MockCore } from './fixtures/mockCore.ts';

const PUBLIC = 'http://localhost:5173';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nv-core-erasure-shared-'));
const KEY_FILE = path.join(tmp, 'notivelo-core.key');
const SECRET_FILE = path.join(tmp, 'core_webhook_secret');
const SECRET = crypto.randomBytes(32).toString('hex');

let core: MockCore;
let app: TestApp;
let db: typeof import('../server/db.ts').db;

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
  app = await startTestApp();
  db = (await import('../server/db.ts')).db;
  await app.signUp('Admin'); // the first account: instance admin (not part of these tests)
});
after(async () => {
  await app.close();
  await core.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const n = (sql: string, ...args: unknown[]) => Number((db.prepare(sql).get(...args) as { n: number }).n);
const ts = () => new Date().toISOString();
const task = (id: string) => db.prepare('SELECT status FROM core_account_deletions WHERE deletion_id = ?').get(id) as { status: string } | undefined;
async function until(fn: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}
const role = (ws: string, userId: string) => (db.prepare('SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?').get(ws, userId) as { role: string } | undefined)?.role;
const owners = (ws: string) => n("SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ? AND role = 'owner'", ws);
const exists = (ws: string) => n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', ws) === 1;
const pagesIn = (ws: string) => n('SELECT COUNT(*) AS n FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks b ON b.id = s.notebook_id WHERE b.workspace_id = ?', ws);

type Other = { name: string; role: 'admin' | 'member' | 'viewer'; joined: string };

/**
 * A person linked to a core sub who is the only owner of a workspace with these other people in it (and a shared
 * notebook with one page). `linked`: the workspace is mapped to a core team org.
 */
async function scenario(name: string, others: Other[], opts: { linked?: boolean } = {}) {
  const u = await app.signUp(name);
  const sub = crypto.randomUUID();
  db.prepare('UPDATE users SET external_sub = ? WHERE id = ?').run(sub, u.user.id);
  const ws = (await app.call('POST', '/workspaces', u.token, { name: `Shared ${name}` })).data.id as string;
  const nb = (await app.call('POST', `/workspaces/${ws}/notebooks`, u.token, { name: 'Notes', visibility: 'shared' })).data.id as string;
  const sec = (await app.call('POST', `/notebooks/${nb}/sections`, u.token, { name: 'S' })).data.id as string;
  assert.equal((await app.call('POST', `/sections/${sec}/pages`, u.token, { title: 'Kept page' })).status, 200);
  const people: Record<string, TestUser> = {};
  for (const o of others) {
    const p = await app.signUp(`${o.name} of ${name}`);
    assert.equal((await app.call('POST', `/workspaces/${ws}/members`, u.token, { email: p.user.email, role: o.role })).status, 200);
    db.prepare('UPDATE workspace_members SET joined_at = ? WHERE workspace_id = ? AND user_id = ?').run(o.joined, ws, p.user.id);
    assert.equal(role(ws, p.user.id), o.role);
    people[o.name] = p;
  }
  if (opts.linked) {
    const org = crypto.randomUUID();
    db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, org_status, mapped_by) VALUES (?, ?, 'Team', ?, 'team', 'active', 'created')").run(org, ws, ts());
    db.prepare("INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at) VALUES (?, ?, 'team', 'x', 'active', 'owner', '[]', 1, ?)").run(sub, org, ts());
  }
  return { u, sub, ws, people, pages: pagesIn(ws) };
}

const preview = async (userId: string) => (await import('../server/accounts.ts')).deletionPreview(userId, { coreErasure: true });
const ids = (list: { id: string }[] | undefined) => (list ?? []).map((w) => w.id);

/** The core erases the account: account.deleted arrives and the erasure runs to its confirm. */
async function erase(sub: string, userId: string) {
  const d = core.addDeletion(sub);
  assert.equal(await core.sendWebhook(`${app.origin}/api/core/webhooks`, SECRET, core.deletionEvent(d)), 202);
  await until(() => task(d.id)?.status === 'confirmed');
  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id = ?', userId), 0, 'the account is gone');
}

/** Everything written to stderr while `fn` runs (the server's warn lines). */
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

test('not linked, owner + several members: the workspace stays and the longest-standing member becomes owner', async () => {
  const s = await scenario('Ada', [
    { name: 'Newer', role: 'member', joined: '2024-05-01T00:00:00.000Z' },
    { name: 'Oldest', role: 'member', joined: '2021-01-01T00:00:00.000Z' },
    { name: 'Middle', role: 'member', joined: '2022-03-01T00:00:00.000Z' },
  ]);
  const { Newer, Oldest, Middle } = s.people;
  // Middle keeps a private notebook: what the owner can reach of it today is all the new owner may reach.
  const priv = (await app.call('POST', `/workspaces/${s.ws}/notebooks`, Middle.token, { name: 'Only Middle', visibility: 'private' })).data.id as string;
  const psec = (await app.call('POST', `/notebooks/${priv}/sections`, Middle.token, { name: 'P' })).data.id as string;
  const ppage = (await app.call('POST', `/sections/${psec}/pages`, Middle.token, { title: 'Secret' })).data.id as string;
  const reach = async (token: string) => ({
    page: (await app.call('GET', `/pages/${ppage}`, token)).status,
    inTree: JSON.stringify((await app.call('GET', `/workspaces/${s.ws}/tree`, token)).data).includes(priv),
  });
  const ownerToday = await reach(s.u.token);
  const memberBefore = await reach(Oldest.token);
  assert.notEqual(ownerToday.page, 200, 'an owner cannot open another person’s private notebook');
  assert.equal(ownerToday.inTree, false);
  assert.deepEqual(memberBefore, ownerToday);

  const p = await preview(s.u.user.id);
  assert.ok(!ids(p.deletedWorkspaces).includes(s.ws), 'not listed as deleted');
  assert.deepEqual(p.transferredWorkspaces.filter((w) => w.id === s.ws).map((w) => w.newOwnerName), [Oldest.user.name]);

  await erase(s.sub, s.u.user.id);
  assert.ok(exists(s.ws));
  assert.equal(pagesIn(s.ws), s.pages + 1, 'every page is still there (the shared one and Middle’s private one)');
  assert.equal(role(s.ws, Oldest.user.id), 'owner');
  assert.equal(role(s.ws, Middle.user.id), 'member');
  assert.equal(role(s.ws, Newer.user.id), 'member');
  assert.equal(owners(s.ws), 1);
  // The new owner manages the workspace, and reaches no more of Middle's private notebook than an owner did.
  assert.equal((await app.call('PATCH', `/workspaces/${s.ws}/members/${Newer.user.id}`, Oldest.token, { role: 'viewer' })).status, 200);
  assert.deepEqual(await reach(Oldest.token), ownerToday);
  assert.equal((await app.call('GET', `/pages/${ppage}`, Middle.token)).status, 200, 'its creator still opens it');
});

test('not linked, a longer-standing viewer beside a newer member: the member becomes owner, the viewer stays a viewer', async () => {
  const s = await scenario('Bea', [
    { name: 'Viewer', role: 'viewer', joined: '2020-01-01T00:00:00.000Z' },
    { name: 'Member', role: 'member', joined: '2025-06-01T00:00:00.000Z' },
  ]);
  const p = await preview(s.u.user.id);
  assert.ok(!ids(p.deletedWorkspaces).includes(s.ws));
  assert.deepEqual(p.transferredWorkspaces.filter((w) => w.id === s.ws).map((w) => w.newOwnerName), [s.people.Member.user.name]);

  await erase(s.sub, s.u.user.id);
  assert.ok(exists(s.ws));
  assert.equal(pagesIn(s.ws), s.pages);
  assert.equal(role(s.ws, s.people.Member.user.id), 'owner');
  assert.equal(role(s.ws, s.people.Viewer.user.id), 'viewer');
});

test('not linked, viewers only: the workspace stays without an owner, nobody is promoted, one log line names the workspace id only', async () => {
  const s = await scenario('Cleo', [
    { name: 'First', role: 'viewer', joined: '2020-01-01T00:00:00.000Z' },
    { name: 'Second', role: 'viewer', joined: '2023-01-01T00:00:00.000Z' },
  ]);
  const p = await preview(s.u.user.id);
  assert.ok(!ids(p.deletedWorkspaces).includes(s.ws), 'not listed as deleted');
  assert.ok(!ids(p.transferredWorkspaces).includes(s.ws), 'nobody to hand it to');
  assert.ok(!ids(p.sharedOwnership).includes(s.ws), 'there is no other owner');
  assert.ok(ids(p.leftWorkspaces).includes(s.ws), 'listed as a workspace they leave');

  const logged = await stderrDuring(() => erase(s.sub, s.u.user.id));
  assert.ok(exists(s.ws));
  assert.equal(pagesIn(s.ws), s.pages);
  assert.equal(owners(s.ws), 0);
  for (const v of Object.values(s.people)) {
    assert.equal(role(s.ws, v.user.id), 'viewer');
    assert.equal((await app.call('GET', `/workspaces/${s.ws}/tree`, v.token)).status, 200, 'still readable');
    assert.equal((await app.call('POST', `/workspaces/${s.ws}/notebooks`, v.token, { name: 'No', visibility: 'shared' })).status, 403, 'a viewer gains nothing');
  }
  const lines = logged.split('\n').filter((l) => l.includes('without an owner'));
  assert.equal(lines.length, 1, logged);
  assert.ok(lines[0].includes(s.ws));
  for (const secret of [`Shared Cleo`, s.u.user.email, s.u.user.name, s.sub, ...Object.values(s.people).flatMap((v) => [v.user.email, v.user.name])])
    assert.ok(!lines[0].includes(secret), 'no names, emails or titles in the log line');
});

test('not linked, owner + admin: the longest-standing admin becomes owner, as before', async () => {
  const s = await scenario('Dora', [
    { name: 'Member', role: 'member', joined: '2019-01-01T00:00:00.000Z' },
    { name: 'Admin', role: 'admin', joined: '2025-01-01T00:00:00.000Z' },
  ]);
  const p = await preview(s.u.user.id);
  assert.ok(!ids(p.deletedWorkspaces).includes(s.ws));
  assert.deepEqual(p.transferredWorkspaces.filter((w) => w.id === s.ws).map((w) => w.newOwnerName), [s.people.Admin.user.name]);

  await erase(s.sub, s.u.user.id);
  assert.ok(exists(s.ws));
  assert.equal(role(s.ws, s.people.Admin.user.id), 'owner');
  assert.equal(role(s.ws, s.people.Member.user.id), 'member');
});

test('not linked, owner alone: the workspace is deleted, as before', async () => {
  const s = await scenario('Edna', []);
  const p = await preview(s.u.user.id);
  const listed = p.deletedWorkspaces.filter((w) => w.id === s.ws);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].hasOthers, false);
  assert.ok(ids(p.deletedWorkspaces).includes(s.u.wsId), 'and the one they started with');
  assert.ok(p.deletedWorkspaces.every((w) => w.hasOthers === false), 'nothing with other people in it is ever listed as deleted');

  await erase(s.sub, s.u.user.id);
  assert.ok(!exists(s.ws));
  assert.ok(!exists(s.u.wsId));
});

for (const other of ['member', 'viewer', 'admin'] as const) {
  test(`linked to a team organisation, owner + ${other}: the workspace stays and no role changes here (the core decides who owns it)`, async () => {
    const s = await scenario(`Faye ${other}`, [{ name: 'Other', role: other, joined: '2022-01-01T00:00:00.000Z' }], { linked: true });
    const p = await preview(s.u.user.id);
    assert.ok(!ids(p.deletedWorkspaces).includes(s.ws));
    assert.ok(!ids(p.transferredWorkspaces).includes(s.ws));

    await erase(s.sub, s.u.user.id);
    assert.ok(exists(s.ws));
    assert.equal(pagesIn(s.ws), s.pages);
    assert.equal(role(s.ws, s.people.Other.user.id), other);
    assert.equal(n('SELECT COUNT(*) AS n FROM org_workspaces WHERE workspace_id = ?', s.ws), 1);
  });
}

test('linked, owner alone: the team organisation’s workspace stays (it closes with its organisation); a personal one is deleted', async () => {
  const s = await scenario('Gwen', [], { linked: true });
  const PERSONAL = crypto.randomUUID();
  db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, org_status, mapped_by) VALUES (?, ?, 'Gwen', ?, 'personal', 'active', 'auto')").run(PERSONAL, s.u.wsId, ts());
  db.prepare("INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at) VALUES (?, ?, 'personal', 'x', 'active', 'owner', '[]', 1, ?)").run(s.sub, PERSONAL, ts());
  const p = await preview(s.u.user.id);
  assert.deepEqual(ids(p.deletedWorkspaces), [s.u.wsId]);
  assert.ok(ids(p.closingWorkspaces).includes(s.ws));

  // The core closes the personal org before it sends account.deleted; the erasure reads that before it deletes.
  core.directory.upsertOrg({ id: PERSONAL, name: 'Gwen', kind: 'personal', status: 'closed' });
  await erase(s.sub, s.u.user.id);
  assert.ok(exists(s.ws));
  assert.ok(!exists(s.u.wsId));
});
