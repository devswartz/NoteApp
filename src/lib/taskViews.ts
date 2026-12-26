// Pure functions that derive dashboard views from the task map.
import { addDays, today } from '../../shared/dates.ts';
import type { Task, Team, Tree } from '../../shared/types.ts';
import { describeDue, longDate } from './format.ts';
import { sectionDescendants } from '../../shared/sections.ts';

/** The built-in views. (Calendar is a way to show any of them: ?show=calendar, pages/tasks/presentation.ts.) */
export type ViewId = 'today' | 'my' | 'upcoming' | 'team' | 'all';

export const VIEWS: { id: ViewId; label: string; shortcut: string }[] = [
  { id: 'today', label: 'Today', shortcut: 'G T' },
  { id: 'my', label: 'My Tasks', shortcut: 'G M' },
  { id: 'upcoming', label: 'Upcoming', shortcut: 'G U' },
  { id: 'team', label: 'Team', shortcut: 'G E' },
  { id: 'all', label: 'All tasks', shortcut: 'G A' },
];

export interface Group {
  key: string;
  label: string;
  tone?: 'danger';
  /** Due date the group represents — used when adding a task inside it. */
  dueDate?: string | null;
  assigneeId?: string | null;
  /** Team the group represents (group by team): new tasks added inside it get this team. */
  teamId?: string | null;
  /** Group by team across workspaces: the team's label (a task added in another workspace gets that workspace's team
   * of the same label) and every id it has there. */
  teamName?: string;
  teamIds?: string[];
  /** The workspace the group sits under (My Tasks, Group by workspace & page): a heading above its first group. */
  workspace?: { id: string; label: string };
  /** A short line of numbers after the count (Group by assignee or team: open, overdue, done this week). */
  note?: string;
  noteDanger?: boolean;
  tasks: Task[];
}

/** Assigned to me, or unassigned tasks I created (personal to-dos). */
export const isMine = (t: Task, me: string) => t.assigneeId === me || (!t.assigneeId && t.createdBy === me);

