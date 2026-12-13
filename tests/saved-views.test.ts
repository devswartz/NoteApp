// Saved task views above workspaces (migration 037; docs/rewrite/tasks-workspaces-calendar.md §2, §4): the new
// /saved-views API, the old /workspaces/:id/task-views API over the same rows, sharing and permissions, the events,
// and bulk actions that skip what the caller can't change. Runs on both drivers.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import WS from 'ws';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import type { EventMessage, SavedTaskView, TaskView } from '../shared/types.ts';

let app: TestApp;
let owner: TestUser, admin: TestUser, member: TestUser, viewer: TestUser, stranger: TestUser;
/** Owned by `owner`: admin is an admin, member a member, viewer a viewer. */
let ws: string;
/** A second shared workspace: owner and member. */
let ws2: string;
const sockets: WS[] = [];

before(async () => {
  app = await startTestApp();
  [owner, admin, member, viewer, stranger] = await Promise.all(['SvOwner', 'SvAdmin', 'SvMember', 'SvViewer', 'SvStranger'].map((n) => app.signUp(n)));
  ws = (await app.call('POST', '/workspaces', owner.token, { name: 'Views WS' })).data.id;
  for (const [u, role] of [[admin, 'admin'], [member, 'member'], [viewer, 'viewer']] as const)
    assert.equal((await app.call('POST', `/workspaces/${ws}/members`, owner.token, { email: u.user.email, role })).status, 200);
  ws2 = (await app.call('POST', '/workspaces', owner.token, { name: 'Views WS 2' })).data.id;
  await app.call('POST', `/workspaces/${ws2}/members`, owner.token, { email: member.user.email, role: 'member' });
});
after(async () => {
  for (const s of sockets) s.terminate();
  await app.close();
});

const query = (filters: Record<string, unknown> = {}) => ({ filters: { status: 'open', ...filters }, sort: 'due', group: 'none' });
const saved = async (u: TestUser) => (await app.call<SavedTaskView[]>('GET', '/saved-views', u.token)).data;
const compat = async (u: TestUser, w: string) => (await app.call<TaskView[]>('GET', `/workspaces/${w}/task-views`, u.token)).data;
const named = <T extends { name: string }>(list: T[], name: string) => list.find((v) => v.name === name);
/** A task's status as `u` sees it in the account-wide list (open, and done in the last 30 days). */
const statusOf = async (u: TestUser, id: string) => ((await app.call('GET', '/tasks', u.token)).data as { id: string; status: string }[]).find((t) => t.id === id)?.status;

test('GET /api/health advertises saved-views', async () => {
  assert.ok(((await app.call('GET', '/health')).data.features as string[]).includes('saved-views'));
});

test('a personal view over all workspaces: in /saved-views once, and in every workspace of the old list', async () => {
  const r = await app.call<SavedTaskView>('POST', '/saved-views', member.token, { name: 'All mine', query: { ...query(), base: 'my', layout: 'calendar' }, workspaces: 'all' });
  assert.equal(r.status, 200);
  const v = r.data;
  assert.equal(v.ownerId, member.user.id);
  assert.equal(v.sharedWorkspaceId, null);
  assert.equal(v.workspaces, 'all');
  assert.equal(v.presentation, 'list');
  assert.equal(v.calendarMode, null);
  assert.equal(v.canEdit, true);
  assert.deepEqual(v.query, { filters: { status: 'open' }, sort: 'due', group: 'none', base: 'my' }, 'no layout, no filters.workspaces');
  assert.equal((await saved(member)).filter((x) => x.id === v.id).length, 1);
  for (const w of [member.wsId, ws, ws2]) {
    const old = named(await compat(member, w), 'All mine')!;
    assert.ok(old, `listed in ${w}`);
    assert.equal(old.workspaceId, w);
    assert.equal(old.shared, false);
    assert.equal(old.query.layout, 'list');
    assert.deepEqual(old.query.filters.workspaces, []);
    assert.equal(old.query.base, 'my');
  }
  // Nobody else sees it.
  assert.equal(named(await saved(owner), 'All mine'), undefined);
  assert.equal(named(await compat(owner, ws), 'All mine'), undefined);
});

