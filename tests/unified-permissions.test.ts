// Unified workspaces, phase 1 (migration 029): notebook grants and task audiences over HTTP.
// Grants are made with server/grants.ts directly here (the grants API is phase 2).
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';

let app: TestApp;
let owner: TestUser, admin: TestUser, member: TestUser, other: TestUser, viewer: TestUser, outsider: TestUser;
let grants: typeof import('../server/grants.ts');
let db: typeof import('../server/db.ts').db;
before(async () => {
  app = await startTestApp();
  [owner, admin, member, other, viewer, outsider] = await Promise.all(['UwOwner', 'UwAdmin', 'UwMember', 'UwOther', 'UwViewer', 'UwOutsider'].map((n) => app.signUp(n)));
  grants = await import('../server/grants.ts');
  db = (await import('../server/db.ts')).db;
});
after(() => app.close());

let seq = 0;
async function workspace() {
  const ws = (await app.call('POST', '/workspaces', owner.token, { name: `UW ${++seq}` })).data.id as string;
  await app.call('POST', `/workspaces/${ws}/members`, owner.token, { email: admin.user.email, role: 'admin' });
  await app.call('POST', `/workspaces/${ws}/members`, owner.token, { email: member.user.email, role: 'member' });
  await app.call('POST', `/workspaces/${ws}/members`, owner.token, { email: other.user.email, role: 'member' });
  await app.call('POST', `/workspaces/${ws}/members`, owner.token, { email: viewer.user.email, role: 'viewer' });
  return ws;
}
async function notebook(ws: string, by: TestUser, visibility?: 'private' | 'shared') {
  const r = (await app.call('POST', `/workspaces/${ws}/notebooks`, by.token, { name: `NB ${++seq}`, ...(visibility ? { visibility } : {}) })).data as { id: string; sectionId: string };
  const page = (await app.call('POST', `/sections/${r.sectionId}/pages`, by.token, { title: 'Page' })).data.id as string;
  return { nb: r.id, sec: r.sectionId, page };
}
const status = async (method: string, url: string, u: TestUser, body?: unknown) => (await app.call(method, url, u.token, body)).status;
const treeHas = async (ws: string, u: TestUser, nb: string) => ((await app.call('GET', `/workspaces/${ws}/tree`, u.token)).data.notebooks as { id: string }[]).some((n) => n.id === nb);

test('a new private notebook is its creator’s alone: one Manage grant, nobody else sees it', async () => {
  const ws = await workspace();
  const f = await notebook(ws, member, 'private');
  assert.deepEqual(grants.grantsOf(f.nb), [{ principalKind: 'user', principalId: member.user.id, role: 'manage' }]);
  for (const u of [owner, admin, other, viewer]) {
    assert.equal(await treeHas(ws, u, f.nb), false);
    assert.equal(await status('GET', `/pages/${f.page}`, u), 404);
  }
  assert.equal(await treeHas(ws, member, f.nb), true);
});

test('old clients: "shared" (or nothing) means a grant to the whole workspace; owners and admins manage it', async () => {
  const ws = await workspace();
  const f = await notebook(ws, member);
  assert.deepEqual(grants.grantsOf(f.nb).map((g) => `${g.principalKind}:${g.role}`).sort(), ['user:manage', 'workspace:edit']);
  for (const u of [owner, admin, other, viewer]) assert.equal(await treeHas(ws, u, f.nb), true);
  // Edit for members, view for viewers; Manage (delete, share pages) for the creator, owners and admins only.
  assert.equal(await status('POST', `/notebooks/${f.nb}/sections`, other, { name: 'S' }), 200);
  assert.equal(await status('POST', `/notebooks/${f.nb}/sections`, viewer, { name: 'S' }), 403);
  assert.equal(await status('POST', `/pages/${f.page}/shares`, other, { userId: viewer.user.id }), 403, 'members can’t share pages any more');
  assert.equal(await status('PUT', `/pages/${f.page}/link`, other), 403);
  assert.equal(await status('DELETE', `/notebooks/${f.nb}`, other), 403, 'members can’t delete a shared notebook');
  assert.equal(await status('POST', `/pages/${f.page}/shares`, admin, { userId: viewer.user.id }), 200, 'admins manage it');
  assert.equal(await status('DELETE', `/notebooks/${f.nb}`, admin), 200);
});

