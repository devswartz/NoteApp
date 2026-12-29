// account.deleted and personal orgs that are someone else's (docs/design/core-account-erasure.md "Personal orgs that
// are someone else's"), against the mock core, with the core as the authority on memberships:
//   - the erasure leaves a personal org's workspace alone when stored rows show it to be someone else's (the mirror
//     names another sub as owner, or another account that still exists created the workspace). An account that was a
//     member or guest there loses its account, its membership and its own data; the workspace stays, also when the
//     erased account was the last one in it (an org the core closed although its owner exists);
//   - the owner's own erasure in the core's real order (membership.removed, org.closed, account.deleted) still deletes
//     the workspace at once, for every kind of mapping row and whether or not the mirror ever held the owner;
//   - a replayed event or a resumed run changes nothing more;
//   - a personal org nothing names an owner for is erased as before.
import { before, after, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { startMockCore, type MockCore } from './fixtures/mockCore.ts';

const PUBLIC = 'http://localhost:5173';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nv-erasure-guest-'));
const KEY_FILE = path.join(tmp, 'notivelo-core.key');
const SECRET_FILE = path.join(tmp, 'core_webhook_secret');
const SECRET = crypto.randomBytes(32).toString('hex');
const HOLD = 'CLOSED_ORG_RETENTION_HOLD';

let core: MockCore;
let app: TestApp;
let db: typeof import('../server/db.ts').db;
let admin: TestUser;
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
  db.prepare('UPDATE users SET external_sub = ? WHERE id = ?').run(admin.user.id, admin.user.id);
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
const ts = () => new Date().toISOString();
const exists = (ws: string) => n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', ws) === 1;
const userThere = (id: string) => n('SELECT COUNT(*) AS n FROM users WHERE id = ?', id) === 1;
const mappedBy = (org: string) => (db.prepare('SELECT mapped_by FROM org_workspaces WHERE org_id = ?').get(org) as { mapped_by: string | null } | undefined)?.mapped_by;
const mirror = (sub: string, org: string) => db.prepare('SELECT status, org_role FROM core_memberships WHERE sub = ? AND org_id = ?').get(sub, org) as { status: string; org_role: string } | undefined;
const task = (id: string) =>
  db.prepare('SELECT * FROM core_account_deletions WHERE deletion_id = ?').get(id) as
    | { status: string; counts: string | null; result: string | null; org_ids: string | null; attempts: number; last_error: string | null; next_attempt_at: string | null }
    | undefined;
/** The task's kept: entries ("kept:<reason>:<org>"): workspaces it keeps, and why it is not confirmed. */
const keptOf = (id: string) => (JSON.parse(task(id)?.org_ids ?? '[]') as string[]).filter((e) => e.startsWith('kept:')).sort();
const confirmsFor = (id: string) => core.lifecycle.confirms.filter((c) => c.id === id);
const erasure = () => import('../server/identity/accountErasure.ts');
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
/** Fixtures made the local way (a password sign-up), then back to the core's authority. */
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
/** One webhook through the inbox, as the core delivers it. */
async function hook(ev: Record<string, unknown>) {
  assert.equal(await core.sendWebhook(`${app.origin}/api/core/webhooks`, SECRET, ev), 202);
  await (await import('../server/identity/webhookInbox.ts')).processInbox();
}

const KINDS = ['personal_new', 'personal_map', 'auto', 'kept'] as const;
interface Personal {
  u: TestUser;
  sub: string;
  org: string;
  page: string;
}
/**
 * An account linked to a core sub, with its personal workspace (a notebook and a page in it) mapped to its personal
 * org. `mirrored`: the membership mirror holds the owner's membership (false: this server never read it).
 */
async function personalOrg(name: string, kind: string = 'personal_new', mirrored = true): Promise<Personal> {
  const u = await locally(() => app.signUp(name));
  const sub = crypto.randomUUID();
  db.prepare('UPDATE users SET external_sub = ? WHERE id = ?').run(sub, u.user.id);
  const org = u.wsId;
  const { page } = await locally(async () => {
    const nb = (await app.call('POST', `/workspaces/${org}/notebooks`, u.token, { name: 'Mine', visibility: 'shared' })).data.id as string;
    const sec = (await app.call('POST', `/notebooks/${nb}/sections`, u.token, { name: 'Sec' })).data.id as string;
    return { page: (await app.call('POST', `/sections/${sec}/pages`, u.token, { title: `${name}: private` })).data.id as string };
  });
  assert.ok(page, 'page made');
  db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, org_version, org_status, mapped_by) VALUES (?, ?, ?, ?, 'personal', 1, 'active', ?)").run(org, org, name, ts(), kind);
  made.push(org);
  if (mirrored)
    db.prepare("INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at) VALUES (?, ?, 'personal', 'x', 'active', 'owner', '[]', 1, ?)").run(sub, org, ts());
  core.directory.upsertOrg({ id: org, name, kind: 'personal' });
  core.directory.setMember(org, sub, { org_role: 'owner' });
  return { u, sub, org, page };
}
/** Another account, linked to a sub, let into `p`'s personal workspace as a member (mirror row and workspace member). */
async function guestIn(p: Personal, name: string, mirrored = true) {
  const g = await locally(() => app.signUp(name));
  const sub = crypto.randomUUID();
  db.prepare('UPDATE users SET external_sub = ? WHERE id = ?').run(sub, g.user.id);
  db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").run(p.org, g.user.id, ts());
  if (mirrored)
    db.prepare("INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at) VALUES (?, ?, 'personal', 'x', 'active', 'member', '[]', 1, ?)").run(sub, p.org, ts());
  core.directory.setMember(p.org, sub, { org_role: 'member' });
  return { u: g, sub };
}
/** The core ends a membership and says so (membership.removed). */
async function membershipRemoved(sub: string, org: string) {
  core.directory.endMember(org, sub);
  await hook(core.webhookEvent({ type: 'membership.removed', subject: sub, org, data: { membership_version: 2 } }));
}
/** The core closes the org and says so (org.closed). */
async function orgClosed(org: string) {
  const o = core.directory.upsertOrg({ id: org, status: 'closed' });
  await hook(core.webhookEvent({ type: 'org.closed', subject: org, org, data: { org_version: o.version, closed_at: ts() } }));
  assert.equal((db.prepare('SELECT org_status FROM org_workspaces WHERE org_id = ?').get(org) as { org_status: string }).org_status, 'closed');
}
/** account.deleted for `sub` (former_member_ids: the orgs it had a membership in), worked through to the confirm. */
async function accountDeleted(sub: string, orgs: string[]) {
  const d = core.addDeletion(sub, { former_member_ids: Object.fromEntries(orgs.map((o) => [o, crypto.randomUUID()])) });
  const ev = core.deletionEvent(d);
  assert.equal(await core.sendWebhook(`${app.origin}/api/core/webhooks`, SECRET, ev), 202);
  await until(() => task(d.id)?.status === 'confirmed');
  const body = confirmsFor(d.id)[0].body as { result: string; counts?: Record<string, number> };
  return { id: d.id, ev, body };
}

