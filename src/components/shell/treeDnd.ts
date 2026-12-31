// Drag-and-drop for the sidebar tree (pointer devices; touch uses "Move to…").
//   page     → before/after a page, or into a section
//   section  → before/after a section (any notebook), or into a notebook
//   notebook → before/after a notebook
//   favorite → reorder favourites; a page dropped on the Favourites heading pins it
//   view     → reorder the Tasks panel's saved views (before/after another)
// Moves are optimistic: the local tree is updated at once, then the server's
// /move endpoint (server/routes/tree.ts, pages.ts) is called; a `tree` event
// or, on error, a reload brings the canonical order back.
import { create } from 'zustand';
import type { DragEvent } from 'react';
import { post } from '../../api.ts';
import { errorToast, loadTree, useStore } from '../../store.ts';
import type { Tree } from '../../../shared/types.ts';
import { canNestUnder, sectionDescendants } from '../../../shared/sections.ts';
import { sidebar } from './sidebarState.ts';
import { byPos, positionAt } from './treePosition.ts';
import { pagesToMove, selectedOnScreen } from './pageSelection.ts';

import { useDnd, usePanePin, clearPanePin, installDndSafetyNet, clearDnd, type DragKind, type Where, type DndState } from './dndState.ts';
export { useDnd, usePanePin, clearPanePin, installDndSafetyNet, clearDnd };
export type { DragKind, Where };

const MIME = 'application/x-noteapp-tree';


// ───────────── Multi-page selection (Ctrl/Cmd-click, Shift-click) ─────────────

/**
 * The selected pages of the page list. Empty = just the open page (a plain click resets to that). The selection
 * belongs to the list on screen: a page whose row leaves it (another section is shown, its section is folded away, it
 * was moved or deleted) leaves the selection too (`dropFromPageSel`, called by the row).
 */
export const usePageSel = create<{ ids: string[]; anchor: string | null }>(() => ({ ids: [], anchor: null }));
export const clearPageSel = () => {
  if (usePageSel.getState().ids.length) usePageSel.setState({ ids: [], anchor: null });
};
/** Take a page out of the selection: its row is no longer in the list on screen. */
export const dropFromPageSel = (id: string) => {
  const cur = usePageSel.getState();
  if (cur.ids.includes(id)) usePageSel.setState({ ids: cur.ids.filter((x) => x !== id), anchor: cur.anchor === id ? null : cur.anchor });
};
export const openPageId = () => /\/p\/([^/?#]+)/.exec(window.location.pathname)?.[1] ?? null;
/** Page ids of the rows on screen, top to bottom, in the list `from` sits in. */
function visiblePageIds(from: HTMLElement): string[] {
  const scope = from.closest('[role=tree]') ?? document;
  return [...scope.querySelectorAll<HTMLElement>('[data-page-id]')].map((r) => r.dataset.pageId!);
}
/**
 * The pages a move or delete that starts on page `id` takes: the selected pages in the list on screen when `id` is one
 * of several (top to bottom), else just `id`. `row` is the page's row, when the caller has it.
 */
export function pagesFor(id: string, row?: HTMLElement | null): string[] {
  const sel = usePageSel.getState().ids;
  if (sel.length < 2 || !sel.includes(id)) return [id];
  const from = row ?? [...document.querySelectorAll<HTMLElement>('[data-page-id]')].find((r) => r.dataset.pageId === id);
  return pagesToMove(id, sel, from ? visiblePageIds(from) : []);
}
/** Ctrl/Cmd-click toggles a page; Shift-click selects the range from the anchor. Returns true if it handled the click. */
export function selectPageClick(e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; currentTarget: EventTarget }, id: string): boolean {
  const toggle = e.ctrlKey || e.metaKey;
  if (!toggle && !e.shiftKey) return clearPageSel(), false;
  const cur = usePageSel.getState();
  const anchor = cur.anchor ?? openPageId() ?? id;
  if (e.shiftKey) {
    const order = visiblePageIds(e.currentTarget as HTMLElement);
    const a = order.indexOf(anchor);
    const b = order.indexOf(id);
    const range = a < 0 || b < 0 ? [id] : order.slice(Math.min(a, b), Math.max(a, b) + 1);
    usePageSel.setState({ ids: range, anchor });
  } else {
    // Only pages of the list on screen: not an open page of another section, nor a page that has left the list.
    const order = visiblePageIds(e.currentTarget as HTMLElement);
    const base = selectedOnScreen(cur.ids.length ? cur.ids : openPageId() && openPageId() !== id ? [openPageId()!] : [], order);
    usePageSel.setState({ ids: base.includes(id) ? base.filter((x) => x !== id) : [...base, id], anchor: id });
  }
  return true;
}
if (typeof window !== 'undefined')
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && usePageSel.getState().ids.length) clearPageSel();
  });

