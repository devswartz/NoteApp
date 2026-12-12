// What makes a task view look the way it does, and what each built-in view starts with (docs/design/tasks-page.md §3).
// A view is a starting set (its base) plus a setup: filters (search text included), sort, group and the Completed
// toggle. Saved views store a base and a setup; "modified" is the current setup differing from the stored one.
// Pure (no store or platform imports), so unit tests load it.
import { DEFAULT_FILTERS, NO_PICK, migrateFilters, sameFilters, type Filters, type GroupKey, type SortKey, type ViewId } from '../../lib/taskViews.ts';

/** The starting sets a view (built-in or saved) can have. Team is All tasks grouped by assignee. */
export type BaseId = 'today' | 'upcoming' | 'my' | 'all' | 'team';
export const BASES: BaseId[] = ['today', 'upcoming', 'my', 'all', 'team'];
export const BASE_LABELS: Record<BaseId, string> = { today: 'Today', upcoming: 'Upcoming', my: 'My Tasks', all: 'All tasks', team: 'Team' };

export interface ViewSetup {
  filters: Filters;
  sort: SortKey;
  group: GroupKey;
  showCompleted: boolean;
}

/**
 * How a built-in view opens. Today, Upcoming and My Tasks are "mine" by their base (a locked Me chip). My Tasks is
 * grouped by workspace and page, Today and Upcoming by date.
 */
export function viewDefaults(base: BaseId): ViewSetup {
  const filters: Filters = { ...DEFAULT_FILTERS, assignee: NO_PICK };
  const group: GroupKey = base === 'all' ? 'none' : base === 'team' ? 'assignee' : base === 'my' ? 'place' : 'due';
  return { filters, sort: 'due', group, showCompleted: false };
}

/** Today, Upcoming and My Tasks only ever show my tasks: their Me chip is locked and the Assignee filter doesn't apply. */
export const lockedMe = (base: BaseId) => base === 'today' || base === 'upcoming' || base === 'my';

export const isBase = (v: unknown): v is BaseId => BASES.includes(v as BaseId);
/** The base of a route's view id (the old Calendar route and unknown ids have none). */
export const baseOfView = (v: ViewId | string): BaseId | null => (isBase(v) ? v : null);

export function sameSetup(a: ViewSetup, b: ViewSetup): boolean {
  return a.sort === b.sort && a.group === b.group && a.showCompleted === b.showCompleted && sameFilters(a.filters, b.filters);
}

/** Has the user narrowed the view beyond how it opens (filters or search), as opposed to only re-laying it out? */
export function narrows(current: ViewSetup, opened: ViewSetup): boolean {
  return !sameFilters({ ...current.filters, q: current.filters.q.trim() }, opened.filters);
}

const SORTS: SortKey[] = ['due', 'priority', 'created', 'title', 'manual'];
const GROUPS: GroupKey[] = ['none', 'due', 'assignee', 'note', 'priority', 'team', 'place'];
export const sortOf = (v: unknown): SortKey => (SORTS.includes(v as SortKey) ? (v as SortKey) : 'due');
export const groupOf = (v: unknown): GroupKey => (GROUPS.includes(v as GroupKey) ? (v as GroupKey) : 'none');

/**
 * A stored query (task_views.query, free JSON) → base and setup. Views saved before bases existed are All tasks;
 * their Status "All" becomes the Completed toggle (Status Completed stays a filter: only finished tasks).
 */
export function setupFromQuery(query: unknown): { base: BaseId; setup: ViewSetup } {
  const q = query && typeof query === 'object' ? (query as Record<string, unknown>) : {};
  const base = isBase(q.base) ? q.base : 'all';
  let filters = migrateFilters(q.filters, q.view);
  let showCompleted = q.showCompleted === true;
  if (filters.status === 'any') {
    filters = { ...filters, status: 'open' };
    showCompleted = true;
  }
  return { base, setup: { filters, sort: sortOf(q.sort), group: q.group === undefined && base !== 'all' ? viewDefaults(base).group : groupOf(q.group), showCompleted } };
}

/**
 * The query stored for a view (filters may carry `workspaces` when the view remembers them; `order` is its manual
 * order, ./manualOrder.ts).
 */
export function queryOf(base: BaseId, s: ViewSetup, workspaces?: string[], order?: string[]) {
  return {
    base,
    layout: 'list' as const,
    filters: workspaces ? { ...s.filters, workspaces } : s.filters,
    sort: s.sort,
    group: s.group,
    showCompleted: s.showCompleted,
    ...(order?.length ? { order } : {}),
  };
}

/**
 * The query stored on /saved-views (account-level views): no workspaces (the scope is its own field) and no layout
 * (list or calendar is `presentation`).
 */
export function accountQueryOf(base: BaseId, s: ViewSetup, order?: string[]) {
  return {
    base,
    filters: s.filters as unknown as Record<string, unknown>,
    sort: s.sort,
    group: s.group,
    showCompleted: s.showCompleted,
    ...(order?.length ? { order } : {}),
  };
}
