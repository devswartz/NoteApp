// Deleting an account keeps the private notebooks its owner shared: a notebook another member of the workspace can
// open (a personal grant, or a grant to a group they are in) stays for them with its pages and files; a notebook
// nobody else can open is deleted as before (server/data/accounts/repo.ts privateNotebookPlan). Who manages a kept
// notebook afterwards follows the app's existing rule (grants.ensureManagers): the people with a personal Edit grant
// become managers; with none, an owner or admin of the workspace can take it over. The preview says the same.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';

const PW = 'password123';
let app: TestApp;
let db: typeof import('../server/db.ts').db;
let deletedUserId = '';

before(async () => {
  app = await startTestApp();
  const m = await import('../server/db.ts');
  db = m.db;
  deletedUserId = m.DELETED_USER_ID;
  await app.signUp('Admin'); // the first account: instance admin (not part of these tests)
});
after(() => app.close());

const n = (sql: string, ...args: unknown[]) => Number((db.prepare(sql).get(...args) as { n: number }).n);
const nbExists = (id: string) => n('SELECT COUNT(*) AS n FROM notebooks WHERE id = ?', id) === 1;
const pagesOf = (nb: string) => n('SELECT COUNT(*) AS n FROM pages p JOIN sections s ON s.id = p.section_id WHERE s.notebook_id = ?', nb);
const fileExists = (id: string) => n('SELECT COUNT(*) AS n FROM files WHERE id = ?', id) === 1;
const grantOf = (nb: string, u: TestUser) =>
  (db.prepare("SELECT role FROM notebook_grants WHERE notebook_id = ? AND principal_kind = 'user' AND principal_id = ?").get(nb, u.user.id) as { role: string } | undefined)?.role;
const grantRows = (nb: string) => n('SELECT COUNT(*) AS n FROM notebook_grants WHERE notebook_id = ?', nb);

type Preview = { privateNotebooks: number; keptNotebooks?: number; sharedPagesDeleted?: number; deletedWorkspaces: { id: string }[] };
const preview = async (u: TestUser) => {
  const r = await app.call<Preview>('GET', '/auth/account/deletion-preview', u.token);
  assert.equal(r.status, 200);
  return r.data;
};

/** A user who owns a workspace with these other people in it. */
async function team(name: string, others: Record<string, 'admin' | 'member' | 'viewer'>) {
  const u = await app.signUp(name);
  const ws = (await app.call('POST', '/workspaces', u.token, { name: `Team of ${name}` })).data.id as string;
  const people: Record<string, TestUser> = {};
  for (const [who, role] of Object.entries(others)) {
    const p = await app.signUp(`${who} of ${name}`);
    assert.equal((await app.call('POST', `/workspaces/${ws}/members`, u.token, { email: p.user.email, role })).status, 200);
    people[who] = p;
  }
  return { u, ws, people };
}

/** A private notebook with one section and one page, made by `u`. */
async function notebook(u: TestUser, ws: string, name: string) {
  const nb = (await app.call('POST', `/workspaces/${ws}/notebooks`, u.token, { name, visibility: 'private' })).data.id as string;
  const sec = (await app.call('POST', `/notebooks/${nb}/sections`, u.token, { name: 'S' })).data.id as string;
  const page = (await app.call('POST', `/sections/${sec}/pages`, u.token, { title: `Page in ${name}` })).data.id as string;
  assert.ok(page);
  return { nb, sec, page };
}

let uploads = 0;
async function upload(u: TestUser, ws: string, pageId: string) {
  const r = await fetch(`${app.origin}/api/workspaces/${ws}/files?pageId=${pageId}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${u.token}`, 'content-type': 'text/plain', 'x-filename': 'note.txt' },
    body: `kept notebooks ${++uploads}`,
  });
  assert.equal(r.status, 200);
  return ((await r.json()) as { id: string }).id;
}

const share = async (by: TestUser, nb: string, kind: 'user' | 'team', principalId: string, role: 'view' | 'edit' | 'manage') =>
  assert.equal((await app.call('POST', `/notebooks/${nb}/grants`, by.token, { principalKind: kind, principalId, role })).status, 200);

