// Unified workspaces, phase 2: the account-wide calls (GET /tree, /tasks, /tasks/completed, /search), the notebook
// grants API, admin take-over, invite grants and the /api/health flag. Permission focus: nothing crosses from one
// workspace or one user to another, and admins get names (never content) of notebooks they weren't given.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';

let app: TestApp;
let owner: TestUser, admin: TestUser, member: TestUser, other: TestUser, viewer: TestUser, stranger: TestUser;
let db: typeof import('../server/db.ts').db;
before(async () => {
  app = await startTestApp();
  [owner, admin, member, other, viewer, stranger] = await Promise.all(['P2Owner', 'P2Admin', 'P2Member', 'P2Other', 'P2Viewer', 'P2Stranger'].map((n) => app.signUp(n)));
  db = (await import('../server/db.ts')).db;
});
after(() => app.close());

let seq = 0;
async function workspace() {
  const ws = (await app.call('POST', '/workspaces', owner.token, { name: `P2 ${++seq}` })).data.id as string;
  await app.call('POST', `/workspaces/${ws}/members`, owner.token, { email: admin.user.email, role: 'admin' });
  await app.call('POST', `/workspaces/${ws}/members`, owner.token, { email: member.user.email, role: 'member' });
  await app.call('POST', `/workspaces/${ws}/members`, owner.token, { email: other.user.email, role: 'member' });
  await app.call('POST', `/workspaces/${ws}/members`, owner.token, { email: viewer.user.email, role: 'viewer' });
  return ws;
}
async function notebook(ws: string, by: TestUser, visibility: 'private' | 'shared' = 'private', title = 'Page') {
  const name = `NB ${++seq}`;
  const r = (await app.call('POST', `/workspaces/${ws}/notebooks`, by.token, { name, visibility })).data as { id: string; sectionId: string };
  const page = (await app.call('POST', `/sections/${r.sectionId}/pages`, by.token, { title })).data.id as string;
  return { nb: r.id, sec: r.sectionId, page, name };
}
type Tree = {
  defaultWorkspaceId: string | null;
  workspaces: { id: string; role: string; isDefault: boolean; notebooks: { id: string; myRole: string; onlyMe: boolean; workspaceId: string }[]; otherNotebooks?: Record<string, unknown>[] }[];
  sections: { id: string; notebookId: string }[];
  pages: { id: string; sectionId: string; title: string }[];
};
const tree = async (u: TestUser) => (await app.call<Tree>('GET', '/tree', u.token)).data;
const allNotebookIds = (t: Tree) => t.workspaces.flatMap((w) => w.notebooks.map((n) => n.id));
const st = async (method: string, url: string, u: TestUser | null, body?: unknown) => (await app.call(method, url, u?.token, body)).status;
const grant = (u: TestUser, role: string) => ({ principalKind: 'user', principalId: u.user.id, role });

// ───────────── /api/health ─────────────

test('health announces the "unified" feature', async () => {
  const r = await app.call('GET', '/health');
  assert.equal(r.status, 200);
  assert.ok((r.data.features as string[]).includes('unified'));
});

// ───────────── GET /tree ─────────────

