// Pure parts of saved views (no API or platform imports, so unit tests can load them).
import { migrateFilters, normalizeFilters, sameFilters, type Filters, type GroupKey, type SortKey } from '../../lib/taskViews.ts';
import { groupOf, sortOf, type BaseId, type ViewSetup } from './viewSetup.ts';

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
}

/** The saved workspace chips in a stored query's filters, if any. */
export function workspacesOf(filters: unknown): string[] | undefined {
  const w = filters && typeof filters === 'object' ? (filters as { workspaces?: unknown }).workspaces : undefined;
  return Array.isArray(w) ? w.filter((x): x is string => typeof x === 'string') : undefined;
}

export { groupOf, sortOf };

/** A saved view's stored setup. */
export const setupOf = (v: SavedView): ViewSetup => ({ filters: v.filters, sort: v.sort, group: v.group, showCompleted: v.showCompleted });

/** The URL that opens a saved view, in the view it starts from. */
export function savedViewPath(wsId: string, v: Pick<SavedView, 'id' | 'base'>): string {
  return `/w/${wsId}/tasks/${v.base}?view=${encodeURIComponent(v.id)}`;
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
