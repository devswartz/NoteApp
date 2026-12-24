// Dragging a line inside a box: where it lands, the indicator that shows it, and touch dragging. Rules: docs/design/drag-drop-rules.md.
//
// ProseMirror's own drop puts the line at the document position under the pointer (posAtCoords), so where it landed depended on
// the pointer's x: over the left gutter, the bullets or the indent there is no text, and the drop either didn't happen or went
// somewhere else (out of the list, to its end). Here the pointer's HEIGHT picks the gap between two rows, anywhere across the
// box (left gutter and right of short lines included), and its x only chooses among the levels that are valid at that gap, by
// snapping (lineDropCore.ts has the levels). One indicator line shows the exact place and indent, with a hint when the line
// becomes a subtask, a task's note or a list line's child.
//
// The same code handles every line (tasks, paragraphs, list lines, images): the block handle's grip and a task's own grip
// both start a ProseMirror drag with the line selected, which this plugin takes over for drops in the same box. Touch has no
// HTML drag here: a task's grip is dragged with pointer events instead, through the same code.
import { Extension } from '@tiptap/core';
import { NodeSelection, Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { useStore } from '../store.ts';
import { isHiddenLine } from './hiddenLines.ts';
import { TASK, dropLineTransaction, dropSpots, lineRows, lineSource, spotContext, withoutSource, type DropSpot, type LineRow, type LineSource } from './lineDropCore.ts';

/** How far left of the box the gutter counts as the box (the grips and fold arrows live there). */
const GUTTER = 64;
/** The pointer must be this far into a deeper level's text to drop there. */
const DEEPER_PAST = 24;
/** Left of the hovered level's text by more than this (the grips sit closer), the drop goes one level shallower; each further STEP, one more. */
const SHALLOWER_AT = 48;
const STEP = 24;

export interface LineTarget {
  src: LineSource;
  spot: DropSpot;
  /** Indicator: where the line starts (x), its height (y), its right end. */
  x: number;
  y: number;
  right: number;
  hint: string | null;
}

const rect = (el: Element | null | undefined) => (el ? el.getBoundingClientRect() : null);
const padLeft = (el: Element) => {
  const cs = getComputedStyle(el);
  return (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.borderLeftWidth) || 0);
};

/** The element a node at `pos` renders as. */
function domAt(view: EditorView, pos: number): HTMLElement | null {
  const d = view.nodeDOM(pos);
  return d instanceof HTMLElement ? d : null;
}

/** A row's own line on screen: a list line's first paragraph, a task's line, any other block itself. */
function lineRect(view: EditorView, row: LineRow): DOMRect | null {
  if (row.node.type.name === TASK) return rect(domAt(view, row.pos)?.querySelector('.task-ref-inner'));
  if (row.node.type.name === 'listItem' || row.node.type.name === 'taskItem') return rect(domAt(view, row.pos + 1));
  return rect(domAt(view, row.pos));
}

/** Where the text of a list line starts (a checklist line's box sits in front of it). */
function itemLeft(li: HTMLElement): number {
  return (rect(li.querySelector(':scope > div')) ?? rect(li.querySelector(':scope > p')) ?? li.getBoundingClientRect()).left;
}

/** The x where a row's own text level starts. */
function rowLeft(view: EditorView, row: LineRow): number | null {
  const dom = domAt(view, row.pos);
  if (!dom) return null;
  if (row.node.type.name === 'listItem' || row.node.type.name === 'taskItem') return itemLeft(dom);
  return dom.getBoundingClientRect().left;
}

/** The x where content put at `spot` would start, measured on the current screen (the spot is in the document without the line). */
function spotLeft(view: EditorView, removed: ReturnType<typeof withoutSource>, spot: DropSpot, listIndent: number): number | null {
  const $p = removed.doc.resolve(spot.pos);
  let x: number | null;
  if ($p.depth === 0) x = view.dom.getBoundingClientRect().left + padLeft(view.dom);
  else {
    const old = removed.mapping.invert().map($p.before(), 1);
    const dom = domAt(view, old);
    const name = $p.parent.type.name;
    if (!dom) return null;
    // Never into a task the page hides (a completed one): the line would vanish with it.
    const line = name === TASK ? dom.querySelector('.task-ref') : dom.closest('.task-ref');
    if (line && isHiddenLine(line)) return null;
    if (name === TASK) {
      // A task's notes: indented under its title. Hidden while it has none: from the task's own left edge.
      const kids = dom.querySelector('.task-ref-children');
      const r = rect(kids);
      x = kids && r && r.width > 0 ? r.left + padLeft(kids) : dom.getBoundingClientRect().left + 38;
    } else if (name === 'listItem' || name === 'taskItem') x = itemLeft(dom);
    else if (name === 'bulletList' || name === 'orderedList' || name === 'taskList') {
      const li = dom.querySelector(':scope > li');
      x = li instanceof HTMLElement ? itemLeft(li) : dom.getBoundingClientRect().left + padLeft(dom);
    } else x = dom.getBoundingClientRect().left + padLeft(dom);
  }
  return x + (spot.wrap ? listIndent : 0);
}