test('GET /tree: every workspace at once, grouped, with myRole and onlyMe; nothing from other users or workspaces', async () => {
  const ws = await workspace();
  const mine = await notebook(member.wsId, member, 'private', 'Personal page');
  const shared = await notebook(ws, owner, 'shared', 'Shared page');
  const priv = await notebook(ws, owner, 'private', 'Owner secret');
  const strangers = await notebook(stranger.wsId, stranger, 'private', 'Stranger page');

  const t = await tree(member);
  assert.deepEqual(t.workspaces.map((w) => w.id).sort(), [member.wsId, ws].sort(), 'exactly the workspaces the member is in');
  const personal = t.workspaces.find((w) => w.id === member.wsId)!;
  const work = t.workspaces.find((w) => w.id === ws)!;
  assert.ok(personal.notebooks.some((n) => n.id === mine.nb && n.myRole === 'manage' && n.onlyMe));
  const sh = work.notebooks.find((n) => n.id === shared.nb)!;
  assert.equal(sh.myRole, 'edit');
  assert.equal(sh.onlyMe, false);
  assert.equal(sh.workspaceId, ws);
  assert.ok(!allNotebookIds(t).includes(priv.nb), 'not the owner’s private notebook');
  assert.ok(!allNotebookIds(t).includes(strangers.nb), 'nothing from a workspace the member is not in');
  assert.ok(!t.pages.some((p) => p.id === priv.page || p.id === strangers.page));
  assert.ok(t.pages.some((p) => p.id === shared.page) && t.pages.some((p) => p.id === mine.page));
  assert.equal(work.otherNotebooks, undefined, 'members get no list of other notebooks');
  assert.equal(t.defaultWorkspaceId, member.wsId);
  assert.ok(personal.isDefault && !work.isDefault);

  // A viewer: View, capped.
  const tv = await tree(viewer);
  assert.equal(tv.workspaces.find((w) => w.id === ws)!.notebooks.find((n) => n.id === shared.nb)!.myRole, 'view');
});

test('GET /tree: admins see names and owners of notebooks not shared with them, never their sections or pages (decision 3)', async () => {
  const ws = await workspace();
  const priv = await notebook(ws, member, 'private', 'Member secret');
  for (const u of [admin, owner]) {
    const t = await tree(u);
    const w = t.workspaces.find((x) => x.id === ws)!;
    assert.ok(!w.notebooks.some((n) => n.id === priv.nb), 'not among their notebooks');
    const o = w.otherNotebooks!.find((n) => n.id === priv.nb)!;
    assert.ok(o, 'listed by name');
    assert.deepEqual(Object.keys(o).sort(), ['color', 'createdBy', 'createdByName', 'id', 'name']);
    assert.equal(o.createdBy, member.user.id);
    assert.ok(!t.sections.some((s) => s.notebookId === priv.nb), 'no sections');
    assert.ok(!t.pages.some((p) => p.id === priv.page), 'no pages');
    assert.equal(await st('GET', `/pages/${priv.page}`, u), 404, 'and no content');
  }
  // The admin list in another workspace never shows up: the stranger is in none of these.
  assert.ok(!(await tree(stranger)).workspaces.some((w) => w.id === ws));
});

test('old shapes are unchanged: GET /workspaces is a list, /workspaces/:id/tree keeps its keys', async () => {
  const ws = await workspace();
  const r = await app.call('GET', '/workspaces', member.token);
  assert.ok(Array.isArray(r.data));
  assert.ok(r.data.every((w: Record<string, unknown>) => typeof w.id === 'string' && typeof w.role === 'string' && typeof w.isDefault === 'boolean'));
  const t = await app.call('GET', `/workspaces/${ws}/tree`, member.token);
  assert.deepEqual(Object.keys(t.data).sort(), ['notebooks', 'pages', 'sections', 'trashedPages']);
});

test('PATCH /me defaultWorkspaceId: only one of your workspaces', async () => {
  const ws = await workspace();
  assert.equal(await st('PATCH', '/me', other, { defaultWorkspaceId: stranger.wsId }), 404);
  assert.equal(await st('PATCH', '/me', other, { defaultWorkspaceId: ws }), 200);
  assert.equal((await tree(other)).defaultWorkspaceId, ws);
  assert.equal(await st('PATCH', '/me', other, { defaultWorkspaceId: other.wsId }), 200);
});

// ───────────── GET /tasks, /tasks/completed, /search ─────────────

