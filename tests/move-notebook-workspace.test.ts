// Moving a notebook to another workspace (POST /notebooks/:id/move-workspace, server/data/tree/moveWorkspace.ts):
// who may, the dry run (changes nothing, reports what the move does), everything moving together (sections, pages,
// attachments, comments, tasks with subtasks), grants (members kept, others and teams removed, the workspace grant
// carried over), tasks (assignees outside the target cleared, tags matched by name), and all or nothing.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';

let app: TestApp;
let owner: TestUser, both: TestUser, onlyA: TestUser, viewerB: TestUser, editorA: TestUser;
let db: typeof import('../server/db.ts').db;
before(async () => {
  process.env.MAIL_QUIET = '1';
  app = await startTestApp();
  [owner, both, onlyA, viewerB, editorA] = await Promise.all(['MwOwner', 'MwBoth', 'MwOnlyA', 'MwViewerB', 'MwEditorA'].map((n) => app.signUp(n)));
  db = (await import('../server/db.ts')).db;
});
after(() => app.close());

let seq = 0;
async function workspace(name: string, members: [TestUser, string][]) {
  const ws = (await app.call('POST', '/workspaces', owner.token, { name: `${name} ${++seq}` })).data.id as string;
  for (const [u, role] of members) assert.equal((await app.call('POST', `/workspaces/${ws}/members`, owner.token, { email: u.user.email, role })).status, 200);
  return ws;
}

/** Workspace A (both, onlyA, editorA members), workspace B (both member, viewerB viewer), and a notebook in A. */
async function setup() {
  const a = await workspace('A', [
    [both, 'member'],
    [onlyA, 'member'],
    [editorA, 'member'],
  ]);
  const b = await workspace('B', [
    [both, 'member'],
    [viewerB, 'viewer'],
  ]);
  const nb = (await app.call('POST', `/workspaces/${a}/notebooks`, owner.token, { name: 'Plans', visibility: 'private' })).data.id as string;
  const sec = (await app.call('POST', `/notebooks/${nb}/sections`, owner.token, { name: 'S' })).data.id as string;
  const page = (await app.call('POST', `/sections/${sec}/pages`, owner.token, { title: 'Roadmap' })).data.id as string;
  return { a, b, nb, sec, page };
}

const move = (u: TestUser, nb: string, workspaceId: string, dryRun?: boolean) => app.call('POST', `/notebooks/${nb}/move-workspace`, u.token, { workspaceId, ...(dryRun ? { dryRun } : {}) });
const grant = (nb: string, principalKind: string, principalId: string, role: string) =>
  app.call('POST', `/notebooks/${nb}/grants`, owner.token, { principalKind, principalId, role });
const canOpen = async (u: TestUser, nb: string) => {
  const t = (await app.call('GET', '/tree', u.token)).data as { workspaces: { id: string; notebooks: { id: string; myRole: string }[] }[] };
  for (const w of t.workspaces) {
    const n = w.notebooks.find((x) => x.id === nb);
    if (n) return { ws: w.id, role: n.myRole };
  }
  return null;
};
const taskRow = (id: string) =>
  db.prepare('SELECT workspace_id, assignee_id, team_id, audience FROM tasks WHERE id = ?').get(id) as { workspace_id: string; assignee_id: string | null; team_id: string | null; audience: string };
const tagNames = (id: string) => (db.prepare('SELECT g.name, g.workspace_id FROM task_tags tt JOIN tags g ON g.id = tt.tag_id WHERE tt.task_id = ? ORDER BY g.name').all(id) as { name: string; workspace_id: string }[]);