/**
 * account.deleted for `sub`, worked through until the task is erased and holds a kept workspace: the accounts are
 * gone, the task is NOT confirmed (also after another pass of the worker).
 */
async function accountDeletedKept(sub: string, orgs: string[]) {
  const d = core.addDeletion(sub, { former_member_ids: Object.fromEntries(orgs.map((o) => [o, crypto.randomUUID()])) });
  assert.equal(await core.sendWebhook(`${app.origin}/api/core/webhooks`, SECRET, core.deletionEvent(d)), 202);
  await until(() => task(d.id)?.status === 'erased' && keptOf(d.id).length > 0);
  await (await erasure()).runDeletions();
  assert.equal(task(d.id)?.status, 'erased');
  assert.equal(confirmsFor(d.id).length, 0, 'not confirmed while a workspace is kept');
  return { id: d.id, kept: keptOf(d.id) };
}

// ── The owner's own erasure, in the core's order ──

for (const kind of KINDS)
  for (const mirrored of [true, false])
    test(`owner erased, real order (membership.removed, org.closed, account.deleted), mapping ${kind}, mirror ${mirrored ? 'held the owner' : 'never held the owner'}: the workspace is deleted at once`, async () => {
      const p = await personalOrg(`Own ${kind} ${mirrored ? 'm' : 'u'}`, kind, mirrored);
      await membershipRemoved(p.sub, p.org);
      await orgClosed(p.org);
      // What the erasure finds: no workspace member, an ended mirror row (the role it had if the mirror held it; an
      // "owner" stand-in if not: the core ended a membership of a personal org), a closed org, and a workspace that
      // still names its creator.
      assert.equal(n('SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ?', p.org), 0, 'membership.removed took the owner out of the workspace');
      assert.deepEqual({ ...mirror(p.sub, p.org) }, { status: 'ended', org_role: 'owner' });
      const { id, body } = await accountDeleted(p.sub, [p.org]);
      assert.equal(body.result, 'erased');
      assert.equal(body.counts?.workspaces_deleted, 1, JSON.stringify(body.counts));
      assert.ok((body.counts?.pages_deleted ?? 0) >= 1, JSON.stringify(body.counts));
      assert.ok(!exists(p.org), 'deleted by the erasure, not left to the 30-day retention');
      assert.equal(n('SELECT COUNT(*) AS n FROM pages WHERE id = ?', p.page), 0);
      assert.ok(!userThere(p.u.user.id));
      assert.equal(n('SELECT COUNT(*) AS n FROM org_workspaces WHERE org_id = ?', p.org), 0);
      assert.equal(n('SELECT COUNT(*) AS n FROM core_memberships WHERE sub = ? OR org_id = ?', p.sub, p.org), 0);
      assert.equal(task(id)?.org_ids, null, 'the confirmed task names no org');
    });

test('owner erased, nothing names them (not in the map, never mirrored), the org still open at the core: the account goes, the workspace is kept as unknown, for every mapping kind', async () => {
  for (const kind of KINDS) {
    const p = await personalOrg(`Early ${kind}`, kind, false);
    const { kept } = await accountDeletedKept(p.sub, []);
    assert.deepEqual(kept, [`kept:unknown:${p.org}`], kind);
    assert.ok(exists(p.org) && !userThere(p.u.user.id), kind);
    assert.equal(n('SELECT COUNT(*) AS n FROM pages WHERE id = ?', p.page), 1, kind);
    assert.equal(mappedBy(p.org), kind, 'no mark');
  }
});

test('owner in the map, the org still open at the core: the task waits and nothing is deleted; once the core says closed, the workspace goes', async () => {
  for (const mirrored of [true, false]) {
    const p = await personalOrg(`Open at the core ${mirrored}`, 'personal_new', mirrored);
    const d = core.addDeletion(p.sub, { former_member_ids: { [p.org]: crypto.randomUUID() } });
    assert.equal(await core.sendWebhook(`${app.origin}/api/core/webhooks`, SECRET, core.deletionEvent(d)), 202);
    await until(() => /waiting for the core/.test(task(d.id)?.last_error ?? ''));
    assert.equal(task(d.id)?.status, 'open');
    assert.equal(task(d.id)?.attempts ?? 0, 0, 'waiting is not a failed attempt');
    assert.ok(userThere(p.u.user.id) && exists(p.org), 'nothing deleted while the core has not closed the org');
    assert.equal(confirmsFor(d.id).length, 0);
    assert.deepEqual(keptOf(d.id), []);
    // The core closes it; the next attempt erases.
    core.directory.upsertOrg({ id: p.org, status: 'closed' });
    db.prepare('UPDATE core_account_deletions SET next_attempt_at = NULL WHERE deletion_id = ?').run(d.id);
    await (await erasure()).runDeletions();
    await until(() => task(d.id)?.status === 'confirmed');
    assert.ok(!userThere(p.u.user.id) && !exists(p.org));
  }
});

test('owner in the map, the core does not answer or keeps the org open for 24 hours: then unknown, the account goes and the workspace is kept', async () => {
  for (const down of [true, false]) {
    const p = await personalOrg(`Never closed ${down}`);
    const d = core.addDeletion(p.sub, { former_member_ids: { [p.org]: crypto.randomUUID() } });
    if (down) core.directory.state.failOrgReads = 1000;
    assert.equal(await core.sendWebhook(`${app.origin}/api/core/webhooks`, SECRET, core.deletionEvent(d)), 202);
    await until(() => /waiting for the core/.test(task(d.id)?.last_error ?? ''));
    assert.ok(userThere(p.u.user.id) && exists(p.org));
    // Just inside the limit: still waiting.
    db.prepare('UPDATE core_account_deletions SET next_attempt_at = NULL, received_at = ? WHERE deletion_id = ?').run(new Date(Date.now() - 23.9 * 3600_000).toISOString(), d.id);
    await (await erasure()).runDeletions();
    assert.equal(task(d.id)?.status, 'open');
    assert.ok(userThere(p.u.user.id));
    // Past it.
    db.prepare('UPDATE core_account_deletions SET next_attempt_at = NULL, received_at = ? WHERE deletion_id = ?').run(new Date(Date.now() - 24.1 * 3600_000).toISOString(), d.id);
    await (await erasure()).runDeletions();
    await until(() => task(d.id)?.status === 'erased');
    assert.deepEqual(keptOf(d.id), [`kept:unknown:${p.org}`]);
    assert.ok(!userThere(p.u.user.id) && exists(p.org));
    assert.equal(n('SELECT COUNT(*) AS n FROM pages WHERE id = ?', p.page), 1);
    assert.equal(confirmsFor(d.id).length, 0);
    core.directory.state.failOrgReads = 0;
  }
});

