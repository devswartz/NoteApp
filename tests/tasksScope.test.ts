// Tasks across workspaces, account-level saved views and Calendar inside Tasks (docs/rewrite/tasks-workspaces-calendar.md
// §2, §4, §5): the pure rules in src/pages/tasks/{scope,presentation,savedViewsCore}.ts, group-by-team by name
// (src/lib/taskViews.ts) and the stored-sidebar migration (src/components/shell/sidebarState.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assignableAcross,
  carryGroupValues,
  expandByName,
  expandFilters,
  mergeByName,
  pageGrantEdits,
  quickAddTarget,
  selectedWorkspaces,
  splitEditable,
  tagPlan,
  toggleNamed,
  unionById,
} from '../src/pages/tasks/scope.ts';
import { calendarModeOf, fromOldCalendar, presentationDiffers, presentationOf, setPresentationParams } from '../src/pages/tasks/presentation.ts';
import { chipsDiffer, fromAccountView, savedViewPath, scopeOfChips, viewGroups, type SavedView } from '../src/pages/tasks/savedViewsCore.ts';
import { accountQueryOf, viewDefaults } from '../src/pages/tasks/viewSetup.ts';
import { DEFAULT_FILTERS, applyFilters, groupBy } from '../src/lib/taskViews.ts';
import { migrateCalendar, migrateLists } from '../src/components/shell/sidebarState.ts';
import type { Task, Team, Tree } from '../shared/types.ts';

const tag = (id: string, name: string, color = '#111111') => ({ id, name, color });

test('selected workspaces: the filter (still a member), else all, in the user order', () => {
  assert.deepEqual(selectedWorkspaces([], ['a', 'b', 'c']), ['a', 'b', 'c']);
  assert.deepEqual(selectedWorkspaces(['c', 'a'], ['a', 'b', 'c']), ['a', 'c'], 'kept in the user order');
  assert.deepEqual(selectedWorkspaces(['gone'], ['a', 'b']), ['a', 'b'], 'a filter of left workspaces is all');
});

test('tags merge by name: case-insensitive, trimmed, the first workspace’s colour, every id', () => {
  const merged = mergeByName([
    { wsId: 'w1', items: [tag('t1', 'Urgent', '#ff0000'), tag('t2', 'Home')] },
    { wsId: 'w2', items: [tag('t3', ' urgent ', '#00ff00'), tag('t4', 'Work')] },
  ]);
  assert.deepEqual(merged.map((m) => m.name), ['Urgent', 'Home', 'Work']);
  const urgent = merged[0];
  assert.deepEqual(urgent.ids, ['t1', 't3']);
  assert.equal(urgent.color, '#ff0000', 'one colour: the first workspace’s');
  assert.deepEqual(urgent.byWs, { w1: 't1', w2: 't3' });
});

test('matching expands a stored tag or team id to every id with that name; unknown ids stay', () => {
  const items = [tag('t1', 'Urgent'), tag('t3', 'URGENT'), tag('t4', 'Work')];
  assert.deepEqual(expandByName(['t1'], items).sort(), ['t1', 't3']);
  assert.deepEqual(expandByName(['old'], items), ['old'], 'an id from a workspace not shown now is kept');
  assert.deepEqual(expandByName([], items), []);
  const f = expandFilters({ ...DEFAULT_FILTERS, tagsAny: ['t3'], teamId: { values: ['k1'], not: false } }, items, [tag('k1', 'Staff'), tag('k2', 'staff')]);
  assert.deepEqual(f.tagsAny.sort(), ['t1', 't3']);
  assert.deepEqual(f.teamId.values.sort(), ['k1', 'k2']);
  // A workspace added later matches the same stored pick.
  const task = (id: string, workspaceId: string, tagIds: string[]): Task => ({ ...baseTask, id, workspaceId, tagIds });
  const list = [task('a', 'w1', ['t1']), task('b', 'w2', ['t3']), task('c', 'w2', ['t4'])];
  const hits = applyFilters(list, expandFilters({ ...DEFAULT_FILTERS, tagsAny: ['t1'] }, items, []), 'me', emptyTree);
  assert.deepEqual(hits.map((x) => x.id), ['a', 'b']);
});