test('who may move: Manage on the notebook and member or above in the target', async () => {
  const { a, b, nb } = await setup();
  await grant(nb, 'user', editorA.user.id, 'edit');
  await grant(nb, 'user', both.user.id, 'manage');

  // Edit isn't enough.
  assert.equal((await move(editorA, nb, b)).status, 403);
  // Not a member of the target: as if it didn't exist.
  const outsider = await move(owner, nb, (await app.call('GET', '/workspaces', onlyA.token)).data.find((w: { id: string }) => w.id !== a).id);
  assert.equal(outsider.status, 404);
  assert.equal(outsider.data.code, 'workspace_not_found');
  // A target that doesn't exist; the notebook's own workspace; an unknown notebook (every 404 has a code).
  assert.equal((await move(owner, nb, '00000000-0000-7000-8000-000000000000')).data.code, 'workspace_not_found');
  assert.equal((await move(owner, nb, a)).data.code, 'same_workspace');
  const unknown = await move(owner, '00000000-0000-7000-8000-000000000001', b);
  assert.deepEqual([unknown.status, unknown.data.code], [404, 'not_found']);
  assert.equal((await app.call('POST', `/notebooks/${nb}/move-workspace`, owner.token, {})).status, 400, 'workspaceId is required');

  // A viewer of the target can't move a notebook into it, even with Manage on the notebook.
  const viewerWs = await workspace('V', [[both, 'viewer']]);
  const v = await move(both, nb, viewerWs);
  assert.equal(v.status, 403);
  assert.equal((await canOpen(owner, nb))?.ws, a, 'nothing moved');

  // A member of the target with Manage on it may.
  const ok = await move(both, nb, b);
  assert.equal(ok.status, 200);
  assert.equal(ok.data.workspaceId, b);
  assert.equal((await canOpen(both, nb))?.ws, b);
});

