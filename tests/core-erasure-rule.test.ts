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
  const e = (await import('../server/identity/accountErasure.ts')) as { erasureHooks?: { afterMark?: unknown } };
  if (e.erasureHooks) {
    delete e.erasureHooks.afterMark;
    delete (e.erasureHooks as { beforeKeptDelete?: unknown }).beforeKeptDelete;
  }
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

test('the mapping here says personal, the core says team: the workspace stays, a log line says so, and the task is confirmed (not this person\'s record)', async () => {
  const p = await personalOrg('Team at the core');
  await closedInOrder(p);
  core.directory.upsertOrg({ id: p.org, kind: 'team', status: 'closed' });
  const run = await logged(() => accountDeleted(p.sub, [p.org]));
  assert.ok(exists(p.org) && pageThere(p.page) && !userThere(p.u.user.id));
  assert.equal(task(run.out.id)?.status, 'confirmed');
  const lines = run.lines.split('\n').filter((l) => l.includes('a team org at the core'));
  assert.ok(lines.length >= 1 && lines.every((l) => l.includes(p.org) && !l.includes(p.sub)), 'logged with the org, not the person');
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
  assert.deepEqual({ ...row, since: null, eraseBy: null }, { deletionId: id, target: p.org, reason: 'shared', orgId: p.org, workspaceId: p.org, since: null, eraseBy: null, shownOwned: true, aloneAtErasure: false, others: 'work' });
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
  assert.deepEqual([row?.reason, row?.shownOwned, row?.aloneAtErasure, row?.others], ['unknown', true, true, null]);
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
  assert.deepEqual([row?.reason, row?.shownOwned, row?.aloneAtErasure, row?.others], ['unknown', true, false, 'work']);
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
  assert.deepEqual([out.status, out.data.left], [200, 0]);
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
  assert.deepEqual([row?.reason, row?.shownOwned, row?.aloneAtErasure, row?.others], ['unknown', false, true, null]); // nobody else was in it, but nothing showed it was this person's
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

test('not_theirs on a "shared" workspace, the hold on everything: the entry and the erased-owner mark go, the workspace stays, the task confirms, and the closed-org job never deletes it', async () => {
  const { p, g, id } = await keptShared('Decided: not theirs');
  assert.equal(mappedBy(p.org), 'personal_erased');
  process.env[HOLD] = '*'; // holds every org for the job and for `delete`; not_theirs deletes nothing and is not held
  const out = await decide(id, p.org, 'not_theirs');
  delete process.env[HOLD];
  assert.deepEqual([out.status, out.data.reason, out.data.left], [200, 'shared', 0]);
  assert.equal(mappedBy(p.org), null);
  await until(() => task(id)?.status === 'confirmed');
  assert.ok(exists(p.org) && pageThere(p.page) && userThere(g.user.id));
  const { personalOwnerDeleted } = await import('../server/data/accountDeletions/repo.ts');
  const { withSystemScope } = await import('../server/data/db.ts');
  assert.equal(await withSystemScope('test', (h) => personalOwnerDeleted(h, p.org, p.org)), null);
  // The same while the task still names the sub (the confirm not through yet): the erasure purged the sub's mirror
  // rows and the workspace's creator is the stand-in, so no stored row says the task is about this org's owner.
  db.prepare("INSERT INTO core_account_deletions (deletion_id, sub, deleted_at, erase_by, received_at, source, status) VALUES ('nt-still-open', ?, ?, ?, ?, 'webhook', 'erased')").run(p.sub, ts(), ts(), ts());
  assert.equal(await withSystemScope('test', (h) => personalOwnerDeleted(h, p.org, p.org)), null);
  db.prepare("DELETE FROM core_account_deletions WHERE deletion_id = 'nt-still-open'").run();
  // The former member deletes their account too, and the job runs long after the 30 days.
  await gone(g.user.id);
  const { runClosedOrgRetention } = await import('../server/identity/orgRetention.ts');
  assert.deepEqual(await runClosedOrgRetention(Date.now() + 400 * 86_400_000), []);
  assert.ok(exists(p.org) && pageThere(p.page));
  const again = await decide(id, p.org, 'delete');
  assert.deepEqual([again.status, again.data.code], [404, 'not_kept'], 'a confirmed task holds nothing to decide');
});

test('two kept workspaces on one task: deciding one leaves the task unconfirmed; a workspace with no org ("ws:") decided as not theirs stays and is then on the list as ownerless', async () => {
  const p = await personalOrg('Two kept');
  const w2 = (await locally(() => app.call('POST', '/workspaces', p.u.token, { name: 'Second, not mapped' }))).data.id as string;
  const other = await outsider('Two kept: other');
  db.prepare('INSERT INTO tasks (id, workspace_id, title, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(crypto.randomUUID(), w2, 'Theirs', other.user.id, ts(), ts());
  db.prepare('UPDATE pages SET updated_by = ? WHERE id = ?').run(other.user.id, p.page);
  await closedInOrder(p);
  const { id, kept } = await accountDeletedKept(p.sub, [p.org]);
  assert.deepEqual(kept, [`kept:shared:${p.org}`, `kept:shared:ws:${w2}`]);

  const out = await decide(id, `ws:${w2}`, 'not_theirs');
  assert.deepEqual([out.status, out.data.reason, out.data.left], [200, 'shared', 1]);
  assert.ok(exists(w2) && exists(p.org));
  assert.equal(mappedBy(p.org), 'personal_erased', 'the other entry\'s mark is untouched');
  await (await erasure()).runDeletions();
  assert.equal(task(id)?.status, 'erased');
  assert.equal(task(id)?.next_attempt_at, KEPT_UNTIL);
  assert.equal(confirmsFor(id).length, 0, 'one workspace is still kept');
  assert.deepEqual(keptOf(id), [`kept:shared:${p.org}`]);
  assert.deepEqual((await keptRows()).ownerless.find((o) => o.workspaceId === w2), { workspaceId: w2, others: 'work' });

  const last = await decide(id, p.org, 'not_theirs');
  assert.deepEqual([last.status, last.data.left], [200, 0]);
  await until(() => task(id)?.status === 'confirmed');
  assert.ok(exists(p.org) && pageThere(p.page) && exists(w2));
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
