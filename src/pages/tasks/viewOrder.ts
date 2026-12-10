// The open task view's manual order (./manualOrder.ts): which order it uses, and moving rows in it.
import { useStore } from '../../store.ts';
import { manualOrder, nextOrder, orderKey, useManualOrder } from './manualOrder.ts';
import { savedViewsOf, setupOf, updateSavedView, useSavedViews, type SavedView } from './savedViews.ts';
import { taskView, useTaskView } from './taskViewState.ts';

const EMPTY: string[] = [];

/** May the signed-in user change this saved view? Their own; a shared one as owner or admin. */
function mayChange(v: SavedView): boolean {
  const s = useStore.getState();
  const role = s.workspaces.find((w) => w.id === s.wsId)?.role ?? '';
  return v.ownerId === s.user?.id || (v.shared && (role === 'owner' || role === 'admin'));
}

/** The order a view uses: a pending save, then one kept on this device, then the saved view's own. */
function orderFor(key: string, view: SavedView | undefined, st = useManualOrder.getState()): string[] {
  return st.pending[key] ?? st.device[key]?.ids ?? view?.order ?? EMPTY;
}

/** The open view's manual order (re-renders when it changes). */
export function useViewOrder(): string[] {
  const wsId = useStore((s) => s.wsId) ?? '';
  const base = useTaskView((s) => s.base);
  const savedId = useTaskView((s) => s.savedId);
  const views = useSavedViews(wsId);
  const key = orderKey(wsId, base, savedId);
  const pending = useManualOrder((s) => s.pending[key]);
  const device = useManualOrder((s) => s.device[key]?.ids);
  const view = savedId ? views.find((v) => v.id === savedId) : undefined;
  return pending ?? device ?? view?.order ?? EMPTY;
}

/** The open view's manual order right now (for saving a view). */
export function currentOrder(): string[] {
  const wsId = useStore.getState().wsId ?? '';
  const { base, savedId } = useTaskView.getState();
  return orderFor(orderKey(wsId, base, savedId), savedId ? savedViewsOf(wsId).find((v) => v.id === savedId) : undefined);
}

/**
 * Rows were moved in one group: `shown` is every row on screen, `before`/`after` that group's ids. The view's sort
 * becomes Manual and the new order is kept (a saved view's on the server, at once).
 */
export async function moveRows(shown: string[], before: string[], after: string[]) {
  const wsId = useStore.getState().wsId ?? '';
  const { base, savedId } = useTaskView.getState();
  const key = orderKey(wsId, base, savedId);
  const view = savedId ? savedViewsOf(wsId).find((v) => v.id === savedId) : undefined;
  const next = nextOrder(orderFor(key, view), shown, before, after);
  if (useTaskView.getState().sort !== 'manual') taskView.setSort('manual');
  if (!savedId || !view || !mayChange(view)) {
    manualOrder.keep(key, next, savedId ? undefined : true);
    return;
  }
  // A saved view the user may change: its stored query gets Manual and the order (its other unsaved changes stay).
  manualOrder.pending(key, next);
  useTaskView.setState((s) => ({ opened: { ...s.opened, sort: 'manual' } }));
  const ok = await updateSavedView(wsId, view.id, { query: { base: view.base, setup: { ...setupOf(view), sort: 'manual' }, workspaces: view.workspaces, order: next } }, { quiet: true });
  // Offline or refused: the order stays on this device.
  if (!ok) manualOrder.keep(key, next);
  else manualOrder.forget(key);
  manualOrder.pending(key, null);
}