test('GET /tasks: one list across workspaces, ?workspace= filter, audiences respected, no cross-user leaks', async () => {
  const ws = await workspace();
  const team = (await app.call('POST', `/workspaces/${ws}/teams`, owner.token, { name: 'Shop', memberIds: [member.user.id] })).data.id as string;
  const t = async (u: TestUser, wsId: string, body: Record<string, unknown>) => (await app.call('POST', `/workspaces/${wsId}/tasks`, u.token, body)).data.id as string;
  const personal = await t(member, member.wsId, { title: 'Personal errand', audience: 'private' });
  const everyone = await t(owner, ws, { title: 'For everyone', audience: 'workspace' });
  const ownerPrivate = await t(owner, ws, { title: 'Owner private', audience: 'private' });
  const teamTask = await t(owner, ws, { title: 'Team task', teamId: team, audience: 'team' });
  const assigned = await t(owner, ws, { title: 'Assigned to member', assigneeId: member.user.id, audience: 'private' });
  const priv = await notebook(ws, owner, 'private');
  const onPrivatePage = await t(owner, ws, { title: 'On private page', pageId: priv.page });
  const strangerTask = await t(stranger, stranger.wsId, { title: 'Stranger task', audience: 'workspace' });

  const ids = async (u: TestUser, q = '') => ((await app.call('GET', `/tasks${q}`, u.token)).data as { id: string }[]).map((x) => x.id);
  const m = await ids(member);
  for (const id of [personal, everyone, teamTask, assigned]) assert.ok(m.includes(id), `member sees ${id}`);
  for (const id of [ownerPrivate, onPrivatePage, strangerTask]) assert.ok(!m.includes(id), `member does not see ${id}`);

  const o = await ids(other);
  assert.ok(o.includes(everyone));
  for (const id of [personal, teamTask, assigned, ownerPrivate, onPrivatePage, strangerTask]) assert.ok(!o.includes(id), `other does not see ${id}`);

  const onlyWork = await ids(member, `?workspace=${ws}`);
  assert.ok(onlyWork.includes(everyone) && !onlyWork.includes(personal), 'filter to one workspace');
  const both = await ids(member, `?workspace=${ws},${member.wsId}`);
  assert.ok(both.includes(everyone) && both.includes(personal));
  assert.equal(await st('GET', `/tasks?workspace=${stranger.wsId}`, member), 404, 'a workspace you are not in');
  assert.equal(await st('GET', `/tasks?workspace=${ws},${stranger.wsId}`, member), 404);
  assert.equal(await st('GET', '/tasks', null), 401);

  // Completed, across workspaces.
  await app.call('PATCH', `/tasks/${personal}`, member.token, { status: 'done' });
  await app.call('PATCH', `/tasks/${ownerPrivate}`, owner.token, { status: 'done' });
  const done = ((await app.call('GET', '/tasks/completed', member.token)).data as { id: string }[]).map((x) => x.id);
  assert.ok(done.includes(personal) && !done.includes(ownerPrivate));
  assert.equal(((await app.call('GET', `/tasks/completed?workspace=${ws}`, member.token)).data as { id: string }[]).some((x) => x.id === personal), false);
  assert.equal(await st('GET', `/tasks/completed?workspace=${stranger.wsId}`, member), 404);
});

test('GET /search: across workspaces, filterable, only what the caller can see', async () => {
  const ws = await workspace();
  const word = `zebrafish${Date.now()}`;
  const a = await notebook(member.wsId, member, 'private', `${word} personal`);
  const b = await notebook(ws, owner, 'shared', `${word} shared`);
  const c = await notebook(ws, owner, 'private', `${word} secret`);
  const d = await notebook(stranger.wsId, stranger, 'private', `${word} stranger`);
  const hits = async (u: TestUser, q = '') => ((await app.call('GET', `/search?q=${word}${q}`, u.token)).data.pages as { id: string; workspaceId: string }[]);
  const h = await hits(member);
  assert.deepEqual(h.map((x) => x.id).sort(), [a.page, b.page].sort());
  assert.equal(h.find((x) => x.id === b.page)!.workspaceId, ws);
  assert.deepEqual((await hits(member, `&workspace=${ws}`)).map((x) => x.id), [b.page]);
  assert.ok((await hits(owner)).some((x) => x.id === c.page));
  assert.ok(!(await hits(owner)).some((x) => x.id === d.page || x.id === a.page));
  assert.equal(await st('GET', `/search?q=${word}&workspace=${stranger.wsId}`, member), 404);
});