test('grant levels: view reads, edit writes, manage shares and deletes; a viewer is capped at view', async () => {
  const ws = await workspace();
  const f = await notebook(ws, owner, 'private');
  grants.putGrant(f.nb, 'user', other.user.id, 'view', owner.user.id);
  assert.equal(await status('GET', `/pages/${f.page}`, other), 200);
  assert.equal(await status('POST', `/notebooks/${f.nb}/sections`, other, { name: 'S' }), 403);
  assert.equal(await status('PATCH', `/pages/${f.page}`, other, { title: 'x' }), 403);

  grants.putGrant(f.nb, 'user', other.user.id, 'edit', owner.user.id);
  assert.equal(await status('POST', `/notebooks/${f.nb}/sections`, other, { name: 'S' }), 200);
  assert.equal(await status('PATCH', `/pages/${f.page}`, other, { title: 'Edited' }), 200);
  assert.equal(await status('POST', `/pages/${f.page}/shares`, other, { userId: member.user.id }), 403);
  assert.equal(await status('DELETE', `/notebooks/${f.nb}`, other), 403);
  assert.equal((await app.call('GET', `/pages/${f.page}`, other.token)).data.canShare, false);

  grants.putGrant(f.nb, 'user', other.user.id, 'manage', owner.user.id);
  assert.equal((await app.call('GET', `/pages/${f.page}`, other.token)).data.canShare, true);
  assert.equal(await status('POST', `/pages/${f.page}/shares`, other, { userId: member.user.id }), 200);
  assert.equal(await status('PUT', `/pages/${f.page}/link`, other), 200);

  grants.putGrant(f.nb, 'user', viewer.user.id, 'manage', owner.user.id);
  assert.equal(await status('GET', `/pages/${f.page}`, viewer), 200);
  assert.equal(await status('POST', `/notebooks/${f.nb}/sections`, viewer, { name: 'S' }), 403, 'viewer capped at view');
  assert.equal(await status('POST', `/pages/${f.page}/shares`, viewer, { userId: member.user.id }), 403);
  assert.equal(await status('DELETE', `/notebooks/${f.nb}`, viewer), 403);

  assert.equal(await status('DELETE', `/notebooks/${f.nb}`, other), 200, 'Manage deletes');
});

test('a grant to a team covers its members and its subteams’ members, and nobody outside the workspace', async () => {
  const ws = await workspace();
  const team = (await app.call('POST', `/workspaces/${ws}/teams`, owner.token, { name: 'Work' })).data.id as string;
  const sub = (await app.call('POST', `/workspaces/${ws}/teams`, owner.token, { name: 'CNC', parentId: team })).data.id as string;
  await app.call('PUT', `/teams/${team}/members`, owner.token, { userIds: [member.user.id] });
  await app.call('PUT', `/teams/${sub}/members`, owner.token, { userIds: [other.user.id] });
  const f = await notebook(ws, owner, 'private');
  grants.putGrant(f.nb, 'team', team, 'edit', owner.user.id);
  assert.equal(await status('GET', `/pages/${f.page}`, member), 200);
  assert.equal(await status('GET', `/pages/${f.page}`, other), 200, 'subteam member');
  assert.equal(await status('POST', `/notebooks/${f.nb}/sections`, other, { name: 'S' }), 200);
  assert.equal(await status('GET', `/pages/${f.page}`, admin), 404, 'not in the team');
  assert.equal(await status('GET', `/pages/${f.page}`, outsider), 404);
  // A grant to the subteam doesn't reach the parent team's members.
  const g = await notebook(ws, owner, 'private');
  grants.putGrant(g.nb, 'team', sub, 'view', owner.user.id);
  assert.equal(await status('GET', `/pages/${g.page}`, other), 200);
  assert.equal(await status('GET', `/pages/${g.page}`, member), 404);
  // Off the team: access goes; team deleted: its grants go.
  await app.call('PUT', `/teams/${sub}/members`, owner.token, { userIds: [] });
  assert.equal(await status('GET', `/pages/${f.page}`, other), 404);
  await app.call('DELETE', `/teams/${team}`, owner.token);
  assert.equal(grants.grantsOf(f.nb).filter((x) => x.principalKind === 'team').length, 0);
  assert.equal(await status('GET', `/pages/${f.page}`, member), 404);
});

test('admins see every notebook’s name, creator and grants, but not the content of ones not shared with them', async () => {
  const ws = await workspace();
  const secret = await notebook(ws, member, 'private');
  const open = await notebook(ws, owner, 'shared');
  const list = await app.call('GET', `/workspaces/${ws}/notebooks/all`, admin.token);
  assert.equal(list.status, 200);
  const row = (list.data.notebooks as { id: string; name: string; createdBy: string; mine: boolean; grants: unknown[] }[]).find((n) => n.id === secret.nb)!;
  assert.ok(row && row.name.startsWith('NB') && row.createdBy === member.user.id && row.mine === false);
  assert.deepEqual(row.grants, [{ principalKind: 'user', principalId: member.user.id, role: 'manage' }]);
  assert.equal(list.data.notebooks.find((n: { id: string }) => n.id === open.nb).mine, true);
  assert.equal(JSON.stringify(list.data).includes('"title"'), false, 'no page content or titles');
  // Content stays closed.
  assert.equal(await status('GET', `/pages/${secret.page}`, admin), 404);
  assert.equal(await treeHas(ws, admin, secret.nb), false);
  assert.equal(await status('GET', `/notebooks/${secret.nb}/shares`, admin), 404);
  // Members and viewers don't get the list.
  assert.equal(await status('GET', `/workspaces/${ws}/notebooks/all`, member), 403);
  assert.equal(await status('GET', `/workspaces/${ws}/notebooks/all`, outsider), 404);
});

