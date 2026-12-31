// Pure parts of saved views (no API or platform imports, so unit tests can load them).
import { migrateFilters, normalizeFilters, sameFilters, type Filters, type GroupKey, type SortKey } from '../../lib/taskViews.ts';
import { groupOf, setupFromQuery, sortOf, type BaseId, type ViewSetup } from './viewSetup.ts';
import type { CalendarMode, Presentation, SavedTaskView } from './savedViewTypes.ts';

export interface SavedView {
  id: string;
  name: string;
  filters: Filters;
  sort: SortKey;
  group: GroupKey;
  /** The view it starts from (views saved before bases existed: All tasks). */
  base: BaseId;
  /** Finished tasks are listed too (the Completed toggle). */
  showCompleted: boolean;
  /** Every member of the workspace sees it. */
  shared: boolean;
  ownerId: string;
  position: number;
  /**
   * Unified workspaces: the workspace chips saved with the view ([] = all workspaces); undefined for views saved
   * before (opening one leaves the chips as they are). Stored as query.filters.workspaces (the server keeps
   * filters as given).
   */
  workspaces?: string[];
  /** Its manual order (top-level task ids; query.order), used when its sort is Manual (./manualOrder.ts). */
  order?: string[];
  /**
   * Account-level views (/saved-views): the workspace a shared view belongs to (its scope is that workspace alone);
   * null for a personal view. Per-workspace views (older servers): the workspace they were listed in when shared.
   */
  sharedWorkspaceId?: string | null;
  /** List or calendar (default list). */
  presentation?: Presentation;
  calendarMode?: CalendarMode | null;
  /** The server says the caller may change it (account-level views). */
  canEdit?: boolean;
  /** Its picked workspaces were all deleted: it is kept and asks the user to pick again. */
  scopeGone?: boolean;
}

/** An account-level view (GET /saved-views) as the app holds it. Scope 'all' is [] (as the chips say "all"). */
export function fromAccountView(v: SavedTaskView): SavedView {
  const { base, setup } = setupFromQuery(v.query);
  const picked = v.workspaces === 'all' ? [] : v.workspaces.filter((x) => typeof x === 'string');
  return {
    id: v.id,
    name: v.name,
    ...setup,
    base,
    shared: v.sharedWorkspaceId != null,
    sharedWorkspaceId: v.sharedWorkspaceId ?? null,
    ownerId: v.ownerId,
    position: v.position,
    workspaces: v.sharedWorkspaceId ? [v.sharedWorkspaceId] : picked,
    scopeGone: !v.sharedWorkspaceId && v.workspaces !== 'all' && picked.length === 0,
    order: Array.isArray(v.query?.order) ? v.query.order.filter((x): x is string => typeof x === 'string') : undefined,
    presentation: v.presentation === 'calendar' ? 'calendar' : 'list',
    calendarMode: v.calendarMode === 'week' || v.calendarMode === 'month' ? v.calendarMode : null,
    canEdit: v.canEdit,
  };
}

/** The scope a view is saved with on /saved-views: the chips ([] = all workspaces). */
export const scopeOfChips = (chips: readonly string[]): 'all' | string[] => (chips.length ? [...chips] : 'all');

/**
 * The views panel's groups (design §2.4, §5): "My views" (personal ones, always listed) and one "Shared in
 * <Workspace>" group per workspace in the user's order. Every one is listed whichever workspaces the Tasks page shows:
 * opening a view shows its own workspace. `wsOrder`: the user's workspaces in order.
 */
export function viewGroups(views: readonly SavedView[], wsOrder: readonly string[]): { mine: SavedView[]; shared: { workspaceId: string; views: SavedView[] }[] } {
  const mine = views.filter((v) => !v.sharedWorkspaceId);
  const byWs = new Map<string, SavedView[]>();
  for (const v of views) if (v.sharedWorkspaceId) byWs.set(v.sharedWorkspaceId, [...(byWs.get(v.sharedWorkspaceId) ?? []), v]);
  const rank = (ws: string) => {
    const i = wsOrder.indexOf(ws);
    return i < 0 ? 1e6 : i;
  };
  const shared = [...byWs.entries()].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b)).map(([workspaceId, list]) => ({ workspaceId, views: list }));
  return { mine, shared };
}

/** Do the chips differ from what a view remembers? (A view that remembers nothing follows the chips.) */
export function chipsDiffer(saved: readonly string[] | undefined, chips: readonly string[]): boolean {
  return !!saved && (saved.length !== chips.length || saved.some((w) => !chips.includes(w)));
}

/**
 * A saved view's workspaces on show are not the ones it remembers (or the ones it picked are all gone): the view shows
 * as modified, and every Reset (by the title, in the ribbon, in the phone's menu) is offered.
 */
export function scopeChanged(saved: Pick<SavedView, 'workspaces' | 'scopeGone'> | undefined, chips: readonly string[]): boolean {
  return !!saved && (!!saved.scopeGone || chipsDiffer(saved.workspaces, chips));
}

/** The saved workspace chips in a stored query's filters, if any. */
export function workspacesOf(filters: unknown): string[] | undefined {
  const w = filters && typeof filters === 'object' ? (filters as { workspaces?: unknown }).workspaces : undefined;
  return Array.isArray(w) ? w.filter((x): x is string => typeof x === 'string') : undefined;
}

export { groupOf, sortOf };

/** A saved view's stored setup. */
export const setupOf = (v: SavedView): ViewSetup => ({ filters: v.filters, sort: v.sort, group: v.group, showCompleted: v.showCompleted });

/** The URL that opens a saved view, in the view it starts from (as a calendar when it is one). */
export function savedViewPath(wsId: string, v: Pick<SavedView, 'id' | 'base'> & Partial<Pick<SavedView, 'presentation' | 'calendarMode'>>): string {
  const cal = v.presentation === 'calendar' ? `&show=calendar${v.calendarMode === 'week' ? '&mode=week' : ''}` : '';
  return `/w/${wsId}/tasks/${v.base}?view=${encodeURIComponent(v.id)}${cal}`;
}

/** Parse device-stored views (the old format) defensively: unknown fields dropped, missing ones defaulted. */
export function parseSavedViews(raw: string | null): SavedView[] {
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const out: SavedView[] = [];
  for (const v of data) {
    if (!v || typeof v !== 'object' || typeof v.name !== 'string' || typeof v.id !== 'string') continue;
    out.push({ id: v.id, name: v.name.slice(0, 60), filters: migrateFilters(v.filters, v.view ?? v.base), sort: sortOf(v.sort), group: groupOf(v.group), base: 'all', showCompleted: false, shared: false, ownerId: '', position: out.length });
  }
  return out;
}

export function sameView(v: SavedView, filters: Filters, sort: SortKey, group: GroupKey) {
  return v.sort === sort && v.group === group && sameFilters(v.filters, filters);
}

/**
 * The saved view All Tasks is showing, for its heading: the one the link (?view=) names, even after
 * its filters were edited; otherwise one the current filters match exactly (not a view that is just
 * "no filters", which plain All Tasks would otherwise be mistaken for).
 */
export function openedView(views: SavedView[], viewParam: string | null, filters: Filters, sort: SortKey, group: GroupKey): SavedView | undefined {
  const named = viewParam ? views.find((v) => v.id === viewParam) : undefined;
  if (named) return named;
  return views.find((v) => sameView(v, filters, sort, group) && !sameView(v, normalizeFilters(null), 'due', 'none'));
}
