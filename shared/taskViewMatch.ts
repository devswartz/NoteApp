// Does a task belong to a saved view? The server-side twin of the web's predicates (src/lib/taskViews.ts: isMine,
// inBase, applyFilters), for the AI connector's list_tasks({view_id}) (docs/rewrite/tasks-workspaces-calendar.md §6).
// Pure: the caller supplies tag and team names and where pages are. Tags and teams match BY NAME (trimmed, case-insensitive) across the
// view's workspaces (§4), so a view saved in one workspace finds the same-named tag or team in another. A subteam goes
// by its full label ("Youth › Music"), so it never matches a "Music" under another team.
//
// Applied: base (today, upcoming, my, team, all), status (and showCompleted), assignee (not on today, upcoming and my:
// those are mine already), assignedBy, priority, due, source, notebookId, sectionId (+ the sections inside), pageId,
// team (+ subteams), tagsAny, tagsNone, q.
import { addDays, today } from './dates.ts';
import { todayIn } from './recurrence.ts';
import type { Task, TaskViewQuery } from './types.ts';

/** Upcoming covers tomorrow through this many days ahead (as src/lib/taskViews.ts). */
export const UPCOMING_DAYS = 14;

/** Assigned to me, or unassigned tasks I created (personal to-dos). */
export const isMine = (t: Pick<Task, 'assigneeId' | 'createdBy'>, me: string) => t.assigneeId === me || (!t.assigneeId && t.createdBy === me);

/**
 * A built-in view's starting set: Today / Upcoming / My Tasks are mine (by date); All tasks and Team are everything.
 * A finished task is on Today when it was finished today, whenever it was due.
 */
export function inBase(base: string, me: string, t: string, dayOf: (at: string) => string): (x: Task) => boolean {
  if (base === 'today') return (x) => isMine(x, me) && (x.status === 'done' ? !!x.completedAt && dayOf(x.completedAt) === t : !!x.dueDate && x.dueDate <= t);
  if (base === 'upcoming') {
    const last = addDays(t, UPCOMING_DAYS);
    return (x) => isMine(x, me) && !!x.dueDate && x.dueDate > t && x.dueDate <= last;
  }
  if (base === 'my') return (x) => isMine(x, me);
  return () => true;
}

interface FilterPick {
  values: string[];
  not: boolean;
}

const strings = (v: unknown, max = 50): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length <= 200).slice(0, max) : []);

/** A filter pick from JSON: {values, not}, or one value as older versions stored it ('any' = off). */
function pickOf(raw: unknown): FilterPick {
  if (typeof raw === 'string') return { values: raw === 'any' || raw.length > 200 ? [] : [raw], not: false };
  if (raw && typeof raw === 'object') {
    const r = raw as Record<string, unknown>;
    return { values: [...new Set(strings(r.values))], not: r.not === true };
  }
  return { values: [], not: false };
}

/** The view's status filter: open (default), done or any; showCompleted lists finished tasks too. */
export function viewStatus(q: TaskViewQuery): 'open' | 'done' | 'any' {
  const s = (q.filters ?? {}).status;
  const status = s === 'done' || s === 'any' ? s : 'open';
  return status === 'open' && q.showCompleted ? 'any' : status;
}

/** Does the view filter by notebook or section (so the caller must look up where the pages are)? */
export function viewNeedsPlaces(q: TaskViewQuery): boolean {
  const f = (q.filters ?? {}) as Record<string, unknown>;
  return [f.notebookId, f.sectionId].some((p) => pickOf(p).values.length > 0);
}

export interface ViewMatchContext {
  me: string;
  /** Lower-cased, trimmed name of a tag id (any of the view's or the tasks' workspaces). */
  tagName: (id: string) => string | undefined;
  /** Lower-cased, trimmed name of a team id, and its parent team's id. */
  team: (id: string) => { name: string; parentId: string | null } | undefined;
  /** A page's notebook, and its section with the sections around it; undefined when the user can't see the page. */
  place: (pageId: string) => { notebookId: string; sectionIds: string[] } | undefined;
  /** The user's IANA time zone: what "today" is, and on which day a task was finished. Default: the server's. */
  zone?: string;
}

const norm = (s: string) => s.trim().toLowerCase();