test('old clients’ visibility toggle and "shared with" list map onto grants', async () => {
  const ws = await workspace();
  const f = await notebook(ws, member, 'private');
  // PUT shares → Edit grants (and mirrored into notebook_shares for a rollback).
  assert.equal(await status('PUT', `/notebooks/${f.nb}/shares`, member, { userIds: [other.user.id, viewer.user.id] }), 200);
  assert.deepEqual((await app.call('GET', `/notebooks/${f.nb}/shares`, member.token)).data.userIds.sort(), [other.user.id, viewer.user.id].sort());
  assert.equal(await status('POST', `/notebooks/${f.nb}/sections`, other, { name: 'S' }), 200);
  assert.equal(await status('POST', `/notebooks/${f.nb}/sections`, viewer, { name: 'S' }), 403);
  assert.equal(db.prepare('SELECT COUNT(*) FROM notebook_shares WHERE notebook_id = ?').pluck().get(f.nb), 2);
  assert.equal(await status('PUT', `/notebooks/${f.nb}/shares`, other, { userIds: [] }), 403, 'Edit can’t change who has access');
  // Share with workspace → a workspace grant; everyone (including later members) sees it.
  assert.equal(await status('PATCH', `/notebooks/${f.nb}`, member, { visibility: 'shared' }), 200);
  assert.equal(await treeHas(ws, admin, f.nb), true);
  const tree = (await app.call('GET', `/workspaces/${ws}/tree`, admin.token)).data.notebooks.find((n: { id: string }) => n.id === f.nb);
  assert.equal(tree.visibility, 'shared');
  // Make private → back to the creator and the old list.
  assert.equal(await status('PATCH', `/notebooks/${f.nb}`, member, { visibility: 'private' }), 200);
  assert.equal(await treeHas(ws, admin, f.nb), false);
  assert.equal(await treeHas(ws, other, f.nb), true);
  assert.equal(await status('PATCH', `/notebooks/${f.nb}`, admin, { visibility: 'shared' }), 404);
  assert.equal(await status('PATCH', `/notebooks/${f.nb}`, other, { visibility: 'shared' }), 403, 'only its creator');
  // Removing someone from the list removes their grant.
  assert.equal(await status('PUT', `/notebooks/${f.nb}/shares`, member, { userIds: [viewer.user.id] }), 200);
  assert.equal(await treeHas(ws, other, f.nb), false);
});

test('leaving a workspace takes your grants; a notebook whose last manager left goes to the editors who can see it', async () => {
  const ws = await workspace();
  const f = await notebook(ws, member, 'private');
  await app.call('PUT', `/notebooks/${f.nb}/shares`, member.token, { userIds: [other.user.id] });
  const g = await notebook(ws, owner, 'private');
  grants.putGrant(g.nb, 'user', other.user.id, 'edit', owner.user.id);
  assert.equal(await status('DELETE', `/workspaces/${ws}/members/${other.user.id}`, owner), 200);
  assert.equal(db.prepare("SELECT COUNT(*) FROM notebook_grants WHERE principal_kind = 'user' AND principal_id = ? AND notebook_id IN (?, ?)").pluck().get(other.user.id, f.nb, g.nb), 0);
  // Back in: nothing comes back by itself (no "everyone" grant).
  await app.call('POST', `/workspaces/${ws}/members`, owner.token, { email: other.user.email, role: 'member' });
  assert.equal(await treeHas(ws, other, f.nb), false);
  assert.equal(await treeHas(ws, other, g.nb), false);
  // The creator leaves: the editor it was shared with takes over; admins get nothing.
  await app.call('PUT', `/notebooks/${f.nb}/shares`, member.token, { userIds: [other.user.id] });
  assert.equal(await status('DELETE', `/workspaces/${ws}/members/${member.user.id}`, member), 200);
  assert.equal(await status('DELETE', `/notebooks/${f.nb}`, other), 200, 'now Manage');
  assert.equal(await treeHas(ws, admin, f.nb), false);
});