async function group(by: TestUser, ws: string, name: string, members: TestUser[]) {
  const id = (await app.call('POST', `/workspaces/${ws}/teams`, by.token, { name })).data.id as string;
  assert.equal((await app.call('PUT', `/teams/${id}/members`, by.token, { userIds: members.map((m) => m.user.id) })).status, 200);
  return id;
}

async function del(u: TestUser) {
  assert.equal((await app.call('DELETE', '/auth/account', u.token, { password: PW })).status, 200);
  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id = ?', u.user.id), 0, 'the account is gone');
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
const NO_MANAGER = 'account deletion left a notebook without a manager';

test('a notebook shared with people stays with its pages and files; the people who could edit it manage it; an unshared one is deleted', async () => {
  const s = await team('Kira', { Ed: 'member', Eva: 'member', Vic: 'viewer', Rea: 'member', Out: 'member' });
  const kept = await notebook(s.u, s.ws, 'Shared with people');
  const keptFile = await upload(s.u, s.ws, kept.page);
  await share(s.u, kept.nb, 'user', s.people.Ed.user.id, 'edit');
  await share(s.u, kept.nb, 'user', s.people.Eva.user.id, 'edit');
  await share(s.u, kept.nb, 'user', s.people.Vic.user.id, 'edit'); // a workspace viewer: reads only, whatever the grant
  await share(s.u, kept.nb, 'user', s.people.Rea.user.id, 'view');
  const gone = await notebook(s.u, s.ws, 'Only mine');
  const goneFile = await upload(s.u, s.ws, gone.page);

  const p = await preview(s.u);
  assert.equal(p.privateNotebooks, 1, 'the preview counts only the notebook that goes');
  assert.equal(p.keptNotebooks, 1);
  assert.equal(p.sharedPagesDeleted, 0);

  const logged = await stderrDuring(() => del(s.u));
  assert.ok(nbExists(kept.nb), 'the shared notebook stays');
  assert.equal(pagesOf(kept.nb), 1, 'with its page');
  assert.ok(fileExists(keptFile), 'and the file on it');
  assert.ok(!nbExists(gone.nb), 'the notebook nobody else could open is deleted');
  assert.ok(!fileExists(goneFile), 'with its file');
  assert.equal((db.prepare('SELECT created_by FROM notebooks WHERE id = ?').get(kept.nb) as { created_by: string }).created_by, deletedUserId, 'made by "Deleted user"');
  assert.equal(grantOf(kept.nb, s.people.Ed), 'manage', 'everyone with a personal Edit grant manages it now');
  assert.equal(grantOf(kept.nb, s.people.Eva), 'manage');
  assert.equal(grantOf(kept.nb, s.people.Vic), 'edit', 'a workspace viewer is not promoted');
  assert.equal(grantOf(kept.nb, s.people.Rea), 'view', 'a reader stays a reader');
  assert.ok(!logged.includes(NO_MANAGER));
  // It still opens for them, and the new manager can share it on; someone it was never shared with still can't open it.
  assert.equal((await app.call('GET', `/pages/${kept.page}`, s.people.Rea.token)).status, 200);
  await share(s.people.Ed, kept.nb, 'user', s.people.Out.user.id, 'view');
  assert.equal((await app.call('GET', `/pages/${gone.page}`, s.people.Ed.token)).status, 404);
});

test('someone else already manages it: nothing about the others changes', async () => {
  const s = await team('Mona', { Boss: 'member', Ed: 'member' });
  const k = await notebook(s.u, s.ws, 'Co-managed');
  await share(s.u, k.nb, 'user', s.people.Boss.user.id, 'manage');
  await share(s.u, k.nb, 'user', s.people.Ed.user.id, 'edit');
  const logged = await stderrDuring(() => del(s.u));
  assert.ok(nbExists(k.nb));
  assert.equal(grantOf(k.nb, s.people.Boss), 'manage');
  assert.equal(grantOf(k.nb, s.people.Ed), 'edit', 'no promotion while someone manages it');
  assert.ok(!logged.includes(NO_MANAGER));
});

test('only readers are left: it stays readable without a manager, one log line, and an admin can take it over', async () => {
  const s = await team('Nora', { Rea: 'member', Adm: 'admin' });
  const k = await notebook(s.u, s.ws, 'Read only');
  await share(s.u, k.nb, 'user', s.people.Rea.user.id, 'view');
  const logged = await stderrDuring(() => del(s.u));
  assert.ok(nbExists(k.nb));
  assert.equal(grantOf(k.nb, s.people.Rea), 'view');
  assert.ok(logged.includes(NO_MANAGER) && logged.includes(k.nb), 'the operator is told, by notebook id');
  assert.ok(!logged.includes('Nora') && !logged.includes(s.u.user.email), 'no names in the log');
  assert.equal((await app.call('GET', `/pages/${k.page}`, s.people.Rea.token)).status, 200);
  assert.equal((await app.call('GET', `/pages/${k.page}`, s.people.Adm.token)).status, 404, 'the admin could not open it before');
  assert.equal((await app.call('POST', `/notebooks/${k.nb}/take-over`, s.people.Rea.token)).status, 403, 'a member can’t take it over');
  assert.equal((await app.call('POST', `/notebooks/${k.nb}/take-over`, s.people.Adm.token)).status, 200);
  assert.equal(grantOf(k.nb, s.people.Adm), 'manage');
  assert.equal(grantOf(k.nb, s.people.Rea), 'view', 'the reader keeps reading');
});

test('shared with a group only: kept for its members, nobody is promoted, log line, take-over works; a group of one keeps nothing', async () => {
  const s = await team('Gwen', { Gil: 'member', Adm: 'admin' });
  const k = await notebook(s.u, s.ws, 'For the group');
  const g = await group(s.u, s.ws, 'Crew', [s.u, s.people.Gil]);
  await share(s.u, k.nb, 'team', g, 'edit');
  const lone = await notebook(s.u, s.ws, 'Group of one');
  const g1 = await group(s.u, s.ws, 'Just me', [s.u]);
  await share(s.u, lone.nb, 'team', g1, 'edit');

  const p = await preview(s.u);
  assert.equal(p.keptNotebooks, 1);
  assert.equal(p.privateNotebooks, 1);

  const logged = await stderrDuring(() => del(s.u));
  assert.ok(nbExists(k.nb), 'kept: another person is in the group');
  assert.ok(!nbExists(lone.nb), 'a group with nobody else in it shares with nobody');
  assert.equal(grantOf(k.nb, s.people.Gil), undefined, 'no personal grant appears for a group member');
  assert.equal((db.prepare("SELECT role FROM notebook_grants WHERE notebook_id = ? AND principal_kind = 'team'").get(k.nb) as { role: string }).role, 'edit');
  assert.ok(logged.includes(NO_MANAGER) && logged.includes(k.nb));
  assert.equal((await app.call('PATCH', `/pages/${k.page}`, s.people.Gil.token, { title: 'Still ours' })).status, 200, 'the group still edits it');
  assert.equal((await app.call('POST', `/notebooks/${k.nb}/take-over`, s.people.Adm.token)).status, 200);
  assert.equal(grantOf(k.nb, s.people.Adm), 'manage');
});

test('the only other person is a workspace viewer: kept for them, not promoted, log line', async () => {
  const s = await team('Vera', { Vic: 'viewer' });
  const k = await notebook(s.u, s.ws, 'For a viewer');
  await share(s.u, k.nb, 'user', s.people.Vic.user.id, 'edit');
  const p = await preview(s.u);
  assert.equal(p.keptNotebooks, 1);
  assert.deepEqual(p.deletedWorkspaces.map((w) => w.id).filter((id) => id === s.ws), [], 'its workspace stays too');
  const logged = await stderrDuring(() => del(s.u));
  assert.ok(nbExists(k.nb));
  assert.equal(grantOf(k.nb, s.people.Vic), 'edit', 'a viewer is never made manager');
  assert.ok(logged.includes(NO_MANAGER) && logged.includes(k.nb));
  assert.equal((await app.call('GET', `/pages/${k.page}`, s.people.Vic.token)).status, 200);
});

test('what does not keep a notebook: an access request, a grant of someone who is not a member, a page shared on its own (counted in the preview)', async () => {
  const s = await team('Rita', { Ask: 'member', Pat: 'member' });
  const outsider = await app.signUp('Outsider of Rita');
  const asked = await notebook(s.u, s.ws, 'Asked for');
  assert.equal((await app.call('POST', '/access-requests', s.people.Ask.token, { notebookId: asked.nb })).status, 200);
  const stale = await notebook(s.u, s.ws, 'Stale grant');
  db.prepare("INSERT INTO notebook_grants (notebook_id, principal_kind, principal_id, role, created_by, created_at) VALUES (?, 'user', ?, 'edit', ?, ?)").run(
    stale.nb,
    outsider.user.id,
    s.u.user.id,
    '2026-01-01T00:00:00.000Z',
  );
  const single = await notebook(s.u, s.ws, 'One page shared');
  db.prepare('INSERT INTO page_shares (page_id, user_id, can_edit, created_by, created_at) VALUES (?, ?, 0, ?, ?)').run(single.page, s.people.Pat.user.id, s.u.user.id, '2026-01-01T00:00:00.000Z');
  assert.equal((await app.call('GET', `/pages/${single.page}`, s.people.Pat.token)).status, 200, 'the page share works');

  const p = await preview(s.u);
  assert.equal(p.privateNotebooks, 3);
  assert.equal(p.keptNotebooks, 0);
  assert.equal(p.sharedPagesDeleted, 1, 'the page shared on its own is named as going');

  await del(s.u);
  for (const x of [asked, stale, single]) assert.ok(!nbExists(x.nb));
  assert.equal(n('SELECT COUNT(*) AS n FROM page_shares WHERE page_id = ?', single.page), 0);
});

test('a kept notebook that is in Trash stays in Trash; the link its owner published ends; another orphan notebook of the workspace is left alone', async () => {
  const s = await team('Tess', { Ed: 'member', Mac: 'member' });
  const trashed = await notebook(s.u, s.ws, 'Shared, then trashed');
  await share(s.u, trashed.nb, 'user', s.people.Ed.user.id, 'view');
  assert.equal((await app.call('DELETE', `/notebooks/${trashed.nb}`, s.u.token)).status, 200);
  const linked = await notebook(s.u, s.ws, 'With a public link');
  await share(s.u, linked.nb, 'user', s.people.Ed.user.id, 'edit');
  db.prepare('INSERT INTO page_links (token, page_id, created_by, created_at) VALUES (?, ?, ?, ?)').run(`tok-${linked.page}`, linked.page, s.u.user.id, '2026-01-01T00:00:00.000Z');
  // Mac's own notebook, with Ed editing, whose manager grant was lost some other way: not this deletion's business.
  const other = await notebook(s.people.Mac, s.ws, 'Not Tess’s');
  await share(s.people.Mac, other.nb, 'user', s.people.Ed.user.id, 'edit');
  db.prepare("DELETE FROM notebook_grants WHERE notebook_id = ? AND role = 'manage'").run(other.nb);

  await del(s.u);
  const row = db.prepare('SELECT deleted_at FROM notebooks WHERE id = ?').get(trashed.nb) as { deleted_at: string | null } | undefined;
  assert.ok(row?.deleted_at, 'still there, still in Trash (the 60 days run on)');
  assert.ok(nbExists(linked.nb));
  assert.equal(n('SELECT COUNT(*) AS n FROM page_links WHERE page_id = ?', linked.page), 0, 'their public link is off');
  assert.equal(grantOf(linked.nb, s.people.Ed), 'manage');
  assert.equal(grantOf(other.nb, s.people.Ed), 'edit', 'a notebook the deleted person had nothing to do with is not touched');
});

test('a notebook someone else created, where the deleted person was the only manager: the same rule as leaving the workspace', async () => {
  const s = await team('Hana', { Mac: 'member', Ed: 'member', Rea: 'member', Adm: 'admin' });
  // Mac made both and handed Manage to Hana; Mac's own grant is gone since.
  const withEditor = await notebook(s.people.Mac, s.ws, 'Hana managed, Ed edits');
  const readersOnly = await notebook(s.people.Mac, s.ws, 'Hana managed, Rea reads');
  for (const x of [withEditor, readersOnly]) await share(s.people.Mac, x.nb, 'user', s.u.user.id, 'manage');
  await share(s.people.Mac, withEditor.nb, 'user', s.people.Ed.user.id, 'edit');
  await share(s.people.Mac, readersOnly.nb, 'user', s.people.Rea.user.id, 'view');
  for (const x of [withEditor, readersOnly]) db.prepare("DELETE FROM notebook_grants WHERE notebook_id = ? AND principal_kind = 'user' AND principal_id = ?").run(x.nb, s.people.Mac.user.id);
  // Still managed by someone else: Hana held Manage here too, next to Mac. Nothing changes for Ed.
  const coManaged = await notebook(s.people.Mac, s.ws, 'Mac still manages');
  await share(s.people.Mac, coManaged.nb, 'user', s.u.user.id, 'manage');
  await share(s.people.Mac, coManaged.nb, 'user', s.people.Ed.user.id, 'edit');

  const p = await preview(s.u);
  assert.equal(p.keptNotebooks, 0, 'not hers: not counted among her notebooks');

  const logged = await stderrDuring(() => del(s.u));
  for (const x of [withEditor, readersOnly, coManaged]) assert.ok(nbExists(x.nb));
  assert.equal(grantOf(withEditor.nb, s.people.Ed), 'manage', 'the editor manages it now');
  assert.equal(grantOf(readersOnly.nb, s.people.Rea), 'view');
  assert.ok(logged.includes(NO_MANAGER) && logged.includes(readersOnly.nb), 'nobody to promote: logged');
  assert.ok(!logged.includes(withEditor.nb) && !logged.includes(coManaged.nb));
  assert.equal(grantOf(coManaged.nb, s.people.Ed), 'edit', 'someone still manages it: no promotion');
  assert.equal((await app.call('POST', `/notebooks/${readersOnly.nb}/take-over`, s.people.Adm.token)).status, 200);
});

test('the erasure path (the core deleted the account) keeps shared notebooks by the same rule', async () => {
  const s = await team('Cora', { Ed: 'member' });
  const k = await notebook(s.u, s.ws, 'Kept on erasure');
  await share(s.u, k.nb, 'user', s.people.Ed.user.id, 'edit');
  const gone = await notebook(s.u, s.ws, 'Gone on erasure');
  const { deleteAccountWith } = await import('../server/accounts.ts');
  const { withAccountScope } = await import('../server/data/db.ts');
  const counts = await withAccountScope(s.u.user.id, (d) => deleteAccountWith(d, s.u.user.id, { coreErasure: true }));
  assert.ok(counts);
  assert.ok(nbExists(k.nb));
  assert.equal(grantOf(k.nb, s.people.Ed), 'manage');
  assert.ok(!nbExists(gone.nb));
  assert.equal(grantRows(gone.nb), 0);
  // Counted: the notebook nobody else could open and the user's own first notebooks, never the kept one.
  assert.ok(counts.notebooks_deleted >= 1);
  assert.equal(n('SELECT COUNT(*) AS n FROM notebooks WHERE id = ?', k.nb), 1);
});

test('a notebook cannot be shared while it holds a locked page, so a kept notebook never holds one', async () => {
  const s = await team('Lena', { Ed: 'member' });
  const k = await notebook(s.u, s.ws, 'Has a locked page');
  db.prepare('UPDATE pages SET locked_by = ? WHERE id = ?').run(s.u.user.id, k.page);
  const r = await app.call('POST', `/notebooks/${k.nb}/grants`, s.u.token, { principalKind: 'user', principalId: s.people.Ed.user.id, role: 'view' });
  assert.equal(r.status, 400);
  await del(s.u);
  assert.ok(!nbExists(k.nb), 'unshared: deleted with its locked page');
});
