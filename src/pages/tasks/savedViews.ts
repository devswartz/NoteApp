// Saved views for All Tasks: named filter + sort + group presets, stored on the server
// (task_views, migration 014) so they follow the user to every device. Personal by
// default; owners and admins can share one with the whole workspace.
//
// Views that older versions kept on this device (platform.kv) are uploaded the first
// time the views of that workspace load, then removed from the device.
//
// Stable interface for other areas (the Tasks side panel lists these):
//   useSavedViews(wsId) → SavedView[]   (each has id, name, shared, …)
//   savedViewPath(wsId, viewId) → the URL that opens the view in All Tasks
import { useEffect } from 'react';
import { create } from 'zustand';
import { useStore } from '../../store.ts';
import { useTaskView } from './taskViewState.ts';
import { del, patch, post } from '../../api.ts';
import { platform } from '../../platform/index.ts';
import { cached } from '../../store/cache.ts';
import { positionAt } from '../../components/shell/treePosition.ts';
import { errorToast } from '../../store/toasts.ts';
import { parseSavedViews, workspacesOf, type SavedView } from './savedViewsCore.ts';
import { queryOf, setupFromQuery, type BaseId, type ViewSetup } from './viewSetup.ts';
import { orderOf } from './manualOrder.ts';
import type { TaskView } from '../../../shared/types.ts';

const deviceKey = (wsId: string) => `noteapp.taskViews.${wsId}`;

export { openedView, parseSavedViews, sameView, savedViewPath, setupOf, type SavedView } from './savedViewsCore.ts';
function fromServer(v: TaskView): SavedView {
  const { base, setup } = setupFromQuery(v.query);
  return {
    id: v.id,
    name: v.name,
    ...setup,
    base,
    shared: v.shared,
    ownerId: v.ownerId,
    position: v.position,
    workspaces: workspacesOf(v.query?.filters),
    order: orderOf(v.query),
  };
}

const useViews = create<{ byWs: Record<string, SavedView[] | undefined> }>(() => ({ byWs: {} }));
const inFlight = new Map<string, Promise<void>>();

/** Upload views an older version kept on this device; ids make it safe to retry. */
async function uploadDeviceViews(wsId: string) {
  const local = parseSavedViews(platform.kv.get(deviceKey(wsId)));
  if (!local.length) return false;
  for (const v of local) {
    try {
      await post(`/workspaces/${wsId}/task-views`, { id: v.id, name: v.name, query: queryOf('all', v) });
    } catch (e) {
      // 409: that id is someone else's (another account on this device): skip it. Anything else: try again next time.
      if ((e as { status?: number }).status !== 409) return false;
    }
  }
  platform.kv.remove(deviceKey(wsId));
  return true;
}

/** (Re)load a workspace's views from the server. */
export function loadSavedViews(wsId: string): Promise<void> {
  const running = inFlight.get(wsId);
  if (running) return running;
  const p = (async () => {
    try {
      await uploadDeviceViews(wsId).catch(() => false);
      const list = await cached<TaskView[]>(`task-views:${wsId}`, `/workspaces/${wsId}/task-views`);
      useViews.setState((s) => ({ byWs: { ...s.byWs, [wsId]: list.map(fromServer).sort((a, b) => a.position - b.position) } }));
    } catch {
      // Offline with nothing cached: no views yet.
      useViews.setState((s) => ({ byWs: { ...s.byWs, [wsId]: s.byWs[wsId] ?? [] } }));
    } finally {
      inFlight.delete(wsId);
    }
  })();
  inFlight.set(wsId, p);
  return p;
}

/** Live event: views changed on the server. Reloads only workspaces already loaded. */
export function savedViewsChanged(wsId: string | null) {
  if (wsId && useViews.getState().byWs[wsId] !== undefined) void loadSavedViews(wsId);
}

const EMPTY: SavedView[] = [];

/** A workspace's saved views as loaded (no loading). */
export const savedViewsOf = (wsId: string): SavedView[] => useViews.getState().byWs[wsId] ?? EMPTY;

