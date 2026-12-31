// Saved task views: named presets (base, filters, search, sort, group, Completed, list or calendar) stored on the
// server so they follow the user to every device.
//
// Servers with the 'saved-views' feature (docs/rewrite/tasks-workspaces-calendar.md §2.2) keep them per user, above
// workspaces: GET /saved-views lists the user's own views (each spans all their workspaces or the ones picked) and the
// views shared in each workspace they belong to. Older servers keep them per workspace (/workspaces/:id/task-views,
// migration 014): there the current workspace's list is used, as before, and the chips ride in query.filters.workspaces.
//
// Views that much older versions kept on this device (platform.kv) are uploaded the first time views load, then
// removed from the device.
//
// Stable interface for other areas (the Tasks panel, ribbon and phone top bar list these):
//   useSavedViews(wsId) → SavedView[]   (each has id, name, shared, sharedWorkspaceId, workspaces, …)
//   savedViewPath(wsId, view) → the URL that opens the view
import { useEffect } from 'react';
import { create } from 'zustand';
import { useStore } from '../../store.ts';
import { useTaskView } from './taskViewState.ts';
import { del, patch, post } from '../../api.ts';
import { platform } from '../../platform/index.ts';
import { cached } from '../../store/cache.ts';
import { hasFeature } from '../../store/unified.ts';
import { positionAt } from '../../components/shell/treePosition.ts';
import { errorToast } from '../../store/toasts.ts';
import { fromAccountView, parseSavedViews, scopeOfChips, workspacesOf, type SavedView } from './savedViewsCore.ts';
import { accountQueryOf, queryOf, setupFromQuery, type BaseId, type ViewSetup } from './viewSetup.ts';
import { orderOf } from './manualOrder.ts';
import type { TaskView } from '../../../shared/types.ts';
import type { CalendarMode, Presentation, SavedTaskView, SavedTaskViewCreate, SavedTaskViewPatch } from './savedViewTypes.ts';

const deviceKey = (wsId: string) => `noteapp.taskViews.${wsId}`;

export { chipsDiffer, openedView, parseSavedViews, sameView, savedViewPath, scopeChanged, setupOf, viewGroups, type SavedView } from './savedViewsCore.ts';

/** A per-workspace view (older servers). Old servers keep `layout`, so a calendar view survives there too. */
function fromServer(v: TaskView): SavedView {
  const { base, setup } = setupFromQuery(v.query);
  return {
    id: v.id,
    name: v.name,
    ...setup,
    base,
    shared: v.shared,
    sharedWorkspaceId: v.shared ? v.workspaceId : null,
    ownerId: v.ownerId,
    position: v.position,
    workspaces: workspacesOf(v.query?.filters),
    order: orderOf(v.query),
    presentation: v.query?.layout === 'calendar' ? 'calendar' : 'list',
    calendarMode: null,
  };
}

interface ViewsState {
  /** 'account': GET /saved-views; 'workspace': per-workspace lists (older servers); null: not known yet. */
  mode: 'account' | 'workspace' | null;
  /** Account-level views as loaded (undefined: not yet). */
  account: SavedView[] | undefined;
  /** Older servers: each workspace's views as loaded. */
  byWs: Record<string, SavedView[] | undefined>;
}

const useViews = create<ViewsState>(() => ({ mode: null, account: undefined, byWs: {} }));
const inFlight = new Map<string, Promise<void>>();
const byPosition = (a: SavedView, b: SavedView) => a.position - b.position;

let modeKnown: Promise<'account' | 'workspace'> | null = null;
/** Which API this server has (asked once per session). */
function viewsMode(): Promise<'account' | 'workspace'> {
  const m = useViews.getState().mode;
  if (m) return Promise.resolve(m);
  modeKnown ??= hasFeature('saved-views').then((yes) => {
    const mode = yes ? 'account' : 'workspace';
    useViews.setState({ mode });
    return mode;
  });
  return modeKnown;
}

