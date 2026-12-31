// The account.deleted rule for a personal workspace (docs/design/core-account-erasure.md, "Whose personal org"), the
// parts tests/core-erasure-guest-personal.test.ts does not hold, against the mock core:
//   - the map: a team org's key, {} after a full map, a large map and one over the webhook's body limit, a mapping row
//     that appears while the task is open, the event's personal_org_id;
//   - the org read: 403 is never "closed"; no mirror row and the org still open at the core;
//   - check (d) where the erasure runs: other people's work and shares keep the workspace, the sub's own second
//     account does not; a "clear" from an earlier attempt is asked again; a workspace with no org mapping;
//   - a kept task: never confirmed whatever its retry time says, alerted once a day, counted on the status page;
//   - the deletion made here (no core task): the same check, the preview, the clean-up of unverified accounts;
//   - Notivelo switched off for the personal org of an owner this server never mirrored.
import { before, after, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { startMockCore, type MockCore } from './fixtures/mockCore.ts';

const PUBLIC = 'http://localhost:5173';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nv-erasure-rule-'));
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
  const e = (await import('../server/identity/accountErasure.ts')) as { erasureHooks?: Record<string, unknown> };
  for (const k of Object.keys(e.erasureHooks ?? {})) delete e.erasureHooks![k];
  delete (await import('../server/accounts.ts')).accountDeletionHooks.beforeTransaction;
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

const entries = (id: string) => JSON.parse(task(id)?.org_ids ?? '[]') as string[];
const pageThere = (id: string) => n('SELECT COUNT(*) AS n FROM pages WHERE id = ?', id) === 1;
const members = (ws: string) => n('SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ?', ws);
const KEPT_UNTIL = '9999-12-31T00:00:00.000Z';
/** The core ended the owner's membership and closed the org, and told this server (the real order before account.deleted). */
async function closedInOrder(p: Personal) {
  await membershipRemoved(p.sub, p.org);
  await orgClosed(p.org);
}
/** The same at the core, of which this server only heard org.closed: its mirror holds no row for the owner. */
async function closedUnmirrored(p: Personal) {
  core.directory.endMember(p.org, p.sub);
  await orgClosed(p.org);
  db.prepare('DELETE FROM workspace_members WHERE workspace_id = ?').run(p.org);
  assert.equal(mirror(p.sub, p.org), undefined, 'no mirror row at all');
}
/** account.deleted recorded and held open (CORE_ACCOUNT_ERASURE=off; afterEach unsets it): the test runs the erasure itself. */
async function held(sub: string, orgs: string[], more: { personal_org_id?: string } = {}) {
  process.env.CORE_ACCOUNT_ERASURE = 'off';
  const d = core.addDeletion(sub, { former_member_ids: Object.fromEntries(orgs.map((o) => [o, crypto.randomUUID()])), ...more });
  assert.equal(await core.sendWebhook(`${app.origin}/api/core/webhooks`, SECRET, core.deletionEvent(d)), 202);
  await until(() => task(d.id)?.status === 'open');
  return d;
}
/** Makes the two owners one person with two accounts here (usersForSub: external_sub = sub, or id = sub). Returns the sub. */
function oneSub(a: Personal, b: Personal): string {
  const sub = b.u.user.id;
  db.prepare('UPDATE users SET external_sub = NULL WHERE id = ?').run(b.u.user.id);
  db.prepare('UPDATE users SET external_sub = ? WHERE id = ?').run(sub, a.u.user.id);
  db.prepare('UPDATE core_memberships SET sub = ? WHERE org_id IN (?, ?)').run(sub, a.org, b.org);
  return sub;
}
const eraseNow = async (id: string) => (await erasure()).eraseTask(task(id) as never);
/** Another account that is in nobody's workspace but its own. */
const outsider = (name: string) => locally(() => app.signUp(name));
/** Someone is let into the workspace, edits `page` through the app, and leaves again. */
async function joinsWritesLeaves(ws: string, page: string, name: string) {
  const g = await outsider(name);
  db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").run(ws, g.user.id, ts());
  db.prepare('UPDATE pages SET updated_by = ?, updated_at = ? WHERE id = ?').run(g.user.id, ts(), page);
  db.prepare('DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?').run(ws, g.user.id);
  return g;
}

// ── A "clear" from an earlier attempt ──

test('clear stored, the attempt fails, a guest joins, writes and leaves: the next attempt asks again and keeps the workspace', async () => {
  const p = await personalOrg('Stale clear');
  await closedInOrder(p);
  const d = await held(p.sub, [p.org]);
  const e = await erasure();
  e.erasureHooks.afterMark = () => {
    throw new Error('test: interrupted in the last transaction');
  };
  await assert.rejects(e.eraseTask(task(d.id) as never), /interrupted/);
  delete e.erasureHooks.afterMark;
  assert.ok(entries(d.id).includes(`clear:${p.org}`), 'the first attempt found nobody else and wrote that down');
  assert.ok(userThere(p.u.user.id) && exists(p.org), 'and deleted nothing: its transaction failed');
  const g = await joinsWritesLeaves(p.org, p.page, 'Stale clear: guest');
  assert.equal(members(p.org), 0, 'nobody is in it and nobody has a share: only the page names the guest');
  await eraseNow(d.id);
  assert.equal(task(d.id)?.status, 'erased');
  assert.deepEqual(keptOf(d.id), [`kept:shared:${p.org}`]);
  assert.ok(!entries(d.id).includes(`clear:${p.org}`), 'no longer clear');
  assert.ok(exists(p.org) && pageThere(p.page), 'kept, with what the guest wrote');
  assert.ok(!userThere(p.u.user.id) && userThere(g.user.id));
  assert.equal(mappedBy(p.org), 'personal_erased', 'marked for the closed-org job');
  delete process.env.CORE_ACCOUNT_ERASURE;
  await e.runDeletions();
  assert.equal(confirmsFor(d.id).length, 0, 'not confirmed');
});

test('the same after a wait for the core: clear for one org, the other still open at the core; a guest writes into the first meanwhile', async () => {
  const a = await personalOrg('Wait A');
  const b = await personalOrg('Wait B');
  const sub = oneSub(a, b);
  core.directory.endMember(a.org, a.sub);
  core.directory.upsertOrg({ id: a.org, status: 'closed' }); // b stays open at the core: the task waits
  const d = await held(sub, [a.org, b.org]);
  await assert.rejects(eraseNow(d.id), /waiting for the core/);
  assert.ok(entries(d.id).includes(`clear:${a.org}`));
  assert.ok(userThere(a.u.user.id) && userThere(b.u.user.id) && exists(a.org) && exists(b.org), 'nothing deleted while waiting');
  await joinsWritesLeaves(a.org, a.page, 'Wait: guest');
  core.directory.upsertOrg({ id: b.org, status: 'closed' });
  await eraseNow(d.id);
  assert.deepEqual(keptOf(d.id), [`kept:shared:${a.org}`]);
  assert.ok(exists(a.org) && pageThere(a.page) && !exists(b.org), 'the first is kept, the second (nobody else in it) is deleted');
  assert.ok(!userThere(a.u.user.id) && !userThere(b.u.user.id));
});

test('a sub with two accounts, interrupted after the first: its own work, now the stand-in\'s, does not keep the workspaces; a guest\'s since then does', async () => {
  for (const guest of [false, true]) {
    const a = await personalOrg(`Two own A ${guest}`);
    const b = await personalOrg(`Two own B ${guest}`);
    const sub = oneSub(a, b);
    for (const p of [a, b]) {
      core.directory.endMember(p.org, p.sub);
      core.directory.upsertOrg({ id: p.org, status: 'closed' });
    }
    const d = await held(sub, [a.org, b.org]);
    const e = await erasure();
    e.erasureHooks.afterMark = () => {
      throw new Error('test: interrupted in the last transaction');
    };
    await assert.rejects(e.eraseTask(task(d.id) as never), /interrupted/);
    delete e.erasureHooks.afterMark;
    assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id IN (?, ?)', a.u.user.id, b.u.user.id), 1, 'one account is gone');
    assert.ok(entries(d.id).includes('begun:1'), 'and the task says so');
    const left = exists(a.org) ? a : b;
    assert.ok(exists(left.org) && !exists(left === a ? b.org : a.org), 'with its workspace; the other is still there');
    if (guest) await joinsWritesLeaves(left.org, left.page, 'Two own: guest');
    await eraseNow(d.id);
    assert.equal(task(d.id)?.status, 'erased');
    assert.deepEqual(keptOf(d.id), guest ? [`kept:shared:${left.org}`] : []);
    assert.equal(exists(left.org), guest);
    assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id IN (?, ?)', a.u.user.id, b.u.user.id), 0);
  }
});

test('inside the deleting transaction only members and shares are asked (repo.othersInWorkspace "access")', async () => {
  const p = await personalOrg('Access only');
  const g = await outsider('Access only: other');
  const { othersInWorkspace } = await import('../server/data/accountDeletions/repo.ts');
  const { withSystemScope } = await import('../server/data/db.ts');
  const ask = (only?: 'access') => withSystemScope('test', (h) => othersInWorkspace(h, p.org, [p.u.user.id], 'counts', only));
  assert.deepEqual([await ask(), await ask('access')], [null, null]);
  db.prepare('UPDATE pages SET updated_by = ? WHERE id = ?').run(g.user.id, p.page);
  assert.deepEqual([await ask(), await ask('access')], ['work', null], 'work is seen by the full question only');
  db.prepare('INSERT INTO page_shares (page_id, user_id, can_edit, created_by, created_at) VALUES (?, ?, 1, ?, ?)').run(p.page, g.user.id, p.u.user.id, ts());
  assert.deepEqual([await ask(), await ask('access')], ['share', 'share']);
  db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").run(p.org, g.user.id, ts());
  assert.deepEqual([await ask(), await ask('access')], ['member', 'member']);
});

test('a recorded page edit follows its page: after the notebook moved, the workspace it left has no such work and the one it came to does', async () => {
  const from = await personalOrg('Moved: from');
  const to = await personalOrg('Moved: to');
  const g = await outsider('Moved: editor');
  const { othersInWorkspace } = await import('../server/data/accountDeletions/repo.ts');
  const { withSystemScope } = await import('../server/data/db.ts');
  // Both owners are "mine": the moved notebook brings its first owner's grant along, which is not the point here.
  const ask = (p: Personal) => withSystemScope('test', (h) => othersInWorkspace(h, p.org, [from.u.user.id, to.u.user.id], 'counts'));
  // Written as the collaboration path does: with the workspace the page was in then.
  db.prepare('INSERT INTO page_clients (page_id, client_id, user_id, workspace_id, first_seen_at) VALUES (?, 9, ?, ?, ?)').run(from.page, g.user.id, from.org, ts());
  assert.deepEqual([await ask(from), await ask(to)], ['work', null]);
  // The notebook moves; the row keeps the old workspace id.
  db.prepare('UPDATE notebooks SET workspace_id = ? WHERE id = (SELECT s.notebook_id FROM pages p JOIN sections s ON s.id = p.section_id WHERE p.id = ?)').run(to.org, from.page);
  assert.equal(n('SELECT COUNT(*) AS n FROM page_clients WHERE page_id = ? AND workspace_id = ?', from.page, from.org), 1, 'the row still names the old workspace');
  assert.deepEqual([await ask(from), await ask(to)], [null, 'work'], 'moved out: not kept for it; moved in: seen');
});

// ── Check (d) where the erasure runs ──

test('the owner\'s erasure keeps a personal workspace that holds someone else\'s work or share (no member left), source by source', async () => {
  const sources: [string, (p: Personal, who: string) => void][] = [
    ['a page a former member edited', (p, who) => db.prepare('UPDATE pages SET updated_by = ? WHERE id = ?').run(who, p.page)],
    ['a page the "Deleted user" stand-in edited', (p) => db.prepare("UPDATE pages SET updated_by = 'deleted-user' WHERE id = ?").run(p.page)],
    ['a live page share', (p, who) => db.prepare('INSERT INTO page_shares (page_id, user_id, can_edit, created_by, created_at) VALUES (?, ?, 0, ?, ?)').run(p.page, who, p.u.user.id, ts())],
    ['a template', (p, who) => db.prepare("INSERT INTO templates (id, workspace_id, name, content, created_by, created_at, updated_at) VALUES (?, ?, 'T', '{}', ?, ?, ?)").run(crypto.randomUUID(), p.org, who, ts(), ts())],
    ['an edit the collaboration path recorded', (p, who) => db.prepare('INSERT INTO page_clients (page_id, client_id, user_id, workspace_id, first_seen_at) VALUES (?, 5, ?, ?, ?)').run(p.page, who, p.org, ts())],
    ['a task', (p, who) => db.prepare('INSERT INTO tasks (id, workspace_id, title, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(crypto.randomUUID(), p.org, 'Theirs', who, ts(), ts())],
  ];
  const other = await outsider('Sources: other');
  for (const [what, put] of sources) {
    const p = await personalOrg(`Source ${sources.findIndex((s) => s[0] === what)}`);
    await closedInOrder(p);
    put(p, other.user.id);
    const { kept } = await accountDeletedKept(p.sub, [p.org]);
    assert.deepEqual(kept, [`kept:shared:${p.org}`], what);
    assert.ok(exists(p.org) && pageThere(p.page) && !userThere(p.u.user.id), what);
    assert.equal(mappedBy(p.org), 'personal_erased', what);
  }
  assert.ok(userThere(other.user.id));
});

test('the sub\'s own second account has work in the personal workspace: not someone else, both workspaces are deleted', async () => {
  const a = await personalOrg('Second A');
  const b = await personalOrg('Second B');
  const sub = oneSub(a, b);
  db.prepare('UPDATE pages SET updated_by = ? WHERE id = ?').run(b.u.user.id, a.page);
  db.prepare('INSERT INTO tasks (id, workspace_id, title, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(crypto.randomUUID(), b.org, 'By the other account', a.u.user.id, ts(), ts());
  for (const p of [a, b]) {
    core.directory.endMember(p.org, p.sub);
    core.directory.upsertOrg({ id: p.org, status: 'closed' });
  }
  const { body } = await accountDeleted(sub, [a.org, b.org]);
  assert.equal(body.counts?.accounts_deleted, 2, JSON.stringify(body.counts));
  assert.ok(!exists(a.org) && !exists(b.org));
});

test('a workspace with no org mapping that the account owns alone and that holds a former member\'s work: kept as kept:shared:ws:<id>, confirmed once it is gone', async () => {
  const p = await personalOrg('Unmapped');
  const w2 = (await locally(() => app.call('POST', '/workspaces', p.u.token, { name: 'Second, not mapped' }))).data.id as string;
  assert.ok(w2 && exists(w2), 'second workspace made');
  assert.equal(n('SELECT COUNT(*) AS n FROM org_workspaces WHERE workspace_id = ?', w2), 0);
  const other = await outsider('Unmapped: other');
  db.prepare('INSERT INTO tasks (id, workspace_id, title, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(crypto.randomUUID(), w2, 'Theirs', other.user.id, ts(), ts());
  await closedInOrder(p);
  const { id, kept } = await accountDeletedKept(p.sub, [p.org]);
  assert.deepEqual(kept, [`kept:shared:ws:${w2}`]);
  assert.ok(exists(w2) && !exists(p.org) && !userThere(p.u.user.id), 'the personal org\'s workspace went, the other stays');
  assert.equal(members(w2), 0);
  db.prepare('DELETE FROM workspaces WHERE id = ?').run(w2);
  await (await erasure()).runDeletions();
  await until(() => task(id)?.status === 'confirmed');
});

// ── The map ──

test('a team org is a key of the map: its workspace stays whatever else holds, the personal one goes, and the task is confirmed', async () => {
  const p = await personalOrg('Team key');
  const team = (await locally(() => app.call('POST', '/workspaces', p.u.token, { name: 'Team' }))).data.id as string;
  db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, org_version, org_status, mapped_by) VALUES (?, ?, 'Team', ?, 'team', 1, 'closed', 'auto')").run(team, team, ts());
  made.push(team);
  core.directory.upsertOrg({ id: team, name: 'Team', kind: 'team', status: 'closed' });
  await closedInOrder(p);
  const { id, body } = await accountDeleted(p.sub, [p.org, team]);
  assert.equal(body.counts?.workspaces_deleted, 1, JSON.stringify(body.counts));
  assert.ok(exists(team) && !exists(p.org) && !userThere(p.u.user.id));
  assert.equal(task(id)?.status, 'confirmed');
});

test('the mapping here says personal, the core says team: the workspace stays with a kept:unknown entry, the task is not confirmed, alerted and on the kept list', async () => {
  const p = await personalOrg('Team at the core');
  await closedInOrder(p);
  core.directory.upsertOrg({ id: p.org, kind: 'team', status: 'closed' });
  const run = await logged(() => accountDeletedKept(p.sub, [p.org]));
  const { id, kept } = run.out;
  assert.deepEqual(kept, [`kept:unknown:${p.org}`]);
  assert.ok(exists(p.org) && pageThere(p.page) && !userThere(p.u.user.id), 'the workspace and its page are still here');
  assert.deepEqual([task(id)?.status, task(id)?.next_attempt_at], ['erased', KEPT_UNTIL]);
  assert.equal(confirmsFor(id).length, 0, 'no confirm was sent');
  const lines = run.lines.split('\n').filter((l) => l.includes('a team org at the core'));
  assert.ok(lines.length >= 1 && lines.every((l) => l.includes(p.org) && !l.includes(p.sub)), 'logged with the org, not the person');
  assert.ok(count(run.lines, 'core_deletion_kept') >= 1, 'alerted as any kept task');
  const row = (await keptRows()).kept.find((k) => k.deletionId === id);
  assert.deepEqual([row?.target, row?.reason, row?.workspaceId, row?.shownOwned, row?.aloneAtErasure], [p.org, 'unknown', p.org, true, true]);
  // While the core says team, no decision goes through: the workspace stays and the task stays unconfirmed.
  await refusedWith(id, p.org, 'core_not_personal');
  const notTheirs = await decide(id, p.org, 'not_theirs');
  assert.deepEqual([notTheirs.status, notTheirs.data.code], [409, 'shown_owned']);
  assert.ok(exists(p.org) && pageThere(p.page));
  assert.deepEqual(keptOf(id), [`kept:unknown:${p.org}`]);
  // The closed-org job does not delete it either, also after its 30 days.
  const ret = await import('../server/identity/orgRetention.ts');
  await ret.runClosedOrgRetention(Date.now() + 40 * 24 * 3600_000);
  assert.ok(exists(p.org) && pageThere(p.page), 'the closed-org job leaves it alone');
  await (await erasure()).runDeletions();
  assert.equal(confirmsFor(id).length, 0, 'still not confirmed');
});

test('mapped personal, the core said team at the erasure and says personal and closed later: the kept workspace follows the existing rules (an operator\'s delete goes through, the task confirms)', async () => {
  const p = await personalOrg('Team, then personal');
  await closedInOrder(p);
  core.directory.upsertOrg({ id: p.org, kind: 'team', status: 'closed' });
  const { id, kept } = await accountDeletedKept(p.sub, [p.org]);
  assert.deepEqual(kept, [`kept:unknown:${p.org}`]);
  core.directory.upsertOrg({ id: p.org, kind: 'personal', status: 'closed' });
  // A kept entry is final for the erasure itself: another run of the worker deletes nothing and confirms nothing.
  await (await erasure()).runDeletions();
  assert.ok(exists(p.org) && pageThere(p.page));
  assert.equal(confirmsFor(id).length, 0);
  const out = await decide(id, p.org, 'delete');
  assert.deepEqual([out.status, out.data.left], [200, 0]);
  assert.ok(!exists(p.org) && !pageThere(p.page));
  await until(() => task(id)?.status === 'confirmed');
  assert.equal(confirmsFor(id).length, 1);
});

test('mapped personal, the core says team in one attempt that fails and personal and closed in the next: the entry stays, the workspace is kept and the task is not confirmed', async () => {
  const p = await personalOrg('Team, attempt fails');
  await closedInOrder(p);
  core.directory.upsertOrg({ id: p.org, kind: 'team', status: 'closed' });
  const d = await held(p.sub, [p.org]);
  const e = await erasure();
  e.erasureHooks.beforeErase = () => {
    throw new Error('stopped before the erase');
  };
  await assert.rejects(eraseNow(d.id), /stopped before the erase/);
  delete e.erasureHooks.beforeErase;
  assert.deepEqual(keptOf(d.id), [`kept:unknown:${p.org}`]);
  assert.ok(userThere(p.u.user.id) && exists(p.org), 'nothing deleted by the failed attempt');
  core.directory.upsertOrg({ id: p.org, kind: 'personal', status: 'closed' });
  await eraseNow(d.id);
  assert.deepEqual(keptOf(d.id), [`kept:unknown:${p.org}`], 'kept is final for the erasure');
  assert.ok(exists(p.org) && pageThere(p.page) && !userThere(p.u.user.id));
  delete process.env.CORE_ACCOUNT_ERASURE;
  await (await erasure()).runDeletions();
  assert.equal(task(d.id)?.status, 'erased');
  assert.equal(confirmsFor(d.id).length, 0);
});

test('mapped personal with someone else\'s work in it, the core says team: kept as unknown without the "alone" record, so no decision is open', async () => {
  const p = await personalOrg('Team, shared');
  await joinsWritesLeaves(p.org, p.page, 'Team, shared: former member');
  await closedInOrder(p);
  core.directory.upsertOrg({ id: p.org, kind: 'team', status: 'closed' });
  const { id, kept } = await accountDeletedKept(p.sub, [p.org]);
  assert.deepEqual(kept, [`kept:unknown:${p.org}`]);
  assert.ok(!entries(id).includes(`alone:${p.org}`));
  assert.deepEqual((await keptRows()).kept.find((k) => k.deletionId === id)?.decisions, []);
  assert.ok(exists(p.org) && pageThere(p.page));
});

test('{} after a full map (the core wipes it; a later list may say {}): the stored keys stay, and the workspace is deleted on them', async () => {
  const p = await personalOrg('Wiped map', 'personal_map', false);
  await closedUnmirrored(p);
  const d = await held(p.sub, [p.org]);
  assert.ok(entries(d.id).includes(`key:${p.org}`));
  core.lifecycle.deletions.get(d.id)!.former_member_ids = {};
  await (await erasure()).pollDeletions();
  assert.ok((await core.sendWebhook(`${app.origin}/api/core/webhooks`, SECRET, core.deletionEvent(core.lifecycle.deletions.get(d.id)!))) < 300, 'and the event again, with {}');
  assert.ok(entries(d.id).includes(`key:${p.org}`), 'the key is still there');
  await eraseNow(d.id);
  assert.deepEqual(keptOf(d.id), []);
  assert.ok(!exists(p.org) && !userThere(p.u.user.id), 'its own by the key: deleted');
});

test('a large map: under the webhook\'s limit only the keys mapped here are stored; over it the event is refused (413, sizes logged) and the core\'s list brings the task', async () => {
  const many = (count: number) => Array.from({ length: count }, () => crypto.randomUUID());
  // Under 256 KB.
  const a = await personalOrg('Large map', 'personal_map', false);
  await closedUnmirrored(a);
  const d = await held(a.sub, [...many(3000), a.org]);
  assert.deepEqual(entries(d.id).sort(), [a.org, `key:${a.org}`].sort(), 'none of the 3000 other keys is stored');
  await eraseNow(d.id);
  assert.ok(!exists(a.org));
  // Over it.
  const b = await personalOrg('Too large a map', 'personal_map', false);
  await closedUnmirrored(b);
  process.env.CORE_ACCOUNT_ERASURE = 'off';
  const big = core.addDeletion(b.sub, { former_member_ids: Object.fromEntries([...many(4000), b.org].map((o) => [o, crypto.randomUUID()])) });
  const run = await logged(() => core.sendWebhook(`${app.origin}/api/core/webhooks`, SECRET, core.deletionEvent(big)));
  assert.equal(run.out, 413);
  const line = run.lines.split('\n').find((l) => l.includes('core webhook refused: body too large'));
  assert.ok(line, 'one log line');
  assert.match(line!, /"bytes":\d{6}/);
  assert.match(line!, /"limit":262144/);
  assert.ok(!line!.includes(b.sub) && !line!.includes(b.org), 'sizes only');
  assert.equal(task(big.id), undefined, 'no task from the refused event');
  await (await erasure()).pollDeletions();
  assert.ok(entries(big.id).includes(`key:${b.org}`), 'the list carries the same map');
  await eraseNow(big.id);
  assert.ok(!exists(b.org) && !userThere(b.u.user.id));
});

test('a key whose mapping row appears only while the task is open still counts: the core\'s list is read again before "not a key" decides', async () => {
  const p = await personalOrg('Mapped later', 'personal_map', false);
  core.directory.endMember(p.org, p.sub);
  core.directory.upsertOrg({ id: p.org, status: 'closed' });
  db.prepare('DELETE FROM workspace_members WHERE workspace_id = ?').run(p.org);
  const row = db.prepare('SELECT * FROM org_workspaces WHERE org_id = ?').get(p.org) as Record<string, unknown>;
  db.prepare('DELETE FROM org_workspaces WHERE org_id = ?').run(p.org);
  const d = await held(p.sub, [p.org]);
  assert.deepEqual(entries(d.id), [], 'no mapping row: the key is not stored');
  const cols = Object.keys(row);
  db.prepare(`INSERT INTO org_workspaces (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => (c === 'org_status' ? 'closed' : row[c])));
  await eraseNow(d.id);
  assert.ok(entries(d.id).includes(`key:${p.org}`) || task(d.id)?.status !== 'open');
  assert.deepEqual(keptOf(d.id), [], 'not "unknown": the map did name it');
  assert.ok(!exists(p.org) && !userThere(p.u.user.id));
});

test('personal_org_id (provisional): the org it names is the person\'s own without a key or a mirror owner; a different one makes the evidence conflict', async () => {
  const own = await personalOrg('Pid own', 'personal_map', false);
  await closedUnmirrored(own);
  const d = await held(own.sub, [], { personal_org_id: own.org });
  assert.ok(entries(d.id).includes(`pid:${own.org}`));
  await eraseNow(d.id);
  assert.deepEqual(keptOf(d.id), []);
  assert.ok(!exists(own.org) && !userThere(own.u.user.id));

  const other = await personalOrg('Pid other', 'personal_map', false);
  await closedUnmirrored(other);
  const d2 = await held(other.sub, [other.org], { personal_org_id: crypto.randomUUID() });
  await eraseNow(d2.id);
  assert.deepEqual(keptOf(d2.id), [`kept:unknown:${other.org}`], 'a key, but the core names another org as the personal one');
  assert.ok(exists(other.org) && pageThere(other.page) && !userThere(other.u.user.id));
});

// ── The org read ──

test('the core answers 403 for the org read: never "closed". The task waits and nothing is deleted; after 24 hours unknown, kept, not confirmed, alerted', async () => {
  const p = await personalOrg('Forbidden read');
  await closedInOrder(p);
  core.directory.state.orgReads.set(p.org, { status: 403, body: { type: 'about:blank', title: 'insufficient_scope', status: 403 } });
  const d = await held(p.sub, [p.org]);
  await assert.rejects(eraseNow(d.id), /waiting for the core/);
  assert.ok(userThere(p.u.user.id) && exists(p.org) && pageThere(p.page), 'nothing deleted');
  assert.deepEqual(keptOf(d.id), []);
  db.prepare('UPDATE core_account_deletions SET next_attempt_at = NULL, received_at = ? WHERE deletion_id = ?').run(new Date(Date.now() - 24.1 * 3600_000).toISOString(), d.id);
  delete process.env.CORE_ACCOUNT_ERASURE;
  const run = await logged(async () => {
    await (await erasure()).runDeletions();
    await until(() => task(d.id)?.status === 'erased');
    await (await erasure()).runDeletions();
  });
  assert.deepEqual(keptOf(d.id), [`kept:unknown:${p.org}`]);
  assert.ok(exists(p.org) && pageThere(p.page) && !userThere(p.u.user.id), 'the account goes, the workspace stays');
  assert.equal(confirmsFor(d.id).length, 0, 'not confirmed');
  const alerts = run.lines.split('\n').filter((l) => l.includes('core_deletion_kept') && l.includes(d.id));
  assert.equal(alerts.length, 1, 'one alert');
  assert.ok(alerts[0].includes(`unknown:${p.org}`) && !alerts[0].includes(p.sub));
});

test('no mirror row at all and the org still open at the core (in the map): waits, nothing deleted; after 24 hours unknown and kept', async () => {
  const p = await personalOrg('Open, never mirrored', 'personal_new', false);
  const d = await held(p.sub, [p.org]);
  await assert.rejects(eraseNow(d.id), /waiting for the core/);
  assert.ok(userThere(p.u.user.id) && exists(p.org));
  assert.ok((core.directory.state.orgReadCount.get(p.org) ?? 0) >= 1, 'the core was asked');
  db.prepare('UPDATE core_account_deletions SET received_at = ? WHERE deletion_id = ?').run(new Date(Date.now() - 24.1 * 3600_000).toISOString(), d.id);
  await eraseNow(d.id);
  assert.equal(task(d.id)?.status, 'erased');
  assert.deepEqual(keptOf(d.id), [`kept:unknown:${p.org}`]);
  assert.ok(exists(p.org) && pageThere(p.page) && !userThere(p.u.user.id));
  assert.equal(mappedBy(p.org), 'personal_new', 'no mark: not shown to be the erased person\'s');
});

// ── A kept task ──

test('a kept task: alerted on entry and then once a day, overdue past erase_by, never confirmed even with its retry time set to now, counted on the status page', async () => {
  const p = await personalOrg('Kept task');
  await guestIn(p, 'Kept task: guest');
  await closedInOrder(p);
  const e = await erasure();
  await e.runDeletions(); // earlier tests' kept tasks whose workspaces are gone get confirmed now, not in the middle of the count
  const before = await e.keptStatus();
  const first = await logged(() => accountDeletedKept(p.sub, [p.org]));
  const { id } = first.out;
  const alertsIn = (lines: string, code: string) => lines.split('\n').filter((l) => l.includes(code) && l.includes(id));
  assert.equal(alertsIn(first.lines, 'core_deletion_kept').length, 1, 'alerted once, although the worker ran twice');
  assert.ok(alertsIn(first.lines, 'core_deletion_kept')[0].includes(`shared:${p.org}`));
  assert.ok(!first.lines.split('\n').some((l) => l.includes(id) && l.includes(p.sub)), 'no line names the sub with the task');
  assert.equal(task(id)?.next_attempt_at, KEPT_UNTIL);
  const now = await e.keptStatus();
  assert.deepEqual([now.tasks - before.tasks, now.shared - before.shared, now.unknown - before.unknown], [1, 1, 0]);
  assert.ok(now.oldestSince);
  // Someone sets the retry time to now by hand: still not confirmed, and the far-future time is put back.
  db.prepare('UPDATE core_account_deletions SET next_attempt_at = ? WHERE deletion_id = ?').run(ts(), id);
  const second = await logged(() => e.runDeletions());
  assert.equal(task(id)?.status, 'erased');
  assert.equal(confirmsFor(id).length, 0);
  assert.equal(task(id)?.next_attempt_at, KEPT_UNTIL);
  assert.equal(alertsIn(second.lines, 'core_deletion_kept').length, 0, 'not alerted again the same day');
  // A day later, and past erase_by.
  db.prepare('UPDATE core_account_deletions SET last_error = ?, erase_by = ? WHERE deletion_id = ?').run(`kept: alerted ${new Date(Date.now() - 25 * 3600_000).toISOString()}`, new Date(Date.now() - 1000).toISOString(), id);
  const third = await logged(() => e.runDeletions());
  assert.equal(alertsIn(third.lines, 'core_deletion_kept').length, 1);
  assert.equal(alertsIn(third.lines, 'core_deletion_overdue').length, 1);
  assert.equal(confirmsFor(id).length, 0);
});

// ── Notivelo switched off for a living personal org ──

test('membership.removed with reason app_disabled for an owner this server never mirrored, the personal org alive: nothing is deleted, by the event or by the closed-org job', async () => {
  const p = await personalOrg('App off, never mirrored', 'personal_new', false);
  core.directory.uninstall(p.org);
  await hook(core.webhookEvent({ type: 'membership.removed', subject: p.sub, org: p.org, data: { membership_version: 2, reason: 'app_disabled' } }));
  assert.equal(members(p.org), 0, 'access ends');
  assert.deepEqual({ ...mirror(p.sub, p.org) }, { status: 'ended', org_role: 'owner' }, 'the stand-in row names the owner');
  assert.ok(exists(p.org) && pageThere(p.page) && userThere(p.u.user.id), 'content and account stay');
  assert.notEqual((db.prepare('SELECT org_status FROM org_workspaces WHERE org_id = ?').get(p.org) as { org_status: string | null }).org_status, 'closed');
  const { runClosedOrgRetention } = await import('../server/identity/orgRetention.ts');
  assert.deepEqual(await runClosedOrgRetention(Date.now() + 400 * 86_400_000), []);
  assert.ok(exists(p.org) && pageThere(p.page));
  // And if the owner is erased while the app is off: the core answers 404 for the org, which never means closed.
  const { kept } = await accountDeletedKept(p.sub, [p.org]);
  assert.deepEqual(kept, [`kept:unknown:${p.org}`]);
  assert.ok(exists(p.org) && pageThere(p.page) && !userThere(p.u.user.id));
});

// ── A stored "clear" is asked again at the core, in every attempt ──

const setTask = (id: string, sql: string, ...a: unknown[]) => db.prepare(`UPDATE core_account_deletions SET ${sql} WHERE deletion_id = ?`).run(...a, id);
const past = () => new Date(Date.now() - 60_000).toISOString();
const count = (hay: string, needle: string) => hay.split(needle).length - 1;
const orgReads = (org: string) => core.directory.state.orgReadCount.get(org) ?? 0;

/** A task with `clear:<org>` stored by an attempt whose last transaction failed: nothing is deleted yet. */
async function staleClear(name: string) {
  const p = await personalOrg(name);
  await closedInOrder(p);
  const d = await held(p.sub, [p.org]);
  const e = await erasure();
  e.erasureHooks.afterMark = () => {
    throw new Error('test: interrupted');
  };
  await assert.rejects(e.eraseTask(task(d.id) as never), /interrupted/);
  delete e.erasureHooks.afterMark;
  assert.ok(entries(d.id).includes(`clear:${p.org}`) && exists(p.org) && userThere(p.u.user.id));
  return { p, d };
}

test('clear stored, then the org is open again at the core (the mapping here still says closed): read again, the task waits, nothing is deleted; closed again, it goes', async () => {
  const { p, d } = await staleClear('Stale clear, open again');
  core.directory.upsertOrg({ id: p.org, status: 'active' });
  const before = orgReads(p.org);
  await assert.rejects(eraseNow(d.id), /waiting for the core/);
  assert.equal(orgReads(p.org) - before, 1, 'the attempt read the org itself');
  assert.ok(exists(p.org) && pageThere(p.page) && userThere(p.u.user.id), 'a workspace whose org is open at the core stays');
  assert.equal(task(d.id)?.status, 'open');
  // Closed again at the core: this attempt's own read says so, and the workspace goes.
  core.directory.upsertOrg({ id: p.org, status: 'closed' });
  const again = orgReads(p.org);
  await eraseNow(d.id);
  assert.equal(orgReads(p.org) - again, 1);
  assert.ok(!exists(p.org) && !userThere(p.u.user.id));
  assert.deepEqual(keptOf(d.id), []);
});

test('the same, and the mapping here says active again too: nothing is deleted', async () => {
  const { p, d } = await staleClear('Stale clear, active here');
  core.directory.upsertOrg({ id: p.org, status: 'active' });
  db.prepare("UPDATE org_workspaces SET org_status = 'active' WHERE org_id = ?").run(p.org);
  await assert.rejects(eraseNow(d.id), /waiting for the core/);
  assert.ok(exists(p.org) && pageThere(p.page) && userThere(p.u.user.id));
});

test('clear stored, then the core is down: no attempt deletes without its own read; after 24 hours unknown, kept, not confirmed', async () => {
  const { p, d } = await staleClear('Stale clear, core down');
  core.directory.state.failOrgReads = 503;
  await assert.rejects(eraseNow(d.id), /waiting for the core/);
  assert.ok(exists(p.org) && userThere(p.u.user.id), 'no fresh closed read in this attempt');
  setTask(d.id, 'received_at = ?', new Date(Date.now() - 25 * 3600_000).toISOString());
  await eraseNow(d.id);
  assert.equal(task(d.id)?.status, 'erased');
  assert.deepEqual(keptOf(d.id), [`kept:unknown:${p.org}`]);
  assert.ok(!entries(d.id).includes(`clear:${p.org}`), 'the clear entry is gone with it');
  assert.ok(exists(p.org) && pageThere(p.page) && !userThere(p.u.user.id));
  assert.equal(task(d.id)?.next_attempt_at, KEPT_UNTIL);
  await (await erasure()).runDeletions();
  assert.equal(confirmsFor(d.id).length, 0);
});

test('two orgs: the first is read closed and stored clear, the task waits for the second; the first is opened again at the core meanwhile and stays', async () => {
  const a = await personalOrg('Wait A');
  const b = await personalOrg('Wait B');
  const sub = oneSub(a, b);
  core.directory.endMember(a.org, a.sub);
  core.directory.upsertOrg({ id: a.org, status: 'closed' }); // b stays open: the task waits
  const d = await held(sub, [a.org, b.org]);
  await assert.rejects(eraseNow(d.id), /waiting for the core/);
  assert.ok(entries(d.id).includes(`clear:${a.org}`));
  core.directory.upsertOrg({ id: a.org, status: 'active' }); // hours later, inside the 24 h
  core.directory.upsertOrg({ id: b.org, status: 'closed' });
  const before = orgReads(a.org);
  await assert.rejects(eraseNow(d.id), /waiting for the core/);
  assert.equal(orgReads(a.org) - before, 1, 'the first org is read again in the later attempt');
  assert.ok(exists(a.org) && pageThere(a.page) && exists(b.org), 'nothing is deleted while one of them is open at the core');
  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id IN (?, ?)', a.u.user.id, b.u.user.id), 2);
});

test('a stored clear is taken as for a new org: 404, no kind, a team org, another owner in the mirror', async () => {
  const cases: [string, (p: Personal) => void, string[], boolean][] = [
    ['404', (p) => void core.directory.state.orgReads.set(p.org, { status: 404, body: { error: 'not_found' } }), ['kept:unknown'], false],
    ['200 without kind', (p) => void core.directory.state.orgReads.set(p.org, { status: 200, body: { id: p.org, name: 'x', status: 'closed', version: 9 } }), ['kept:unknown'], false],
    ['team at the core', (p) => void core.directory.upsertOrg({ id: p.org, kind: 'team' }), ['kept:unknown'], false],
    [
      'the mirror names another owner',
      (p) => void db.prepare("INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at) VALUES (?, ?, 'personal', 'x', 'ended', 'owner', '[]', 1, ?)").run(crypto.randomUUID(), p.org, ts()),
      ['kept:unknown'],
      false,
    ],
  ];
  for (const [what, arrange, kept, confirmed] of cases) {
    const { p, d } = await staleClear(`Stale clear: ${what}`);
    arrange(p);
    await eraseNow(d.id);
    assert.equal(task(d.id)?.status, 'erased', what);
    assert.deepEqual(keptOf(d.id), kept.map((k) => `${k}:${p.org}`), what);
    assert.ok(!entries(d.id).includes(`clear:${p.org}`), `${what}: the clear entry is gone`);
    assert.ok(exists(p.org) && pageThere(p.page) && !userThere(p.u.user.id), what);
    delete process.env.CORE_ACCOUNT_ERASURE;
    await (await erasure()).runDeletions();
    if (confirmed) await until(() => task(d.id)?.status === 'confirmed');
    else assert.equal(confirmsFor(d.id).length, 0, what);
    assert.ok(exists(p.org), what);
    core.directory.state.orgReads.clear();
  }
});

test('org reads that took too long are all made again before anything is deleted: an org opened again meanwhile stays', async () => {
  const a = await personalOrg('Slow A');
  const b = await personalOrg('Slow B');
  const sub = oneSub(a, b);
  for (const p of [a, b]) {
    core.directory.endMember(p.org, p.sub);
    core.directory.upsertOrg({ id: p.org, status: 'closed' });
  }
  const d = await held(sub, [a.org, b.org]);
  const e = await erasure();
  const [first, second] = [a.org, b.org].sort(); // the order the erasure reads them in
  const passes: number[] = [];
  e.erasureHooks.readsFreshMs = 40;
  e.erasureHooks.afterOrgRead = async (org, pass) => {
    passes.push(pass);
    if (pass !== 1 || org !== second) return;
    // The second org answers slowly; the first, already read as closed, is opened again at the core meanwhile.
    await new Promise((r) => setTimeout(r, 90));
    core.directory.upsertOrg({ id: first, status: 'active' });
  };
  await assert.rejects(eraseNow(d.id), /waiting for the core/);
  assert.deepEqual(passes, [1, 1, 2, 2], 'both are read a second time');
  assert.ok(exists(a.org) && exists(b.org), 'nothing is deleted on the first, old answer');
  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id IN (?, ?)', a.u.user.id, b.u.user.id), 2);
  // Slow both times: the attempt ends as a failure, with nothing deleted, and is retried.
  core.directory.upsertOrg({ id: first, status: 'closed' });
  e.erasureHooks.afterOrgRead = () => new Promise((r) => setTimeout(r, 60));
  await assert.rejects(eraseNow(d.id), /too slowly/);
  assert.ok(exists(a.org) && exists(b.org));
  // In good time: both go.
  delete e.erasureHooks.afterOrgRead;
  delete e.erasureHooks.readsFreshMs;
  await eraseNow(d.id);
  assert.ok(!exists(a.org) && !exists(b.org));
});

test('a kind the core does not name, or one we do not know, is unknown and not "team": kept, not confirmed', async () => {
  for (const kind of [undefined, 'household']) {
    const p = await personalOrg(`Kind ${kind}`);
    await closedInOrder(p);
    core.directory.state.orgReads.set(p.org, { status: 200, body: { id: p.org, name: 'x', status: 'closed', version: 9, ...(kind ? { kind } : {}) } });
    const { kept } = await accountDeletedKept(p.sub, [p.org]);
    assert.deepEqual(kept, [`kept:unknown:${p.org}`], String(kind));
    assert.ok(exists(p.org) && pageThere(p.page) && !userThere(p.u.user.id));
    core.directory.state.orgReads.clear();
  }
  const { recheckOrg } = await import('../server/identity/coreDirectory.ts');
  const p = await personalOrg('Kind read');
  for (const [said, kind] of [['Personal ', 'personal'], ['TEAM', 'team'], ['', null], [7, null]] as const) {
    core.directory.state.orgReads.set(p.org, { status: 200, body: { id: p.org, status: 'closed', kind: said } });
    const g = await recheckOrg(p.org, { key: true });
    assert.equal(g.found && g.kind, kind, String(said));
  }
  core.directory.state.orgReads.clear();
});

// ── Waiting for the core is not a failed attempt ──

test('a waiting task: no attempt is counted, one alert (core_deletion_waiting), never core_deletion_retrying; another person\'s task goes on meanwhile', async () => {
  const p = await personalOrg('Waits');
  core.directory.endMember(p.org, p.sub); // the org stays open at the core
  const d = await held(p.sub, [p.org]);
  delete process.env.CORE_ACCOUNT_ERASURE;
  const e = await erasure();
  let waitingAlerts = 0;
  let retrying = 0;
  for (let i = 0; i < 10; i++) {
    setTask(d.id, 'next_attempt_at = ?', past());
    const { lines } = await logged(() => e.runDeletions());
    waitingAlerts += count(lines, 'core_deletion_waiting');
    retrying += count(lines, 'core_deletion_retrying');
  }
  const t = task(d.id)!;
  assert.deepEqual([t.status, t.attempts ?? 0, waitingAlerts, retrying], ['open', 0, 1, 0]);
  assert.match(t.last_error ?? '', /^waiting: waiting for the core/);
  assert.ok(exists(p.org) && userThere(p.u.user.id), 'nothing deleted while waiting');
  // The next look: within the hour, and never past the end of the wait.
  const next = Date.parse(t.next_attempt_at!);
  assert.ok(next > Date.now() && next <= Date.now() + 61 * 60_000);
  setTask(d.id, 'received_at = ?, next_attempt_at = ?', new Date(Date.now() - 23.99 * 3600_000).toISOString(), past());
  await e.runDeletions();
  assert.ok(Date.parse(task(d.id)!.next_attempt_at!) <= Date.now() + 2 * 60_000, 'no later than the end of the 24 hours');
  const q = await personalOrg('Waits: other');
  await closedInOrder(q);
  assert.equal((await accountDeleted(q.sub, [q.org])).body.result, 'erased');
  assert.ok(!exists(q.org) && !userThere(q.u.user.id));
  // 24 hours later: unknown, kept, alerted once as kept.
  setTask(d.id, 'received_at = ?, next_attempt_at = ?', new Date(Date.now() - 25 * 3600_000).toISOString(), past());
  let kept = 0;
  for (let i = 0; i < 4; i++) kept += count((await logged(() => e.runDeletions())).lines, '"core_deletion_kept"');
  assert.equal(task(d.id)?.status, 'erased');
  assert.deepEqual(keptOf(d.id), [`kept:unknown:${p.org}`]);
  assert.ok(exists(p.org) && pageThere(p.page) && !userThere(p.u.user.id));
  assert.equal(confirmsFor(d.id).length, 0);
  assert.equal(kept, 1);
});

/** A held task whose org the core answers for with `answer` (null: the mock's own answer, closed). Runs the worker `runs` times. */
async function waitsOn(name: string, answer: { status: number; body: unknown } | ((org: string) => { status: number; body: unknown }), runs = 3) {
  const p = await personalOrg(name);
  await closedInOrder(p);
  core.directory.state.orgReads.set(p.org, typeof answer === 'function' ? answer(p.org) : answer);
  const d = await held(p.sub, [p.org]);
  delete process.env.CORE_ACCOUNT_ERASURE;
  const e = await erasure();
  let lines = '';
  for (let i = 0; i < runs; i++) {
    setTask(d.id, 'next_attempt_at = ?', past());
    lines += (await logged(() => e.runDeletions())).lines;
  }
  return { p, d, e, lines, t: task(d.id)! };
}
const openAnswer = (org: string) => ({ status: 200, body: { id: org, kind: 'personal', name: 'x', status: 'active', version: 1 } });
const alertLine = (lines: string, code: string, id: string) => lines.split('\n').filter((l) => l.includes(`"${code}"`) && l.includes(id));

test('a waiting task says why: "not closed" with the status, or no usable answer with what came instead; a 403 raises core_deletion_scope_missing once', async () => {
  const open = await waitsOn('Why: open', openAnswer);
  assert.match(open.t.last_error ?? '', /^waiting: waiting for the core to report 1 personal org\(s\) closed: 1 not closed at the core \(status active\)$/);
  const said = alertLine(open.lines, 'core_deletion_waiting', open.d.id);
  assert.equal(said.length, 1);
  assert.match(said[0]!, /not closed at the core \(status active\)/);
  assert.equal(count(open.lines, 'core_deletion_scope_missing'), 0);

  const down = await waitsOn('Why: 503', { status: 503, body: { status: 503 } });
  assert.match(down.t.last_error ?? '', /1 without a usable answer \(503\)$/);
  assert.match(alertLine(down.lines, 'core_deletion_waiting', down.d.id)[0]!, /without a usable answer \(503\)/);
  assert.equal(count(down.lines, 'core_deletion_scope_missing'), 0);

  const other = await waitsOn('Why: another org', () => openAnswer(crypto.randomUUID()));
  assert.match(other.t.last_error ?? '', /1 without a usable answer \(unusable\)$/);

  const forbidden = await waitsOn('Why: 403', { status: 403, body: { type: 'about:blank', title: 'insufficient_scope', status: 403 } }, 5);
  assert.match(forbidden.t.last_error ?? '', /1 without a usable answer \(403\)$/);
  assert.equal(alertLine(forbidden.lines, 'core_deletion_waiting', forbidden.d.id).length, 1);
  assert.equal(alertLine(forbidden.lines, 'core_deletion_scope_missing', forbidden.d.id).length, 1, 'once per waiting task, not on every look');
  for (const w of [open, down, other, forbidden]) {
    assert.deepEqual([w.t.status, w.t.attempts ?? 0], ['open', 0]);
    assert.ok(exists(w.p.org) && userThere(w.p.u.user.id), 'nothing deleted while waiting');
  }
  // The 403 begins later in the wait: said then.
  core.directory.state.orgReads.set(open.p.org, { status: 403, body: { status: 403 } });
  setTask(open.d.id, 'next_attempt_at = ?', past());
  const later = (await logged(() => open.e.runDeletions())).lines;
  assert.equal(alertLine(later, 'core_deletion_scope_missing', open.d.id).length, 1);
  assert.equal(alertLine(later, 'core_deletion_waiting', open.d.id).length, 0);
});

test('a waiting task past erase_by raises core_deletion_overdue on every look', async () => {
  const w = await waitsOn('Overdue while waiting', openAnswer, 1);
  assert.equal(alertLine(w.lines, 'core_deletion_overdue', w.d.id).length, 0, 'not before erase_by');
  let overdue = 0;
  for (let i = 0; i < 3; i++) {
    setTask(w.d.id, 'erase_by = ?, next_attempt_at = ?', past(), past());
    overdue += alertLine((await logged(() => w.e.runDeletions())).lines, 'core_deletion_overdue', w.d.id).length;
  }
  assert.equal(overdue, 3);
  assert.deepEqual([task(w.d.id)!.status, task(w.d.id)!.attempts ?? 0], ['open', 0]);
  assert.ok(exists(w.p.org));
});

test('a real failure during the erase counts as a failed attempt; the wait that follows it does not alert core_deletion_waiting again', async () => {
  const w = await waitsOn('Fails in the wait', openAnswer, 2);
  assert.equal(alertLine(w.lines, 'core_deletion_waiting', w.d.id).length, 1);
  let lines = '';
  const look = async () => {
    setTask(w.d.id, 'next_attempt_at = ?', past());
    lines += (await logged(() => w.e.runDeletions())).lines;
  };
  for (let round = 1; round <= 4; round++) {
    // The core says closed, and the erase itself fails: a failed attempt.
    core.directory.state.orgReads.delete(w.p.org);
    w.e.erasureHooks.beforeErase = () => {
      throw new Error('disk full');
    };
    await look();
    const t = task(w.d.id)!;
    assert.deepEqual([t.status, t.attempts], ['open', round]);
    assert.match(t.last_error ?? '', /^erase: disk full/);
    // Open again at the core: waiting, the count stays.
    delete w.e.erasureHooks.beforeErase;
    core.directory.state.orgReads.set(w.p.org, openAnswer(w.p.org));
    await look();
    assert.deepEqual([task(w.d.id)!.status, task(w.d.id)!.attempts], ['open', round]);
    assert.match(task(w.d.id)!.last_error ?? '', /^waiting: /);
  }
  assert.equal(alertLine(lines, 'core_deletion_waiting', w.d.id).length, 0, 'said once, before the failures');
  assert.equal(alertLine(lines, 'core_deletion_retrying', w.d.id).length, 1, 'the fourth failed attempt');
  assert.ok(exists(w.p.org) && userThere(w.p.u.user.id));
});

// ── Between the decision and the deleting transaction ──

/** `fn` runs once, between the erasure's decision and its deleting transaction. */
async function onceBeforeErase(fn: () => void) {
  const e = await erasure();
  let ran = 0;
  e.erasureHooks.beforeErase = () => {
    if (ran++ === 0) fn();
  };
  return () => ran;
}

test('someone is let in between the decision and the transaction (a workspace the account is no longer in): the transaction sees the member and the workspace is kept', async () => {
  const p = await personalOrg('Tx member');
  await closedInOrder(p);
  const g = await outsider('Tx member: other');
  const d = await held(p.sub, [p.org]);
  const ran = await onceBeforeErase(() => db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").run(p.org, g.user.id, ts()));
  await eraseNow(d.id);
  assert.ok(ran() >= 2, 'decided again after the transaction refused');
  assert.deepEqual(keptOf(d.id), [`kept:shared:${p.org}`]);
  assert.ok(exists(p.org) && pageThere(p.page) && !userThere(p.u.user.id));
  // Kept means never due: the far-future retry time is set where the task is marked erased (a rollback to a server
  // that confirms every due erased task depends on it), not by a later pass.
  assert.deepEqual([task(d.id)?.status, task(d.id)?.next_attempt_at], ['erased', KEPT_UNTIL]);
});

test('a page is shared with someone between the decision and the transaction (a workspace the account still owns): kept', async () => {
  const p = await personalOrg('Tx share');
  core.directory.endMember(p.org, p.sub);
  core.directory.upsertOrg({ id: p.org, status: 'closed' });
  assert.equal(members(p.org), 1, 'the account is still in its workspace: the account deletion itself would delete it');
  const g = await outsider('Tx share: other');
  const d = await held(p.sub, [p.org]);
  await onceBeforeErase(() => db.prepare('INSERT INTO page_shares (page_id, user_id, can_edit, created_by, created_at) VALUES (?, ?, 1, ?, ?)').run(p.page, g.user.id, p.u.user.id, ts()));
  await eraseNow(d.id);
  assert.deepEqual(keptOf(d.id), [`kept:shared:${p.org}`]);
  assert.ok(exists(p.org) && pageThere(p.page) && !userThere(p.u.user.id));
  assert.equal(task(d.id)?.next_attempt_at, KEPT_UNTIL);
});

test('a page is shared with someone between the decision and the transaction, in a workspace with no org mapping: kept as kept:shared:ws:<id>, not confirmed', async () => {
  const p = await personalOrg('Tx share unmapped');
  const { w2, page } = await locally(async () => {
    const w2 = (await app.call('POST', '/workspaces', p.u.token, { name: 'Second, not mapped' })).data.id as string;
    const nb = (await app.call('POST', `/workspaces/${w2}/notebooks`, p.u.token, { name: 'Mine', visibility: 'shared' })).data.id as string;
    const sec = (await app.call('POST', `/notebooks/${nb}/sections`, p.u.token, { name: 'Sec' })).data.id as string;
    return { w2, page: (await app.call('POST', `/sections/${sec}/pages`, p.u.token, { title: 'Page' })).data.id as string };
  });
  assert.equal(n('SELECT COUNT(*) AS n FROM org_workspaces WHERE workspace_id = ?', w2), 0);
  await closedInOrder(p);
  const g = await outsider('Tx share unmapped: other');
  const d = await held(p.sub, [p.org]);
  await onceBeforeErase(() => db.prepare('INSERT INTO page_shares (page_id, user_id, can_edit, created_by, created_at) VALUES (?, ?, 1, ?, ?)').run(page, g.user.id, p.u.user.id, ts()));
  await eraseNow(d.id);
  assert.deepEqual(keptOf(d.id), [`kept:shared:ws:${w2}`]);
  assert.ok(exists(w2) && pageThere(page) && !exists(p.org) && !userThere(p.u.user.id));
  delete process.env.CORE_ACCOUNT_ERASURE;
  await (await erasure()).runDeletions();
  assert.equal(confirmsFor(d.id).length, 0, 'not confirmed: a workspace is kept');
});

test('the org is mapped to another workspace between the decision and the transaction: that one is not deleted on the first one\'s answer', async () => {
  const p = await personalOrg('Tx mapping');
  await closedInOrder(p);
  const g = await outsider('Tx mapping: other');
  db.prepare('INSERT INTO tasks (id, workspace_id, title, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(crypto.randomUUID(), g.wsId, 'Theirs', g.user.id, ts(), ts());
  // Nobody in it and nothing shared in it, but the work in it is not the erased person's: only the full check sees that.
  db.prepare('DELETE FROM workspace_members WHERE workspace_id = ?').run(g.wsId);
  db.prepare('DELETE FROM notebook_grants WHERE notebook_id IN (SELECT id FROM notebooks WHERE workspace_id = ?)').run(g.wsId);
  db.prepare('DELETE FROM notebook_shares WHERE notebook_id IN (SELECT id FROM notebooks WHERE workspace_id = ?)').run(g.wsId);
  const { othersInWorkspace } = await import('../server/data/accountDeletions/repo.ts');
  const { withSystemScope } = await import('../server/data/db.ts');
  assert.equal(await withSystemScope('test', (h) => othersInWorkspace(h, g.wsId, [p.u.user.id], 'ignored', 'access')), null);
  assert.equal(await withSystemScope('test', (h) => othersInWorkspace(h, g.wsId, [p.u.user.id], 'ignored')), 'work');
  const d = await held(p.sub, [p.org]);
  await onceBeforeErase(() => db.prepare('UPDATE org_workspaces SET workspace_id = ? WHERE org_id = ?').run(g.wsId, p.org));
  await eraseNow(d.id);
  assert.ok(exists(g.wsId), 'asked in full for the workspace the org maps to now');
  assert.deepEqual(keptOf(d.id), [`kept:shared:${p.org}`]);
  assert.ok(exists(p.org) && !userThere(p.u.user.id));
});

test('a workspace the decision never looked at (it became the account\'s own between the decision and the transaction): decided again, kept for the work in it', async () => {
  const p = await personalOrg('Tx undecided');
  await closedInOrder(p);
  const g = await outsider('Tx undecided: other');
  db.prepare('INSERT INTO tasks (id, workspace_id, title, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(crypto.randomUUID(), g.wsId, 'Theirs', g.user.id, ts(), ts());
  const d = await held(p.sub, [p.org]);
  await onceBeforeErase(() => db.prepare('UPDATE workspace_members SET user_id = ? WHERE workspace_id = ?').run(p.u.user.id, g.wsId));
  await eraseNow(d.id);
  assert.deepEqual(keptOf(d.id), [`kept:shared:ws:${g.wsId}`]);
  assert.ok(exists(g.wsId) && !exists(p.org) && !userThere(p.u.user.id));
  await (await erasure()).runDeletions();
  assert.equal(confirmsFor(d.id).length, 0, 'not confirmed: a workspace is kept');
});

test('clear stored and no account deleted yet: work that names the "Deleted user" stand-in counts as someone else\'s in the next attempt', async () => {
  const { p, d } = await staleClear('Stale clear, stand-in');
  db.prepare("UPDATE pages SET updated_by = 'deleted-user' WHERE id = ?").run(p.page);
  await eraseNow(d.id);
  assert.deepEqual(keptOf(d.id), [`kept:shared:${p.org}`]);
  assert.ok(exists(p.org) && pageThere(p.page) && !userThere(p.u.user.id));
});

test('the closed-org job leaves a personal org alone that an open task holds a kept: entry for (repo.orgKeptByTask, every status but confirmed and closed)', async () => {
  const p = await personalOrg('Job: open task');
  await closedInOrder(p);
  const d = await held(p.sub, [p.org]);
  const repo = await import('../server/data/accountDeletions/repo.ts');
  const { withSystemScope } = await import('../server/data/db.ts');
  // As decided while the task still waits for another org: the entry is written before any account is deleted.
  await withSystemScope('test', (h) => repo.addEntries(h, d.id, [repo.keptEntry({ reason: 'shared', target: p.org })]));
  const asked = () => withSystemScope('test', (h) => repo.orgKeptByTask(h, p.org));
  for (const [status, kept] of [['open', true], ['erased', true], ['failed', true], ['confirmed', false], ['closed', false]] as const) {
    setTask(d.id, 'status = ?', status);
    assert.equal(await asked(), kept, status);
  }
  setTask(d.id, 'status = ?', 'open');
  const { runClosedOrgRetention } = await import('../server/identity/orgRetention.ts');
  const { lines } = await logged(() => runClosedOrgRetention(Date.now() + 400 * 86_400_000));
  assert.ok(exists(p.org) && pageThere(p.page) && userThere(p.u.user.id), 'long past the retention time, and still there');
  assert.ok(lines.includes('closed_personal_org_kept_by_erasure') && lines.includes(p.org));
});

// ── The deletion made here (no task at the core) ──

/** An account with its sign-up workspace (no org mapping), a page in it, and a former member's edit on that page. */
async function localWithOthersWork(name: string) {
  const u = await outsider(name);
  const page = await locally(async () => {
    const nb = (await app.call('POST', `/workspaces/${u.wsId}/notebooks`, u.token, { name: 'Mine', visibility: 'shared' })).data.id as string;
    const sec = (await app.call('POST', `/notebooks/${nb}/sections`, u.token, { name: 'Sec' })).data.id as string;
    return (await app.call('POST', `/sections/${sec}/pages`, u.token, { title: 'Page' })).data.id as string;
  });
  const g = await joinsWritesLeaves(u.wsId, page, `${name}: former member`);
  return { u, page, g };
}
const keptAlerts = (lines: string, ws: string) => lines.split('\n').filter((l) => l.includes('account_deletion_workspace_kept') && l.includes(ws));

test('local deletion: a workspace that holds a former member\'s work stays, with nobody in it; the account goes; one alert with the workspace id and the reason; the preview says the same', async () => {
  const { u, page, g } = await localWithOthersWork('Local keeps');
  const { deletionPreview, deleteAccount } = await import('../server/accounts.ts');
  const pre = await deletionPreview(u.user.id);
  assert.deepEqual(pre.deletedWorkspaces, [], 'not announced as deleted');
  assert.deepEqual(pre.leftWorkspaces.map((w) => w.id), [u.wsId], 'listed as one the person leaves');
  const run = await logged(() => deleteAccount(u.user.id));
  assert.equal(run.out, true);
  assert.ok(!userThere(u.user.id) && exists(u.wsId) && pageThere(page) && userThere(g.user.id));
  assert.equal(members(u.wsId), 0);
  const alerts = keptAlerts(run.lines, u.wsId);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /"reason":"work"/);
  assert.ok(!alerts[0].includes(u.user.email) && !alerts[0].includes(u.user.id) && !alerts[0].includes('Local keeps'), 'no name, email or account id');
  // Without anyone else's work it is deleted, as before.
  const alone = await outsider('Local alone');
  assert.deepEqual((await deletionPreview(alone.user.id)).deletedWorkspaces.map((w) => w.id), [alone.wsId]);
  assert.equal(await deleteAccount(alone.user.id), true);
  assert.ok(!exists(alone.wsId));
});

test('local deletion of an account linked to the shared account while CORE_ACCOUNT_DELETE_APP=off (the route): the same check, preview and deletion', async () => {
  const { u, page } = await localWithOthersWork('Linked, deleted here');
  db.prepare('UPDATE users SET external_sub = ? WHERE id = ?').run(crypto.randomUUID(), u.user.id);
  process.env.CORE_ACCOUNT_DELETE_APP = 'off';
  process.env.AUTH_MODE = 'both';
  await setMode(null);
  try {
    const pre = await app.call('GET', '/auth/account/deletion-preview', u.token);
    assert.equal(pre.status, 200);
    assert.notEqual(pre.data.deleteConfirm, 'shared');
    assert.deepEqual(pre.data.deletedWorkspaces, []);
    assert.deepEqual(pre.data.leftWorkspaces.map((w: { id: string }) => w.id), [u.wsId]);
    const run = await logged(() => app.call('DELETE', '/auth/account', u.token, { password: 'password123' }));
    assert.equal(run.out.status, 200, JSON.stringify(run.out.data));
    assert.ok(!userThere(u.user.id) && exists(u.wsId) && pageThere(page));
    assert.equal(keptAlerts(run.lines, u.wsId).length, 1);
  } finally {
    delete process.env.CORE_ACCOUNT_DELETE_APP;
    process.env.AUTH_MODE = 'oidc';
    assert.equal((await setMode('core')).data.mode, 'core');
  }
});

test('the clean-up of unverified accounts deletes through the same check: the workspace with a former member\'s work stays', async () => {
  const { u, page } = await localWithOthersWork('Unverified');
  db.prepare("UPDATE users SET email_verified_at = COALESCE(email_verified_at, '2020-01-01T00:00:00.000Z') WHERE id <> ?").run(u.user.id);
  db.prepare("UPDATE users SET email_verified_at = NULL, created_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(u.user.id);
  const adminsBefore = process.env.ADMIN_EMAILS;
  process.env.ADMIN_EMAILS = admin.user.email;
  try {
    const { pruneUnverifiedAccounts } = await import('../server/verification.ts');
    const run = await logged(() => pruneUnverifiedAccounts());
    assert.deepEqual(run.out, { deleted: 1, failed: 0 });
    assert.ok(!userThere(u.user.id) && exists(u.wsId) && pageThere(page));
    assert.equal(keptAlerts(run.lines, u.wsId).length, 1);
  } finally {
    if (adminsBefore === undefined) delete process.env.ADMIN_EMAILS;
    else process.env.ADMIN_EMAILS = adminsBefore;
  }
});

// ── The operator's list and decision (admin routes) ──

const KEPT_ROUTE = '/admin/account-deletions/kept';
interface KeptRow {
  deletionId: string;
  target: string;
  reason: string;
  orgId: string | null;
  workspaceId: string | null;
  since: string | null;
  eraseBy: string | null;
  shownOwned: boolean;
  aloneAtErasure: boolean;
  others: string | null;
  decisions: string[];
}
const keptRows = async () => (await app.call('GET', KEPT_ROUTE, admin.token)).data as { kept: KeptRow[]; ownerless: { workspaceId: string; others: string | null }[] };
const decide = (deletionId: string, target: string, decision: string, token = admin.token) => app.call('POST', KEPT_ROUTE, token, { deletionId, target, decision });
const gone = async (userId: string) => assert.equal(await (await import('../server/accounts.ts')).deleteAccount(userId), true);
/** An owner erased while a former member's work is in the personal workspace: kept:shared, not confirmed. */
async function keptShared(name: string) {
  const p = await personalOrg(name);
  const g = await joinsWritesLeaves(p.org, p.page, `${name}: former member`);
  await closedInOrder(p);
  const { id, kept } = await accountDeletedKept(p.sub, [p.org]);
  assert.deepEqual(kept, [`kept:shared:${p.org}`]);
  return { p, g, id };
}
const NOT_FOUND = { status: 404, body: { type: 'about:blank', title: 'not_found', status: 404 } };
/**
 * An owner erased while the core answered 404 for the personal org (closed here, the owner in the mirror): kept as
 * unknown, shown to be the person's own. `former`: someone was let in, edited the page and left before that.
 */
async function keptUnknown(name: string, former = false) {
  const p = await personalOrg(name);
  const g = former ? await joinsWritesLeaves(p.org, p.page, `${name}: former member`) : null;
  await closedInOrder(p);
  core.directory.state.orgReads.set(p.org, NOT_FOUND);
  const { id, kept } = await accountDeletedKept(p.sub, [p.org]);
  assert.deepEqual(kept, [`kept:unknown:${p.org}`]);
  return { p, g, id };
}
const refusedWith = async (id: string, target: string, code: string) => {
  const r = await decide(id, target, 'delete');
  assert.deepEqual([r.status, r.data.code], [409, code]);
};

test('kept workspaces: the list and the decision are for instance admins, the list names ids and no sub, and every call is logged with who made it', async () => {
  const { p, id } = await keptShared('Listed');
  const someone = await outsider('Listed: not an admin');
  assert.equal((await app.call('GET', KEPT_ROUTE, someone.token)).status, 403);
  assert.equal((await decide(id, p.org, 'not_theirs', someone.token)).status, 403);
  assert.equal((await app.call('GET', KEPT_ROUTE)).status, 401);
  assert.deepEqual(keptOf(id), [`kept:shared:${p.org}`], 'nothing decided');

  const run = await logged(() => app.call('GET', KEPT_ROUTE, admin.token));
  assert.equal(run.out.status, 200);
  const row = (run.out.data.kept as KeptRow[]).find((k) => k.deletionId === id);
  assert.ok(row?.since && row.eraseBy, 'since when, and the core\'s deadline');
  assert.deepEqual({ ...row, since: null, eraseBy: null }, { deletionId: id, target: p.org, reason: 'shared', orgId: p.org, workspaceId: p.org, since: null, eraseBy: null, shownOwned: true, aloneAtErasure: false, others: 'work', decisions: [] });
  assert.ok(!JSON.stringify(run.out.data).includes(p.sub), 'no sub in the answer');
  const line = run.lines.split('\n').find((l) => l.includes('kept workspaces of account deletions listed'));
  assert.ok(line?.includes(admin.user.id) && !line.includes(p.sub), 'logged with who asked, without a sub');

  assert.equal((await decide(id, p.org, 'erase')).status, 400);
  assert.equal((await app.call('POST', KEPT_ROUTE, admin.token, { target: p.org, decision: 'delete' })).status, 400);
  const none = await decide(id, 'no-such-org', 'delete');
  assert.deepEqual([none.status, none.data.code], [404, 'not_kept']);
  const noTask = await decide('no-such-task', p.org, 'not_theirs');
  assert.deepEqual([noTask.status, noTask.data.code], [404, 'not_kept']);
  assert.ok(exists(p.org) && pageThere(p.page));
});

test('delete on a workspace kept as "shared": refused outright (shared_undecided), also once the other people\'s accounts are gone, with no read at the core; a "ws:" workspace the same', async () => {
  const p = await personalOrg('Shared: no delete');
  const g = await joinsWritesLeaves(p.org, p.page, 'Shared: no delete, former member');
  const w2 = (await locally(() => app.call('POST', '/workspaces', p.u.token, { name: 'Second, not mapped' }))).data.id as string;
  const other = await outsider('Shared: no delete, other');
  db.prepare('INSERT INTO tasks (id, workspace_id, title, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(crypto.randomUUID(), w2, 'Theirs', other.user.id, ts(), ts());
  await closedInOrder(p);
  const { id, kept } = await accountDeletedKept(p.sub, [p.org]);
  assert.deepEqual(kept, [`kept:shared:${p.org}`, `kept:shared:ws:${w2}`]);
  const rows = (await keptRows()).kept.filter((k) => k.deletionId === id);
  assert.deepEqual(rows.map((k) => [k.target, k.orgId, k.workspaceId, k.shownOwned, k.aloneAtErasure, k.others]).sort(), [[p.org, p.org, p.org, true, false, 'work'], [`ws:${w2}`, null, w2, true, false, 'work']].sort());
  assert.deepEqual(rows.map((k) => k.decisions), [[], []], 'no decision is open for either');
  assert.ok(!(await keptRows()).ownerless.some((o) => o.workspaceId === w2), 'named by a task: not listed a second time');
  assert.ok(!entries(id).some((e) => e.startsWith('alone:')), 'nothing says the person was alone in either');

  const reads = core.directory.state.orgReadCount.get(p.org) ?? 0;
  const said = await logged(() => refusedWith(id, p.org, 'shared_undecided'));
  const line = said.lines.split('\n').find((l) => l.includes('decision refused') && l.includes(id));
  assert.ok(line?.includes(admin.user.id) && line.includes('shared_undecided') && !line.includes(p.sub), 'a refusal is logged, with who asked and without a sub');
  await refusedWith(id, `ws:${w2}`, 'shared_undecided');

  // The other people delete their accounts: their work names the stand-in now, like the erased owner's own, and nobody
  // who still exists is in either workspace. What they wrote is still there, so the answer is the same.
  await gone(g.user.id);
  await gone(other.user.id);
  assert.deepEqual((await keptRows()).kept.filter((k) => k.deletionId === id).map((k) => k.others), [null, null]);
  await refusedWith(id, p.org, 'shared_undecided');
  await refusedWith(id, `ws:${w2}`, 'shared_undecided');
  assert.equal(core.directory.state.orgReadCount.get(p.org) ?? 0, reads, 'the core is not asked');
  assert.ok(exists(p.org) && pageThere(p.page) && exists(w2), 'nothing deleted');
  assert.deepEqual(keptOf(id), kept);
  assert.equal(confirmsFor(id).length, 0);
});

test('delete on an "unknown" workspace the person was alone in: refused while the hold holds it, while the core does not say closed and personal, and while someone who still exists is in it or has work in it; then it deletes, counts and confirms', async () => {
  const { p, id } = await keptUnknown('Decided: delete');
  const q = await personalOrg('Decided: delete, another org');
  assert.ok(entries(id).includes(`alone:${p.org}`), 'the erasure wrote down that nobody else was in it');
  const row = (await keptRows()).kept.find((k) => k.deletionId === id);
  assert.deepEqual([row?.reason, row?.shownOwned, row?.aloneAtErasure, row?.others, row?.decisions], ['unknown', true, true, null, ['delete']]);
  const refused = async (code: string) => {
    await refusedWith(id, p.org, code);
    assert.ok(exists(p.org) && pageThere(p.page), `${code}: nothing deleted`);
    assert.deepEqual(keptOf(id), [`kept:unknown:${p.org}`]);
    assert.ok(entries(id).includes(`alone:${p.org}`));
  };

  // The closed-org retention hold, read as the job reads it. Before the core is asked.
  const reads = core.directory.state.orgReadCount.get(p.org) ?? 0;
  for (const value of [p.org, `${q.org}, ${p.org.toUpperCase()}`, '*', 'not an id', crypto.randomUUID()]) {
    process.env[HOLD] = value;
    await refused('held');
  }
  assert.equal(core.directory.state.orgReadCount.get(p.org) ?? 0, reads, 'held: the core is not asked');
  process.env[HOLD] = q.org; // a hold on another org that exists does not hold this one
  await refused('core_not_found');
  delete process.env[HOLD];

  core.directory.state.orgReads.clear();
  core.directory.state.failOrgReads = 503;
  await refused('core_unreachable');
  core.directory.state.failOrgReads = 0;
  core.directory.state.orgReads.set(p.org, { status: 403, body: { type: 'about:blank', title: 'insufficient_scope', status: 403 } });
  await refused('core_unreachable');
  core.directory.state.orgReads.clear();
  core.directory.upsertOrg({ id: p.org, status: 'active' });
  await refused('core_not_closed');
  core.directory.upsertOrg({ id: p.org, status: 'closed', kind: 'team' });
  await refused('core_not_personal');
  core.directory.upsertOrg({ id: p.org, kind: 'personal' });

  // Someone who still exists has work in it now.
  const late = await outsider('Decided: delete, late');
  const theirs = crypto.randomUUID();
  db.prepare('INSERT INTO tasks (id, workspace_id, title, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(theirs, p.org, 'Theirs', late.user.id, ts(), ts());
  await refused('others_work');
  db.prepare('DELETE FROM tasks WHERE id = ?').run(theirs);
  // Someone is let in between the question and the deleting transaction.
  const hooks = (await erasure()).erasureHooks;
  hooks.beforeKeptDelete = () => void db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").run(p.org, late.user.id, ts());
  await refused('others_member');
  delete hooks.beforeKeptDelete;
  db.prepare('DELETE FROM workspace_members WHERE workspace_id = ?').run(p.org);

  const before = JSON.parse(task(id)?.counts ?? '{}') as Record<string, number>;
  const done = await logged(() => decide(id, p.org, 'delete'));
  assert.equal(done.out.status, 200);
  assert.deepEqual([done.out.data.decision, done.out.data.reason, done.out.data.left], ['delete', 'unknown', 0]);
  assert.equal(done.out.data.counts.workspaces_deleted, 1);
  assert.ok(done.out.data.counts.pages_deleted >= 1);
  assert.ok(!exists(p.org) && !pageThere(p.page), 'the workspace and what is in it are gone');
  assert.equal(n('SELECT COUNT(*) AS n FROM org_workspaces WHERE org_id = ?', p.org), 0);
  const ok = done.lines.split('\n').find((l) => l.includes('kept workspace of an account deletion decided') && l.includes(id));
  assert.ok(ok?.includes(admin.user.id) && !ok.includes(p.sub));
  await until(() => task(id)?.status === 'confirmed');
  const body = confirmsFor(id)[0].body as { result: string; counts: Record<string, number>; retained: unknown[] };
  assert.equal(body.result, 'erased');
  assert.equal(body.counts.workspaces_deleted, (before.workspaces_deleted ?? 0) + 1, 'the confirm counts the workspace');
  assert.equal(body.counts.accounts_deleted, before.accounts_deleted);
  assert.deepEqual(body.retained, []);
});

test('delete on an "unknown" workspace that held a former member\'s work at the erasure, or whose task does not say: refused (others_not_ruled_out), also once that account is gone', async () => {
  const { p, g, id } = await keptUnknown('Unknown, not alone', true);
  assert.ok(!entries(id).some((e) => e.startsWith('alone:')), 'someone else\'s work was in it: not written down as alone');
  const row = (await keptRows()).kept.find((k) => k.deletionId === id);
  assert.deepEqual([row?.reason, row?.shownOwned, row?.aloneAtErasure, row?.others, row?.decisions], ['unknown', true, false, 'work', []]);
  core.directory.state.orgReads.clear();
  const reads = core.directory.state.orgReadCount.get(p.org) ?? 0;
  await refusedWith(id, p.org, 'others_not_ruled_out');
  await gone(g!.user.id);
  assert.equal((await keptRows()).kept.find((k) => k.deletionId === id)?.others, null, 'nobody who still exists');
  await refusedWith(id, p.org, 'others_not_ruled_out');
  assert.equal(core.directory.state.orgReadCount.get(p.org) ?? 0, reads, 'the core is not asked');
  assert.ok(exists(p.org) && pageThere(p.page));

  // A task kept before the erasure wrote "alone:" down (an older server): the same answer, whatever is in it now.
  const old = await keptUnknown('Unknown, older task');
  core.directory.state.orgReads.clear();
  db.prepare('UPDATE core_account_deletions SET org_ids = ? WHERE deletion_id = ?').run(JSON.stringify(entries(old.id).filter((e) => !e.startsWith('alone:'))), old.id);
  await refusedWith(old.id, old.p.org, 'others_not_ruled_out');
  assert.ok(exists(old.p.org) && pageThere(old.p.page));
  const out = await decide(old.id, old.p.org, 'not_theirs');
  assert.deepEqual([out.status, out.data.code], [409, 'shown_owned'], 'and the task shows the org as the person\'s own: no decision is open');
  assert.deepEqual(keptOf(old.id), [`kept:unknown:${old.p.org}`]);
});

test('"alone" from an earlier attempt is asked again: the attempt fails, a guest joins, writes and leaves, and the next attempt takes it back', async () => {
  const p = await personalOrg('Stale alone');
  await closedInOrder(p);
  core.directory.state.orgReads.set(p.org, NOT_FOUND);
  const d = await held(p.sub, [p.org]);
  const e = await erasure();
  e.erasureHooks.afterMark = () => {
    throw new Error('test: interrupted in the last transaction');
  };
  await assert.rejects(e.eraseTask(task(d.id) as never), /interrupted/);
  delete e.erasureHooks.afterMark;
  assert.ok(entries(d.id).includes(`alone:${p.org}`), 'the first attempt found nobody else and wrote that down');
  assert.ok(userThere(p.u.user.id), 'and deleted nothing: its transaction failed');
  const g = await joinsWritesLeaves(p.org, p.page, 'Stale alone: guest');
  await eraseNow(d.id);
  assert.equal(task(d.id)?.status, 'erased');
  assert.deepEqual(keptOf(d.id), [`kept:unknown:${p.org}`]);
  assert.ok(!entries(d.id).some((x) => x.startsWith('alone:')), 'no longer alone');
  assert.ok(!userThere(p.u.user.id) && userThere(g.user.id));
  core.directory.state.orgReads.clear();
  await gone(g.user.id);
  await refusedWith(d.id, p.org, 'others_not_ruled_out');
  assert.ok(exists(p.org) && pageThere(p.page), 'kept, with what the guest wrote');
});

test('an "unknown" workspace that was never shown to be the person\'s own: delete is refused; not_theirs drops the entry, the workspace stays and the task confirms', async () => {
  const p = await personalOrg('Unknown, not shown', 'personal_new', false);
  await closedUnmirrored(p);
  const { id, kept } = await accountDeletedKept(p.sub, []);
  assert.deepEqual(kept, [`kept:unknown:${p.org}`]);
  const row = (await keptRows()).kept.find((k) => k.deletionId === id);
  assert.deepEqual([row?.reason, row?.shownOwned, row?.aloneAtErasure, row?.others, row?.decisions], ['unknown', false, true, null, ['not_theirs']]); // nobody else was in it, but nothing showed it was this person's
  const reads = core.directory.state.orgReadCount.get(p.org) ?? 0;
  const r = await decide(id, p.org, 'delete');
  assert.deepEqual([r.status, r.data.code], [409, 'not_shown_owned']);
  assert.equal(core.directory.state.orgReadCount.get(p.org) ?? 0, reads, 'the core is not even asked');
  assert.ok(exists(p.org) && pageThere(p.page));

  const out = await decide(id, p.org, 'not_theirs');
  assert.deepEqual([out.status, out.data.decision, out.data.reason, out.data.left], [200, 'not_theirs', 'unknown', 0]);
  await until(() => task(id)?.status === 'confirmed');
  assert.ok(exists(p.org) && pageThere(p.page), 'the workspace stays');
  assert.equal((await keptRows()).kept.filter((k) => k.deletionId === id).length, 0);
});

test('an "unknown" workspace that was the person\'s own (the core answered 404 then): once the core says closed and personal, delete goes through; a task that held nothing else confirms as erased', async () => {
  const p = await personalOrg('Unknown, shown');
  await closedInOrder(p);
  core.directory.state.orgReads.set(p.org, NOT_FOUND);
  const { id, kept } = await accountDeletedKept(p.sub, [p.org]);
  assert.deepEqual(kept, [`kept:unknown:${p.org}`]);
  assert.equal((await keptRows()).kept.find((k) => k.deletionId === id)?.shownOwned, true);
  const still = await decide(id, p.org, 'delete');
  assert.deepEqual([still.status, still.data.code], [409, 'core_not_found']);
  core.directory.state.orgReads.clear();
  // As for a person this server held nothing else for.
  db.prepare("UPDATE core_account_deletions SET result = 'no_data', counts = NULL WHERE deletion_id = ?").run(id);
  const out = await decide(id, p.org, 'delete');
  assert.deepEqual([out.status, out.data.left], [200, 0]);
  assert.ok(!exists(p.org));
  await until(() => task(id)?.status === 'confirmed');
  const body = confirmsFor(id)[0].body as { result: string; counts: Record<string, number> };
  assert.equal(body.result, 'erased');
  assert.equal(body.counts.workspaces_deleted, 1);
});

test('not_theirs on a workspace the task shows as the person\'s own ("shared", "ws:", an owned "unknown"): refused (shown_owned); the entry and the erased-owner mark stay, the task is not confirmed, and the closed-org job never deletes it', async () => {
  const { p, g, id } = await keptShared('Not theirs: refused');
  assert.equal(mappedBy(p.org), 'personal_erased');
  const said = await logged(() => decide(id, p.org, 'not_theirs'));
  assert.deepEqual([said.out.status, said.out.data.code], [409, 'shown_owned']);
  const line = said.lines.split('\n').find((l) => l.includes('decision refused') && l.includes(id));
  assert.ok(line?.includes(admin.user.id) && line.includes('shown_owned') && !line.includes(p.sub), 'the refusal is logged, with who asked and without a sub');
  process.env[HOLD] = '*'; // the hold changes nothing about it
  const underHold = await decide(id, p.org, 'not_theirs');
  delete process.env[HOLD];
  assert.deepEqual([underHold.status, underHold.data.code], [409, 'shown_owned']);
  assert.equal(mappedBy(p.org), 'personal_erased', 'the mark stays');
  assert.deepEqual(keptOf(id), [`kept:shared:${p.org}`]);
  // The former member deletes their account too: the answer is the same, for both decisions.
  await gone(g.user.id);
  assert.deepEqual((await keptRows()).kept.find((k) => k.deletionId === id)?.decisions, []);
  const later = await decide(id, p.org, 'not_theirs');
  assert.deepEqual([later.status, later.data.code], [409, 'shown_owned']);
  await refusedWith(id, p.org, 'shared_undecided');
  await (await erasure()).runDeletions();
  assert.equal(task(id)?.status, 'erased');
  assert.equal(confirmsFor(id).length, 0, 'never confirmed as erased with nothing retained while the pages are here');
  const { runClosedOrgRetention } = await import('../server/identity/orgRetention.ts');
  assert.deepEqual(await runClosedOrgRetention(Date.now() + 400 * 86_400_000), []);
  assert.ok(exists(p.org) && pageThere(p.page));

  // An "unknown" entry the task shows as owned: the person was alone in it, or not.
  for (const former of [false, true]) {
    const u = await keptUnknown(`Not theirs: owned unknown ${former}`, former);
    core.directory.state.orgReads.clear();
    assert.deepEqual((await keptRows()).kept.find((k) => k.deletionId === u.id)?.decisions, former ? [] : ['delete']);
    const r = await decide(u.id, u.p.org, 'not_theirs');
    assert.deepEqual([r.status, r.data.code], [409, 'shown_owned']);
    assert.deepEqual(keptOf(u.id), [`kept:unknown:${u.p.org}`]);
    assert.equal(confirmsFor(u.id).length, 0);
    assert.ok(exists(u.p.org) && pageThere(u.p.page));
  }
});

test('a workspace with no org ("ws:") a task keeps: no decision is open, it stays on the kept list and the task unconfirmed', async () => {
  const p = await personalOrg('Ws kept');
  const w2 = (await locally(() => app.call('POST', '/workspaces', p.u.token, { name: 'Second, not mapped' }))).data.id as string;
  const other = await outsider('Ws kept: other');
  db.prepare('INSERT INTO tasks (id, workspace_id, title, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(crypto.randomUUID(), w2, 'Theirs', other.user.id, ts(), ts());
  await closedInOrder(p);
  const { id, kept } = await accountDeletedKept(p.sub, [p.org]);
  assert.deepEqual(kept, [`kept:shared:ws:${w2}`]);
  assert.ok(!exists(p.org), 'the personal workspace nobody else was in went');
  assert.deepEqual((await keptRows()).kept.find((k) => k.deletionId === id)?.decisions, []);
  const r = await decide(id, `ws:${w2}`, 'not_theirs');
  assert.deepEqual([r.status, r.data.code], [409, 'shown_owned']);
  await refusedWith(id, `ws:${w2}`, 'shared_undecided');
  await (await erasure()).runDeletions();
  assert.deepEqual(keptOf(id), kept);
  assert.equal(task(id)?.next_attempt_at, KEPT_UNTIL);
  assert.equal(confirmsFor(id).length, 0);
  assert.ok(exists(w2));
  assert.ok(!(await keptRows()).ownerless.some((o) => o.workspaceId === w2), 'named by a task: on the kept list, not the ownerless one');
});

test('the log of a refused decision has the typed target and deletion id only when they named an entry or have the form of an id; anything else is "invalid"', async () => {
  const { p, id } = await keptShared('Logged target');
  const refusal = async (deletionId: string, target: string) => {
    const run = await logged(() => decide(deletionId, target, 'delete'));
    const line = run.lines.split('\n').find((l) => l.includes('decision refused')) ?? '';
    return { status: run.out.status, code: run.out.data.code as string, line, all: run.lines, answer: JSON.stringify(run.out.data) };
  };
  const email = 'someone.private@example.org';
  for (const typed of [email, 'Jane Q. Person', `ws:${email}`, 'x'.repeat(250), 'no-such-org', `${p.org} or 1=1`]) {
    const r = await refusal(id, typed);
    assert.deepEqual([r.status, r.code], [404, 'not_kept']);
    assert.ok(r.line.includes('"target":"invalid"') && r.line.includes(id), `logged as invalid: ${typed.slice(0, 20)}`);
    assert.ok(!r.all.includes(typed) && !r.answer.includes(typed), 'the typed text is in no log line and not in the answer');
  }
  {
    const r = await refusal(email, p.org);
    assert.deepEqual([r.status, r.code], [404, 'not_kept']);
    assert.ok(r.line.includes('"deletionId":"invalid"') && !r.all.includes(email), 'the same for the deletion id');
    const real = await refusal(id, 'no-such-org');
    assert.ok(real.line.includes(`"deletionId":"${id}"`), 'the id of a task that exists is logged, also when the target named nothing');
  }
  // The form of an id, matching nothing: logged as typed.
  const unknown = crypto.randomUUID();
  for (const typed of [unknown, `ws:${unknown}`]) {
    const r = await refusal(unknown, typed);
    assert.equal(r.code, 'not_kept');
    assert.ok(r.line.includes(`"target":"${typed}"`) && r.line.includes(`"deletionId":"${unknown}"`));
  }
  // An entry the task holds: logged as typed, whatever its form.
  const all = entries(id);
  setTask(id, 'org_ids = ?', JSON.stringify([...all, 'kept:shared:ws:legacy_ws_1']));
  const known = await refusal(id, 'ws:legacy_ws_1');
  assert.equal(known.code, 'shared_undecided');
  assert.ok(known.line.includes('"target":"ws:legacy_ws_1"'));
  setTask(id, 'org_ids = ?', JSON.stringify(all));
});

test('the hold is set between the checks of a delete and its transaction: read again there, refused (held), nothing deleted', async () => {
  const e = await erasure();
  const { p, id } = await keptUnknown('Hold in between');
  core.directory.state.orgReads.clear();
  for (const value of ['*', p.org]) {
    e.erasureHooks.beforeKeptDelete = () => void (process.env[HOLD] = value);
    try {
      const r = await decide(id, p.org, 'delete');
      assert.deepEqual([r.status, r.data.code], [409, 'held'], value === '*' ? 'everything held' : 'this org held');
    } finally {
      delete e.erasureHooks.beforeKeptDelete;
      delete process.env[HOLD];
    }
    assert.ok(exists(p.org) && pageThere(p.page), 'nothing deleted');
    assert.deepEqual(keptOf(id), [`kept:unknown:${p.org}`]);
    assert.equal(confirmsFor(id).length, 0);
  }
  const out = await decide(id, p.org, 'delete');
  assert.deepEqual([out.status, out.data.left], [200, 0], 'with the hold lifted it goes through');
  assert.ok(!exists(p.org));
});

/** One person with two accounts here, each with a personal org nothing shows to be theirs: one task, two "unknown" entries. */
async function twoNeverOwned(name: string) {
  const a = await personalOrg(`${name} A`, 'personal_new', false);
  const b = await personalOrg(`${name} B`, 'personal_new', false);
  const sub = oneSub(a, b);
  await closedUnmirrored(a);
  await closedUnmirrored(b);
  const { id, kept } = await accountDeletedKept(sub, []);
  assert.deepEqual(kept, [`kept:unknown:${a.org}`, `kept:unknown:${b.org}`].sort());
  return { a, b, id };
}

test('two kept workspaces on one task: deciding one leaves the task unconfirmed, the last one confirms it', async () => {
  const { a, b, id } = await twoNeverOwned('Two kept');
  assert.deepEqual((await keptRows()).kept.filter((k) => k.deletionId === id).map((k) => k.decisions), [['not_theirs'], ['not_theirs']]);
  const out = await decide(id, a.org, 'not_theirs');
  assert.deepEqual([out.status, out.data.reason, out.data.left], [200, 'unknown', 1]);
  await (await erasure()).runDeletions();
  assert.equal(task(id)?.status, 'erased');
  assert.equal(task(id)?.next_attempt_at, KEPT_UNTIL);
  assert.equal(confirmsFor(id).length, 0, 'one workspace is still kept');
  assert.deepEqual(keptOf(id), [`kept:unknown:${b.org}`]);
  const last = await decide(id, b.org, 'not_theirs');
  assert.deepEqual([last.status, last.data.left], [200, 0]);
  await until(() => task(id)?.status === 'confirmed');
  assert.ok(exists(a.org) && pageThere(a.page) && exists(b.org) && pageThere(b.page));
  const again = await decide(id, a.org, 'delete');
  assert.deepEqual([again.status, again.data.code], [404, 'not_kept'], 'a confirmed task holds nothing to decide');
});

test('a workspace a deletion made here kept for other people\'s work (nobody in it, no org, no task) is on the list as ownerless; it has no task to decide on', async () => {
  const { u, g } = await localWithOthersWork('Ownerless listed');
  await gone(u.user.id);
  assert.ok(exists(u.wsId) && members(u.wsId) === 0);
  const list = await keptRows();
  assert.deepEqual(list.ownerless.find((o) => o.workspaceId === u.wsId), { workspaceId: u.wsId, others: 'work' });
  assert.ok(!list.kept.some((k) => k.workspaceId === u.wsId));
  await gone(g.user.id);
  assert.equal((await keptRows()).ownerless.find((o) => o.workspaceId === u.wsId)?.others, null);
  const r = await decide('none', `ws:${u.wsId}`, 'delete');
  assert.deepEqual([r.status, r.data.code], [404, 'not_kept']);
  assert.ok(exists(u.wsId));
});

test('local deletion: what changes between the full check and the transaction is seen (a share given, a workspace that became the account\'s own)', async () => {
  const { deleteAccount, accountDeletionHooks } = await import('../server/accounts.ts');
  // A share given after the full check: the transaction's own look at members and shares keeps the workspace.
  const u = await outsider('Local tx share');
  const g = await outsider('Local tx share: other');
  const page = await locally(async () => {
    const nb = (await app.call('POST', `/workspaces/${u.wsId}/notebooks`, u.token, { name: 'Mine', visibility: 'shared' })).data.id as string;
    const sec = (await app.call('POST', `/notebooks/${nb}/sections`, u.token, { name: 'Sec' })).data.id as string;
    return (await app.call('POST', `/sections/${sec}/pages`, u.token, { title: 'Page' })).data.id as string;
  });
  let ran = 0;
  accountDeletionHooks.beforeTransaction = () => {
    if (ran++ === 0) db.prepare('INSERT INTO page_shares (page_id, user_id, can_edit, created_by, created_at) VALUES (?, ?, 1, ?, ?)').run(page, g.user.id, u.user.id, ts());
  };
  assert.equal(await deleteAccount(u.user.id), true);
  assert.ok(!userThere(u.user.id) && exists(u.wsId) && pageThere(page));
  // A workspace the full check never looked at: planned again, asked in full, kept for the work in it.
  const v = await outsider('Local tx plan');
  const h = await outsider('Local tx plan: other');
  db.prepare('INSERT INTO tasks (id, workspace_id, title, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(crypto.randomUUID(), h.wsId, 'Theirs', h.user.id, ts(), ts());
  ran = 0;
  accountDeletionHooks.beforeTransaction = () => {
    if (ran++ === 0) db.prepare('UPDATE workspace_members SET user_id = ? WHERE workspace_id = ?').run(v.user.id, h.wsId);
  };
  assert.equal(await deleteAccount(v.user.id), true);
  assert.equal(ran, 2, 'planned again');
  assert.ok(!userThere(v.user.id) && !exists(v.wsId) && exists(h.wsId) && userThere(h.user.id));
});

// ── The operator's last decision against the worker's review ──

/** An "unknown" kept workspace nothing showed to be the person's own: `not_theirs` is the decision left for it. */
async function keptNeverOwned(name: string) {
  const p = await personalOrg(name, 'personal_new', false);
  await closedUnmirrored(p);
  const { id, kept } = await accountDeletedKept(p.sub, []);
  assert.deepEqual(kept, [`kept:unknown:${p.org}`]);
  return { p, id };
}
/** An "unknown" kept workspace the person was alone in, with the core saying closed and personal by now: `delete` goes through. */
async function keptDeletable(name: string) {
  const k = await keptUnknown(name);
  core.directory.state.orgReads.clear();
  return k;
}
const LAST: Array<{ decision: 'delete' | 'not_theirs'; make: (name: string) => Promise<{ p: Personal; id: string }> }> = [
  { decision: 'delete', make: keptDeletable },
  { decision: 'not_theirs', make: keptNeverOwned },
];
const dayOld = () => `kept: alerted ${new Date(Date.now() - 2 * 86_400_000).toISOString()}`;

for (const { decision, make } of LAST) {
  test(`the review read a kept task, the operator decides its last entry (${decision}), the review writes: the far-future time does not land, and the task confirms`, async () => {
    const e = await erasure();
    const { p, id } = await make(`Late write, ${decision}`);
    setTask(id, 'last_error = ?', dayOld()); // the daily alert is due: the review means to write
    let decided: unknown;
    e.erasureHooks.beforeKeptWrite = async (deletionId) => {
      if (deletionId !== id || decided) return;
      core.lifecycle.failConfirm.push(503); // the confirm the decision kicks off does not get through yet
      decided = await e.decideKept(id, p.org, decision);
      assert.deepEqual(keptOf(id), []);
    };
    try {
      await e.runDeletions();
    } finally {
      delete e.erasureHooks.beforeKeptWrite;
    }
    assert.equal((decided as { left: number }).left, 0, 'the decision was taken inside the review');
    assert.notEqual(task(id)?.next_attempt_at, KEPT_UNTIL, 'the review did not make the task "never due" again');
    assert.ok(!String(task(id)?.last_error ?? '').startsWith('kept: alerted'), 'nor wrote its alert note on it');
    setTask(id, 'next_attempt_at = NULL');
    await e.runDeletions();
    await until(() => task(id)?.status === 'confirmed');
    assert.equal(confirmsFor(id).filter((c) => c.status < 300).length, 1);
    assert.equal(exists(p.org), decision === 'not_theirs');
  });

  test(`the write of the far-future time asks for a kept entry in its own statement (repo.keepUnconfirmed), after a last ${decision}`, async () => {
    const e = await erasure();
    const repo = await import('../server/data/accountDeletions/repo.ts');
    const { withSystemScope } = await import('../server/data/db.ts');
    const { p, id } = await make(`Conditional write, ${decision}`);
    assert.equal(await withSystemScope('test', (h) => repo.keepUnconfirmed(h, id, 'kept: alerted x', 3)), 1, 'with the entry there it writes');
    assert.equal(task(id)?.next_attempt_at, KEPT_UNTIL);
    core.lifecycle.failConfirm.push(503); // the task stays erased for the moment the late write arrives
    assert.equal((await e.decideKept(id, p.org, decision)).left, 0);
    assert.equal(await withSystemScope('test', (h) => repo.keepUnconfirmed(h, id, 'kept: alerted y', 4)), 0, 'no entry: nothing written');
    assert.notEqual(task(id)?.next_attempt_at, KEPT_UNTIL);
    await until(() => confirmsFor(id).length === 1); // the refused confirm
    await e.runDeletions();
    setTask(id, 'next_attempt_at = NULL');
    await e.runDeletions();
    await until(() => task(id)?.status === 'confirmed');
  });

  test(`a task left erased with no kept entry and the far-future time, after a last ${decision}: the worker takes it as due and confirms it`, async () => {
    const e = await erasure();
    const { p, id } = await make(`Stuck row, ${decision}`);
    core.lifecycle.failConfirm.push(503);
    assert.equal((await e.decideKept(id, p.org, decision)).left, 0);
    await until(() => confirmsFor(id).length === 1); // the refused confirm
    await e.runDeletions();
    // What a late write from a server without the condition leaves: erased, nothing kept, never due, on no list.
    setTask(id, 'next_attempt_at = ?, last_error = ?, attempts = 1', KEPT_UNTIL, `kept: alerted ${ts()}`);
    assert.equal(task(id)?.status, 'erased');
    assert.ok(!(await keptRows()).kept.some((k) => k.deletionId === id));
    await e.runDeletions();
    await until(() => task(id)?.status === 'confirmed');
    assert.equal(confirmsFor(id).filter((c) => c.status < 300).length, 1);
    assert.equal(exists(p.org), decision === 'not_theirs');
  });
}

test('a task with a kept entry and the far-future time is not due, and one with the far-future time and an open status neither', async () => {
  const repo = await import('../server/data/accountDeletions/repo.ts');
  const { withSystemScope } = await import('../server/data/db.ts');
  const { id } = await keptShared('Not due');
  const due = async () => (await withSystemScope('test', (h) => repo.dueDeletions(h, ts(), 1000))).map((r) => r.deletion_id);
  assert.ok(!(await due()).includes(id));
  const all = entries(id);
  setTask(id, 'org_ids = ?', JSON.stringify(all.filter((x) => !x.startsWith('kept:'))));
  assert.ok((await due()).includes(id), 'no entry: due');
  setTask(id, "status = 'failed'");
  assert.ok(!(await due()).includes(id), 'only an erased task');
  setTask(id, "status = 'erased', org_ids = ?", JSON.stringify(all));
  assert.ok(!(await due()).includes(id));
});

// ── Every state but the one in which `delete` is open (review of PR 3, P3) ──

test('delete on a kept workspace: every other answer of the core, target, task status, stored fact, mapping, hold value and living person is refused with its code, and nothing is deleted', async () => {
  const { p, id } = await keptDeletable('Every other state');
  const all = entries(id);
  assert.ok(all.includes(`owned:${p.org}`) && all.includes(`alone:${p.org}`));
  const still = (why: string) => {
    assert.ok(exists(p.org) && pageThere(p.page), `${why}: nothing deleted`);
    assert.deepEqual(keptOf(id), [`kept:unknown:${p.org}`], `${why}: the entry stays`);
    assert.equal(confirmsFor(id).length, 0, `${why}: not confirmed`);
  };
  const refused = async (why: string, status: number, code: string, target = p.org, deletionId = id) => {
    const r = await decide(deletionId, target, 'delete');
    assert.deepEqual([r.status, r.data.code], [status, code], why);
    still(why);
  };
  // The core's answers.
  core.directory.upsertOrg({ id: p.org, status: 'active' });
  await refused('the core: active', 409, 'core_not_closed');
  core.directory.upsertOrg({ id: p.org, status: 'closed', kind: 'personal' });
  core.directory.state.orgReads.set(p.org, NOT_FOUND);
  await refused('the core: 404', 409, 'core_not_found');
  core.directory.state.orgReads.set(p.org, { status: 200, body: { id: p.org, status: 'closed' } });
  await refused('the core: closed, no kind', 409, 'core_not_personal');
  core.directory.state.orgReads.set(p.org, { status: 200, body: { id: crypto.randomUUID(), status: 'closed', kind: 'personal' } });
  await refused('the core: 200 for another org id', 409, 'core_unreachable');
  core.directory.state.orgReads.set(p.org, { status: 200, body: { id: p.org, status: 'suspended', kind: 'personal' } });
  await refused('the core: suspended', 409, 'core_not_closed');
  core.directory.state.orgReads.clear();

  // The target said another way, or through another task.
  await refused('ws:<org>', 404, 'not_kept', `ws:${p.org}`);
  await refused('capitals', 404, 'not_kept', p.org.toUpperCase());
  await refused('with the entry prefix', 404, 'not_kept', `kept:unknown:${p.org}`);
  const other = await keptShared('Every other state: another task');
  await refused("another task's id", 404, 'not_kept', p.org, other.id);

  // The task's status: only an erased, unconfirmed task holds a decision, for both kinds.
  for (const status of ['open', 'failed', 'closed']) {
    setTask(id, 'status = ?', status);
    for (const decision of ['delete', 'not_theirs'] as const) {
      const r = await decide(id, p.org, decision);
      assert.deepEqual([r.status, r.data.code], [404, 'not_kept'], `${status}, ${decision}`);
    }
    setTask(id, 'status = ?', 'erased');
    still(`task ${status}`);
  }

  // The stored facts.
  setTask(id, 'org_ids = ?', JSON.stringify(all.filter((e) => e !== `alone:${p.org}`)));
  await refused('no alone:', 409, 'others_not_ruled_out');
  setTask(id, 'org_ids = ?', JSON.stringify(all.filter((e) => e !== `owned:${p.org}`)));
  await refused('no owned:', 409, 'not_shown_owned');
  setTask(id, 'org_ids = ?', JSON.stringify([...all, `kept:shared:${p.org}`]));
  for (const [decision, code] of [['delete', 'shared_undecided'], ['not_theirs', 'shown_owned']] as const) {
    const r = await decide(id, p.org, decision);
    assert.deepEqual([r.status, r.data.code], [409, code], 'unknown and shared on one target');
    assert.ok(exists(p.org) && pageThere(p.page));
  }
  setTask(id, 'org_ids = ?', JSON.stringify(all));

  // The mapping here.
  db.prepare("UPDATE org_workspaces SET kind = 'team' WHERE org_id = ?").run(p.org);
  await refused('the mapping says team', 409, 'not_personal_here');
  db.prepare("UPDATE org_workspaces SET kind = 'personal' WHERE org_id = ?").run(p.org);

  // The hold, read as the job reads it.
  try {
    const values = { everything: '*', 'the org with spaces': ` ${p.org} `, 'the org in capitals': p.org.toUpperCase(), unreadable: 'garbage,,', 'an id that matches no org': crypto.randomUUID() };
    for (const [what, v] of Object.entries(values)) {
      process.env[HOLD] = v;
      await refused(`hold: ${what}`, 409, 'held');
    }
  } finally {
    delete process.env[HOLD];
  }

  // People who still exist: a viewer, and work on a page in the Trash.
  const late = await outsider('Every other state: late');
  db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'viewer', ?)").run(p.org, late.user.id, ts());
  await refused('a living viewer', 409, 'others_member');
  db.prepare('DELETE FROM workspace_members WHERE workspace_id = ?').run(p.org);
  const before = db.prepare('SELECT updated_by, deleted_at FROM pages WHERE id = ?').get(p.page) as { updated_by: string | null; deleted_at: string | null };
  db.prepare('UPDATE pages SET updated_by = ?, deleted_at = ? WHERE id = ?').run(late.user.id, ts(), p.page);
  await refused('living work on a page in the Trash', 409, 'others_work');
  db.prepare('UPDATE pages SET updated_by = ?, deleted_at = ? WHERE id = ?').run(before.updated_by, before.deleted_at, p.page);

  // And with all of it put back, the same call deletes.
  const r = await decide(id, p.org, 'delete');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(!exists(p.org) && !pageThere(p.page));
});

test('delete on a kept workspace: what changes between its checks and its transaction stops it there: a member let in, the mapping, the task losing alone:, the task no longer erased', async () => {
  const { p, id } = await keptDeletable('Between the checks');
  const all = entries(id);
  const late = await outsider('Between the checks: late');
  const hooks = (await erasure()).erasureHooks;
  const between = async (why: string, change: () => void, undo: () => void, status: number, code: string) => {
    hooks.beforeKeptDelete = change;
    let r: Awaited<ReturnType<typeof decide>>;
    try {
      r = await decide(id, p.org, 'delete');
    } finally {
      delete hooks.beforeKeptDelete;
    }
    assert.ok(exists(p.org) && pageThere(p.page), `${why}: nothing deleted`);
    assert.deepEqual([r.status, r.data.code], [status, code], why);
    undo();
    assert.deepEqual(keptOf(id), [`kept:unknown:${p.org}`], `${why}: the entry stays`);
    assert.equal(confirmsFor(id).length, 0, `${why}: not confirmed`);
  };
  await between(
    'a living member let in',
    () => void db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").run(p.org, late.user.id, ts()),
    () => void db.prepare('DELETE FROM workspace_members WHERE workspace_id = ?').run(p.org),
    409,
    'others_member',
  );
  await between(
    'the mapping says team',
    () => void db.prepare("UPDATE org_workspaces SET kind = 'team' WHERE org_id = ?").run(p.org),
    () => void db.prepare("UPDATE org_workspaces SET kind = 'personal' WHERE org_id = ?").run(p.org),
    409,
    'changed',
  );
  await between(
    'the task lost alone:',
    () => void setTask(id, 'org_ids = ?', JSON.stringify(all.filter((e) => e !== `alone:${p.org}`))),
    () => void setTask(id, 'org_ids = ?', JSON.stringify(all)),
    409,
    'changed',
  );
  await between(
    'the entry became a shared one',
    () => void setTask(id, 'org_ids = ?', JSON.stringify(all.map((e) => (e === `kept:unknown:${p.org}` ? `kept:shared:${p.org}` : e)))),
    () => void setTask(id, 'org_ids = ?', JSON.stringify(all)),
    409,
    'changed',
  );
  for (const status of ['failed', 'open', 'closed'])
    await between(`the task is ${status}`, () => void setTask(id, 'status = ?', status), () => void setTask(id, 'status = ?', 'erased'), 404, 'not_kept');
});