test('a subteam goes by its full label: filtering and adding in its group keep same-named subteams apart', () => {
  const teams = [
    { id: 'staff', name: 'Staff', parentId: null },
    { id: 'staffMusic', name: 'Music', parentId: 'staff' },
    { id: 'youth', name: 'Youth', parentId: null },
    { id: 'youthMusic', name: 'Music', parentId: 'youth' },
    { id: 'youth2', name: 'youth', parentId: null }, // another workspace's
    { id: 'youthMusic2', name: 'MUSIC', parentId: 'youth2' },
  ];
  const picked = (id: string) => expandFilters({ ...DEFAULT_FILTERS, teamId: { values: [id], not: false } }, [], teams).teamId.values.sort();
  assert.deepEqual(picked('youthMusic'), ['youthMusic', 'youthMusic2'], 'also the one of another workspace, never Staff › Music');
  assert.deepEqual(picked('staffMusic'), ['staffMusic']);
  assert.deepEqual(picked('gone'), ['gone'], 'a saved view keeps a team that is not shown now');
  const target = { teams: teams.slice(0, 4), memberIds: [] };
  assert.deepEqual(carryGroupValues({ teamName: 'Youth › Music' }, target), { teamId: 'youthMusic' });
});

test('ticking a merged name puts all its ids in, or takes them all out', () => {
  assert.deepEqual(toggleNamed(['x'], ['t1', 't3']), ['x', 't1', 't3']);
  assert.deepEqual(toggleNamed(['x', 't3'], ['t1', 't3']), ['x'], 'one of them on counts as on');
});

test('people: one list by user id; bulk assign disables people missing from a workspace', () => {
  const ann = { id: 'ann', name: 'Ann' };
  const bob = { id: 'bob', name: 'Bob' };
  assert.deepEqual(unionById([[ann, bob], [bob]]).map((m) => m.id), ['ann', 'bob']);
  const rows = assignableAcross({ w1: [ann, bob], w2: [ann] }, ['w1', 'w2', 'w1']);
  assert.deepEqual(rows.map((r) => [r.member.id, r.missing]), [['ann', []], ['bob', ['w2']]]);
});

test('rights: per task, by the role in the task’s own workspace', () => {
  const tasks = [{ id: '1', workspaceId: 'mine' }, { id: '2', workspaceId: 'viewOnly' }, { id: '3', workspaceId: 'left' }];
  const roles: Record<string, string> = { mine: 'member', viewOnly: 'viewer' };
  const r = splitEditable(tasks, (ws) => roles[ws]);
  assert.deepEqual(r.editable.map((x) => x.id), ['1']);
  assert.deepEqual(r.skipped.map((x) => x.id), ['2', '3']);
});

test('rights: an editing page share lets a non-member change the tasks on that page (the note task bar)', () => {
  // Someone editing a page through a page share, not a member of its workspace: the note's task bar uses the Tasks
  // tab's shared actions, which must not skip these tasks as "view only".
  type T = { id: string; workspaceId: string; pageId: string | null; parentId: string | null };
  const tasks: T[] = [
    { id: 'onShared', workspaceId: 'other', pageId: 'pShared', parentId: null },
    { id: 'sub', workspaceId: 'other', pageId: null, parentId: 'onShared' },
    { id: 'onViewShare', workspaceId: 'other', pageId: 'pView', parentId: null },
    { id: 'elsewhere', workspaceId: 'other', pageId: 'pNotShared', parentId: null },
    { id: 'loose', workspaceId: 'other', pageId: null, parentId: null },
  ];
  const byId = new Map(tasks.map((x) => [x.id, x]));
  const shares: Record<string, boolean> = { pShared: true, pView: false };
  const granted = (x: T) => pageGrantEdits(x, (p) => shares[p] === true, (id) => byId.get(id));
  const r = splitEditable(tasks, () => undefined, granted);
  assert.deepEqual(r.editable.map((x) => x.id), ['onShared', 'sub'], 'the shared page’s task and its subtask');
  assert.deepEqual(r.skipped.map((x) => x.id), ['onViewShare', 'elsewhere', 'loose'], 'a view-only share grants nothing');
  // Without the grant (the workspace role alone) every one of them was skipped: the regression this guards.
  assert.equal(splitEditable(tasks, () => undefined).editable.length, 0);
  // A viewer in the workspace who also has an editing share of the page may edit its tasks.
  assert.deepEqual(splitEditable(tasks, () => 'viewer', granted).editable.map((x) => x.id), ['onShared', 'sub']);
  // A cycle in parents doesn't hang.
  const a: T = { id: 'a', workspaceId: 'w', pageId: null, parentId: 'b' };
  const b: T = { id: 'b', workspaceId: 'w', pageId: null, parentId: 'a' };
  assert.equal(pageGrantEdits(a, () => true, (id) => (id === 'a' ? a : b)), false);
});

