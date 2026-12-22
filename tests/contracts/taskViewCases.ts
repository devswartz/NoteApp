// The shared task-view cases (./task-views.json, see ./README.md): the file's types, the web's answer to a case (its own
// rules, put together as src/pages/tasks/ListViews.tsx does), and the file's fixed layout. No app store is loaded.
import { readFileSync } from 'node:fs';
import { today } from '../../shared/dates.ts';
import type { Task, Team, Tree } from '../../shared/types.ts';
import { NO_PICK, applyFilters, baseCount, byCompletion, groupBy, inBase, isMine, ownRows, productivity, sortTasks, todayGroups, upcomingDays, upcomingGroups, type Group } from '../../src/lib/taskViews.ts';
import { applyOrder, orderOf } from '../../src/pages/tasks/manualOrderCore.ts';
import { expandFilters } from '../../src/pages/tasks/scope.ts';
import { lockedMe, setupFromQuery } from '../../src/pages/tasks/viewSetup.ts';

export const CASES_FILE = new URL('./task-views.json', import.meta.url);

export interface World {
  me: string;
  members: { id: string; name: string }[];
  workspaces: { id: string; name: string }[];
  notebooks: { id: string; workspaceId: string; name: string }[];
  sections: { id: string; notebookId: string; parentId: string | null; name: string }[];
  pages: { id: string; sectionId: string; title: string }[];
  teams: { id: string; workspaceId: string; name: string; parentId: string | null; position: number }[];
  tags: { id: string; workspaceId: string; name: string }[];
}

export interface Expected {
  /** The local day of `now` in `zone`. */
  today: string;
  /** The open tasks as listed: groups top to bottom, rows in order; empty groups left out. */
  groups: { key: string; ids: string[] }[];
  /** The Completed list, newest first; null when the view doesn't show one. */
  completed: string[] | null;
  /** My open tasks, in the order the case lists them (also: whose reminders a device plans). */
  mine: string[];
  /** The panel's counts, and the numbers on Today. */
  counts: { today: number; upcoming: number; my: number; left: number; doneToday: number; streak: number };
}

export interface TaskViewCase {
  id: string;
  rule: string;
  now: string;
  zone: string;
  /** A saved view's stored query, as the apps read it. */
  view: Record<string, unknown>;
  tasks: Partial<Task>[];
  expect: Expected;
  /** Platforms known to answer differently, and why. Their runner checks that they still do. */
  differs?: Record<string, string>;
  /** The web's answer looks unintended and nobody has decided yet: only the web and the server run the case. */
  undecided?: string;
}

export interface CaseFile {
  about: string;
  world: World;
  taskDefaults: Partial<Task>;
  cases: TaskViewCase[];
}

export const readCases = (): CaseFile => JSON.parse(readFileSync(CASES_FILE, 'utf8'));

/** A case's tasks in full (a task without a title is called by its id). */
export const tasksOf = (file: CaseFile, c: TaskViewCase): Task[] => c.tasks.map((t) => ({ ...file.taskDefaults, title: t.id, updatedAt: file.taskDefaults.createdAt, ...t }) as Task);

/** The group's name on every platform: "overdue", a date, a priority, a name or label, "none", or "all" when ungrouped. */
function groupName(g: Group, by: string): string {
  if (g.key === '!overdue' || g.key === 'overdue') return 'overdue';
  if (by === 'place') return `${g.workspace!.label} / ${g.label}`;
  if (g.key.startsWith('~')) return 'none';
  if (by === 'due') return g.dueDate!;
  if (by === 'priority' || by === 'none') return g.key;
  return g.label;
}

