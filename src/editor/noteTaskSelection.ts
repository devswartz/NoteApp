// Bulk selection of task lines in a note (docs/design/task-model.md §5): Ctrl/Cmd-click (toggle) or Shift-click (range)
// on a line's select box, a drag down the select boxes, "Select all tasks" (Ctrl/Cmd+Shift+A: the box you're in, then
// the whole page), and long-press on a phone (selection mode: every line shows a round check, a tap toggles).
// The ribbon's Task menu (and the phone's page menu) has "Select tasks": the same selection mode, entered with nothing
// picked and kept until Done or Esc (sticky), on any device.
// The selection is a set of task ids for one page, across its text boxes; the lines show it (class "is-picked") and
// the note's bulk bar (NoteBulkBar.tsx) acts on it. Order is the lines' order on screen.
import { create } from 'zustand';

interface NoteSelState {
  pageId: string | null;
  ids: Set<string>;
  /** The last line toggled without Shift: the anchor of a Shift-click range. */
  anchor: string | null;
  /** Selection mode (long-press on a phone, or "Select tasks"): every line shows a select box, taps toggle. */
  mode: boolean;
  /** Entered from "Select tasks": stays on with nothing picked, until Done or Esc. */
  sticky: boolean;
}

export const useNoteSelection = create<NoteSelState>(() => ({ pageId: null, ids: new Set(), anchor: null, mode: false, sticky: false }));

/** Is this page in selection mode (lines show select boxes and taps toggle)? */
export const useSelectMode = (pageId: string) => useNoteSelection((s) => s.pageId === pageId && s.mode);

/** Is this line picked? (a hook for the line's node view) */
export const useIsPicked = (id: string) => useNoteSelection((s) => s.ids.has(id));

/** The task lines on screen, in order (top-level and subtask lines alike), within `root` (default: the page). */
export function lineIds(root: ParentNode = document): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const el of root.querySelectorAll<HTMLElement>('.ProseMirror .task-ref[data-task-id]:not(.is-missing)')) {
    // Completed tasks hidden on this page ("Show completed tasks" off) can't be picked.
    if (el.closest('.hide-done-tasks .task-ref.is-done')) continue;
    const id = el.dataset.taskId!;
    if (!seen.has(id)) (seen.add(id), out.push(id));
  }
  return out;
}

/** Picking lines takes the caret out of the note's text, so Delete and the copy keys act on the lines. */
function leaveText() {
  const a = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
  if (a?.closest?.('.ProseMirror')) a.blur();
}

/**
 * Entering selection mode: nothing on the page stays highlighted as text (a title's selected text, or a page text
 * selection running over the lines). The lines are unselectable while the mode is on (editor.css).
 */
export function dropTextSelection() {
  if (typeof document === 'undefined') return;
  leaveText();
  for (const t of document.querySelectorAll<HTMLTextAreaElement>('.ProseMirror textarea.task-ref-title')) {
    if (t.selectionStart !== t.selectionEnd) t.setSelectionRange(t.selectionEnd, t.selectionEnd);
  }
  // (Chrome keeps reporting a title's old selection as the page's; typing elsewhere, in a field off the page, is left be.)
  const a = document.activeElement as HTMLElement | null;
  const typingElsewhere = !!a && a.matches('input, textarea, [contenteditable="true"]') && !a.closest('.ProseMirror');
  if (!typingElsewhere) window.getSelection()?.removeAllRanges();
}

const same = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));