const quote = (s: string) => `“${s.length > 40 ? `${s.slice(0, 39)}…` : s}”`;

function hintFor(src: LineSource, removed: ReturnType<typeof withoutSource>, spot: DropSpot): string | null {
  const ctx = spotContext(removed, spot);
  if (ctx.taskId) {
    const title = useStore.getState().tasks[ctx.taskId]?.title?.trim() || 'untitled task';
    if (src.node.type.name === TASK) return `Subtask of ${quote(title)}`;
    return ctx.item !== null ? `Under ${quote(ctx.item || 'list line')} in ${quote(title)}` : `Note of ${quote(title)}`;
  }
  if (ctx.item !== null) return `Under ${quote(ctx.item || 'list line')}`;
  return null;
}

/**
 * Where the dragged line would land for a pointer at (x, y) in this view, or null (nothing draggable, or outside the box).
 * Every candidate level is measured on screen, so this works for any indent, rule grid or zoom.
 */
export function lineTarget(view: EditorView, x: number, y: number): LineTarget | null {
  const src = lineSource(view.state);
  if (!src) return null;
  const box = view.dom.getBoundingClientRect();
  const frame = view.dom.closest('.canvas-box')?.getBoundingClientRect() ?? box;
  if (y < box.top - 16 || y > box.bottom + 16 || x < Math.min(frame.left, box.left) - GUTTER || x > Math.max(frame.right, box.right) + 16) return null;

  // Rows outside the dragged line (and its own rows), with their lines on screen.
  const rows: { row: LineRow; r: DOMRect }[] = [];
  for (const row of lineRows(view.state.doc)) {
    if (row.pos >= src.removeFrom && row.pos < src.removeTo) continue;
    const r = lineRect(view, row);
    if (r && r.height > 0) rows.push({ row, r });
  }
  if (!rows.length) return null;
  // The row at the pointer's height (or the nearest one), and which half of it.
  let hit = 0;
  let best = Infinity;
  rows.forEach(({ r }, i) => {
    const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    if (d < best) {
      best = d;
      hit = i;
    }
  });
  const hr = rows[hit].r;
  const after = y >= hr.top + hr.height / 2 ? hit : hit - 1;
  const above = after >= 0 ? rows[after] : null;
  const below = after + 1 < rows.length ? rows[after + 1] : null;

  const removed = withoutSource(view.state, src);
  const indent = (parseFloat(getComputedStyle(view.dom).fontSize) || 16) * 1.6;
  // Each spot's indent on screen; spots at the same indent are one choice (the one that keeps the line's type wins: it joins a list).
  const spots: { spot: DropSpot; x: number }[] = [];
  for (const spot of dropSpots(removed, src, above?.row ?? null, below?.row ?? null)) {
    const sx = spotLeft(view, removed, spot, indent);
    if (sx === null) continue;
    const same = spots.find((s) => Math.abs(s.x - sx) < 4);
    if (!same) spots.push({ spot, x: sx });
    else if (same.spot.wrap && !spot.wrap) same.spot = spot;
  }
  if (!spots.length) return null;
  spots.sort((p, q) => p.x - q.x);

  // Snap: start at the level of the row the pointer is over; further right goes deeper, further left goes shallower.
  const hovered = rows[hit].row;
  const hx = rowLeft(view, hovered) ?? spots[0].x;
  let anchor = 0;
  spots.forEach((s, i) => {
    if (Math.abs(s.x - hx) < Math.abs(spots[anchor].x - hx)) anchor = i;
  });
  let pick = anchor;
  for (let i = anchor + 1; i < spots.length; i++) if (x >= spots[i].x + DEEPER_PAST) pick = i;
  if (pick === anchor && x < spots[anchor].x - SHALLOWER_AT) pick = Math.max(0, anchor - (Math.floor((spots[anchor].x - SHALLOWER_AT - x) / STEP) + 1));

  const chosen = spots[pick];
  const gy = above && below ? (above.r.bottom + below.r.top) / 2 : above ? above.r.bottom + 2 : below!.r.top - 2;
  return { src, spot: chosen.spot, x: chosen.x, y: gy, right: Math.max(box.right - padLeft(view.dom) / 2, chosen.x + 40), hint: hintFor(src, removed, chosen.spot) };
}

/** Move the dragged line to the target. False when that changes nothing. */
export function dropLine(view: EditorView, t: LineTarget): boolean {
  const tr = dropLineTransaction(view.state, t.src, t.spot);
  if (!tr) return false;
  view.dispatch(tr);
  return true;
}

// ── The indicator ──────────────────────────────────────────────────────────────────────────
let indicator: HTMLDivElement | null = null;