test('quick-add target: the one selected workspace, else a choice among the selected ones (last used, default)', () => {
  const all = ['a', 'b', 'c'];
  assert.deepEqual(quickAddTarget({ filter: ['b'], all, writable: all, last: 'a', defaultWs: 'a' }), { workspaceId: 'b', choices: ['b'], ask: false });
  const several = quickAddTarget({ filter: ['b', 'c'], all, writable: all, last: 'a', defaultWs: 'c' });
  assert.equal(several.workspaceId, 'c', 'the last used isn’t shown: the default is');
  assert.deepEqual(several.choices, ['b', 'c']);
  assert.ok(several.ask);
  assert.equal(quickAddTarget({ filter: [], all, writable: all, last: 'b', defaultWs: 'a' }).workspaceId, 'b', 'all shown: the last used');
  const viewer = quickAddTarget({ filter: ['b', 'c'], all, writable: ['a', 'b'], last: null, defaultWs: null });
  assert.deepEqual([viewer.workspaceId, viewer.choices, viewer.ask], ['b', ['b'], false], 'viewer workspaces are not offered');
  const onlyViewer = quickAddTarget({ filter: ['c'], all, writable: ['a'], last: null, defaultWs: null });
  assert.equal(onlyViewer.workspaceId, 'a', 'only a viewer workspace shown: somewhere the user can add');
});

test('add in group: the team carries over by name, the assignee only if a member there', () => {
  const target = { teams: [tag('k9', 'staff')], memberIds: ['me', 'ann'] };
  assert.deepEqual(carryGroupValues({ teamName: 'Staff', assigneeId: 'ann' }, target), { teamId: 'k9', assigneeId: 'ann' });
  assert.deepEqual(carryGroupValues({ teamName: 'Elders', assigneeId: 'bob' }, target), { assigneeId: undefined });
  assert.deepEqual(carryGroupValues({ assigneeId: null }, target), { assigneeId: null });
});

test('bulk tags by name: each task gets its own workspace’s tag; workspaces without it are reported', () => {
  const plan = tagPlan(
    [{ id: 'a', workspaceId: 'w1' }, { id: 'b', workspaceId: 'w2' }, { id: 'c', workspaceId: 'w3' }],
    'urgent',
    { w1: [tag('t1', 'Urgent')], w2: [tag('t3', 'URGENT')], w3: [tag('t9', 'Other')] },
  );
  assert.deepEqual(plan.add, { a: 't1', b: 't3' });
  assert.deepEqual(plan.missing, ['w3']);
});