test('picked workspaces: only those of the caller are kept; the old list shows the view in each picked workspace', async () => {
  const v = (await app.call<SavedTaskView>('POST', '/saved-views', member.token, { name: 'Two', query: query(), workspaces: [ws2, ws, stranger.wsId, 'no-such-ws'], presentation: 'calendar', calendarMode: 'week' })).data;
  assert.deepEqual([...(v.workspaces as string[])].sort(), [ws, ws2].sort());
  assert.equal(v.presentation, 'calendar');
  assert.equal(v.calendarMode, 'week');
  assert.ok(named(await compat(member, ws), 'Two'));
  assert.ok(named(await compat(member, ws2), 'Two'));
  assert.equal(named(await compat(member, member.wsId), 'Two'), undefined);
  assert.deepEqual([...(named(await compat(member, ws), 'Two')!.query.filters.workspaces as string[])].sort(), [ws, ws2].sort());
  assert.equal(named(await compat(member, ws), 'Two')!.query.layout, 'list', 'old clients open a calendar view as a list');
  // Bad scopes.
  for (const workspaces of [[], [stranger.wsId], 'everything', [1, 2]])
    assert.equal((await app.call('POST', '/saved-views', member.token, { name: 'Bad', query: query(), workspaces })).status, 400, JSON.stringify(workspaces));
  for (const extra of [{ presentation: 'board' }, { calendarMode: 'year' }, { query: { filters: [] } }, { name: '' }])
    assert.equal((await app.call('POST', '/saved-views', member.token, { name: 'Bad', query: query(), workspaces: 'all', ...extra })).status, 400, JSON.stringify(extra));
  // PATCH: narrow to one workspace, switch to list, rename.
  const p = await app.call<SavedTaskView>('PATCH', `/saved-views/${v.id}`, member.token, { workspaces: [ws2], presentation: 'list', name: 'One' });
  assert.equal(p.status, 200);
  assert.deepEqual(p.data.workspaces, [ws2]);
  assert.equal(p.data.presentation, 'list');
  assert.equal(p.data.calendarMode, 'week', 'the calendar mode is remembered');
  assert.equal(named(await compat(member, ws), 'One'), undefined);
  assert.ok(named(await compat(member, ws2), 'One'));
  assert.ok(p.data.updatedAt >= p.data.createdAt);
});