test('the core does not answer at first, then does (closed): nothing is deleted meanwhile, then the workspace goes and the task is confirmed', async () => {
  const p = await personalOrg('Down then up');
  await membershipRemoved(p.sub, p.org);
  await orgClosed(p.org);
  core.directory.state.failOrgReads = 1000;
  const d = core.addDeletion(p.sub, { former_member_ids: { [p.org]: crypto.randomUUID() } });
  assert.equal(await core.sendWebhook(`${app.origin}/api/core/webhooks`, SECRET, core.deletionEvent(d)), 202);
  await until(() => /waiting for the core/.test(task(d.id)?.last_error ?? ''));
  assert.ok(userThere(p.u.user.id) && exists(p.org));
  core.directory.state.failOrgReads = 0;
  db.prepare('UPDATE core_account_deletions SET next_attempt_at = NULL WHERE deletion_id = ?').run(d.id);
  await (await erasure()).runDeletions();
  await until(() => task(d.id)?.status === 'confirmed');
  assert.ok(!userThere(p.u.user.id) && !exists(p.org));
});

test('in the map, the core answers 404 for the org: unknown, kept (404 never means closed)', async () => {
  const p = await personalOrg('Not visible');
  await membershipRemoved(p.sub, p.org);
  await orgClosed(p.org);
  core.directory.uninstall(p.org);
  const { kept } = await accountDeletedKept(p.sub, [p.org]);
  assert.deepEqual(kept, [`kept:unknown:${p.org}`]);
  assert.ok(exists(p.org) && !userThere(p.u.user.id));
});

test('the org is closed and personal at the core, but nothing names the erased sub (not in the map, no owner in the mirror): unknown, kept', async () => {
  const p = await personalOrg('Closed, nobody named', 'personal_map', false);
  core.directory.endMember(p.org, p.sub);
  await orgClosed(p.org);
  assert.equal(mirror(p.sub, p.org), undefined, 'no mirror row at all');
  const { kept } = await accountDeletedKept(p.sub, []);
  assert.deepEqual(kept, [`kept:unknown:${p.org}`]);
  assert.ok(exists(p.org) && !userThere(p.u.user.id));
});

test('the mirror names the erased sub as owner and the core says closed, with no map at all: its own, deleted', async () => {
  const p = await personalOrg('Mirror owner, no map');
  await membershipRemoved(p.sub, p.org);
  await orgClosed(p.org);
  const { body } = await accountDeleted(p.sub, []);
  assert.equal(body.counts?.workspaces_deleted, 1, JSON.stringify(body.counts));
  assert.ok(!exists(p.org));
});

test('owner erased, no local account left (deleted here before), the mirror names the owner: the work in it names the stand-in, kept as shared', async () => {
  const p = await personalOrg('Owner by the mirror only', 'personal_map');
  await membershipRemoved(p.sub, p.org);
  await orgClosed(p.org);
  const { deleteAccount } = await import('../server/accounts.ts');
  assert.equal(await deleteAccount(p.u.user.id), true);
  assert.ok(exists(p.org), 'no membership: the local deletion left the workspace');
  assert.equal((db.prepare('SELECT created_by FROM workspaces WHERE id = ?').get(p.org) as { created_by: string }).created_by, 'deleted-user');
  assert.equal(mirror(p.sub, p.org)?.org_role, 'owner');
  // What the account left names the "Deleted user" stand-in now, and nothing shows that it was this person's: kept.
  const { kept } = await accountDeletedKept(p.sub, [p.org]);
  assert.deepEqual(kept, [`kept:shared:${p.org}`]);
  assert.ok(exists(p.org));
  assert.equal(n('SELECT COUNT(*) AS n FROM pages WHERE id = ?', p.page), 1);
});

test('owner erased while a guest is in the workspace: kept for the guest (shared), marked, and not confirmed', async () => {
  const p = await personalOrg('Creator with a guest', 'personal_new', false);
  const g = await guestIn(p, 'Creator with a guest: guest');
  await membershipRemoved(p.sub, p.org);
  await orgClosed(p.org);
  const { kept } = await accountDeletedKept(p.sub, [p.org]);
  assert.deepEqual(kept, [`kept:shared:${p.org}`]);
  assert.ok(exists(p.org) && userThere(g.u.user.id) && !userThere(p.u.user.id));
  assert.equal(mappedBy(p.org), 'personal_erased');
});

test('owner erased while a guest is in the workspace, owner known only as the creator of the workspace (not in the map, no mirror row): unknown, kept and not marked', async () => {
  const p = await personalOrg('Creator only', 'personal_new', false);
  const g = await guestIn(p, 'Creator only: guest');
  core.directory.endMember(p.org, p.sub);
  await orgClosed(p.org);
  const { kept } = await accountDeletedKept(p.sub, []);
  assert.deepEqual(kept, [`kept:unknown:${p.org}`]);
  assert.ok(exists(p.org) && userThere(g.u.user.id) && !userThere(p.u.user.id));
  assert.equal(mappedBy(p.org), 'personal_new', 'the mark is only for a workspace shown to be the erased owner\'s');
});

// ── A member or guest of someone else's personal org ──