test('group by team across workspaces: one group per name, counting every id', () => {
  const teams: Team[] = [
    { id: 's1', workspaceId: 'w1', parentId: null, name: 'Staff', color: '#000000', position: 1, memberIds: [] },
    { id: 's2', workspaceId: 'w2', parentId: null, name: 'staff', color: '#000000', position: 1, memberIds: [] },
    { id: 'e1', workspaceId: 'w1', parentId: null, name: 'Elders', color: '#000000', position: 2, memberIds: [] },
  ];
  const list = [{ ...baseTask, id: 'a', teamId: 's1' }, { ...baseTask, id: 'b', workspaceId: 'w2', teamId: 's2' }, { ...baseTask, id: 'c', teamId: 'e1' }, { ...baseTask, id: 'd' }];
  const groups = groupBy(list, 'team', 'due', { members: [], tree: emptyTree, teams });
  assert.deepEqual(groups.map((g) => [g.label, g.tasks.map((x) => x.id)]), [['Staff', ['a', 'b']], ['Elders', ['c']], ['No team', ['d']]]);
  assert.deepEqual(groups[0].teamIds?.sort(), ['s1', 's2']);
  assert.equal(groups[0].teamName, 'Staff');
});

test('list or calendar lives in the URL; the old Calendar route maps onto Tasks', () => {
  const p = new URLSearchParams('view=v1&d=2026-12-01');
  assert.equal(presentationOf(p), 'list');
  setPresentationParams(p, 'calendar', 'week');
  assert.equal(p.toString(), 'view=v1&d=2026-12-01&show=calendar&mode=week');
  assert.equal(calendarModeOf(p), 'week');
  setPresentationParams(p, 'list');
  assert.equal(p.toString(), 'view=v1', 'a list drops the calendar’s mode and date');

  const mine = fromOldCalendar('?d=2026-12-24&mode=week');
  assert.deepEqual([mine.base, mine.search, mine.filters], ['my', '?show=calendar&mode=week&d=2026-12-24', null], 'who=mine (the default) is My Tasks');
  const someone = fromOldCalendar('?who=u7&tags=t1,t2&team=k1&task=x');
  assert.equal(someone.base, 'all');
  assert.equal(someone.search, '?show=calendar&task=x');
  assert.deepEqual(someone.filters, { assignee: { values: ['u7'], not: false }, tagsAny: ['t1', 't2'], teamId: { values: ['k1'], not: false } });
  assert.deepEqual(fromOldCalendar('?who=none').filters, { assignee: { values: ['unassigned'], not: false } });
  assert.equal(fromOldCalendar('?who=all').filters, null);
});

test('a saved view remembers list or calendar; a change marks it modified', () => {
  assert.ok(!presentationDiffers({ presentation: 'list' }, 'list', 'week'), 'a list’s calendar mode doesn’t matter');
  assert.ok(presentationDiffers({ presentation: 'list' }, 'calendar', 'month'));
  assert.ok(presentationDiffers({ presentation: 'calendar', calendarMode: 'month' }, 'calendar', 'week'));
  assert.ok(!presentationDiffers({}, 'list', 'month'), 'older views are lists');
  assert.equal(savedViewPath('w', { id: 'v 1', base: 'my', presentation: 'calendar', calendarMode: 'week' }), '/w/w/tasks/my?view=v%201&show=calendar&mode=week');
  assert.equal(savedViewPath('w', { id: 'v', base: 'all' }), '/w/w/tasks/all?view=v');
});

test('account-level views: scope, presentation and shared workspace from GET /saved-views', () => {
  const raw = {
    id: 'v1', ownerId: 'me', sharedWorkspaceId: null, workspaces: 'all' as const, presentation: 'calendar' as const, calendarMode: 'week' as const,
    name: 'Everything', query: { base: 'team', filters: { priority: { values: ['1'], not: false } }, sort: 'priority', group: 'assignee', order: ['t1'] },
    position: 2, createdAt: '', updatedAt: '', canEdit: true,
  };
  const all = fromAccountView(raw);
  assert.deepEqual([all.base, all.workspaces, all.presentation, all.calendarMode, all.shared, all.scopeGone, all.sort], ['team', [], 'calendar', 'week', false, false, 'priority']);
  assert.deepEqual(all.filters.priority.values, ['1']);
  assert.deepEqual(all.order, ['t1']);
  const picked = fromAccountView({ ...raw, workspaces: ['w1', 'w2'], presentation: 'list', calendarMode: null });
  assert.deepEqual([picked.workspaces, picked.presentation, picked.calendarMode], [['w1', 'w2'], 'list', null]);
  const gone = fromAccountView({ ...raw, workspaces: [] });
  assert.ok(gone.scopeGone, 'every picked workspace was deleted: kept, and asks to pick again');
  const shared = fromAccountView({ ...raw, sharedWorkspaceId: 'w2', workspaces: ['w2'] });
  assert.deepEqual([shared.shared, shared.sharedWorkspaceId, shared.workspaces], [true, 'w2', ['w2']], 'opening a shared view shows its workspace');
  assert.equal(scopeOfChips([]), 'all');
  assert.deepEqual(scopeOfChips(['w1']), ['w1']);
  const q = accountQueryOf('my', viewDefaults('my'), ['t9']);
  assert.ok(!('layout' in q) && !('workspaces' in q.filters), 'the scope and presentation are fields of their own');
  assert.deepEqual(q.order, ['t9']);
});