test('old clients: PATCH replaces only the fields they own; scope and presentation survive a whole-query rewrite', async () => {
  const v = (
    await app.call<SavedTaskView>('POST', '/saved-views', member.token, {
      name: 'Cal',
      query: { ...query({ priority: { values: ['1'], not: false } }), base: 'upcoming', showCompleted: true, order: ['a1', 'a2'] },
      workspaces: [ws, ws2],
      presentation: 'calendar',
      calendarMode: 'month',
    })
  ).data;
  // Like the Windows prototype: no base, no workspaces, no order, layout forced to list.
  const r = await app.call<TaskView>('PATCH', `/task-views/${v.id}`, member.token, { query: { filters: { status: 'any' }, sort: 'priority', group: 'due', layout: 'list' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.query.base, 'upcoming', 'base is kept when omitted');
  assert.equal(r.data.query.sort, 'priority');
  assert.equal(r.data.query.group, 'due');
  assert.deepEqual([...(r.data.query.filters.workspaces as string[])].sort(), [ws, ws2].sort(), 'scope unchanged');
  const after = named(await saved(member), 'Cal')!;
  assert.equal(after.presentation, 'calendar', 'presentation never changes through the old API');
  assert.equal(after.calendarMode, 'month');
  assert.deepEqual([...(after.workspaces as string[])].sort(), [ws, ws2].sort());
  assert.deepEqual(after.query.filters, { status: 'any' });
  assert.equal(after.query.showCompleted, undefined, 'showCompleted is the old client’s: replaced');
  assert.equal(after.query.order, undefined, 'order is the old client’s: replaced');
  // filters.workspaces, when sent, sets the scope: [] = all, a list = picked.
  await app.call('PATCH', `/task-views/${v.id}`, member.token, { query: { filters: { workspaces: [] }, sort: 'due', group: 'none' } });
  assert.equal(named(await saved(member), 'Cal')!.workspaces, 'all');
  await app.call('PATCH', `/task-views/${v.id}`, member.token, { query: { filters: { workspaces: [ws2] }, sort: 'due', group: 'none' } });
  assert.deepEqual(named(await saved(member), 'Cal')!.workspaces, [ws2]);
  // Name and position.
  const moved = await app.call<TaskView>('PATCH', `/task-views/${v.id}`, member.token, { name: 'Cal 2', position: 0.5 });
  assert.equal(moved.data.name, 'Cal 2');
  assert.equal(moved.data.position, 0.5);
  assert.equal((await app.call('PATCH', `/task-views/${v.id}`, member.token, { position: 'x' })).status, 400);
});

test('old clients: POST scopes by filters.workspaces, else the workspace it was saved in; ids are idempotent per owner', async () => {
  const legacy = (await app.call<TaskView>('POST', `/workspaces/${ws}/task-views`, member.token, { name: 'Legacy', query: query() })).data;
  assert.deepEqual(named(await saved(member), 'Legacy')!.workspaces, [ws]);
  assert.deepEqual(legacy.query.filters.workspaces, [ws]);
  await app.call('POST', `/workspaces/${ws}/task-views`, member.token, { name: 'Legacy all', query: query({ workspaces: [] }) });
  assert.equal(named(await saved(member), 'Legacy all')!.workspaces, 'all');
  await app.call('POST', `/workspaces/${ws}/task-views`, member.token, { name: 'Legacy two', query: query({ workspaces: [ws, ws2, stranger.wsId] }) });
  assert.deepEqual([...(named(await saved(member), 'Legacy two')!.workspaces as string[])].sort(), [ws, ws2].sort());
  // A client id: the same owner gets the same view back (from any workspace), anyone else a 409.
  const id = 'device-view-sv-000001';
  assert.equal((await app.call('POST', `/workspaces/${ws}/task-views`, member.token, { id, name: 'Device', query: query() })).data.id, id);
  const again = await app.call<TaskView>('POST', `/workspaces/${ws2}/task-views`, member.token, { id, name: 'Device', query: query() });
  assert.equal(again.status, 200);
  assert.equal(again.data.workspaceId, ws2);
  assert.equal((await app.call('POST', `/workspaces/${ws}/task-views`, admin.token, { id, name: 'Device', query: query() })).status, 409);
  assert.equal((await app.call('POST', '/saved-views', admin.token, { id, name: 'Device', query: query(), workspaces: 'all' })).status, 409);
  const mine = await app.call<SavedTaskView>('POST', '/saved-views', member.token, { id, name: 'Device', query: query(), workspaces: 'all' });
  assert.equal(mine.status, 200);
  assert.equal(mine.data.id, id);
  assert.equal((await saved(member)).filter((v) => v.id === id).length, 1);
  // Deleting through the old API deletes it everywhere.
  assert.equal((await app.call('DELETE', `/task-views/${legacy.id}`, member.token)).status, 200);
  assert.equal(named(await saved(member), 'Legacy'), undefined);
  assert.equal((await app.call('DELETE', `/task-views/${legacy.id}`, member.token)).status, 404);
});

test('sharing: owners/admins share in one workspace; members see it there with canEdit false; strangers never', async () => {
  const v = (await app.call<SavedTaskView>('POST', '/saved-views', admin.token, { name: 'Board', query: query(), workspaces: 'all' })).data;
  // Only an owner/admin of the target workspace can share there; a workspace you are not in is a 404.
  assert.equal((await app.call('PATCH', `/saved-views/${v.id}`, admin.token, { sharedWorkspaceId: admin.wsId + 'x' })).status, 404);
  const shared = await app.call<SavedTaskView>('PATCH', `/saved-views/${v.id}`, admin.token, { sharedWorkspaceId: ws });
  assert.equal(shared.status, 200);
  assert.equal(shared.data.sharedWorkspaceId, ws);
  assert.deepEqual(shared.data.workspaces, [ws], 'sharing narrows the scope to that workspace');
  const m = named(await saved(member), 'Board')!;
  assert.equal(m.canEdit, false);
  assert.deepEqual(m.workspaces, [ws]);
  assert.equal(named(await saved(owner), 'Board')!.canEdit, true, 'the workspace owner may change it');
  assert.equal(named(await saved(viewer), 'Board')!.canEdit, false);
  assert.equal(named(await saved(stranger), 'Board'), undefined);
  assert.ok(named(await compat(member, ws), 'Board')!.shared);
  assert.equal(named(await compat(member, ws2), 'Board'), undefined, 'a shared view belongs to its workspace only');
  // Changes: members 403, strangers 404, owners/admins of the workspace yes.
  assert.equal((await app.call('PATCH', `/saved-views/${v.id}`, member.token, { name: 'Hijack' })).status, 403);
  assert.equal((await app.call('DELETE', `/saved-views/${v.id}`, viewer.token)).status, 403);
  assert.equal((await app.call('PATCH', `/saved-views/${v.id}`, stranger.token, { name: 'Hijack' })).status, 404);
  assert.equal((await app.call('PATCH', `/saved-views/${v.id}`, owner.token, { name: 'Board 2' })).status, 200);
  assert.equal((await app.call('PATCH', `/saved-views/${v.id}`, owner.token, { workspaces: [ws2] })).status, 400, 'a shared view covers its own workspace');
  assert.equal((await app.call('PATCH', `/saved-views/${v.id}`, owner.token, { workspaces: [ws] })).status, 200);
  // Unsharing is for the view's maker; it then covers that workspace.
  assert.equal((await app.call('PATCH', `/saved-views/${v.id}`, owner.token, { sharedWorkspaceId: null })).status, 403);
  const back = await app.call<SavedTaskView>('PATCH', `/saved-views/${v.id}`, admin.token, { sharedWorkspaceId: null });
  assert.equal(back.data.sharedWorkspaceId, null);
  assert.deepEqual(back.data.workspaces, [ws]);
  assert.equal(named(await saved(member), 'Board 2'), undefined);
  // Members can't share; a personal view of someone else is a 404 for everyone else.
  const mv = (await app.call<SavedTaskView>('POST', '/saved-views', member.token, { name: 'Member view', query: query(), workspaces: [ws] })).data;
  assert.equal((await app.call('PATCH', `/saved-views/${mv.id}`, member.token, { sharedWorkspaceId: ws })).status, 403);
  assert.equal((await app.call('PATCH', `/saved-views/${mv.id}`, owner.token, { name: 'x' })).status, 404);
  assert.equal((await app.call('DELETE', `/saved-views/${mv.id}`, admin.token)).status, 404);
});

test('old clients: shared: true shares a view in its one picked workspace; several or all is a 409', async () => {
  const one = (await app.call<TaskView>('POST', `/workspaces/${ws}/task-views`, admin.token, { name: 'Old one', query: query() })).data;
  const all = (await app.call<TaskView>('POST', `/workspaces/${ws}/task-views`, admin.token, { name: 'Old all', query: query({ workspaces: [] }) })).data;
  assert.equal((await app.call('PATCH', `/task-views/${all.id}`, admin.token, { shared: true })).status, 409);
  const r = await app.call<TaskView>('PATCH', `/task-views/${one.id}`, admin.token, { shared: true });
  assert.equal(r.status, 200);
  assert.equal(r.data.shared, true);
  assert.equal(r.data.workspaceId, ws);
  assert.equal(named(await saved(member), 'Old one')!.sharedWorkspaceId, ws);
  // A member's own one-workspace view: 403 (sharing needs owner/admin), as before.
  const mine = (await app.call<TaskView>('POST', `/workspaces/${ws}/task-views`, member.token, { name: 'Member old', query: query() })).data;
  assert.equal((await app.call('PATCH', `/task-views/${mine.id}`, member.token, { shared: true })).status, 403);
  // shared: true on POST needs owner/admin.
  assert.equal((await app.call('POST', `/workspaces/${ws}/task-views`, member.token, { name: 'S', query: query(), shared: true })).status, 403);
  const s = await app.call<TaskView>('POST', `/workspaces/${ws}/task-views`, admin.token, { name: 'Old shared', query: query(), shared: true });
  assert.equal(s.data.shared, true);
  assert.equal(named(await saved(viewer), 'Old shared')!.sharedWorkspaceId, ws);
  // Unshare through the old API (owner/admin, as before): back to the admin's personal view of that workspace.
  assert.equal((await app.call('PATCH', `/task-views/${s.data.id}`, member.token, { shared: false })).status, 403);
  const off = await app.call<TaskView>('PATCH', `/task-views/${s.data.id}`, admin.token, { shared: false });
  assert.equal(off.data.shared, false);
  assert.deepEqual(named(await saved(admin), 'Old shared')!.workspaces, [ws]);
  assert.equal(named(await saved(viewer), 'Old shared'), undefined);
});

test('a shared view stays when its maker leaves; a deleted workspace takes its shared views and leaves picked ones empty', async () => {
  const leaver = await app.signUp('SvLeaver');
  const temp = (await app.call('POST', '/workspaces', owner.token, { name: 'Temp' })).data.id as string;
  await app.call('POST', `/workspaces/${temp}/members`, owner.token, { email: leaver.user.email, role: 'admin' });
  await app.call('POST', `/workspaces/${temp}/members`, owner.token, { email: member.user.email, role: 'member' });
  const v = (await app.call<SavedTaskView>('POST', '/saved-views', leaver.token, { name: 'Left behind', query: query(), workspaces: [temp] })).data;
  await app.call('PATCH', `/saved-views/${v.id}`, leaver.token, { sharedWorkspaceId: temp });
  const picked = (await app.call<SavedTaskView>('POST', '/saved-views', member.token, { name: 'Only temp', query: query(), workspaces: [temp] })).data;
  assert.equal((await app.call('DELETE', `/workspaces/${temp}/members/${leaver.user.id}`, owner.token)).status, 200);
  assert.ok(named(await saved(member), 'Left behind'), 'still listed for the members');
  assert.equal(named(await saved(leaver), 'Left behind'), undefined, 'its maker is no longer in that workspace');
  assert.equal((await app.call('PATCH', `/saved-views/${v.id}`, leaver.token, { name: 'x' })).status, 404);
  assert.equal((await app.call('PATCH', `/saved-views/${v.id}`, owner.token, { name: 'Kept' })).status, 200, 'admins there still manage it');
  // Delete the workspace: the shared view goes with it; the picked personal view stays, with an empty scope.
  assert.equal((await app.call('DELETE', `/workspaces/${temp}`, owner.token)).status, 200);
  assert.equal(named(await saved(member), 'Kept'), undefined);
  const left = named(await saved(member), 'Only temp')!;
  assert.ok(left, 'the view is kept');
  assert.equal(left.id, picked.id);
  assert.deepEqual(left.workspaces, [], 'its workspaces are gone: the app asks to pick again');
  const fixed = await app.call<SavedTaskView>('PATCH', `/saved-views/${picked.id}`, member.token, { workspaces: [ws] });
  assert.deepEqual(fixed.data.workspaces, [ws]);
});

test('the saved-views event reaches the owner, or the members for a shared view; task-views still goes out', async () => {
  const listen = (u: TestUser) =>
    new Promise<EventMessage[]>((resolve) => {
      const s = new WS(`${app.wsOrigin}/api/events`, ['noteapp.v1', `bearer.${u.token}`]);
      sockets.push(s);
      const msgs: EventMessage[] = [];
      s.on('message', (d) => {
        msgs.push(JSON.parse(String(d)));
        if (msgs.length === 1) resolve(msgs);
      });
    });
  const [m, o, st] = await Promise.all([listen(member), listen(owner), listen(stranger)]);
  const settle = () => new Promise((r) => setTimeout(r, 150));
  const v = (await app.call<SavedTaskView>('POST', '/saved-views', member.token, { name: 'Evented', query: query(), workspaces: [ws] })).data;
  await settle();
  assert.ok(m.some((e) => e.type === 'saved-views'), 'the owner hears about a personal view');
  assert.ok(m.some((e) => e.type === 'task-views' && e.workspaceId === ws), 'and the old event for its workspace');
  assert.ok(!o.some((e) => e.type === 'saved-views' || e.type === 'task-views'), 'nobody else does');
  const s = (await app.call<SavedTaskView>('POST', '/saved-views', owner.token, { name: 'Evented shared', query: query(), workspaces: [ws] })).data;
  await app.call('PATCH', `/saved-views/${s.id}`, owner.token, { sharedWorkspaceId: ws });
  await settle();
  assert.ok(m.filter((e) => e.type === 'saved-views').length >= 2, 'members hear about a shared view');
  assert.ok(o.some((e) => e.type === 'task-views' && e.workspaceId === ws));
  assert.ok(!st.some((e) => e.type === 'saved-views' || e.type === 'task-views'), 'strangers never');
  await app.call('DELETE', `/saved-views/${v.id}`, member.token);
});

test('bulk actions with partial: tasks the caller can only view are skipped and listed; without it, all or nothing', async () => {
  // member: member of ws2, viewer of a third workspace.
  const ro = (await app.call('POST', '/workspaces', owner.token, { name: 'Read only' })).data.id as string;
  await app.call('POST', `/workspaces/${ro}/members`, owner.token, { email: member.user.email, role: 'viewer' });
  const editable = (await app.call('POST', `/workspaces/${ws2}/tasks`, owner.token, { title: 'Editable' })).data.id as string;
  const viewOnly = (await app.call('POST', `/workspaces/${ro}/tasks`, owner.token, { title: 'View only' })).data.id as string;
  const strangers = (await app.call('POST', `/workspaces/${stranger.wsId}/tasks`, stranger.token, { title: 'Not yours' })).data.id as string;
  const ids = [editable, viewOnly, strangers];
  const whole = await app.call('POST', '/tasks/batch', member.token, { ids, action: 'complete' });
  assert.notEqual(whole.status, 200, 'all or nothing by default');
  assert.equal(await statusOf(member, editable), 'open');
  const r = await app.call('POST', '/tasks/batch', member.token, { ids, action: 'complete', partial: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.tasks.map((t: { id: string }) => t.id), [editable]);
  assert.deepEqual(
    r.data.skipped.map((s: { id: string; reason: string }) => [s.id, s.reason]),
    [
      [viewOnly, 'view-only'],
      [strangers, 'not-found'],
    ],
  );
  assert.equal(await statusOf(member, editable), 'done');
  assert.equal(await statusOf(owner, viewOnly), 'open');
  // set: a tag of another workspace is skipped as invalid; delete skips the view-only one.
  const tag = (await app.call('POST', `/workspaces/${ws2}/tags`, owner.token, { name: 'Bulk' })).data.id as string;
  const other = (await app.call('POST', `/workspaces/${ws}/tasks`, owner.token, { title: 'Other ws' })).data.id as string;
  const set = await app.call('POST', '/tasks/batch', member.token, { ids: [editable, other, viewOnly], action: 'set', patch: { tagIds: [tag] }, partial: true });
  assert.equal(set.status, 200, JSON.stringify(set.data));
  assert.deepEqual(set.data.tasks.map((t: { id: string }) => t.id), [editable]);
  assert.deepEqual(set.data.skipped.map((s: { reason: string }) => s.reason), ['invalid', 'view-only']);
  const del = await app.call('POST', '/tasks/batch', member.token, { ids: [editable, viewOnly], action: 'delete', partial: true });
  assert.equal(del.status, 200, JSON.stringify(del.data));
  assert.equal(del.data.trash.length, 1);
  assert.deepEqual(del.data.skipped.map((s: { id: string }) => s.id), [viewOnly]);
  assert.equal((await app.call('POST', '/tasks/batch', member.token, { ids: [viewOnly], action: 'detach', partial: true })).status, 400, 'partial is for complete, reopen, set and delete');
});