/** The owner's personal org with a guest, closed by the core although the owner's account exists; the owner's membership ended with it. */
async function wronglyClosed(name: string, kind: string = 'personal_new') {
  const p = await personalOrg(name, kind);
  const g = await guestIn(p, `${name}: guest`);
  await membershipRemoved(p.sub, p.org);
  await orgClosed(p.org);
  assert.ok(userThere(p.u.user.id), 'the owner still has an account');
  db.prepare("INSERT INTO core_entitlements (org_id, version, ent_values, synced_at) VALUES (?, 1, '{}', ?)").run(p.org, ts());
  return { p, g };
}
/** The guest's own personal org and workspace. */
async function ownOrgFor(g: { u: TestUser; sub: string }) {
  const org = g.u.wsId;
  db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, org_version, org_status, mapped_by) VALUES (?, ?, 'own', ?, 'personal', 1, 'active', 'personal_new')").run(org, org, ts());
  made.push(org);
  db.prepare("INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at) VALUES (?, ?, 'personal', 'x', 'active', 'owner', '[]', 1, ?)").run(g.sub, org, ts());
  core.directory.upsertOrg({ id: org, name: 'own', kind: 'personal', status: 'closed' }); // the core closes it before account.deleted
  return org;
}
function intact(p: Personal, why: string) {
  assert.ok(exists(p.org), `${why}: the owner's workspace is still there`);
  assert.equal(n('SELECT COUNT(*) AS n FROM pages WHERE id = ?', p.page), 1, `${why}: with its page`);
  assert.equal(n('SELECT COUNT(*) AS n FROM org_workspaces WHERE org_id = ?', p.org), 1, `${why}: and its mapping`);
  assert.ok(userThere(p.u.user.id), `${why}: the owner's account is untouched`);
}

for (const kind of KINDS)
  test(`wrongly closed personal org (mapping ${kind}), its guest is erased in the core's order: the owner's workspace is intact, the guest's own data is gone`, async () => {
    const { p, g } = await wronglyClosed(`Wrongly closed ${kind}`, kind);
    const own = await ownOrgFor(g);
    await membershipRemoved(g.sub, p.org);
    assert.equal(n('SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ?', p.org), 0, 'nobody is in the owner\'s workspace any more');
    const run = await logged(() => accountDeleted(g.sub, [own])); // a guest let in here is no member at the core: not in its map
    const { id, ev, body } = run.out;
    intact(p, 'guest erased');
    assert.equal(mappedBy(p.org), kind, 'no mark: the erased account did not own it');
    assert.deepEqual({ ...mirror(p.sub, p.org) }, { status: 'ended', org_role: 'owner' }, 'the owner\'s mirror row stays');
    assert.equal(n('SELECT COUNT(*) AS n FROM core_entitlements WHERE org_id = ?', p.org), 1, 'the org\'s caches stay with the workspace');
    const kept = run.lines.split('\n').filter((l) => l.includes('personal workspace of another owner kept'));
    assert.ok(kept.length >= 1 && kept.every((l) => l.includes(p.org) && !l.includes(g.sub) && !l.includes(p.sub)), 'logged with the org, not the people');
    // The guest's own data: the account, its own personal workspace, its memberships and mirror rows.
    assert.equal(body.result, 'erased');
    assert.equal(body.counts?.accounts_deleted, 1);
    assert.equal(body.counts?.workspaces_deleted, 1, `only the guest's own workspace: ${JSON.stringify(body.counts)}`);
    assert.ok(!userThere(g.u.user.id));
    assert.ok(!exists(own), 'the guest\'s own personal workspace is erased');
    assert.equal(n('SELECT COUNT(*) AS n FROM core_memberships WHERE sub = ?', g.sub), 0);
    assert.equal(n('SELECT COUNT(*) AS n FROM workspace_members WHERE user_id = ?', g.u.user.id), 0);
    assert.equal(n('SELECT COUNT(*) AS n FROM core_account_deletions WHERE sub = ?', g.sub), 0);
    assert.equal((await app.call('GET', '/me', g.u.token)).status, 401);

    // A replay: the same event again, and another pass of the worker. Nothing more happens.
    assert.equal(await core.sendWebhook(`${app.origin}/api/core/webhooks`, SECRET, ev), 200, 'a duplicate');
    await (await erasure()).runDeletions();
    assert.equal(confirmsFor(id).length, 1);
    intact(p, 'after the replay');
    // And the retention job has no proof that the owner was deleted: kept.
    const { runClosedOrgRetention } = await import('../server/identity/orgRetention.ts');
    assert.deepEqual(await runClosedOrgRetention(Date.now() + 400 * 86_400_000), []);
    intact(p, 'after the retention job');
  });

test('guest erased while still a member of the workspace (no membership.removed yet), last one in it: the owner\'s workspace is intact', async () => {
  const { p, g } = await wronglyClosed('Guest still inside');
  assert.equal(n('SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ? AND user_id = ?', p.org, g.u.user.id), 1);
  await accountDeleted(g.sub, []);
  intact(p, 'guest erased');
  assert.ok(!userThere(g.u.user.id));
  assert.equal(n('SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ?', p.org), 0);
  assert.equal(n('SELECT COUNT(*) AS n FROM core_memberships WHERE sub = ?', g.sub), 0);
  assert.equal(mappedBy(p.org), 'personal_new');
});

test('guest erased, the mirror does not hold the owner but the workspace names a living creator: intact', async () => {
  const { p, g } = await wronglyClosed('Owner by creator', 'personal_map');
  db.prepare('DELETE FROM core_memberships WHERE sub = ?').run(p.sub);
  await membershipRemoved(g.sub, p.org);
  await accountDeleted(g.sub, []);
  intact(p, 'guest erased');
  assert.ok(!userThere(g.u.user.id));
});

test('guest erased, the mirror spells the owner\'s role in capitals: intact', async () => {
  const { p, g } = await wronglyClosed('Owner in capitals', 'kept');
  db.prepare("UPDATE core_memberships SET org_role = 'OWNER' WHERE sub = ? AND org_id = ?").run(p.sub, p.org);
  db.prepare("UPDATE workspaces SET created_by = 'deleted-user' WHERE id = ?").run(p.org); // the mirror alone says it
  await membershipRemoved(g.sub, p.org);
  await accountDeleted(g.sub, []);
  assert.ok(exists(p.org));
  assert.equal(n('SELECT COUNT(*) AS n FROM pages WHERE id = ?', p.page), 1);
});

test('the evidence conflicts (in the erased sub\'s map, but the mirror names another owner): unknown, kept, not confirmed', async () => {
  const { p, g } = await wronglyClosed('Conflict');
  await membershipRemoved(g.sub, p.org);
  const { kept } = await accountDeletedKept(g.sub, [p.org]);
  assert.deepEqual(kept, [`kept:unknown:${p.org}`]);
  intact(p, 'conflict');
  assert.equal(mappedBy(p.org), 'personal_new', 'no mark');
  assert.ok(!userThere(g.u.user.id));
  assert.deepEqual({ ...mirror(p.sub, p.org) }, { status: 'ended', org_role: 'owner' }, 'the owner\'s mirror row stays');
});