// ───────────── Notebook grants API ─────────────

test('grants API: only Manage holders read or change grants; strangers get 404', async () => {
  const ws = await workspace();
  const f = await notebook(ws, owner, 'private');
  await app.call('POST', `/notebooks/${f.nb}/grants`, owner.token, grant(other, 'edit'));
  const r = await app.call('GET', `/notebooks/${f.nb}/grants`, owner.token);
  assert.equal(r.status, 200);
  assert.deepEqual(
    r.data.grants.map((g: { principalKind: string; principalId: string; role: string; name: string }) => `${g.principalKind}:${g.principalId}:${g.role}:${g.name}`).sort(),
    [`user:${other.user.id}:edit:P2Other`, `user:${owner.user.id}:manage:P2Owner`].sort(),
  );
  assert.equal(await st('GET', `/notebooks/${f.nb}/grants`, other), 403, 'edit is not manage');
  assert.equal(await st('PUT', `/notebooks/${f.nb}/grants`, other, { grants: [grant(other, 'manage')] }), 403);
  assert.equal(await st('POST', `/notebooks/${f.nb}/grants`, other, grant(member, 'edit')), 403);
  assert.equal(await st('DELETE', `/notebooks/${f.nb}/grants/user/${owner.user.id}`, other), 403);
  for (const u of [admin, member, viewer, stranger]) {
    assert.equal(await st('GET', `/notebooks/${f.nb}/grants`, u), 404, 'no grant: the notebook does not exist for them, admins included');
    assert.equal(await st('POST', `/notebooks/${f.nb}/grants`, u, grant(u, 'manage')), 404);
  }
  assert.equal(await st('GET', `/notebooks/${f.nb}/grants`, null), 401);
});

test('grants API: add, change and remove; access follows; visibility flag follows for old clients', async () => {
  const ws = await workspace();
  const f = await notebook(ws, owner, 'private');
  assert.equal(await st('GET', `/pages/${f.page}`, member), 404);
  let r = await app.call('POST', `/notebooks/${f.nb}/grants`, owner.token, grant(member, 'view'));
  assert.equal(r.status, 200);
  assert.equal(r.data.visibility, 'private', 'personal grants keep it private for old clients');
  assert.equal(await st('GET', `/pages/${f.page}`, member), 200);
  assert.equal(await st('PATCH', `/pages/${f.page}`, member, { title: 'x' }), 403);
  r = await app.call('POST', `/notebooks/${f.nb}/grants`, owner.token, grant(member, 'edit'));
  assert.equal(await st('PATCH', `/pages/${f.page}`, member, { title: 'Edited' }), 200);
  // The whole workspace.
  r = await app.call('POST', `/notebooks/${f.nb}/grants`, owner.token, { principalKind: 'workspace', principalId: ws, role: 'view' });
  assert.equal(r.data.visibility, 'shared');
  assert.equal(await st('GET', `/pages/${f.page}`, other), 200);
  r = await app.call('DELETE', `/notebooks/${f.nb}/grants/workspace/${ws}`, owner.token);
  assert.equal(r.status, 200);
  assert.equal(r.data.visibility, 'private');
  assert.equal(await st('GET', `/pages/${f.page}`, other), 404);
  // Remove the member.
  assert.equal(await st('DELETE', `/notebooks/${f.nb}/grants/user/${member.user.id}`, owner), 200);
  assert.equal(await st('GET', `/pages/${f.page}`, member), 404);
  assert.equal(await st('DELETE', `/notebooks/${f.nb}/grants/user/${member.user.id}`, owner), 404, 'no such grant');
  // PUT replaces everything.
  r = await app.call('PUT', `/notebooks/${f.nb}/grants`, owner.token, { grants: [grant(owner, 'manage'), grant(other, 'manage')] });
  assert.equal(r.status, 200);
  assert.equal(r.data.grants.length, 2);
  assert.equal(await st('DELETE', `/notebooks/${f.nb}`, other), 200, 'a second manager may delete it');
});