/** The "3 pages" badge shown under the pointer while a multi-selection is dragged. */
function setBadgeImage(e: DragEvent, count: number) {
  const el = document.createElement('div');
  el.className = 'drag-badge';
  el.textContent = `${count} pages`;
  document.body.appendChild(el);
  try {
    e.dataTransfer.setDragImage(el, 12, 12);
  } catch {
    /* the pointer still drags the rows; only the badge is lost */
  }
  setTimeout(() => el.remove(), 0);
}

export function dragProps(kind: DragKind, id: string, enabled: boolean, wsId?: string) {
  if (!enabled) return {};
  return {
    draggable: true,
    onDragStart: (e: DragEvent) => {
      e.stopPropagation();
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData(MIME, `${kind}:${id}`);
      if (kind === 'page' || kind === 'favorite') e.dataTransfer.setData('application/x-page', id);
      let ids: string[] | undefined;
      if (kind === 'page') {
        const all = pagesFor(id, e.currentTarget as HTMLElement);
        if (all.length > 1) {
          ids = all;
          setBadgeImage(e, ids.length);
        }
      }
      useDnd.setState({ drag: { kind, id, ids, wsId } });
    },
    onDragEnd: () => useDnd.setState({ drag: null, drop: null }),
  };
}

/** Which drops a target of `kind` accepts from the current drag, and where. */
function accepts(target: DragKind | 'favorites' | 'workspace', drag: DragKind): Where[] {
  if (target === 'workspace') return drag === 'notebook' ? ['inside'] : [];
  if (target === 'view') return drag === 'view' ? ['before', 'after'] : [];
  if (target === 'page') return drag === 'page' ? ['before', 'after'] : [];
  if (target === 'section') return drag === 'section' ? ['before', 'after', 'inside'] : drag === 'page' ? ['inside'] : [];
  if (target === 'notebook') return drag === 'notebook' ? ['before', 'after', 'inside'] : drag === 'section' ? ['inside'] : [];
  if (target === 'favorite') return drag === 'favorite' ? ['before', 'after'] : drag === 'page' ? ['inside'] : [];
  return drag === 'page' ? ['inside'] : []; // favorites heading
}

/**
 * `filter` narrows which drags this target takes: false = not mine (the event bubbles to a parent target), 'deny' =
 * mine but not allowed (not-allowed cursor, no highlight, nothing happens on release).
 */
export type DropFilter = (drag: NonNullable<DndState['drag']>) => boolean | 'deny';