test('the mirror names another sub as owner of a workspace the erased account created and is in the map of: taken out, kept as unknown, and not marked', async () => {
  // The erased account made the workspace (so the mark's rule would call it the owner), but the core's memberships
  // name someone else as the org's owner.
  const p = await personalOrg('Made by one, owned by another', 'personal_new', false);
  const other = crypto.randomUUID();
  db.prepare("INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at) VALUES (?, ?, 'personal', 'x', 'ended', 'owner', '[]', 1, ?)").run(other, p.org, ts());
  await membershipRemoved(p.sub, p.org);
  await orgClosed(p.org);
  // In its map and its own stand-in row says owner, but so does someone else's row: conflicting, unknown.
  const { id, kept } = await accountDeletedKept(p.sub, [p.org]);
  assert.deepEqual(kept, [`kept:unknown:${p.org}`]);
  assert.ok(exists(p.org), 'kept');
  assert.equal(mappedBy(p.org), 'personal_new', 'no mark');
  assert.ok(!userThere(p.u.user.id));
  assert.equal(JSON.parse(task(id)?.counts ?? '{}').workspaces_deleted ?? 0, 0);
  assert.equal(n('SELECT COUNT(*) AS n FROM core_memberships WHERE sub = ? AND org_id = ?', other, p.org), 1, 'the other owner\'s row stays');
});

test('the mirror names the erased sub as owner, the workspace was created by another account that still exists: its own, deleted', async () => {
  const p = await personalOrg('Owner by the mirror, made by an admin', 'kept');
  db.prepare('UPDATE workspaces SET created_by = ? WHERE id = ?').run(admin.user.id, p.org);
  await membershipRemoved(p.sub, p.org);
  await orgClosed(p.org);
  const { body } = await accountDeleted(p.sub, [p.org]);
  assert.equal(body.counts?.workspaces_deleted, 1, JSON.stringify(body.counts));
  assert.ok(!exists(p.org));
});

// The core never sends this (a personal org has its owner as its only member). If it did, the never-mirrored pair would
// be stored as an owner next to the real one, and an org with two named owners is left alone for either of them.
test('a second sub whose membership in a personal org was never mirrored (ended stand-in row), known to the erasure only by former_member_ids: intact', async () => {
  const p = await personalOrg('Guest by key only');
  const g = await locally(() => app.signUp('Guest by key only: guest'));
  const sub = crypto.randomUUID();
  db.prepare('UPDATE users SET external_sub = ? WHERE id = ?').run(sub, g.user.id);
  await membershipRemoved(p.sub, p.org);
  await orgClosed(p.org);
  await membershipRemoved(sub, p.org);
  assert.deepEqual({ ...mirror(sub, p.org) }, { status: 'ended', org_role: 'owner' });
  const { kept } = await accountDeletedKept(sub, [p.org]);
  assert.deepEqual(kept, [`kept:unknown:${p.org}`], 'two owners named: unknown');
  intact(p, 'guest erased');
  assert.ok(!userThere(g.user.id));
});

test('a resumed erasure of a guest (its account already gone) still leaves the owner\'s workspace', async () => {
  const { p, g } = await wronglyClosed('Guest resumed');
  await membershipRemoved(g.sub, p.org);
  const repo = await import('../server/data/accountDeletions/repo.ts');
  const { withSystemScope } = await import('../server/data/db.ts');
  const d = core.addDeletion(g.sub, { former_member_ids: {} });
  // A first run recorded what it found (the org) and deleted the account, then stopped.
  await withSystemScope('test', async (h) => {
    await repo.insertDeletion(h, { id: d.id, sub: g.sub, deletedAt: d.deleted_at, eraseBy: d.erase_by, source: 'webhook' }, ts());
    const found = await repo.addOrgIds(h, d.id, (await repo.personalOrgsOf(h, g.sub, [g.u.user.id], [p.org])).map((o) => o.org_id));
    assert.deepEqual(found, [p.org]);
  });
  const { deleteAccount } = await import('../server/accounts.ts');
  assert.equal(await deleteAccount(g.u.user.id), true);
  const { eraseTask, runDeletions } = await erasure();
  await eraseTask(task(d.id) as never);
  assert.equal(task(d.id)?.status, 'erased');
  intact(p, 'resumed');
  await eraseTask(task(d.id) as never).catch(() => undefined); // a second call on an erased task must not erase anything either
  intact(p, 'run again');
  await runDeletions();
  await until(() => task(d.id)?.status === 'confirmed');
  intact(p, 'confirmed');
});

// ── Nothing names an owner ──

test('a member-less personal org with no owner in the mirror and a deleted creator: unknown, kept; the account and its own unmapped workspace go', async () => {
  // The workspace names the "Deleted user" stand-in as its creator and the mirror never held an owner. Whoever is
  // erased next with a membership in this org may have been its owner, or not: nothing says. It is kept and the task
  // is not confirmed (before, it was erased with that account).
  const p = await personalOrg('Nobody known', 'personal_map', false);
  const g = await guestIn(p, 'Nobody known: member', false);
  await orgClosed(p.org);
  db.prepare('DELETE FROM workspace_members WHERE workspace_id = ?').run(p.org);
  db.prepare("UPDATE workspaces SET created_by = 'deleted-user' WHERE id = ?").run(p.org);
  // The ended "guest" stand-in an older server stored for a never-mirrored pair.
  core.directory.endMember(p.org, g.sub);
  db.prepare("INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at) VALUES (?, ?, NULL, NULL, 'ended', 'guest', '[]', 2, ?)").run(g.sub, p.org, ts());
  assert.equal(n("SELECT COUNT(*) AS n FROM core_memberships WHERE org_id = ? AND lower(org_role) = 'owner'", p.org), 0);
  const { id, kept } = await accountDeletedKept(g.sub, []);
  assert.deepEqual(kept, [`kept:unknown:${p.org}`]);
  assert.ok(exists(p.org), 'kept');
  assert.equal(n('SELECT COUNT(*) AS n FROM pages WHERE id = ?', p.page), 1);
  assert.equal(JSON.parse(task(id)?.counts ?? '{}').workspaces_deleted, 1, `the account's own sign-up workspace: ${task(id)?.counts}`);
  assert.ok(!userThere(g.u.user.id) && !exists(g.u.wsId));
});

test('the same, but the erased sub is in the map and the core says closed and personal: its own, deleted', async () => {
  const p = await personalOrg('By the key alone', 'personal_map', false);
  core.directory.endMember(p.org, p.sub);
  await orgClosed(p.org);
  db.prepare('DELETE FROM workspace_members WHERE workspace_id = ?').run(p.org);
  assert.equal(mirror(p.sub, p.org), undefined);
  const { body } = await accountDeleted(p.sub, [p.org]);
  assert.equal(body.counts?.workspaces_deleted, 1, JSON.stringify(body.counts));
  assert.ok(!exists(p.org) && !userThere(p.u.user.id));
});