test('grants API: Teams (and their subteams) get access through a team grant', async () => {
  const ws = await workspace();
  const parent = (await app.call('POST', `/workspaces/${ws}/teams`, owner.token, { name: 'Work', memberIds: [] })).data.id as string;
  await app.call('POST', `/workspaces/${ws}/teams`, owner.token, { name: 'CNC', parentId: parent, memberIds: [member.user.id] });
  const f = await notebook(ws, owner, 'private');
  assert.equal(await st('POST', `/notebooks/${f.nb}/grants`, owner, { principalKind: 'team', principalId: parent, role: 'edit' }), 200);
  assert.equal(await st('GET', `/pages/${f.page}`, member), 200, 'a subteam member');
  assert.equal(await st('GET', `/pages/${f.page}`, other), 404, 'not in the team');
  const t = await tree(member);
  assert.equal(t.workspaces.find((w) => w.id === ws)!.notebooks.find((n) => n.id === f.nb)!.myRole, 'edit');
});

test('grants API: refuses principals from outside the notebook’s workspace (no cross-workspace grants)', async () => {
  const ws = await workspace();
  const otherWsTeam = (await app.call('POST', `/workspaces/${owner.wsId}/teams`, owner.token, { name: 'Elsewhere' })).data.id as string;
  const f = await notebook(ws, owner, 'private');
  const bad = [
    grant(stranger, 'view'),
    { principalKind: 'user', principalId: 'no-such-user', role: 'view' },
    { principalKind: 'team', principalId: otherWsTeam, role: 'view' },
    { principalKind: 'workspace', principalId: owner.wsId, role: 'view' },
    { principalKind: 'group', principalId: ws, role: 'view' },
    { principalKind: 'user', principalId: member.user.id, role: 'owner' },
  ];
  for (const g of bad) assert.equal(await st('POST', `/notebooks/${f.nb}/grants`, owner, g), 400, JSON.stringify(g));
  assert.equal(await st('GET', `/pages/${f.page}`, stranger), 404);
  assert.equal(await st('PUT', `/notebooks/${f.nb}/grants`, owner, { grants: 'nope' }), 400);
});

test('grants API: a notebook always keeps a manager (last-manager protection)', async () => {
  const ws = await workspace();
  const f = await notebook(ws, owner, 'private');
  let r = await app.call('DELETE', `/notebooks/${f.nb}/grants/user/${owner.user.id}`, owner.token);
  assert.equal(r.status, 400);
  assert.equal(r.data.code, 'last_manager');
  r = await app.call('POST', `/notebooks/${f.nb}/grants`, owner.token, grant(owner, 'edit'));
  assert.equal(r.status, 400, 'demoting yourself as the last manager');
  r = await app.call('PUT', `/notebooks/${f.nb}/grants`, owner.token, { grants: [grant(viewer, 'manage')] });
  assert.equal(r.status, 400, 'a viewer can’t be the only manager (capped at view)');
  r = await app.call('PUT', `/notebooks/${f.nb}/grants`, owner.token, { grants: [{ principalKind: 'workspace', principalId: ws, role: 'manage' }] });
  assert.equal(r.status, 400, 'a workspace grant alone is not a manager');
  // Hand over, then leave.
  r = await app.call('PUT', `/notebooks/${f.nb}/grants`, owner.token, { grants: [grant(member, 'manage')] });
  assert.equal(r.status, 200);
  assert.equal(await st('GET', `/pages/${f.page}`, owner), 404, 'the owner gave it away');
  assert.equal(await st('GET', `/notebooks/${f.nb}/grants`, member), 200);
});

