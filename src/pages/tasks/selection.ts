// Multi-selection of task rows for bulk actions (list views only).
import { create } from 'zustand';

interface SelectionState {
  ids: Set<string>;
  /** Last row clicked without Shift: the anchor for Shift-click ranges. */
  anchor: string | null;
  /** The row last focused or clicked: the ribbon's task actions apply to it when nothing is selected. */
  focus: string | null;
  /** "Select tasks" mode: every row shows its select box, a click anywhere on a row toggles it, and the bulk bar
   *  stays (with nothing picked: "Click tasks to select them") until Done or Esc. */
  mode: boolean;
}

export const useSelection = create<SelectionState>(() => ({ ids: new Set(), anchor: null, focus: null, mode: false }));

/** What the ribbon's task actions apply to: the selection, else the focused row (still on screen), else nothing. */
export function actionTargets(s: Pick<SelectionState, 'ids' | 'focus'> = useSelection.getState()): string[] {
  if (s.ids.size) return [...s.ids];
  return s.focus ? [s.focus] : [];
}

/** Task ids in on-screen order. */
function visibleIds(): string[] {
  return [...document.querySelectorAll<HTMLElement>('.tasks-page .task-row[data-task-id]')].map((el) => el.dataset.taskId!);
}

/** Selecting rows: any text highlighted on the Tasks page (a Shift-click, a double-click) is dropped. */
function dropTextSelection() {
  if (typeof window === 'undefined') return;
  const sel = window.getSelection();
  const at = sel?.anchorNode;
  if (sel && !sel.isCollapsed && at && (at instanceof Element ? at : at.parentElement)?.closest('.tasks-page')) sel.removeAllRanges();
}

export const selection = {
  toggle(id: string) {
    dropTextSelection();
    useSelection.setState((s) => {
      const ids = new Set(s.ids);
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
      return { ids, anchor: id };
    });
  },
  /** Select every row between the anchor and `id` (inclusive), keeping the existing selection. */
  extendTo(id: string) {
    dropTextSelection();
    const { anchor, ids } = useSelection.getState();
    const order = visibleIds();
    const a = anchor ? order.indexOf(anchor) : -1;
    const b = order.indexOf(id);
    if (a < 0 || b < 0) return selection.toggle(id);
    const next = new Set(ids);
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) next.add(order[i]);
    useSelection.setState({ ids: next });
  },
  /** Select these rows (a group's box): all of them, or none when they all are. */
  toggleMany(ids: string[]) {
    useSelection.setState((s) => {
      const next = new Set(s.ids);
      const all = ids.every((id) => next.has(id));
      for (const id of ids) if (all) next.delete(id);
      else next.add(id);
      return { ids: next };
    });
  },
  setFocus(id: string | null) {
    if (useSelection.getState().focus !== id) useSelection.setState({ focus: id });
  },
  selectAll() {
    dropTextSelection();
    useSelection.setState({ ids: new Set(visibleIds()) });
  },
  clear() {
    if (useSelection.getState().ids.size) useSelection.setState({ ids: new Set(), anchor: null });
  },
  /** Enter "Select tasks" mode (nothing picked yet). */
  startMode() {
    useSelection.setState({ mode: true });
  },
  /** Leave "Select tasks" mode and let go of the picked rows (Done, Esc). */
  end() {
    useSelection.setState({ ids: new Set(), anchor: null, mode: false });
  },
  /** A new view: no selection, no focused row, not selecting. */
  reset() {
    useSelection.setState({ ids: new Set(), anchor: null, focus: null, mode: false });
  },
  /** Drop ids that are no longer on screen (filter changed, task deleted, view switched). */
  prune() {
    const { ids, focus } = useSelection.getState();
    const shown = new Set(visibleIds());
    if (focus && !shown.has(focus)) useSelection.setState({ focus: null });
    if (!ids.size) return;
    const next = new Set([...ids].filter((id) => shown.has(id)));
    if (next.size !== ids.size) useSelection.setState({ ids: next });
  },
};