// ── The mark and an interrupted erasure ──

test('a sub with two accounts, each the owner of a personal workspace kept for a guest, the erasure interrupted after the first account: the resumed run marks both', async () => {
  // Neither org has an owner in the mirror: "owned" rests on the map, and what was decided is written on the task
  // before the first account is deleted. The first account's deletion wipes its name from its workspace (the "Deleted
  // user" stand-in), so a resumed run could not ask again whose work is in it.
  const a = await personalOrg('Two accounts A', 'personal_new', false);
  const b = await personalOrg('Two accounts B', 'personal_new', false);
  const sub = b.u.user.id; // usersForSub: external_sub = sub, or id = sub
  db.prepare('UPDATE users SET external_sub = ? WHERE id = ?').run(sub, a.u.user.id);
  db.prepare('UPDATE users SET external_sub = NULL WHERE id = ?').run(b.u.user.id);
  await guestIn(a, 'Two accounts A: guest');
  await guestIn(b, 'Two accounts B: guest');
  core.directory.upsertOrg({ id: a.org, status: 'closed' });
  core.directory.upsertOrg({ id: b.org, status: 'closed' });
  process.env.CORE_ACCOUNT_ERASURE = 'off';
  const d = core.addDeletion(sub, { former_member_ids: { [a.org]: crypto.randomUUID(), [b.org]: crypto.randomUUID() } });
  assert.equal(await core.sendWebhook(`${app.origin}/api/core/webhooks`, SECRET, core.deletionEvent(d)), 202);
  await until(() => task(d.id)?.status === 'open');
  const e = await erasure();
  e.erasureHooks.afterMark = () => {
    throw new Error('test: interrupted in the last transaction');
  };
  await assert.rejects(e.eraseTask(task(d.id) as never), /interrupted/);
  delete e.erasureHooks.afterMark;
  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id IN (?, ?)', a.u.user.id, b.u.user.id), 1, 'one account is gone, the other came back with the failed transaction');
  assert.equal(n("SELECT COUNT(*) AS n FROM workspaces WHERE id IN (?, ?) AND created_by = 'deleted-user'", a.org, b.org), 1, 'and one workspace no longer names its creator');
  assert.deepEqual([mappedBy(a.org), mappedBy(b.org)], ['personal_new', 'personal_new'], 'the mark was rolled back');
  await e.eraseTask(task(d.id) as never);
  assert.equal(task(d.id)?.status, 'erased');
  assert.ok(exists(a.org) && exists(b.org), 'both kept for their guests');
  assert.deepEqual([mappedBy(a.org), mappedBy(b.org)], ['personal_erased', 'personal_erased']);
  assert.deepEqual(keptOf(d.id), [`kept:shared:${a.org}`, `kept:shared:${b.org}`].sort());
  delete process.env.CORE_ACCOUNT_ERASURE;
  await e.runDeletions();
  assert.equal(task(d.id)?.status, 'erased');
  assert.equal(confirmsFor(d.id).length, 0, 'not confirmed while the two workspaces are kept');
  // Once neither workspace is linked to its org any more, nothing is kept and the task is confirmed, naming no org.
  db.prepare('DELETE FROM org_workspaces WHERE org_id IN (?, ?)').run(a.org, b.org);
  await e.runDeletions();
  await until(() => task(d.id)?.status === 'confirmed');
  assert.equal(task(d.id)?.org_ids, null, 'the confirmed task names no org, owned or not');
});

test('the task keeps what it owned apart from the org ids to look at', async () => {
  const repo = await import('../server/data/accountDeletions/repo.ts');
  const { withSystemScope } = await import('../server/data/db.ts');
  const id = `del_${crypto.randomUUID()}`;
  await withSystemScope('test', async (h) => {
    await repo.insertDeletion(h, { id, sub: crypto.randomUUID(), deletedAt: null, eraseBy: null, source: 'poll' }, ts());
    assert.deepEqual(await repo.addOrgIds(h, id, ['b', 'a']), ['a', 'b']);
    assert.deepEqual(await repo.addOwnedOrgIds(h, id, ['b']), ['b']);
    assert.deepEqual(await repo.addOrgIds(h, id, ['c', 'owned:x']), ['a', 'b', 'c'], 'an id cannot smuggle in an owned entry');
    const row = await repo.deletion(h, id);
    assert.deepEqual(repo.orgIdsOf(row), ['a', 'b', 'c']);
    assert.deepEqual(repo.ownedOrgIdsOf(row), ['b']);
    assert.ok(Array.isArray(JSON.parse(row!.org_ids!)), 'still a JSON array of strings: an older server reads it');
    assert.deepEqual(repo.orgIdsOf({ org_ids: '["a","b"]' }), ['a', 'b'], 'a task written before this');
    assert.deepEqual(repo.ownedOrgIdsOf({ org_ids: '["a","b"]' }), []);
    assert.deepEqual(repo.ownedOrgIdsOf({ org_ids: '{"owned":["a"]}' }), [], 'anything else reads as none');
  });
  db.prepare('DELETE FROM core_account_deletions WHERE deletion_id = ?').run(id);
});

// ── Notivelo switched off for an org that is alive (membership.removed with reason app_disabled) ──

/** The core disables the app in the org: every member ends with reason app_disabled, the org answers 404. No org.closed. */
async function appDisabled(org: string, subs: string[]) {
  core.directory.uninstall(org);
  for (const sub of subs) await hook(core.webhookEvent({ type: 'membership.removed', subject: sub, org, data: { membership_version: 2, reason: 'app_disabled' } }));
  assert.equal(n('SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ?', org), 0, 'nobody is in the workspace while the app is off');
  assert.notEqual((db.prepare('SELECT org_status FROM org_workspaces WHERE org_id = ?').get(org) as { org_status: string | null }).org_status, 'closed');
}

test('app disabled for a personal org (not closed): the events delete nothing, and the erasure of someone who was in it leaves the owner\'s workspace', async () => {
  const p = await personalOrg('App off personal');
  const g = await guestIn(p, 'App off personal: guest');
  const own = await ownOrgFor(g);
  await appDisabled(p.org, [p.sub, g.sub]);
  intact(p, 'app disabled');
  const { body } = await accountDeleted(g.sub, [own]);
  assert.equal(body.counts?.workspaces_deleted, 1, `only the erased account's own workspace: ${JSON.stringify(body.counts)}`);
  intact(p, 'someone else erased while the app is off');
  assert.equal(mappedBy(p.org), 'personal_new', 'no mark');
  const { runClosedOrgRetention } = await import('../server/identity/orgRetention.ts');
  assert.deepEqual(await runClosedOrgRetention(Date.now() + 400 * 86_400_000), []);
  intact(p, 'after the retention job');
});