/** The signed-in user's saved views in a workspace (their own and shared ones), in order. Loads on first use. */
export function useSavedViews(wsId: string): SavedView[] {
  const views = useViews((s) => s.byWs[wsId]);
  useEffect(() => {
    if (wsId && views === undefined) void loadSavedViews(wsId);
  }, [wsId, views]);
  return views ?? EMPTY;
}

/** The saved view that is open right now (for the heading, the panel and the phone top bar), if any. */
export function useOpenedView(): SavedView | undefined {
  const wsId = useStore((s) => s.wsId) ?? '';
  const views = useSavedViews(wsId);
  const id = useTaskView((s) => s.savedId);
  return id ? views.find((v) => v.id === id) : undefined;
}

const setLocal =(wsId: string, fn: (list: SavedView[]) => SavedView[]) =>
  useViews.setState((s) => ({ byWs: { ...s.byWs, [wsId]: fn(s.byWs[wsId] ?? []) } }));

/** Save a view: its base and setup, and (when `workspaces` is given) the workspace chips it remembers. */
export async function createSavedView(
  wsId: string,
  v: { name: string; base: BaseId; setup: ViewSetup; workspaces?: string[]; shared?: boolean; order?: string[] },
): Promise<SavedView | null> {
  try {
    const created = fromServer(await post<TaskView>(`/workspaces/${wsId}/task-views`, { name: v.name, shared: !!v.shared, query: queryOf(v.base, v.setup, v.workspaces, v.order) }));
    setLocal(wsId, (list) => [...list.filter((x) => x.id !== created.id), created]);
    return created;
  } catch (e) {
    errorToast(e);
    return null;
  }
}

export async function updateSavedView(
  wsId: string,
  id: string,
  p: Partial<{ name: string; shared: boolean; position: number }> & { query?: { base: BaseId; setup: ViewSetup; workspaces?: string[]; order?: string[] } },
  opts: { quiet?: boolean } = {},
): Promise<boolean> {
  const body: Record<string, unknown> = {};
  if (p.name !== undefined) body.name = p.name;
  if (p.shared !== undefined) body.shared = p.shared;
  if (p.position !== undefined) body.position = p.position;
  if (p.query) body.query = queryOf(p.query.base, p.query.setup, p.query.workspaces, p.query.order);
  try {
    const updated = fromServer(await patch<TaskView>(`/task-views/${id}`, body));
    setLocal(wsId, (list) => list.map((x) => (x.id === id ? updated : x)).sort((a, b) => a.position - b.position));
    return true;
  } catch (e) {
    if (!opts.quiet) errorToast(e);
    return false;
  }
}

export async function deleteSavedView(wsId: string, id: string) {
  const before = useViews.getState().byWs[wsId];
  setLocal(wsId, (list) => list.filter((x) => x.id !== id));
  try {
    await del(`/task-views/${id}`);
  } catch (e) {
    useViews.setState((s) => ({ byWs: { ...s.byWs, [wsId]: before } }));
    errorToast(e);
  }
}


/**
 * Reorder: put view `id` before/after `targetId` among the views, or one step up/down (`target` = -1 / 1).
 * The order is the views' `position` (a personal view's is the user's own; a shared view's goes with it).
 */
export async function moveSavedView(wsId: string, id: string, target: string | -1 | 1, where: 'before' | 'after' = 'before') {
  const list = useViews.getState().byWs[wsId] ?? [];
  const from = list.findIndex((v) => v.id === id);
  if (from < 0) return;
  const sibs = list.filter((v) => v.id !== id);
  let index: number;
  if (typeof target === 'number') {
    index = from + target;
    if (index < 0 || index > sibs.length) return;
  } else {
    const t = sibs.findIndex((v) => v.id === target);
    if (t < 0) return;
    index = where === 'after' ? t + 1 : t;
  }
  if (index === from) return;
  const position = positionAt(sibs, index);
  setLocal(wsId, (l) => l.map((v) => (v.id === id ? { ...v, position } : v)).sort((a, b) => a.position - b.position));
  await updateSavedView(wsId, id, { position });
}
