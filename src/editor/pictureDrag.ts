// Dragging a picture on a canvas page (docs/design/images.md, "Phase B, as built"). Press on a picture and move more
// than PICTURE_DRAG_SLOP px (a press without a move still selects it; the resize handles still resize):
//   - a picture in a picture box: the box moves with the pointer; released over another box, the picture joins that
//     box's text at the drop line (and the picture box goes);
//   - a picture in a box's text: a copy follows the pointer and an insertion line (lineDrop.ts's indicator) shows the
//     gap between the lines of the box under the pointer; released there it moves there; released over empty canvas it
//     becomes a picture box with its top-left where the dragged picture's top-left is; released where it was, nothing.
// Every drop is one moveImage (pictureBox.ts), one undo step; the canvas (CanvasEditor) does it. Esc cancels the drag.
import type { Editor } from '@tiptap/core';
import type { EditorView } from '@tiptap/pm/view';
import { canvasView, lengthToPage, toPage } from './canvasGeom.ts';
import { hideIndicator, showIndicator } from './lineDrop.ts';
import { gapIndex, type ImageTarget } from './pictureBox.ts';

/** A press on a picture becomes a drag past this many px. */
export const PICTURE_DRAG_SLOP = 4;

/** What the drag needs from the canvas. */
export interface PictureDragHost {
  /** The canvas surface (page coordinates are measured from its top-left). */
  surface: HTMLElement;
  /** A box's editor, if it is mounted. */
  editorOf: (boxId: string) => Editor | undefined;
  isPictureBox: (boxId: string) => boolean;
  /** Top-level blocks of a box (for a box whose editor isn't mounted: the drop goes at the end). */
  blockCount: (boxId: string) => number;
  /** Move the picture (block `index` of `fromBox`) to `to`. */
  drop: (fromBox: string, index: number, to: ImageTarget) => void;
}

/** The top-level block of `view` that renders `img`, when it is an image. */
function topLevelImage(view: EditorView, img: Element): number | null {
  let found: number | null = null;
  view.state.doc.forEach((node, offset, i) => {
    if (found !== null || node.type.name !== 'image') return;
    const dom = view.nodeDOM(offset);
    if (dom instanceof Element && (dom === img || dom.contains(img))) found = i;
  });
  return found;
}

/** The box under a client point (not `skip`, the box being dragged), on this surface. */
function boxUnder(x: number, y: number, surface: HTMLElement, skip: Element | null): HTMLElement | null {
  for (const el of document.elementsFromPoint(x, y)) {
    const box = el.closest<HTMLElement>('.canvas-box');
    if (box && box !== skip && surface.contains(box)) return box;
  }
  return null;
}

interface DropLine {
  box: string;
  index: number;
  line: { x: number; y: number; right: number; hint: null };
}

/** The drop line for a pointer at (x, y): the box under it and the gap between its lines (by height, drag-drop-rules.md rule 2). */
function dropLineAt(host: PictureDragHost, x: number, y: number, skip: Element | null): DropLine | null {
  const el = boxUnder(x, y, host.surface, skip);
  const box = el?.dataset.boxId;
  if (!el || !box) return null;
  const ed = host.editorOf(box);
  if (!ed || ed.isDestroyed) {
    const r = el.getBoundingClientRect();
    return { box, index: host.blockCount(box), line: { x: r.left + 8, y: r.bottom - 4, right: r.right - 8, hint: null } };
  }
  const view = ed.view;
  const rows: { i: number; top: number; bottom: number }[] = [];
  view.state.doc.forEach((_n, offset, i) => {
    const d = view.nodeDOM(offset);
    if (!(d instanceof HTMLElement)) return;
    const r = d.getBoundingClientRect();
    if (r.height > 0) rows.push({ i, top: r.top, bottom: r.bottom }); // hidden lines (a picture box's blank ones) don't count
  });
  const text = view.dom.getBoundingClientRect();
  const left = text.left + (parseFloat(getComputedStyle(view.dom).paddingLeft) || 0);
  if (!rows.length) return { box, index: 0, line: { x: left, y: text.top, right: text.right, hint: null } };
  const g = gapIndex(rows, y);
  const above = g > 0 ? rows[g - 1] : undefined;
  const below = g < rows.length ? rows[g] : undefined;
  const index = below ? below.i : above ? above.i + 1 : 0;
  const ly = above && below ? (above.bottom + below.top) / 2 : above ? above.bottom + 2 : below ? below.top - 2 : text.top;
  return { box, index, line: { x: left, y: ly, right: text.right, hint: null } };
}