test('app disabled for a team org: the events delete nothing, and the erasure of its members, the owner last, leaves the workspace', async () => {
  const o = await locally(() => app.signUp('App off team owner'));
  const m = await locally(() => app.signUp('App off team member'));
  const subs = { o: crypto.randomUUID(), m: crypto.randomUUID() };
  db.prepare('UPDATE users SET external_sub = ? WHERE id = ?').run(subs.o, o.user.id);
  db.prepare('UPDATE users SET external_sub = ? WHERE id = ?').run(subs.m, m.user.id);
  const org = await locally(async () => (await app.call('POST', '/workspaces', o.token, { name: 'App off team' })).data.id as string);
  assert.ok(org, 'team workspace made');
  const page = await locally(async () => {
    const nb = (await app.call('POST', `/workspaces/${org}/notebooks`, o.token, { name: 'Team', visibility: 'shared' })).data.id as string;
    const sec = (await app.call('POST', `/notebooks/${nb}/sections`, o.token, { name: 'Sec' })).data.id as string;
    return (await app.call('POST', `/sections/${sec}/pages`, o.token, { title: 'team page' })).data.id as string;
  });
  assert.ok(page, 'page made');
  db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").run(org, m.user.id, ts());
  db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, org_version, org_status, mapped_by) VALUES (?, ?, 'App off team', ?, 'team', 1, 'active', 'kept')").run(org, org, ts());
  made.push(org);
  for (const [sub, role] of [[subs.o, 'owner'], [subs.m, 'member']] as const) {
    db.prepare("INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at) VALUES (?, ?, 'team', 'x', 'active', ?, '[]', 1, ?)").run(sub, org, role, ts());
    core.directory.setMember(org, sub, { org_role: role });
  }
  core.directory.upsertOrg({ id: org, name: 'App off team', kind: 'team' });
  await appDisabled(org, [subs.m, subs.o]);
  const there = (why: string) => {
    assert.ok(exists(org), `${why}: the team workspace is there`);
    assert.equal(n('SELECT COUNT(*) AS n FROM pages WHERE id = ?', page), 1, `${why}: with its page`);
    assert.equal(n('SELECT COUNT(*) AS n FROM org_workspaces WHERE org_id = ?', org), 1, `${why}: and its mapping`);
  };
  there('app disabled');
  await accountDeleted(subs.m, [org]);
  there('a member erased');
  await accountDeleted(subs.o, [org]);
  there('the owner erased');
  assert.ok(!userThere(o.user.id) && !userThere(m.user.id));
  const { runClosedOrgRetention } = await import('../server/identity/orgRetention.ts');
  assert.deepEqual(await runClosedOrgRetention(Date.now() + 400 * 86_400_000), []);
  there('after the retention job');
});

// ── membership.removed for a pair this server never mirrored (review of #682: B1, R1, R6) ──

const retention = async (days = 400) => (await import('../server/identity/orgRetention.ts')).runClosedOrgRetention(Date.now() + days * 86_400_000);

test('owner never mirrored, the workspace created by a third account that still exists, real order: the stand-in row says owner, and the erased owner\'s workspace and page are deleted', async () => {
  const p = await personalOrg('B1 owner', 'personal_map', false);
  db.prepare('UPDATE workspaces SET created_by = ? WHERE id = ?').run(admin.user.id, p.org);
  await membershipRemoved(p.sub, p.org);
  await orgClosed(p.org);
  assert.deepEqual({ ...mirror(p.sub, p.org) }, { status: 'ended', org_role: 'owner' });
  const { body } = await accountDeleted(p.sub, [p.org]);
  assert.equal(body.result, 'erased');
  assert.ok(!userThere(p.u.user.id));
  assert.ok(!exists(p.org), 'the erased person\'s workspace is gone');
  assert.equal(n('SELECT COUNT(*) AS n FROM pages WHERE id = ?', p.page), 0, 'with their page');
  assert.equal(n('SELECT COUNT(*) AS n FROM org_workspaces WHERE org_id = ?', p.org), 0);
  assert.ok(userThere(admin.user.id));
});

test('owner never mirrored, the workspace created by the guest, the guest erased: the stand-in row names the owner and the living owner\'s workspace is intact', async () => {
  const p = await personalOrg('R1 owner', 'personal_map', false);
  const g = await guestIn(p, 'R1 guest');
  db.prepare('UPDATE workspaces SET created_by = ? WHERE id = ?').run(g.u.user.id, p.org);
  await membershipRemoved(p.sub, p.org);
  await orgClosed(p.org);
  assert.deepEqual({ ...mirror(p.sub, p.org) }, { status: 'ended', org_role: 'owner' });
  await membershipRemoved(g.sub, p.org);
  await accountDeleted(g.sub, []);
  assert.ok(exists(p.org) && userThere(p.u.user.id), 'the owner keeps the workspace');
  assert.equal(n('SELECT COUNT(*) AS n FROM pages WHERE id = ?', p.page), 1);
  assert.notEqual(mappedBy(p.org), 'personal_erased');
  assert.deepEqual(await retention(), [], 'and the retention job has no evidence');
  assert.ok(exists(p.org));
});