test('grants API: a notebook holding a locked page can’t be shared', async () => {
  const ws = await workspace();
  const f = await notebook(ws, owner, 'private');
  db.prepare('UPDATE pages SET locked_by = ? WHERE id = ?').run(owner.user.id, f.page);
  const r = await app.call('POST', `/notebooks/${f.nb}/grants`, owner.token, grant(member, 'view'));
  assert.equal(r.status, 400);
  assert.equal(r.data.code, 'has_locked_page');
  db.prepare('UPDATE pages SET locked_by = NULL WHERE id = ?').run(f.page);
});

// ───────────── Take-over ─────────────

test('take-over: admins only, and only for a notebook nobody can manage any more', async () => {
  const ws = await workspace();
  const f = await notebook(ws, member, 'private');
  assert.equal(await st('POST', `/notebooks/${f.nb}/take-over`, admin), 409, 'its creator still manages it');
  assert.equal(await st('POST', `/notebooks/${f.nb}/take-over`, other), 403);
  assert.equal(await st('POST', `/notebooks/${f.nb}/take-over`, stranger), 404);
  assert.equal(await st('GET', `/pages/${f.page}`, admin), 404);
  // The creator leaves: nobody is left to manage it.
  assert.equal(await st('DELETE', `/workspaces/${ws}/members/${member.user.id}`, owner), 200);
  assert.equal(await st('POST', `/notebooks/${f.nb}/take-over`, other), 403, 'members can’t');
  const r = await app.call('POST', `/notebooks/${f.nb}/take-over`, admin.token);
  assert.equal(r.status, 200);
  assert.equal(await st('GET', `/pages/${f.page}`, admin), 200);
  assert.equal(await st('POST', `/notebooks/${f.nb}/take-over`, owner), 409, 'now someone manages it again');
  const act = (await app.call('GET', `/workspaces/${ws}/activity`, admin.token)).data as { verb: string; targetId: string }[];
  assert.ok(act.some((a) => a.verb === 'took-over' && a.targetId === f.nb), 'logged in Activity');
});

// ───────────── Invite grants ─────────────