/** What the web shows for a case. The caller has set the clock and the time zone. */
export function webAnswer(file: CaseFile, c: TaskViewCase): Expected {
  const { world } = file;
  const { me } = world;
  const tasks = tasksOf(file, c);
  const tree = world as unknown as Tree;
  const teams = world.teams as unknown as Team[];
  const { base, setup } = setupFromQuery(c.view);
  const { sort, group } = setup;
  const t = today();
  // ListViews.tsx: matchingFilters, useViewModel, useGroups.
  const own = lockedMe(base) ? { ...setup.filters, assignee: NO_PICK } : setup.filters;
  const filters = { ...expandFilters(own, world.tags, world.teams), status: 'any' as const };
  const open = tasks.filter((x) => x.status === 'open');
  const rows = ownRows(applyFilters(open.filter(inBase(base, me)), filters, me, tree, teams));
  let groups: Group[] = [];
  if (setup.filters.status !== 'done') {
    const sorted = (gs: Group[]) => (sort === 'due' ? gs : gs.map((g) => ({ ...g, tasks: sortTasks(g.tasks, sort) })));
    if (group === 'due' && base === 'today') groups = sorted(todayGroups(rows, me));
    else if (group === 'due' && base === 'upcoming') groups = sorted(upcomingGroups(rows));
    else groups = groupBy(rows, group, sort, { members: world.members, tree, teams, place: world });
    if (sort === 'manual') groups = groups.map((g) => ({ ...g, tasks: applyOrder(g.tasks, orderOf(c.view) ?? []) }));
  }
  // ListViews.tsx: useDoneFilter; CompletedView.tsx: newest first.
  const fits =
    base === 'today'
      ? (x: Task) => isMine(x, me) && !!x.completedAt && today(new Date(x.completedAt)) === t
      : base === 'upcoming'
        ? (x: Task) => isMine(x, me) && !!x.dueDate && x.dueDate > t && x.dueDate <= upcomingDays(t).at(-1)!
        : base === 'my'
          ? (x: Task) => isMine(x, me)
          : () => true;
  const showsDone = setup.showCompleted || setup.filters.status === 'done';
  const done = applyFilters(tasks.filter((x) => x.status === 'done').filter(fits), filters, me, tree, teams).sort(byCompletion);
  const p = productivity(tasks, me);
  return {
    today: t,
    groups: groups.filter((g) => g.tasks.length).map((g) => ({ key: groupName(g, group), ids: g.tasks.map((x) => x.id) })),
    completed: showsDone ? done.map((x) => x.id) : null,
    mine: open.filter((x) => isMine(x, me)).map((x) => x.id),
    counts: { today: baseCount('today', open, me), upcoming: baseCount('upcoming', open, me), my: baseCount('my', open, me), left: p.left, doneToday: p.doneToday, streak: p.streak },
  };
}

/** The file's one layout (a line per task and per expected group), so a change shows as a small diff. */
export function formatCases(file: CaseFile): string {
  const j = (v: unknown) => JSON.stringify(v);
  const lines = (items: unknown[], pad: string) => (items.length ? `[\n${items.map((x) => `${pad}  ${j(x)}`).join(',\n')}\n${pad}]` : '[]');
  const world = Object.entries(file.world).map(([k, v]) => `    ${j(k)}: ${Array.isArray(v) ? lines(v, '    ') : j(v)}`);
  const cases = file.cases.map((c) => {
    const e = c.expect;
    const out = [
      `      "id": ${j(c.id)}`,
      `      "rule": ${j(c.rule)}`,
      `      "now": ${j(c.now)}`,
      `      "zone": ${j(c.zone)}`,
      `      "view": ${j(c.view)}`,
      `      "tasks": ${lines(c.tasks, '      ')}`,
      `      "expect": {\n        "today": ${j(e.today)},\n        "groups": ${lines(e.groups, '        ')},\n        "completed": ${j(e.completed)},\n        "mine": ${j(e.mine)},\n        "counts": ${j(e.counts)}\n      }`,
    ];
    if (c.undecided) out.push(`      "undecided": ${j(c.undecided)}`);
    if (c.differs) out.push(`      "differs": ${j(c.differs)}`);
    return `    {\n${out.join(',\n')}\n    }`;
  });
  return `{\n  "about": ${j(file.about)},\n  "world": {\n${world.join(',\n')}\n  },\n  "taskDefaults": ${j(file.taskDefaults)},\n  "cases": [\n${cases.join(',\n')}\n  ]\n}\n`;
}