const cmpDue = (a: Task, b: Task) =>
  (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') ||
  (a.dueTime ?? '99').localeCompare(b.dueTime ?? '99') ||
  a.priority - b.priority ||
  a.createdAt.localeCompare(b.createdAt);

export function sortTasks(list: Task[], by: SortKey = 'due'): Task[] {
  const cmp: Record<SortKey, (a: Task, b: Task) => number> = {
    due: (a, b) => cmpDue(a, b),
    priority: (a, b) => a.priority - b.priority || (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999'),
    created: (a, b) => b.createdAt.localeCompare(a.createdAt),
    title: (a, b) => a.title.localeCompare(b.title),
    // The user's own order is applied per view (pages/tasks/manualOrder.ts); tasks not in it keep due order.
    manual: (a, b) => cmpDue(a, b),
  };
  return [...list].sort(cmp[by]);
}

export type SortKey = 'due' | 'priority' | 'created' | 'title' | 'manual';
export type GroupKey = 'none' | 'due' | 'assignee' | 'note' | 'priority' | 'team' | 'place';

/** Open tasks, plus ones completed a moment ago (so the check animation is visible). */
export function visibleOpen(tasks: Record<string, Task>, lingering: Record<string, true>): Task[] {
  return Object.values(tasks).filter((t) => t.status === 'open' || lingering[t.id]);
}

export function todayGroups(list: Task[], me: string): Group[] {
  const t = today();
  const mine = list.filter((x) => isMine(x, me) && x.dueDate && x.dueDate <= t);
  const overdue = sortTasks(mine.filter((x) => x.dueDate! < t));
  const due = sortTasks(mine.filter((x) => x.dueDate === t));
  const groups: Group[] = [];
  if (overdue.length) groups.push({ key: 'overdue', label: 'Overdue', tone: 'danger', tasks: overdue });
  groups.push({ key: 'today', label: `Today · ${longDate(t)}`, dueDate: t, tasks: due });
  return groups;
}

/** Upcoming covers tomorrow through this many days ahead (today belongs to Today). */
export const UPCOMING_DAYS = 14;

/** The days Upcoming covers: tomorrow … today + UPCOMING_DAYS. */
export function upcomingDays(t = today(), days = UPCOMING_DAYS): string[] {
  return Array.from({ length: days }, (_, i) => addDays(t, i + 1));
}

/**
 * A built-in view's starting set (tasks-page.md §4), before any filter:
 *   Today: mine, due today or earlier (the only view with Overdue);
 *   Upcoming: mine, due tomorrow through 14 days ahead;
 *   My Tasks: mine, any date or none;
 *   All tasks / Team: everything.
 */
export function inBase(base: string, me: string, t = today()): (x: Task) => boolean {
  if (base === 'today') return (x) => isMine(x, me) && !!x.dueDate && x.dueDate <= t;
  if (base === 'upcoming') {
    const last = addDays(t, UPCOMING_DAYS);
    return (x) => isMine(x, me) && !!x.dueDate && x.dueDate > t && x.dueDate <= last;
  }
  if (base === 'my') return (x) => isMine(x, me);
  return () => true;
}

/** How many rows a built-in view lists as it opens (the panel's count): its open tasks, each once (ownRows). */
export function baseCount(base: string, open: Task[], me: string, t = today()): number {
  return ownRows(open.filter((x) => x.status === 'open').filter(inBase(base, me, t))).length;
}

/** Upcoming: one group per day that has tasks, tomorrow first ("Tomorrow", then "Wed, Dec 10"). */
export function upcomingGroups(list: Task[], days = UPCOMING_DAYS): Group[] {
  const t = today();
  const groups: Group[] = [];
  for (const d of upcomingDays(t, days)) {
    const tasks = sortTasks(list.filter((x) => x.dueDate === d));
    if (tasks.length) groups.push({ key: d, label: d === addDays(t, 1) ? 'Tomorrow' : longDate(d), dueDate: d, tasks });
  }
  return groups;
}

/** Due date (undated last), then priority, then time and age: the order inside a My Tasks group. */
export const byDueThenPriority = (a: Task, b: Task) =>
  (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') ||
  a.priority - b.priority ||
  (a.dueTime ?? '99').localeCompare(b.dueTime ?? '99') ||
  a.createdAt.localeCompare(b.createdAt);

export interface PlaceContext {
  /** Workspaces in display order. */
  workspaces: { id: string; name: string }[];
  notebooks: { id: string; name: string }[];
  sections: { id: string; notebookId: string }[];
  pages: { id: string; sectionId: string; title: string }[];
}

/**
 * My Tasks: grouped by workspace (in the user's order), then by notebook › page (by name), with the tasks on no
 * page last in each workspace ("Standalone"). Inside a group: due date (undated last), then priority, unless another
 * sort is picked.
 */
export function placeGroups(list: Task[], ctx: PlaceContext, sort: SortKey = 'due'): Group[] {
  const pages = new Map(ctx.pages.map((p) => [p.id, p]));
  const sectionNb = new Map(ctx.sections.map((s) => [s.id, s.notebookId]));
  const nbName = new Map(ctx.notebooks.map((n) => [n.id, n.name]));
  const wsRank = new Map(ctx.workspaces.map((w, i) => [w.id, i]));
  const wsName = new Map(ctx.workspaces.map((w) => [w.id, w.name]));
  const map = new Map<string, Group & { rank: [number, number, string] }>();
  for (const t of list) {
    const page = t.pageId ? pages.get(t.pageId) : undefined;
    const nb = page ? nbName.get(sectionNb.get(page.sectionId) ?? '') : undefined;
    const pageKey = page ? page.id : t.pageId ? '~page' : '~none';
    const key = `${t.workspaceId}:${pageKey}`;
    let g = map.get(key);
    if (!g) {
      const label = page ? `${nb ? `${nb} › ` : ''}${page.title || 'Untitled'}` : t.pageId ? 'Other pages' : 'Standalone';
      const rank: [number, number, string] = [wsRank.get(t.workspaceId) ?? 1e6, page ? 0 : t.pageId ? 1 : 2, label.toLocaleLowerCase()];
      map.set(key, (g = { key, label, rank, tasks: [], workspace: { id: t.workspaceId, label: wsName.get(t.workspaceId) ?? 'Shared with you' } }));
    }
    g.tasks.push(t);
  }
  return [...map.values()]
    .sort((a, b) => a.rank[0] - b.rank[0] || a.workspace!.id.localeCompare(b.workspace!.id) || a.rank[1] - b.rank[1] || a.rank[2].localeCompare(b.rank[2]) || a.key.localeCompare(b.key))
    .map(({ rank: _rank, ...g }) => ({ ...g, tasks: sort === 'due' ? [...g.tasks].sort(byDueThenPriority) : sortTasks(g.tasks, sort) }));
}

export function groupBy(
  list: Task[],
  key: GroupKey,
  sort: SortKey,
  ctx: { members: { id: string; name: string }[]; tree: Tree; teams?: Team[]; place?: PlaceContext },
): Group[] {
  const sorted = sortTasks(list, sort);
  if (key === 'none') return [{ key: 'all', label: '', tasks: sorted }];
  if (key === 'place') return placeGroups(list, ctx.place ?? { workspaces: [], notebooks: ctx.tree.notebooks, sections: ctx.tree.sections, pages: ctx.tree.pages }, sort);
  const map = new Map<string, Group & { order: string }>();
  /** `order`: what the groups sort by, when that isn't the key itself. */
  const add = (k: string, label: string, t: Task, extra: Partial<Group> = {}, order = k) => {
    let g = map.get(k);
    if (!g) map.set(k, (g = { key: k, label, tasks: [], order, ...extra }));
    g.tasks.push(t);
  };
  const td = today();
  for (const t of sorted) {
    switch (key) {
      case 'due':
        if (!t.dueDate) add('~none', 'No date', t, { dueDate: null });
        else if (t.dueDate < td) add('!overdue', 'Overdue', t, { tone: 'danger' });
        else add(t.dueDate, `${describeDue(t.dueDate)}${t.dueDate <= addDays(td, 1) ? ' · ' + longDate(t.dueDate) : ''}`, t, { dueDate: t.dueDate });
        break;
      case 'assignee': {
        // One group per person: two people of the same name keep their own tasks (and Add task).
        const m = ctx.members.find((x) => x.id === t.assigneeId);
        add(m ? `a${m.id}` : '~', m?.name ?? 'Unassigned', t, { assigneeId: m?.id ?? null }, m?.name);
        break;
      }
      case 'priority':
        add(String(t.priority), t.priority === 4 ? 'No priority' : `Priority ${t.priority}`, t);
        break;
      case 'team': {
        // Teams of several workspaces group by name ("Staff" in two workspaces is one group), in the order of the first.
        const team = ctx.teams?.find((x) => x.id === t.teamId);
        if (!team) {
          add('~', 'No team', t, { teamId: null });
          break;
        }
        const label = teamLabel(team, ctx.teams!);
        const first = teamByLabel(label, ctx.teams!);
        const k = `t${String(teamOrder(first, ctx.teams!)).padStart(5, '0')}`;
        add(k, label, t, { teamId: first.id, teamName: label, teamIds: teamIdsByLabel(label, ctx.teams!) });
        break;
      }
      case 'note': {
        const page = ctx.tree.pages.find((p) => p.id === t.pageId);
        // An untitled page sorts by the name it shows.
        const label = page ? page.title || 'Untitled' : 'Not on a page';
        add(page ? `p${page.id}` : '~', label, t, {}, page ? label : undefined);
        break;
      }
    }
  }
  // People of the same name: by id, so they never swap. Pages of the same title: in the order of their first tasks.
  const tie = (a: Group, b: Group) => (key === 'assignee' ? (a.key < b.key ? -1 : 1) : 0);
  return [...map.values()]
    .sort((a, b) => groupKeyRank(a.key) - groupKeyRank(b.key) || a.order.localeCompare(b.order) || tie(a, b))
    .map(({ order: _order, ...g }) => g);
}

/** Group keys starting with "!" sort first (Overdue), "~" last (No date, Unassigned, Not on a page). */
function groupKeyRank(k: string) {
  return k.startsWith('!') ? 0 : k.startsWith('~') ? 2 : 1;
}

/**
 * One filter condition with several values. A task matches when it matches any of the values
 * (or, with `not`, none of them). No values: the condition is off.
 */
export interface Pick {
  values: string[];
  not: boolean;
}

/** The conditions that take a Pick. */
export type PickKey = 'assignee' | 'assignedBy' | 'priority' | 'source' | 'notebookId' | 'sectionId' | 'pageId' | 'teamId';
export const PICK_KEYS: PickKey[] = ['assignee', 'assignedBy', 'priority', 'source', 'notebookId', 'sectionId', 'pageId', 'teamId'];

export interface Filters {
  q: string;
  /** Values: me (assigned to me, or my unassigned to-dos), unassigned, others (assigned to someone who isn't me), or a user id. */
  assignee: Pick;
  /** Who set the assignee: me or a user id. */
  assignedBy: Pick;
  /** 1 to 4 (4 is "no priority"). */
  priority: Pick;
  due: 'any' | 'overdue' | 'today' | 'week' | 'none';
  /** notes or standalone. */
  source: Pick;
  notebookId: Pick;
  /** A section (and, once sections nest, its subsections). */
  sectionId: Pick;
  /** The page a task is on (a note's Task menu: "Open in Tasks"). */
  pageId: Pick;
  /** The task's own team ('none' = no team); with includeSubteams, a parent team also matches its subteams' tasks. */
  teamId: Pick;
  includeSubteams: boolean;
  /** Has any of these tags (OR). */
  tagsAny: string[];
  /** Has none of these tags. */
  tagsNone: string[];
  status: 'open' | 'done' | 'any';
}

export const NO_PICK: Pick = { values: [], not: false };

export const DEFAULT_FILTERS: Filters = {
  q: '',
  assignee: NO_PICK,
  assignedBy: NO_PICK,
  priority: NO_PICK,
  due: 'any',
  source: NO_PICK,
  notebookId: NO_PICK,
  sectionId: NO_PICK,
  pageId: NO_PICK,
  teamId: NO_PICK,
  includeSubteams: true,
  tagsAny: [],
  tagsNone: [],
  status: 'open',
};

const ENUMS = {
  due: ['any', 'overdue', 'today', 'week', 'none'],
  status: ['open', 'done', 'any'],
};

const PICK_VALUES: Partial<Record<PickKey, string[]>> = {
  priority: ['1', '2', '3', '4'],
  source: ['notes', 'standalone'],
};

const strings = (v: unknown, max = 50): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length <= 200).slice(0, max) : []);

/** A Pick from JSON: {values, not}, or what older versions stored, one value ('any' = off). */
function normalizePick(raw: unknown, key: PickKey): Pick {
  let values: string[] = [];
  let not = false;
  if (typeof raw === 'string') values = raw === 'any' || raw.length > 200 ? [] : [raw];
  else if (raw && typeof raw === 'object') {
    values = strings((raw as Record<string, unknown>).values);
    not = (raw as Record<string, unknown>).not === true;
  }
  const allowed = PICK_VALUES[key];
  if (allowed) values = values.filter((v) => allowed.includes(v));
  values = [...new Set(values)];
  return values.length ? { values, not } : NO_PICK;
}

/** Filters from untrusted JSON (saved views, old device storage): unknown fields dropped, bad values defaulted. */
export function normalizeFilters(raw: unknown): Filters {
  const f: Filters = { ...DEFAULT_FILTERS, tagsAny: [], tagsNone: [] };
  if (!raw || typeof raw !== 'object') return f;
  const r = raw as Record<string, unknown>;
  for (const k of PICK_KEYS) f[k] = normalizePick(r[k], k);
  f.tagsAny = strings(r.tagsAny);
  f.tagsNone = strings(r.tagsNone);
  if (typeof r.includeSubteams === 'boolean') f.includeSubteams = r.includeSubteams;
  if (typeof r.q === 'string' && r.q.length <= 200) f.q = r.q;
  if (typeof r.due === 'string' && ENUMS.due.includes(r.due)) f.due = r.due as Filters['due'];
  if (typeof r.status === 'string' && ENUMS.status.includes(r.status)) f.status = r.status as Filters['status'];
  return f;
}

const samePick = (a: Pick, b: Pick) => a.not === b.not && a.values.length === b.values.length && a.values.every((v) => b.values.includes(v));

/** Same conditions? (Value order doesn't matter.) */
export function sameFilters(a: Filters, b: Filters): boolean {
  return (
    PICK_KEYS.every((k) => samePick(a[k], b[k])) &&
    (['q', 'due', 'status', 'includeSubteams'] as const).every((k) => a[k] === b[k]) &&
    (['tagsAny', 'tagsNone'] as const).every((k) => a[k].length === b[k].length && a[k].every((v) => b[k].includes(v)))
  );
}

/** The filter fields that are on (search text and subteams are excluded: they have their own controls). Status counts once it isn't the default (Open). */
export function activeFilterKeys(f: Filters): (keyof Filters)[] {
  const keys: (keyof Filters)[] = [];
  if (f.status !== 'open') keys.push('status');
  for (const k of PICK_KEYS) if (f[k].values.length) keys.push(k);
  if (f.due !== 'any') keys.push('due');
  if (f.tagsAny.length) keys.push('tagsAny');
  if (f.tagsNone.length) keys.push('tagsNone');
  return keys;
}

/** The team ids a team filter matches: the team, plus its subteams when includeSubteams is on. */
export function teamScope(teamId: string, includeSubteams: boolean, teams: Team[]): Set<string> {
  const ids = new Set([teamId]);
  if (includeSubteams) for (const t of teams) if (t.parentId === teamId) ids.add(t.id);
  return ids;
}

export type Status = Filters['status'];
export const STATUS_LABELS: Record<Status, string> = { open: 'Open', done: 'Completed', any: 'All' };

/**
 * Filters for a saved view. One saved before Status existed has none: it behaves as Open, or as Completed when it
 * was based on the old Completed view (`view`/`base`/`from` of "completed"). A Status it does have is kept.
 */
export function migrateFilters(raw: unknown, viewHint?: unknown): Filters {
  const f = normalizeFilters(raw);
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const hasStatus = typeof r.status === 'string' && ENUMS.status.includes(r.status);
  const completed = [viewHint, r.view, r.base, r.from].some((v) => v === 'completed');
  return !hasStatus && completed ? { ...f, status: 'done' } : f;
}

/** Completed tasks, newest completion first. */
export const byCompletion = (a: Task, b: Task) => (b.completedAt ?? '').localeCompare(a.completedAt ?? '');

export function applyFilters(list: Task[], f: Filters, me: string, tree: Tree, teams: Team[] = []): Task[] {
  const t = today();
  const q = f.q.trim().toLowerCase();
  const sectionNotebook = new Map(tree.sections.map((s) => [s.id, s.notebookId]));
  const pageSection = new Map(tree.pages.map((p) => [p.id, p.sectionId]));
  // Any of the values matches (or, with "not", none does); no values: no condition.
  const matches = (p: Pick, test: (v: string) => boolean) => !p.values.length || p.values.some(test) !== p.not;
  const sectionSets = new Map(f.sectionId.values.map((id) => [id, sectionDescendants(tree, id)]));
  const teamSets = new Map(f.teamId.values.filter((v) => v !== 'none').map((id) => [id, teamScope(id, f.includeSubteams, teams)]));
  const assignedBy = { ...f.assignedBy, values: f.assignedBy.values.map((v) => (v === 'me' ? me : v)) };
  return list.filter((x) => {
    if (f.status !== 'any' && x.status !== f.status) return false;
    if (q && !x.title.toLowerCase().includes(q) && !x.description.toLowerCase().includes(q)) return false;
    if (
      !matches(f.assignee, (v) =>
        v === 'me' ? isMine(x, me) : v === 'unassigned' ? !x.assigneeId : v === 'others' ? !!x.assigneeId && x.assigneeId !== me : x.assigneeId === v,
      )
    )
      return false;
    if (!matches(assignedBy, (v) => x.assignedBy === v)) return false;
    if (!matches(f.priority, (v) => x.priority === Number(v))) return false;
    if (f.due === 'overdue' && !(x.dueDate && x.dueDate < t)) return false;
    if (f.due === 'today' && !(x.dueDate && x.dueDate <= t)) return false;
    if (f.due === 'week' && !(x.dueDate && x.dueDate <= addDays(t, 7))) return false;
    if (f.due === 'none' && x.dueDate) return false;
    if (!matches(f.source, (v) => (v === 'notes' ? !!x.pageId : !x.pageId))) return false;
    const section = x.pageId ? pageSection.get(x.pageId) : undefined;
    if (!matches(f.notebookId, (v) => !!section && sectionNotebook.get(section) === v)) return false;
    if (!matches(f.sectionId, (v) => !!section && !!sectionSets.get(v)?.has(section))) return false;
    if (!matches(f.pageId, (v) => x.pageId === v)) return false;
    if (!matches(f.teamId, (v) => (v === 'none' ? !x.teamId : !!x.teamId && !!teamSets.get(v)?.has(x.teamId)))) return false;
    const tags = x.tagIds ?? [];
    if (f.tagsAny.length && !f.tagsAny.some((id) => tags.includes(id))) return false;
    if (f.tagsNone.length && f.tagsNone.some((id) => tags.includes(id))) return false;
    return true;
  });
}

/** What a team's label is made of. */
type TeamName = { id: string; name: string; parentId?: string | null };

/** "Staff › Worship" for a subteam, the name for a team. */
export function teamLabel(team: TeamName, teams: readonly TeamName[]): string {
  const parent = team.parentId ? teams.find((x) => x.id === team.parentId) : undefined;
  return parent ? `${parent.name} › ${team.name}` : team.name;
}

/** Teams in display order: each team followed by its subteams. */
export function orderedTeams(teams: Team[]): Team[] {
  const byPos = (a: Team, b: Team) => a.position - b.position || a.name.localeCompare(b.name);
  const top = teams.filter((t) => !t.parentId || !teams.some((p) => p.id === t.parentId)).sort(byPos);
  return top.flatMap((t) => [t, ...teams.filter((s) => s.parentId === t.id).sort(byPos)]);
}

/** The first team (in display order) with this label ("Parent › Child" for subteams; names compared without case). */
function teamByLabel(label: string, teams: Team[]): Team {
  const k = label.trim().toLocaleLowerCase();
  return orderedTeams(teams).find((t) => teamLabel(t, teams).trim().toLocaleLowerCase() === k)!;
}
function teamIdsByLabel(label: string, teams: Team[]): string[] {
  const k = label.trim().toLocaleLowerCase();
  return teams.filter((t) => teamLabel(t, teams).trim().toLocaleLowerCase() === k).map((t) => t.id);
}

function teamOrder(team: Team, teams: Team[]): number {
  return orderedTeams(teams).findIndex((t) => t.id === team.id);
}

export interface MemberStats {
  open: number;
  overdue: number;
  dueToday: number;
  doneThisWeek: number;
}

export function memberStats(all: Task[], memberId: string | null): MemberStats {
  const t = today();
  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString();
  const s: MemberStats = { open: 0, overdue: 0, dueToday: 0, doneThisWeek: 0 };
  for (const x of all) {
    if (x.assigneeId !== memberId) continue;
    if (x.status === 'open') {
      s.open++;
      if (x.dueDate && x.dueDate < t) s.overdue++;
      if (x.dueDate === t) s.dueToday++;
    } else if (x.completedAt && x.completedAt > weekAgo) s.doneThisWeek++;
  }
  return s;
}

export interface Productivity {
  /** Tasks I completed today. */
  doneToday: number;
  /** My open tasks due today or overdue. */
  left: number;
  /** Consecutive days (ending today, or yesterday if nothing is done yet today) with at least one completion by me. */
  streak: number;
  /** Completions per day for the last 7 days, oldest first. */
  week: number[];
}

/** Stats for the strip on Today. Only sees what the client has loaded (30 days of completions). */
export function productivity(all: Task[], me: string, now = new Date()): Productivity {
  const t = today(now);
  const perDay = new Map<string, number>();
  let left = 0;
  for (const x of all) {
    if (x.status === 'done' && x.completedBy === me && x.completedAt) {
      const d = today(new Date(x.completedAt));
      perDay.set(d, (perDay.get(d) ?? 0) + 1);
    } else if (x.status === 'open' && isMine(x, me) && x.dueDate && x.dueDate <= t) left++;
  }
  let streak = 0;
  let d = perDay.get(t) ? t : addDays(t, -1);
  while (perDay.get(d)) {
    streak++;
    d = addDays(d, -1);
  }
  const week = Array.from({ length: 7 }, (_, i) => perDay.get(addDays(t, i - 6)) ?? 0);
  return { doneToday: perDay.get(t) ?? 0, left, streak, week };
}

/**
 * Which of a view's tasks get a row of their own (docs/design/task-model.md §2, tasks-page.md §4):
 *   - a task that isn't a subtask: yes;
 *   - a subtask WITH a due date: yes, in its date group with "↳ Parent" (and it is listed under its parent too);
 *   - a subtask WITHOUT a due date: only under its parent when the parent is in the list; when the parent isn't (a
 *     filter matches the subtask and not its parent, or the parent is done), it gets its own row with ↳.
 * Each task is one row at most, so group counts count each task once (the list under a parent isn't counted).
 */
export function ownRows(list: Task[]): Task[] {
  const shown = new Set(list.map((t) => t.id));
  return list.filter((t) => !t.parentId || !!t.dueDate || !shown.has(t.parentId));
}

/**
 * Tab on rows of a task list: the task they go under. `rows` are the top-level rows on screen, top to bottom; it is the
 * nearest one above the first picked row that can take them. Passed over: the picked rows themselves, subtasks with a
 * row of their own, and a task completed a moment ago that is about to leave the list (`lingering`): under it the
 * tasks would go out of sight with it. Null when there is none.
 */
export function parentRowAbove(rows: string[], picked: ReadonlySet<string>, task: (id: string) => Task | undefined, lingering: Record<string, true> = {}): Task | null {
  const first = rows.findIndex((id) => picked.has(id));
  for (let i = first - 1; i >= 0; i--) {
    const t = task(rows[i]);
    if (!t || picked.has(t.id) || t.parentId) continue;
    if (t.status === 'done' && lingering[t.id]) continue;
    return t;
  }
  return null;
}

/** A parent's subtasks as listed under it: open ones first (dated by date, then undated by age), then done ones. */
export function subtasksUnder(subs: Task[]): Task[] {
  const rank = (t: Task) => (t.status === 'done' ? 2 : t.dueDate ? 0 : 1);
  return [...subs].sort((a, b) => rank(a) - rank(b) || (a.dueDate ?? '').localeCompare(b.dueDate ?? '') || a.createdAt.localeCompare(b.createdAt));
}

const subtaskCache = new WeakMap<Record<string, Task>, Map<string, Task[]>>();

/** parentId → its subtasks (oldest first), cached per tasks map. */
export function subtaskIndex(tasks: Record<string, Task>): Map<string, Task[]> {
  let m = subtaskCache.get(tasks);
  if (m) return m;
  m = new Map();
  for (const t of Object.values(tasks)) if (t.parentId) m.set(t.parentId, [...(m.get(t.parentId) ?? []), t]);
  for (const list of m.values()) list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  subtaskCache.set(tasks, m);
  return m;
}