test('invites can give Teams and notebooks; only notebooks the inviter manages', async () => {
  const ws = (await app.call('POST', '/workspaces', owner.token, { name: `Inv ${++seq}` })).data.id as string;
  await app.call('POST', `/workspaces/${ws}/members`, owner.token, { email: admin.user.email, role: 'admin' });
  const team = (await app.call('POST', `/workspaces/${ws}/teams`, owner.token, { name: 'Machine shop' })).data.id as string;
  const f = await notebook(ws, owner, 'private');
  const adminsNb = await notebook(ws, admin, 'private');
  // The owner can't give the admin's private notebook (it doesn't exist for them: the same 400 as a bad id), nor one
  // they can only edit.
  assert.equal(await st('POST', `/workspaces/${ws}/members`, owner, { email: member.user.email, notebooks: [{ id: adminsNb.nb, role: 'view' }] }), 400);
  await app.call('POST', `/notebooks/${adminsNb.nb}/grants`, admin.token, grant(owner, 'edit'));
  assert.equal(await st('POST', `/workspaces/${ws}/members`, owner, { email: member.user.email, notebooks: [{ id: adminsNb.nb, role: 'view' }] }), 403);
  assert.equal(await st('POST', `/workspaces/${ws}/members`, owner, { email: member.user.email, notebooks: [{ id: stranger.wsId, role: 'view' }] }), 400);
  assert.equal(await st('POST', `/workspaces/${ws}/members`, owner, { email: member.user.email, teamIds: ['nope'] }), 400);
  // Existing user: added at once, with the team and the notebook.
  const r = await app.call('POST', `/workspaces/${ws}/members`, owner.token, { email: member.user.email, teamIds: [team], notebooks: [{ id: f.nb, role: 'edit' }] });
  assert.equal(r.data.status, 'added');
  assert.equal(await st('PATCH', `/pages/${f.page}`, member, { title: 'Hi' }), 200);
  assert.ok(db.prepare('SELECT 1 FROM team_members WHERE team_id = ? AND user_id = ?').get(team, member.user.id));
  assert.equal(await st('GET', `/pages/${adminsNb.page}`, member), 404);

  // Someone without an account: stored on the invite, applied when they join (here: at sign-up, mail being off).
  const email = `p2-invitee-${Date.now()}@example.com`;
  const inv = await app.call('POST', `/workspaces/${ws}/members`, owner.token, { email, role: 'member', teamIds: [team], notebooks: [{ id: f.nb, role: 'view' }] });
  assert.equal(inv.data.status, 'invited');
  assert.ok(db.prepare('SELECT grants FROM workspace_invites WHERE workspace_id = ? AND email = ?').pluck().get(ws, email));
  const newbie = await app.signUp('P2Newbie', email);
  assert.equal(await st('GET', `/pages/${f.page}`, newbie), 200);
  assert.equal(await st('PATCH', `/pages/${f.page}`, newbie, { title: 'x' }), 403, 'view, as the invite said');
  assert.ok(db.prepare('SELECT 1 FROM team_members WHERE team_id = ? AND user_id = ?').get(team, newbie.user.id));

  // The invite link (POST /invites/:token/accept) applies them too.
  const { upsertInvite } = await import('../server/workspaces.ts');
  const token = await upsertInvite(ws, other.user.email, 'member', owner.user.id, JSON.stringify({ teamIds: [team], notebooks: [{ id: f.nb, role: 'edit' }] }));
  assert.equal(await st('GET', `/pages/${f.page}`, other), 404, 'nothing before accepting');
  assert.equal(await st('POST', `/invites/${token}/accept`, other), 200);
  assert.equal(await st('PATCH', `/pages/${f.page}`, other, { title: 'Edited by other' }), 200);
  assert.ok(db.prepare('SELECT 1 FROM team_members WHERE team_id = ? AND user_id = ?').get(team, other.user.id));
  // Resending keeps what the invite gives.
  const email2 = `p2-resend-${Date.now()}@example.com`;
  await app.call('POST', `/workspaces/${ws}/members`, owner.token, { email: email2, teamIds: [team] });
  await app.call('POST', `/workspaces/${ws}/invites/${encodeURIComponent(email2)}/resend`, owner.token);
  assert.ok(db.prepare('SELECT grants FROM workspace_invites WHERE workspace_id = ? AND email = ?').pluck().get(ws, email2));
});

// ───────────── The grants event ─────────────

test('a grants change sends a "grants" event to the people whose access changed, and nobody else', async () => {
  const { WebSocket } = await import('ws');
  const ws = await workspace();
  const f = await notebook(ws, owner, 'private');
  const listen = async (u: TestUser) => {
    const sock = new WebSocket(`${app.wsOrigin}/api/events`, ['noteapp.v1', `bearer.${u.token}`]);
    const got: { type: string; notebookId?: string }[] = [];
    sock.on('message', (d) => got.push(JSON.parse(String(d))));
    await new Promise((r) => sock.once('open', r));
    return { sock, got };
  };
  const m = await listen(member);
  const o = await listen(other);
  await app.call('POST', `/notebooks/${f.nb}/grants`, owner.token, grant(member, 'view'));
  const deadline = Date.now() + 3000;
  while (!m.got.some((e) => e.type === 'grants') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  assert.ok(m.got.some((e) => e.type === 'grants' && e.notebookId === f.nb), 'the new holder is told');
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(!o.got.some((e) => e.type === 'grants'), 'someone whose access did not change is not');
  m.sock.close();
  o.sock.close();
});