test('standalone tasks: old clients (no audience) stay workspace-wide; private is creator + assignee; the creator decides', async () => {
  const ws = await workspace();
  const sees = async (u: TestUser, id: string) => ((await app.call('GET', `/workspaces/${ws}/tasks`, u.token)).data as { id: string }[]).some((t) => t.id === id);
  // Old clients (web before the new UI, native 1.99.x, MCP) never send an audience: the whole workspace sees it, as before 029.
  const old = (await app.call('POST', `/workspaces/${ws}/tasks`, member.token, { title: 'Old client', assigneeId: other.user.id })).data;
  assert.equal(old.audience, 'workspace');
  assert.equal(await sees(owner, old.id), true);
  assert.equal(await sees(viewer, old.id), true);
  assert.equal(db.prepare('SELECT private_owner_only FROM tasks WHERE id = ?').pluck().get(old.id), 0);
  const t = (await app.call('POST', `/workspaces/${ws}/tasks`, member.token, { title: 'Mine', assigneeId: other.user.id, audience: 'private' })).data;
  assert.equal(t.audience, 'private');
  assert.equal(await sees(member, t.id), true);
  assert.equal(await sees(other, t.id), true, 'assignee');
  assert.equal(await sees(owner, t.id), false, 'not even the owner');
  assert.equal(await status('PATCH', `/tasks/${t.id}`, admin, { title: 'x' }), 404);

  const team = (await app.call('POST', `/workspaces/${ws}/teams`, owner.token, { name: 'Shop' })).data.id as string;
  await app.call('PUT', `/teams/${team}/members`, owner.token, { userIds: [admin.user.id] });
  // An old client's team field is a label only: still everyone's.
  const label = (await app.call('POST', `/workspaces/${ws}/tasks`, member.token, { title: 'Team label', teamId: team })).data;
  assert.equal(label.audience, 'workspace', 'a team without audience stays workspace-wide (old clients)');
  assert.equal(await sees(owner, label.id), true);
  const tt = (await app.call('POST', `/workspaces/${ws}/tasks`, member.token, { title: 'Team task', teamId: team, audience: 'team' })).data;
  assert.equal(tt.audience, 'team', 'a task given a team audience goes to that team');
  assert.equal(await sees(admin, tt.id), true);
  assert.equal(await sees(owner, tt.id), false);

  assert.equal(await status('PATCH', `/tasks/${t.id}`, other, { audience: 'workspace' }), 403, 'the assignee can’t widen it');
  assert.equal(await status('PATCH', `/tasks/${t.id}`, member, { audience: 'team' }), 400, 'group needs a team');
  assert.equal(await status('PATCH', `/tasks/${t.id}`, member, { audience: 'workspace' }), 200);
  assert.equal(await sees(owner, t.id), true);
  assert.equal(await sees(viewer, t.id), true);
  assert.equal(db.prepare('SELECT private_owner_only FROM tasks WHERE id = ?').pluck().get(t.id), 0, 'older servers see it as workspace-wide');
  assert.equal(await status('PATCH', `/tasks/${t.id}`, member, { audience: 'private' }), 200);
  assert.equal(await sees(owner, t.id), false);
  assert.equal(db.prepare('SELECT private_owner_only FROM tasks WHERE id = ?').pluck().get(t.id), 1);

  // A subtask of a private standalone task is just as private; a task on a page follows the page.
  const sub = (await app.call('POST', `/workspaces/${ws}/tasks`, member.token, { title: 'Sub', parentId: t.id })).data;
  assert.equal(sub.audience, 'private');
  const f = await notebook(ws, owner);
  const onPage = (await app.call('POST', `/workspaces/${ws}/tasks`, owner.token, { title: 'On page', pageId: f.page, audience: 'private' })).data;
  assert.equal(await sees(other, onPage.id), true, 'follows its (shared) page');
  assert.equal(await status('PATCH', `/tasks/${onPage.id}`, owner, { audience: 'private' }), 400);
  assert.equal(await status('POST', `/workspaces/${ws}/tasks`, member, { title: 'Bad', audience: 'everyone' }), 400);
});

test('locked pages stay their owner’s alone under grants', async () => {
  const ws = await workspace();
  const f = await notebook(ws, member, 'private');
  db.prepare('UPDATE pages SET locked_by = ? WHERE id = ?').run(member.user.id, f.page);
  // Sharing the notebook (old clients' ways) is refused while it holds a locked page.
  assert.equal(await status('PATCH', `/notebooks/${f.nb}`, member, { visibility: 'shared' }), 400);
  assert.equal(await status('PUT', `/notebooks/${f.nb}/shares`, member, { userIds: [other.user.id] }), 400);
  // Even a grant made behind its back doesn't open someone else's locked page.
  grants.putGrant(f.nb, 'user', other.user.id, 'manage', null);
  assert.equal(await status('GET', `/pages/${f.page}`, other), 404);
  const { notebookPrivateTo } = await import('../server/locks.ts');
  assert.equal(notebookPrivateTo(f.nb, member.user.id), false, 'no longer lockable into');
});