export const noteSelection = {
  /** Toggle one line (Ctrl/Cmd-click, a tap in selection mode). */
  toggle(pageId: string, id: string) {
    leaveText();
    useNoteSelection.setState((s) => {
      const ids = new Set(s.pageId === pageId ? s.ids : []);
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
      const sticky = s.pageId === pageId && s.sticky;
      return { pageId, ids, anchor: id, sticky, mode: s.pageId === pageId && s.mode && (sticky || ids.size > 0) };
    });
  },
  /** Shift-click: every line from the anchor to this one (on screen order), added to the selection. */
  extendTo(pageId: string, id: string) {
    leaveText();
    const s = useNoteSelection.getState();
    const order = lineIds();
    const a = s.pageId === pageId && s.anchor ? order.indexOf(s.anchor) : -1;
    const b = order.indexOf(id);
    if (a < 0 || b < 0) return noteSelection.toggle(pageId, id);
    const ids = new Set(s.pageId === pageId ? s.ids : []);
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) ids.add(order[i]);
    useNoteSelection.setState({ pageId, ids });
  },
  /** Add lines (a drag over the select boxes). */
  add(pageId: string, more: string[]) {
    const s = useNoteSelection.getState();
    const ids = new Set(s.pageId === pageId ? s.ids : []);
    for (const id of more) ids.add(id);
    if (s.pageId !== pageId || !same(ids, s.ids)) useNoteSelection.setState({ pageId, ids });
  },
  set(pageId: string, ids: string[], anchor: string | null = null) {
    useNoteSelection.setState({ pageId, ids: new Set(ids), anchor });
  },
  /**
   * Ctrl/Cmd+Shift+A, the box menu's "Select all tasks": every line in `box` (the box you're in), or, when those are
   * all selected already (or there's no box), every line on the page.
   */
  selectAll(pageId: string, box?: Element | null) {
    leaveText();
    const inBox = box ? lineIds(box) : [];
    const s = useNoteSelection.getState();
    const all = inBox.length && !inBox.every((id) => s.pageId === pageId && s.ids.has(id)) ? inBox : lineIds();
    useNoteSelection.setState({ pageId, ids: new Set(all), anchor: all[0] ?? null });
    return all.length;
  },
  /** Long-press on a phone: selection mode with this line picked. */
  enterMode(pageId: string, id: string) {
    dropTextSelection();
    useNoteSelection.setState({ pageId, ids: new Set([id]), anchor: id, mode: true, sticky: false });
  },
  /** "Select tasks" (the Task menu): selection mode on this page, nothing picked yet, until Done or Esc. */
  startSelectMode(pageId: string) {
    dropTextSelection();
    const s = useNoteSelection.getState();
    useNoteSelection.setState({ pageId, ids: s.pageId === pageId ? s.ids : new Set(), anchor: null, mode: true, sticky: true });
  },
  clear() {
    const s = useNoteSelection.getState();
    if (s.ids.size || s.mode) useNoteSelection.setState({ ids: new Set(), anchor: null, mode: false, sticky: false });
  },
  /** Drop lines no longer on screen (deleted, moved off the page). */
  prune() {
    const s = useNoteSelection.getState();
    if (!s.ids.size) return;
    const shown = new Set(lineIds());
    const ids = new Set([...s.ids].filter((id) => shown.has(id)));
    if (ids.size !== s.ids.size) useNoteSelection.setState({ ids, mode: s.mode && (s.sticky || ids.size > 0) });
  },
  /** The selected ids in on-screen order. */
  ordered(): string[] {
    const s = useNoteSelection.getState();
    return lineIds().filter((id) => s.ids.has(id));
  },
};

/** Drag-select down the select boxes: from a pointerdown on one, every line the pointer passes over is added. */
export function startDragSelect(pageId: string, startId: string, e: PointerEvent | React.PointerEvent) {
  const pointerId = e.pointerId;
  const startY = e.clientY;
  let dragging = false;
  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    if (!dragging && Math.abs(ev.clientY - startY) < 6) return;
    dragging = true;
    ev.preventDefault();
    // The line under the pointer's height (anywhere across it: the boxes sit in the gutter).
    const el = document.elementsFromPoint(ev.clientX + 30, ev.clientY).find((x) => x instanceof HTMLElement && x.classList.contains('task-ref')) as HTMLElement | undefined;
    const hit = el?.dataset.taskId ?? (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null)?.closest<HTMLElement>('.task-ref[data-task-id]')?.dataset.taskId;
    if (!hit) return;
    const order = lineIds();
    const a = order.indexOf(startId);
    const b = order.indexOf(hit);
    if (a < 0 || b < 0) return;
    noteSelection.add(pageId, order.slice(Math.min(a, b), Math.max(a, b) + 1));
  };
  const onUp = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}