test('the owner stand-in is stored only for membership.removed of a never-mirrored pair of a personal org: a row that exists keeps its role, a team org and an unmapped org get unknown, and so does a lookup that finds nobody', async () => {
  // A row that exists: its role stays, whatever it is.
  const p = await personalOrg('Stand-in owner', 'personal_map', false);
  const g = await guestIn(p, 'Stand-in guest');
  await membershipRemoved(g.sub, p.org);
  assert.deepEqual({ ...mirror(g.sub, p.org) }, { status: 'ended', org_role: 'member' });
  // A row stored as guest before this (an older server): a repeat of the event does not change it.
  const old = crypto.randomUUID();
  db.prepare("INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at) VALUES (?, ?, NULL, NULL, 'ended', 'guest', '[]', 2, ?)").run(old, p.org, ts());
  await hook(core.webhookEvent({ type: 'membership.removed', subject: old, org: p.org, data: { membership_version: 3 } }));
  assert.deepEqual({ ...mirror(old, p.org) }, { status: 'ended', org_role: 'guest' });
  // A lookup that finds nobody (membership.added, then the member read answers 404): no statement about the owner.
  const nobody = crypto.randomUUID();
  await hook(core.webhookEvent({ type: 'membership.added', subject: nobody, org: p.org, data: { membership_version: 1 } }));
  assert.deepEqual({ ...mirror(nobody, p.org) }, { status: 'ended', org_role: 'unknown' }, 'never guest: an ended row gives no access, and guest would read as "not the owner"');
  // A team org.
  const team = crypto.randomUUID();
  const t = await locally(() => app.signUp('Stand-in team'));
  db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, org_version, org_status, mapped_by) VALUES (?, ?, 'T', ?, 'team', 1, 'active', 'kept')").run(team, t.wsId, ts());
  made.push(team);
  core.directory.upsertOrg({ id: team, name: 'T', kind: 'team' });
  const left = crypto.randomUUID();
  await hook(core.webhookEvent({ type: 'membership.removed', subject: left, org: team, data: { membership_version: 2 } }));
  assert.deepEqual({ ...mirror(left, team) }, { status: 'ended', org_role: 'unknown' });
  // An org with no mapping row here: nothing says it is personal.
  const unmapped = crypto.randomUUID();
  await hook(core.webhookEvent({ type: 'membership.removed', subject: left, org: unmapped, data: { membership_version: 2 } }));
  assert.deepEqual({ ...mirror(left, unmapped) }, { status: 'ended', org_role: 'unknown' });
  // The event states the role (planned for the core, provisional name): stored as stated, also over a stand-in.
  const stated = crypto.randomUUID();
  await hook(core.webhookEvent({ type: 'membership.removed', subject: stated, org: team, data: { membership_version: 2, org_role: 'Admin' } }));
  assert.deepEqual({ ...mirror(stated, team) }, { status: 'ended', org_role: 'admin' });
  await hook(core.webhookEvent({ type: 'membership.removed', subject: left, org: team, data: { membership_version: 3, org_role: 'member' } }));
  assert.deepEqual({ ...mirror(left, team) }, { status: 'ended', org_role: 'member' });
  db.prepare('DELETE FROM core_memberships WHERE org_id IN (?, ?)').run(team, unmapped);
});

test('an owner\'s stand-in row already stored as guest (an older server), the workspace created by another account that still exists: in the map and closed at the core, so its own, deleted', async () => {
  const p = await personalOrg('Old row owner', 'personal_map', false);
  db.prepare('UPDATE workspaces SET created_by = ? WHERE id = ?').run(admin.user.id, p.org);
  db.prepare("INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at) VALUES (?, ?, NULL, NULL, 'ended', 'guest', '[]', 2, ?)").run(p.sub, p.org, ts());
  core.directory.endMember(p.org, p.sub);
  await orgClosed(p.org);
  await accountDeleted(p.sub, [p.org]);
  assert.ok(!userThere(p.u.user.id));
  assert.ok(!exists(p.org), 'the map names it (before this it was kept: the creator read as the owner)');
});

test('the same without the map: another living account created the workspace and nothing names the erased sub: someone else\'s, kept and confirmed', async () => {
  const p = await personalOrg('Old row owner, no map', 'personal_map', false);
  db.prepare('UPDATE workspaces SET created_by = ? WHERE id = ?').run(admin.user.id, p.org);
  db.prepare("INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at) VALUES (?, ?, NULL, NULL, 'ended', 'guest', '[]', 2, ?)").run(p.sub, p.org, ts());
  core.directory.endMember(p.org, p.sub);
  await orgClosed(p.org);
  await accountDeleted(p.sub, []);
  assert.ok(!userThere(p.u.user.id));
  assert.ok(exists(p.org), 'documented gap: kept');
  assert.equal(mappedBy(p.org), 'personal_map');
});

test('retention evidence: a guest\'s task still on record (erasure off) for an org the erasure would leave alone is not proof, and the living owner\'s workspace is kept', async () => {
  const p = await personalOrg('R6 owner', 'personal_new');
  const g = await guestIn(p, 'R6 guest');
  db.prepare('UPDATE workspaces SET created_by = ? WHERE id = ?').run(g.u.user.id, p.org);
  await membershipRemoved(p.sub, p.org);
  await membershipRemoved(g.sub, p.org);
  await orgClosed(p.org);
  process.env.CORE_ACCOUNT_ERASURE = 'off';
  const d = core.addDeletion(g.sub, { former_member_ids: { [p.org]: crypto.randomUUID() } });
  assert.equal(await core.sendWebhook(`${app.origin}/api/core/webhooks`, SECRET, core.deletionEvent(d)), 202);
  assert.equal(task(d.id)?.status, 'open');
  assert.deepEqual(await retention(), [], 'the guest\'s task is no evidence');
  assert.ok(exists(p.org) && userThere(p.u.user.id), 'the owner keeps the workspace');
  // The erasure, switched on again, agrees with it.
  delete process.env.CORE_ACCOUNT_ERASURE;
  await (await erasure()).runDeletions();
  await until(() => task(d.id)?.status === 'erased');
  assert.deepEqual(keptOf(d.id), [`kept:unknown:${p.org}`], 'in the guest\'s map, the mirror names the owner: conflicting');
  assert.ok(exists(p.org) && userThere(p.u.user.id));
  assert.deepEqual(await retention(), []);
  assert.ok(exists(p.org));
});

test('retention evidence: the owner\'s own task still on record (erasure off) is on record, also when the owner was never mirrored: the job leaves the workspace to the erasure', async () => {
  const p = await personalOrg('R6 own', 'personal_map', false);
  db.prepare('UPDATE workspaces SET created_by = ? WHERE id = ?').run(admin.user.id, p.org);
  await membershipRemoved(p.sub, p.org);
  await orgClosed(p.org);
  process.env.CORE_ACCOUNT_ERASURE = 'off';
  const d = core.addDeletion(p.sub, { former_member_ids: { [p.org]: crypto.randomUUID() } });
  assert.equal(await core.sendWebhook(`${app.origin}/api/core/webhooks`, SECRET, core.deletionEvent(d)), 202);
  const { lines: logs, out } = await logged(() => retention());
  assert.deepEqual(out, [], 'the job never deletes a personal org');
  assert.ok(exists(p.org));
  assert.match(logs, /closed_personal_org_left_to_erasure/, 'not "no record of the owner": the task is the record');
  db.prepare('DELETE FROM core_account_deletions WHERE deletion_id = ?').run(d.id);
});