test('views panel: My views always; shared views only while their workspace is shown, in workspace order', () => {
  const v = (id: string, sharedWorkspaceId: string | null): SavedView => ({ ...fromAccountView({ id, ownerId: 'me', sharedWorkspaceId, workspaces: sharedWorkspaceId ? [sharedWorkspaceId] : 'all', presentation: 'list', calendarMode: null, name: id, query: { filters: {}, sort: 'due', group: 'none' }, position: 0, createdAt: '', updatedAt: '', canEdit: true }) });
  const views = [v('p1', null), v('s2', 'w2'), v('s1', 'w1'), v('p2', null)];
  const all = viewGroups(views, [], ['w1', 'w2']);
  assert.deepEqual(all.mine.map((x) => x.id), ['p1', 'p2']);
  assert.deepEqual(all.shared.map((g) => [g.workspaceId, g.views.map((x) => x.id)]), [['w1', ['s1']], ['w2', ['s2']]]);
  const narrowed = viewGroups(views, ['w2'], ['w1', 'w2']);
  assert.deepEqual(narrowed.mine.map((x) => x.id), ['p1', 'p2'], 'personal views stay listed');
  assert.deepEqual(narrowed.shared.map((g) => g.workspaceId), ['w2']);
  assert.ok(chipsDiffer(['w1'], []) && !chipsDiffer(['w1', 'w2'], ['w2', 'w1']) && !chipsDiffer(undefined, ['w1']));
});

test('a remembered Calendar view and its last place reopen as Tasks', () => {
  const stored = migrateLists({
    width: 216, collapsed: {}, favs: [], recents: [], pagesWidth: 200, notesSel: {}, lastSection: {}, lastPage: {}, pageSort: 'manual', pagesPanel: true,
    lastLoc: { w1: { notes: '/w/w1/notes', calendar: '/w/w1/tasks/calendar?d=2026-12-01' } as never, w2: { tasks: '/w/w2/tasks/my', calendar: '/w/w2/tasks/calendar' } as never },
    lastAny: { calendar: '/w/w1/tasks/calendar' } as never,
    lastView: 'calendar' as never,
  });
  const m = migrateCalendar(stored);
  assert.equal(m.lastView, 'tasks');
  assert.deepEqual(m.lastLoc.w1, { notes: '/w/w1/notes', tasks: '/w/w1/tasks/calendar?d=2026-12-01' });
  assert.deepEqual(m.lastLoc.w2, { tasks: '/w/w2/tasks/my' }, 'Tasks’ own last place wins');
  assert.deepEqual(m.lastAny, { tasks: '/w/w1/tasks/calendar' });
});

const emptyTree: Tree = { notebooks: [], sections: [], pages: [] };
const baseTask: Task = {
  id: 't', workspaceId: 'w1', title: 'T', description: '', status: 'open', priority: 4, dueDate: null, dueTime: null, recurrence: null, reminderAt: null,
  assigneeId: 'me', createdBy: 'me', pageId: null, parentId: null, teamId: null, tagIds: [], assignedBy: null, completedAt: null, completedBy: null,
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
};