test('the dry run reports what the move will do and changes nothing; the move then does exactly that', async () => {
  const { a, b, nb, page } = await setup();
  await grant(nb, 'user', both.user.id, 'edit'); // a member of B: kept
  await grant(nb, 'user', onlyA.user.id, 'edit'); // not in B: removed, loses access
  const team = (await app.call('POST', `/workspaces/${a}/teams`, owner.token, { name: 'Writers' })).data.id as string;
  assert.equal((await app.call('PUT', `/teams/${team}/members`, owner.token, { userIds: [editorA.user.id] })).status, 200);
  assert.equal((await grant(nb, 'team', team, 'view')).status, 200);
  assert.equal((await canOpen(editorA, nb))?.role, 'view', 'through the team');

  // Tasks: one assigned to someone outside B, one to a member of B, a subtask, tags matched by name or dropped.
  const urgentA = (await app.call('POST', `/workspaces/${a}/tags`, owner.token, { name: 'Urgent' })).data.id as string;
  const laterA = (await app.call('POST', `/workspaces/${a}/tags`, owner.token, { name: 'Later' })).data.id as string;
  const urgentB = (await app.call('POST', `/workspaces/${b}/tags`, owner.token, { name: 'urgent' })).data.id as string;
  const t1 = (await app.call('POST', `/workspaces/${a}/tasks`, owner.token, { title: 'Draft', pageId: page, assigneeId: onlyA.user.id, tagIds: [urgentA, laterA], teamId: team })).data.id as string;
  const t2 = (await app.call('POST', `/workspaces/${a}/tasks`, owner.token, { title: 'Review', pageId: page, assigneeId: both.user.id })).data.id as string;
  const sub = (await app.call('POST', `/workspaces/${a}/tasks`, owner.token, { title: 'Sub', parentId: t2 })).data.id as string;
  assert.ok(t1 && t2 && sub, 'tasks created');

  const plan = await move(owner, nb, b, true);
  assert.equal(plan.status, 200);
  assert.equal(plan.data.dryRun, true);
  assert.deepEqual(plan.data.removedAccess.map((p: { id: string }) => p.id).sort(), [editorA.user.id, onlyA.user.id].sort());
  assert.deepEqual(
    plan.data.removedGrants.map((g: { kind: string; id: string }) => `${g.kind}:${g.id}`).sort(),
    [`team:${team}`, `user:${onlyA.user.id}`].sort(),
  );
  assert.deepEqual(plan.data.unassigned.map((u: { taskId: string; userId: string; name: string }) => [u.taskId, u.userId, u.name]), [[t1, onlyA.user.id, 'MwOnlyA']]);
  assert.deepEqual(plan.data.droppedTags, ['Later']);
  assert.equal(plan.data.sharedWithWorkspace, false);
  assert.ok(plan.data.movedTasks >= 3, 'the tasks on its pages and the subtask');

  // Nothing changed.
  assert.equal((await canOpen(owner, nb))?.ws, a);
  assert.equal((await canOpen(onlyA, nb))?.role, 'edit');
  assert.equal((await canOpen(editorA, nb))?.role, 'view');
  assert.equal(taskRow(t1).workspace_id, a);
  assert.equal(taskRow(t1).assignee_id, onlyA.user.id);
  assert.deepEqual(tagNames(t1).map((t) => t.name), ['Later', 'Urgent']);

  const r = await move(owner, nb, b);
  assert.equal(r.status, 200);
  assert.equal(r.data.dryRun, false);
  const { dryRun: _d1, ...planBody } = plan.data;
  const { dryRun: _d2, ...moveBody } = r.data;
  assert.deepEqual(moveBody, planBody, 'the move did what the dry run said');

  // The notebook and its page are in B; members of B keep their access; the others lost it.
  assert.equal((await canOpen(owner, nb))?.ws, b);
  assert.equal((await canOpen(both, nb))?.role, 'edit');
  assert.equal(await canOpen(onlyA, nb), null);
  assert.equal(await canOpen(editorA, nb), null);
  assert.equal((await app.call('GET', `/pages/${page}`, owner.token)).status, 200);
  assert.equal((await app.call('GET', `/pages/${page}`, onlyA.token)).status, 404);
  const grants = (await app.call('GET', `/notebooks/${nb}/grants`, owner.token)).data;
  const kinds = grants.grants.map((g: { principalKind: string; principalId: string }) => `${g.principalKind}:${g.principalId}`);
  assert.ok(kinds.includes(`user:${both.user.id}`));
  assert.ok(!kinds.includes(`user:${onlyA.user.id}`));
  assert.ok(!kinds.some((k: string) => k.startsWith('team:')));

  // Tasks moved with it; the outsider is unassigned, the member stays; "Urgent" became B's "urgent", "Later" went.
  for (const id of [t1, t2, sub]) assert.equal(taskRow(id).workspace_id, b, `task ${id} moved`);
  assert.equal(taskRow(t1).assignee_id, null);
  assert.equal(taskRow(t1).team_id, null);
  assert.equal(taskRow(t2).assignee_id, both.user.id);
  assert.deepEqual(tagNames(t1), [{ name: 'urgent', workspace_id: b }]);
  assert.equal(urgentB.length > 0, true);
  const listed = (await app.call('GET', `/workspaces/${b}/tasks`, owner.token)).data as { id: string }[] | { tasks: { id: string }[] };
  const ids = (Array.isArray(listed) ? listed : listed.tasks).map((t) => t.id);
  assert.ok(ids.includes(t1) && ids.includes(t2), 'listed in B');

  // The activity of the target names the move.
  const act = db.prepare("SELECT summary FROM activity WHERE workspace_id = ? AND notebook_id = ? AND verb = 'moved'").all(b, nb) as { summary: string }[];
  assert.ok(act.some((x) => /Moved this notebook here from A /.test(x.summary)));
});

test('a notebook shared with the whole workspace stays shared with the whole (new) workspace', async () => {
  const { a, b, nb } = await setup();
  assert.equal((await app.call('PATCH', `/notebooks/${nb}`, owner.token, { visibility: 'shared' })).status, 200);
  assert.ok(await canOpen(onlyA, nb), 'everyone in A');
  const plan = await move(owner, nb, b, true);
  assert.equal(plan.data.sharedWithWorkspace, true);
  assert.ok(plan.data.removedAccess.some((p: { id: string }) => p.id === onlyA.user.id));
  assert.equal((await move(owner, nb, b)).status, 200);
  assert.equal(await canOpen(onlyA, nb), null);
  assert.ok(await canOpen(both, nb), 'everyone in B');
  assert.equal((await canOpen(viewerB, nb))?.role, 'view', 'a viewer of B can read it');
  const row = db.prepare("SELECT principal_id FROM notebook_grants WHERE notebook_id = ? AND principal_kind = 'workspace'").all(nb) as { principal_id: string }[];
  assert.deepEqual(row.map((r) => r.principal_id), [b]);
  assert.notEqual(a, b);
});