/**
 * A pointer went down on the canvas: if it is on a picture that can be dragged, follow it (the press still goes on to the
 * editor, so a click without a move selects the picture). True when it is a picture press being followed.
 */
export function pictureDown(e: PointerEvent, host: PictureDragHost): boolean {
  if (e.button !== 0 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.pointerType === 'touch') return false;
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || img.closest('[data-resize-handle]')) return false;
  const boxEl = img.closest<HTMLElement>('.canvas-box');
  const id = boxEl?.dataset.boxId;
  if (!boxEl || !id || !host.surface.contains(boxEl) || !img.closest('.ProseMirror')) return false;
  const editor = host.editorOf(id);
  if (!editor || editor.isDestroyed || !editor.isEditable) return false;
  const index = topLevelImage(editor.view, img);
  if (index === null) return false;

  const pictureBox = host.isPictureBox(id);
  const skip = pictureBox ? boxEl : null;
  const start = { x: e.clientX, y: e.clientY };
  const pic = img.getBoundingClientRect();
  const boxRect = boxEl.getBoundingClientRect();
  let started = false;
  let ghost: HTMLImageElement | null = null;

  const finish = () => {
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerup', onUp, true);
    window.removeEventListener('pointercancel', onUp, true);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('dragstart', onDragStart, true);
    ghost?.remove();
    ghost = null;
    img.style.opacity = '';
    hideIndicator();
    document.body.classList.remove('canvas-dragging');
  };
  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== e.pointerId) return;
    const dx = ev.clientX - start.x;
    const dy = ev.clientY - start.y;
    if (!started) {
      if (Math.hypot(dx, dy) <= PICTURE_DRAG_SLOP) return;
      started = true;
      document.body.classList.add('canvas-dragging');
      if (!pictureBox) {
        ghost = img.cloneNode(false) as HTMLImageElement;
        ghost.className = 'picture-drag-ghost';
        ghost.removeAttribute('id');
        ghost.setAttribute('aria-hidden', 'true');
        Object.assign(ghost.style, { position: 'fixed', margin: '0', width: `${pic.width}px`, height: `${pic.height}px`, opacity: '0.7', pointerEvents: 'none', zIndex: '1000' });
        document.body.appendChild(ghost);
        img.style.opacity = '0.35';
      }
    }
    ev.preventDefault();
    if (pictureBox) boxEl.style.transform = `translate(${dx}px, ${dy}px)`;
    else if (ghost) {
      ghost.style.left = `${pic.left + dx}px`;
      ghost.style.top = `${pic.top + dy}px`;
    }
    const at = dropLineAt(host, ev.clientX, ev.clientY, skip);
    if (at) showIndicator(at.line);
    else hideIndicator();
  };
  const onUp = (ev: PointerEvent) => {
    if (ev.pointerId !== e.pointerId) return;
    const drop = started && ev.type === 'pointerup';
    const at = drop ? dropLineAt(host, ev.clientX, ev.clientY, skip) : null;
    const dx = ev.clientX - start.x;
    const dy = ev.clientY - start.y;
    finish();
    if (drop) {
      let to: ImageTarget;
      if (at) to = { box: at.box, index: at.index };
      else {
        // Empty canvas: the picture (or its picture box) with its top-left where it was dragged to.
        const view = canvasView(host.surface.getBoundingClientRect());
        const from = pictureBox ? boxRect : pic;
        const p = toPage(view, from.left + dx, from.top + dy);
        to = { canvas: { x: p.x, y: p.y, w: lengthToPage(view, pic.width) } };
      }
      host.drop(id, index, to);
    }
    boxEl.style.transform = '';
  };
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key !== 'Escape') return;
    if (started) {
      ev.preventDefault();
      ev.stopPropagation();
    }
    finish();
    boxEl.style.transform = '';
  };
  // The browser's own image drag (and ProseMirror's node drag) would take the pointer: this drag replaces them.
  const onDragStart = (ev: DragEvent) => {
    if (ev.target instanceof Node && (ev.target === img || img.contains(ev.target) || ev.target.contains(img))) ev.preventDefault();
  };
  window.addEventListener('pointermove', onMove, true);
  window.addEventListener('pointerup', onUp, true);
  window.addEventListener('pointercancel', onUp, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('dragstart', onDragStart, true);
  return true;
}