/** A predicate for the view's base and filters. */
export function viewMatcher(q: TaskViewQuery, ctx: ViewMatchContext): (x: Task) => boolean {
  const f = (q.filters ?? {}) as Record<string, unknown>;
  const { me, zone } = ctx;
  const t = zone ? todayIn(zone) : today();
  const baseId = typeof q.base === 'string' ? q.base : 'all';
  const base = inBase(baseId, me, t, (at) => (zone ? todayIn(zone, new Date(at)) : today(new Date(at))));
  const status = viewStatus(q);
  const text = typeof f.q === 'string' ? norm(f.q) : '';
  const assignee = baseId === 'today' || baseId === 'upcoming' || baseId === 'my' ? pickOf(undefined) : pickOf(f.assignee);
  const assignedBy = pickOf(f.assignedBy);
  assignedBy.values = assignedBy.values.map((v) => (v === 'me' ? me : v));
  const priority = pickOf(f.priority);
  const source = pickOf(f.source);
  const notebook = pickOf(f.notebookId);
  const section = pickOf(f.sectionId);
  const page = pickOf(f.pageId);
  const team = pickOf(f.teamId);
  const subteams = f.includeSubteams !== false;
  const due = typeof f.due === 'string' ? f.due : 'any';
  const names = (ids: string[]) => new Set(ids.map((id) => ctx.tagName(id)).filter((n): n is string => !!n));
  const tagsAny = strings(f.tagsAny);
  const tagsNone = strings(f.tagsNone);
  const anyNames = names(tagsAny);
  const noneNames = names(tagsNone);
  /** A team's label, and its parent's when subteams count. */
  const teamLabels = (id: string, withParent: boolean): string[] => {
    const own = ctx.team(id);
    const parent = own?.parentId ? ctx.team(own.parentId) : undefined;
    if (!own) return [];
    return parent ? [`${parent.name} › ${own.name}`, ...(withParent ? [parent.name] : [])] : [own.name];
  };
  const pickedTeams = new Set(team.values.filter((v) => v !== 'none').flatMap((id) => teamLabels(id, false)));
  const teamNone = team.values.includes('none');
  // Any value matches (or, with "not", none does); no values: no condition.
  const matches = (p: FilterPick, test: (v: string) => boolean) => !p.values.length || p.values.some(test) !== p.not;
  return (x) => {
    if (!base(x)) return false;
    if (status !== 'any' && x.status !== status) return false;
    if (text && !x.title.toLowerCase().includes(text) && !(x.description ?? '').toLowerCase().includes(text)) return false;
    if (
      !matches(assignee, (v) =>
        v === 'me' ? isMine(x, me) : v === 'unassigned' ? !x.assigneeId : v === 'others' ? !!x.assigneeId && x.assigneeId !== me : x.assigneeId === v,
      )
    )
      return false;
    if (!matches(assignedBy, (v) => x.assignedBy === v)) return false;
    if (!matches(priority, (v) => x.priority === Number(v))) return false;
    if (due === 'overdue' && !(x.dueDate && x.dueDate < t)) return false;
    if (due === 'today' && !(x.dueDate && x.dueDate <= t)) return false;
    if (due === 'week' && !(x.dueDate && x.dueDate <= addDays(t, 7))) return false;
    if (due === 'none' && x.dueDate) return false;
    if (!matches(source, (v) => (v === 'notes' ? !!x.pageId : !x.pageId))) return false;
    const place = x.pageId ? ctx.place(x.pageId) : undefined;
    if (!matches(notebook, (v) => place?.notebookId === v)) return false;
    if (!matches(section, (v) => !!place?.sectionIds.includes(v))) return false;
    if (!matches(page, (v) => x.pageId === v)) return false;
    if (team.values.length) {
      const hit = x.teamId ? teamLabels(x.teamId, subteams).some((n) => pickedTeams.has(n)) : teamNone;
      if (hit === team.not) return false;
    }
    const tags = (x.tagIds ?? []).map((id) => ctx.tagName(id)).filter((n): n is string => !!n);
    if (tagsAny.length && !tags.some((n) => anyNames.has(n))) return false;
    if (tagsNone.length && tags.some((n) => noneNames.has(n))) return false;
    return true;
  };
}

/** Lower-case a name as the matcher compares names. */
export const matchName = norm;