/** Forget everything (sign-out, or another user signing in). */
export function resetSavedViews() {
  modeKnown = null;
  useViews.setState({ mode: null, account: undefined, byWs: {} }, true);
}
useStore.subscribe((s, prev) => {
  if (s.user?.id !== prev.user?.id) resetSavedViews();
});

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

function once(key: string, run: () => Promise<void>): Promise<void> {
  const running = inFlight.get(key);
  if (running) return running;
  const p = run().finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

/** (Re)load the views: the account's (new servers) or a workspace's (older servers). */
export function loadSavedViews(wsId: string): Promise<void> {
  return viewsMode().then((mode) =>
    mode === 'account'
      ? once('account', async () => {
          try {
            if (wsId) await uploadDeviceViews(wsId).catch(() => false);
            const list = await cached<SavedTaskView[]>('saved-views', '/saved-views');
            useViews.setState({ account: list.map(fromAccountView).sort(byPosition) });
          } catch {
            // Offline with nothing cached: no views yet.
            useViews.setState((s) => ({ account: s.account ?? [] }));
          }
        })
      : once(`ws:${wsId}`, async () => {
          try {
            await uploadDeviceViews(wsId).catch(() => false);
            const list = await cached<TaskView[]>(`task-views:${wsId}`, `/workspaces/${wsId}/task-views`);
            useViews.setState((s) => ({ byWs: { ...s.byWs, [wsId]: list.map(fromServer).sort(byPosition) } }));
          } catch {
            useViews.setState((s) => ({ byWs: { ...s.byWs, [wsId]: s.byWs[wsId] ?? [] } }));
          }
        }),
  );
}

/** Live event: views changed on the server (`saved-views`, or the old per-workspace `task-views`). Reloads what is loaded. */
export function savedViewsChanged(wsId: string | null) {
  const s = useViews.getState();
  if (s.mode === 'account') {
    if (s.account !== undefined) void loadSavedViews(wsId ?? '');
  } else if (wsId && s.byWs[wsId] !== undefined) void loadSavedViews(wsId);
}

const EMPTY: SavedView[] = [];

/** The views as loaded (no loading): the account's, or (older servers) the workspace's. */
export const savedViewsOf = (wsId: string): SavedView[] => {
  const s = useViews.getState();
  return (s.mode === 'account' ? s.account : s.byWs[wsId]) ?? EMPTY;
};

/** Is this server on account-level views? (false until known) */
export const useAccountViews = () => useViews((s) => s.mode === 'account');
export const accountViews = () => useViews.getState().mode === 'account';

/** The signed-in user's saved views (their own and shared ones), in order. Loads on first use. */
export function useSavedViews(wsId: string): SavedView[] {
  const views = useViews((s) => (s.mode === 'account' ? s.account : s.mode === 'workspace' ? s.byWs[wsId] : undefined));
  useEffect(() => {
    if (views === undefined) void loadSavedViews(wsId);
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

function setLocal(wsId: string, fn: (list: SavedView[]) => SavedView[]) {
  useViews.setState((s) => (s.mode === 'account' ? { account: fn(s.account ?? []) } : { byWs: { ...s.byWs, [wsId]: fn(s.byWs[wsId] ?? []) } }));
}

export interface ViewContent {
  base: BaseId;
  setup: ViewSetup;
  /** The workspace chips ([] = all). Account views always have a scope; older servers only when remembered. */
  workspaces?: string[];
  order?: string[];
  presentation?: Presentation;
  calendarMode?: CalendarMode | null;
}

/** Save a new view. On older servers `shared` shares it in `wsId`; on new ones views start personal. */
export async function createSavedView(wsId: string, v: ViewContent & { name: string; shared?: boolean }): Promise<SavedView | null> {
  try {
    let created: SavedView;
    if ((await viewsMode()) === 'account') {
      const body: SavedTaskViewCreate = {
        name: v.name,
        query: accountQueryOf(v.base, v.setup, v.order),
        workspaces: scopeOfChips(v.workspaces ?? []),
        presentation: v.presentation ?? 'list',
        calendarMode: v.presentation === 'calendar' ? (v.calendarMode ?? 'month') : null,
      };
      created = fromAccountView(await post<SavedTaskView>('/saved-views', body));
    } else {
      const query = { ...queryOf(v.base, v.setup, v.workspaces, v.order), layout: v.presentation ?? 'list' };
      created = fromServer(await post<TaskView>(`/workspaces/${wsId}/task-views`, { name: v.name, shared: !!v.shared, query }));
    }
    setLocal(wsId, (list) => [...list.filter((x) => x.id !== created.id), created].sort(byPosition));
    return created;
  } catch (e) {
    errorToast(e);
    return null;
  }
}

export interface ViewChange {
  name?: string;
  position?: number;
  /** Share in this workspace (new servers: narrows the view to it), or null to make it personal again. */
  share?: string | null;
  query?: ViewContent;
}

export async function updateSavedView(wsId: string, id: string, p: ViewChange, opts: { quiet?: boolean } = {}): Promise<boolean> {
  try {
    let updated: SavedView;
    if ((await viewsMode()) === 'account') {
      const body: SavedTaskViewPatch = {};
      if (p.name !== undefined) body.name = p.name;
      if (p.position !== undefined) body.position = p.position;
      if (p.share !== undefined) body.sharedWorkspaceId = p.share;
      if (p.query) {
        body.query = accountQueryOf(p.query.base, p.query.setup, p.query.order);
        if (p.query.workspaces) body.workspaces = scopeOfChips(p.query.workspaces);
        if (p.query.presentation) {
          body.presentation = p.query.presentation;
          body.calendarMode = p.query.presentation === 'calendar' ? (p.query.calendarMode ?? 'month') : null;
        }
      }
      updated = fromAccountView(await patch<SavedTaskView>(`/saved-views/${encodeURIComponent(id)}`, body));
    } else {
      const body: Record<string, unknown> = {};
      if (p.name !== undefined) body.name = p.name;
      if (p.share !== undefined) body.shared = p.share !== null;
      if (p.position !== undefined) body.position = p.position;
      if (p.query) body.query = { ...queryOf(p.query.base, p.query.setup, p.query.workspaces, p.query.order), layout: p.query.presentation ?? 'list' };
      updated = fromServer(await patch<TaskView>(`/task-views/${id}`, body));
    }
    setLocal(wsId, (list) => list.map((x) => (x.id === id ? updated : x)).sort(byPosition));
    return true;
  } catch (e) {
    if (!opts.quiet) errorToast(e);
    return false;
  }
}

export async function deleteSavedView(wsId: string, id: string) {
  const before = savedViewsOf(wsId);
  setLocal(wsId, (list) => list.filter((x) => x.id !== id));
  try {
    await del((await viewsMode()) === 'account' ? `/saved-views/${encodeURIComponent(id)}` : `/task-views/${id}`);
  } catch (e) {
    setLocal(wsId, () => before);
    errorToast(e);
  }
}

/**
 * Reorder: put view `id` before/after `targetId`, or one step up/down (`target` = -1 / 1), among the views of its own
 * group (My views, or the views shared in one workspace). The order is the views' `position`.
 */
export async function moveSavedView(wsId: string, id: string, target: string | -1 | 1, where: 'before' | 'after' = 'before') {
  const all = savedViewsOf(wsId);
  const me = all.find((v) => v.id === id);
  if (!me) return;
  const list = all.filter((v) => (v.sharedWorkspaceId ?? null) === (me.sharedWorkspaceId ?? null));
  const from = list.findIndex((v) => v.id === id);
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
  setLocal(wsId, (l) => l.map((v) => (v.id === id ? { ...v, position } : v)).sort(byPosition));
  await updateSavedView(wsId, id, { position });
}