test('attachments and comments follow the notebook', async () => {
  const { a, b, nb, page } = await setup();
  const up = await fetch(`${app.origin}/api/workspaces/${a}/files?pageId=${page}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${owner.token}`, 'content-type': 'text/plain', 'x-filename': 'note.txt' },
    body: Buffer.from('hello'),
  });
  assert.equal(up.status, 200, await up.clone().text());
  const fileId = ((await up.json()) as { id: string }).id;
  const thread = (await app.call('POST', `/pages/${page}/comments`, owner.token, { quote: 'Roadmap', body: 'First' })).data;
  assert.equal((await move(owner, nb, b)).status, 200);
  assert.equal((db.prepare('SELECT workspace_id FROM files WHERE id = ?').get(fileId) as { workspace_id: string }).workspace_id, b);
  const threads = db.prepare('SELECT workspace_id FROM comment_threads WHERE page_id = ?').all(page) as { workspace_id: string }[];
  assert.ok(thread && threads.length > 0, 'the comment was created');
  for (const t of threads) assert.equal(t.workspace_id, b);
});

test('all or nothing: a notebook with a locked page that would stop being private stays where it is', async () => {
  // The owner's notebook, shared with a workspace where only they are a member, holds a page they locked. In B
  // the workspace grant would open it to B's members: refused, and nothing changes.
  const solo = await workspace('Solo', []);
  const b = await workspace('B', [[both, 'member']]);
  const nb = (await app.call('POST', `/workspaces/${solo}/notebooks`, owner.token, { name: 'Diary', visibility: 'shared' })).data.id as string;
  const sec = (await app.call('POST', `/notebooks/${nb}/sections`, owner.token, { name: 'S' })).data.id as string;
  const page = (await app.call('POST', `/sections/${sec}/pages`, owner.token, { title: 'Private' })).data.id as string;
  const task = (await app.call('POST', `/workspaces/${solo}/tasks`, owner.token, { title: 'Secret task', pageId: page })).data.id as string;
  if ((await app.call('GET', '/locked-notes', owner.token)).data?.hasPassword !== true)
    assert.equal((await app.call('POST', '/locked-notes/password', owner.token, { password: 'correct horse battery' })).status, 200);
  const locked = await app.call('POST', `/pages/${page}/lock`, owner.token);
  assert.equal(locked.status, 200, JSON.stringify(locked.data));

  const r = await move(owner, nb, b);
  assert.equal(r.status, 400);
  assert.equal(r.data.code, 'not_private');
  // Nothing moved: not the notebook, its grants, or its tasks.
  assert.equal((db.prepare('SELECT workspace_id FROM notebooks WHERE id = ?').get(nb) as { workspace_id: string }).workspace_id, solo);
  assert.equal(taskRow(task).workspace_id, solo);
  const ws = db.prepare("SELECT principal_id FROM notebook_grants WHERE notebook_id = ? AND principal_kind = 'workspace'").all(nb) as { principal_id: string }[];
  assert.deepEqual(ws.map((g) => g.principal_id), [solo]);
  // The dry run says the same, also without changing anything.
  assert.equal((await move(owner, nb, b, true)).data.code, 'not_private');

  // Into a workspace where it stays theirs alone, it may move.
  const solo2 = await workspace('Solo2', []);
  assert.equal((await move(owner, nb, solo2)).status, 200);
  assert.equal(taskRow(task).workspace_id, solo2);
});