export function dropProps(kind: DragKind | 'favorites' | 'workspace', id: string, onDrop: (where: Where) => void, filter?: DropFilter) {
  return {
    onDragOver: (e: DragEvent) => {
      const drag = useDnd.getState().drag;
      if (!drag || drag.id === id || drag.ids?.includes(id)) return;
      const f = filter ? filter(drag) : true;
      if (f === false) return;
      if (f === 'deny') {
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'none';
        if (useDnd.getState().drop) useDnd.setState({ drop: null });
        return;
      }
      const ok = accepts(kind, drag.kind);
      if (!ok.length) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const y = (e.clientY - r.top) / r.height;
      // Same-kind targets split into thirds (before / inside / after) when "inside" is allowed.
      let where: Where;
      if (ok.length === 1) where = ok[0];
      else if (!ok.includes('inside')) where = y < 0.5 ? 'before' : 'after';
      else where = y < 0.3 ? 'before' : y > 0.7 ? 'after' : 'inside';
      if (where === 'inside' && drag.kind === kind && kind === 'notebook') where = y < 0.5 ? 'before' : 'after';
      // A section dropped in the middle of another becomes its subsection, when nesting allows it.
      if (where === 'inside' && drag.kind === kind && kind === 'section' && !canNestUnder(useStore.getState().tree, drag.id, id))
        where = y < 0.5 ? 'before' : 'after';
      const cur = useDnd.getState().drop;
      if (cur?.id !== id || cur.where !== where || cur.kind !== kind) useDnd.setState({ drop: { kind, id, where } });
    },
    onDragLeave: (e: DragEvent) => {
      if ((e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) return;
      if (useDnd.getState().drop?.id === id) useDnd.setState({ drop: null });
    },
    onDrop: (e: DragEvent) => {
      const drop = useDnd.getState().drop;
      const drag = useDnd.getState().drag;
      if (!drop || drop.id !== id || (drag && filter && filter(drag) !== true)) {
        if (drop) useDnd.setState({ drop: null });
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      onDrop(drop.where);
      useDnd.setState({ drag: null, drop: null });
    },
  };
}

/** Class for a row's drop indicator. */
export const dropClass = (id: string, drop: DndState['drop']) =>
  drop?.id === id ? (drop.where === 'inside' ? 'is-drop' : drop.where === 'before' ? 'is-drop-before' : 'is-drop-after') : '';

// ───────────── Moves ─────────────

function patchTree(fn: (t: Tree) => Tree) {
  useStore.setState((s) => ({ tree: fn(s.tree) }));
}

async function send(path: string, body: object) {
  try {
    await post(path, body);
  } catch (e) {
    errorToast(e);
    void loadTree();
  }
}

/** Index of the drop among `sibs` (already without the dragged item). */
const indexFor = (sibs: { id: string }[], targetId: string, where: Where) => {
  const i = sibs.findIndex((s) => s.id === targetId);
  return i < 0 ? sibs.length : where === 'after' ? i + 1 : i;
};

function pinIfOpenMoved(moved: string[], toSection: string) {
  const open = openPageId();
  if (!open || !moved.includes(open)) return;
  const from = useStore.getState().tree.pages.find((p) => p.id === open)?.sectionId;
  if (from && from !== toSection) usePanePin.setState({ pin: { pageId: open, sectionId: from } });
}

export function movePage(pageId: string, sectionId: string, targetId: string | null, where: Where) {
  const { tree } = useStore.getState();
  pinIfOpenMoved([pageId], sectionId);
  const sibs = tree.pages.filter((p) => p.sectionId === sectionId && p.id !== pageId).sort(byPos);
  const index = targetId && where !== 'inside' ? indexFor(sibs, targetId, where) : sibs.length;
  const position = positionAt(sibs, index);
  patchTree((t) => ({ ...t, pages: t.pages.map((p) => (p.id === pageId ? { ...p, sectionId, position } : p)) }));
  sidebar.toggleNode(sectionId, false);
  return send(`/pages/${pageId}/move`, { sectionId, index });
}

/**
 * Move several pages (in the order given) into `sectionId`, before/after `targetId` or at the end, in one request.
 * The server does it all or nothing.
 */
export function movePages(pageIds: string[], sectionId: string, targetId: string | null, where: Where) {
  if (pageIds.length < 2) return movePage(pageIds[0], sectionId, targetId, where);
  const { tree } = useStore.getState();
  pinIfOpenMoved(pageIds, sectionId);
  const moving = new Set(pageIds);
  const sibs = tree.pages.filter((p) => p.sectionId === sectionId && !moving.has(p.id)).sort(byPos);
  const index = targetId && where !== 'inside' ? indexFor(sibs, targetId, where) : sibs.length;
  const placed = [...sibs];
  const pos = new Map<string, number>();
  pageIds.forEach((id, k) => {
    const position = positionAt(placed, index + k);
    pos.set(id, position);
    placed.splice(index + k, 0, { id, position } as (typeof placed)[number]);
  });
  patchTree((t) => ({ ...t, pages: t.pages.map((p) => (pos.has(p.id) ? { ...p, sectionId, position: pos.get(p.id)! } : p)) }));
  sidebar.toggleNode(sectionId, false);
  clearPageSel();
  return send('/pages/move', { pageIds, sectionId, index });
}

/** Drop of a dragged page (or the whole selection it belongs to) in `sectionId`. */
export function dropPages(drag: { id: string; ids?: string[] }, sectionId: string, targetId: string | null, where: Where) {
  return drag.ids && drag.ids.length > 1 ? movePages(drag.ids, sectionId, targetId, where) : movePage(drag.id, sectionId, targetId, where);
}

/**
 * Move a section under `parentId` (null = the top level of `notebookId`), before/after `targetId`
 * among its new siblings or at the end. Its subsections move with it.
 */
export function moveSection(sectionId: string, notebookId: string, parentId: string | null, targetId: string | null, where: Where) {
  const { tree } = useStore.getState();
  const sibs = tree.sections.filter((s) => s.notebookId === notebookId && (s.parentId ?? null) === parentId && s.id !== sectionId).sort(byPos);
  const index = targetId && where !== 'inside' ? indexFor(sibs, targetId, where) : sibs.length;
  const position = positionAt(sibs, index);
  const subtree = sectionDescendants(tree, sectionId);
  patchTree((t) => ({
    ...t,
    sections: t.sections.map((s) => (s.id === sectionId ? { ...s, notebookId, parentId, position } : subtree.has(s.id) ? { ...s, notebookId } : s)),
  }));
  sidebar.toggleNode(parentId ?? notebookId, false);
  return send(`/sections/${sectionId}/move`, { notebookId, parentId, index });
}

export function moveNotebook(notebookId: string, targetId: string, where: Where) {
  const { tree } = useStore.getState();
  const sibs = tree.notebooks.filter((n) => n.id !== notebookId).sort(byPos);
  const index = indexFor(sibs, targetId, where);
  const position = positionAt(sibs, index);
  patchTree((t) => ({ ...t, notebooks: t.notebooks.map((n) => (n.id === notebookId ? { ...n, position } : n)) }));
  return send(`/notebooks/${notebookId}/move`, { index });
}

export { byPos, positionAt };