/** Show the indicator at a place (also used for dragging a picture between box lines, pictureDrag.ts). */
export function showIndicator(t: Pick<LineTarget, 'x' | 'y' | 'right' | 'hint'>) {
  if (!indicator) {
    indicator = document.createElement('div');
    indicator.className = 'line-drop-indicator';
    indicator.setAttribute('aria-hidden', 'true');
    indicator.dataset.testid = 'line-drop-indicator';
    const label = document.createElement('span');
    label.className = 'line-drop-hint';
    indicator.appendChild(label);
    document.body.appendChild(indicator);
  }
  indicator.style.left = `${Math.round(t.x)}px`;
  indicator.style.top = `${Math.round(t.y)}px`;
  indicator.style.width = `${Math.max(24, Math.round(t.right - t.x))}px`;
  const label = indicator.firstChild as HTMLSpanElement;
  label.textContent = t.hint ?? '';
  label.hidden = !t.hint;
  document.body.classList.add('is-line-dragging');
}

export function hideIndicator() {
  indicator?.remove();
  indicator = null;
  document.body.classList.remove('is-line-dragging');
}

// ── The plugin ────────────────────────────────────────────────────────────────────────────
/** A task's grip on touch: drag with pointer events (no HTML drag on touch screens here). */
const TOUCH_GRIP = '.task-ref-inner > .drag-handle';
const TOUCH_SLOP = 6;

function taskPosFor(view: EditorView, el: Element): number | null {
  const id = el.closest('[data-task-id]')?.getAttribute('data-task-id');
  if (!id) return null;
  let at: number | null = null;
  view.state.doc.descendants((n, pos) => {
    if (at !== null) return false;
    if (n.type.name === TASK && n.attrs.taskId === id) at = pos;
    return true;
  });
  return at;
}

export const LineDrop = Extension.create({
  name: 'lineDrop',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('lineDrop'),
        view(view) {
          let target: LineTarget | null = null;
          const ours = () => !!view.dragging?.move && view.editable;
          const clear = () => {
            target = null;
            hideIndicator();
          };
          const update = (x: number, y: number) => {
            target = lineTarget(view, x, y);
            if (target) showIndicator(target);
            else hideIndicator();
          };
          const onDragOver = (e: DragEvent) => {
            if (!ours()) return;
            update(e.clientX, e.clientY);
            if (!target) return;
            e.preventDefault(); // the gutter is a drop target too
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
          };
          const onDrop = (e: DragEvent) => {
            if (!ours()) return;
            const t = lineTarget(view, e.clientX, e.clientY);
            clear();
            if (!t) return; // somewhere else: ProseMirror (or nobody) handles it
            e.preventDefault();
            e.stopPropagation();
            dropLine(view, t);
            view.dragging = null;
            view.focus();
          };
          const onDragEnd = () => clear();

          // Touch: press a task's grip and move.
          let touch: { id: number; x: number; y: number; active: boolean } | null = null;
          const onPointerDown = (e: PointerEvent) => {
            if (e.pointerType === 'mouse' || !view.editable) return;
            const grip = (e.target as Element | null)?.closest?.(TOUCH_GRIP);
            if (!grip || !view.dom.contains(grip)) return;
            const pos = taskPosFor(view, grip);
            if (pos === null) return;
            e.preventDefault();
            view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
            touch = { id: e.pointerId, x: e.clientX, y: e.clientY, active: false };
            (grip as HTMLElement).setPointerCapture?.(e.pointerId);
          };
          const onPointerMove = (e: PointerEvent) => {
            if (!touch || e.pointerId !== touch.id) return;
            if (!touch.active && Math.hypot(e.clientX - touch.x, e.clientY - touch.y) < TOUCH_SLOP) return;
            touch.active = true;
            e.preventDefault();
            view.dom.classList.add('is-touch-dragging');
            update(e.clientX, e.clientY);
          };
          const onPointerUp = (e: PointerEvent) => {
            if (!touch || e.pointerId !== touch.id) return;
            const was = touch.active;
            touch = null;
            view.dom.classList.remove('is-touch-dragging');
            const t = was && e.type === 'pointerup' ? lineTarget(view, e.clientX, e.clientY) : null;
            clear();
            if (t) dropLine(view, t);
          };

          document.addEventListener('dragover', onDragOver);
          window.addEventListener('drop', onDrop, true);
          document.addEventListener('dragend', onDragEnd, true);
          view.dom.addEventListener('pointerdown', onPointerDown);
          window.addEventListener('pointermove', onPointerMove, { passive: false });
          window.addEventListener('pointerup', onPointerUp);
          window.addEventListener('pointercancel', onPointerUp);
          return {
            destroy() {
              clear();
              document.removeEventListener('dragover', onDragOver);
              window.removeEventListener('drop', onDrop, true);
              document.removeEventListener('dragend', onDragEnd, true);
              view.dom.removeEventListener('pointerdown', onPointerDown);
              window.removeEventListener('pointermove', onPointerMove);
              window.removeEventListener('pointerup', onPointerUp);
              window.removeEventListener('pointercancel', onPointerUp);
            },
          };
        },
      }),
    ];
  },
});
