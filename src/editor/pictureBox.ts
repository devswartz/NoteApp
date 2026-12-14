// Picture boxes and moving a picture (docs/design/images.md, "Phase B, as built"). A picture box is an ordinary box that is
// not `wide` and holds one image and nothing else (empty lines aside): it is drawn without a frame, as wide as its picture,
// and dragging the picture moves the box. No schema change: older apps show it as a box holding a picture.
//
// moveImage is the web's `LivePage::move_image` (crates/nv-core/src/images.rs), with the same rules: one Yjs transaction
// with the canvas undo's origin (GEOM_ORIGIN), the fragments it touches added to the canvas undo's scope first, so a move
// is ONE undo step. No DOM and no editor here: tests/pictureBox.test.ts runs it in node.
import * as Y from 'yjs';
import { BOXES_KEY, boxField, boxGeoms, newBoxMap, type BoxGeom } from '../../shared/pageDoc.ts';
import { GEOM_ORIGIN } from './canvasUndo.ts';
import { clampPos, clampWidth, newBoxId, topZ } from './canvasGeom.ts';

/** A top-level block as far as a picture box cares: its type, and its content (empty for a blank line). */
export interface PictureBlock {
  type?: string;
  content?: readonly unknown[];
}

/** A block that counts as nothing in a picture box: an empty paragraph. */
const isBlank = (b: PictureBlock) => b.type === 'paragraph' && !b.content?.length;

/**
 * The index of the one image among `blocks` when they are a picture box's content (one image, otherwise only empty
 * paragraphs), else null. The box must also not be `wide` (isPictureBox). nv-core: `picture_of`.
 */
export function pictureOf(blocks: readonly PictureBlock[]): number | null {
  let found: number | null = null;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!;
    if (b.type === 'image') {
      if (found !== null) return null;
      found = i;
    } else if (!isBlank(b)) return null;
  }
  return found;
}

/** A box fragment's top-level blocks, read for pictureOf (a paragraph holding only empty text counts as empty). */
export function fragmentBlocks(frag: Y.XmlFragment): PictureBlock[] {
  return frag.toArray().map((n) =>
    n instanceof Y.XmlElement ? { type: n.nodeName, content: n.toArray().filter((c) => !(c instanceof Y.XmlText) || c.length > 0) } : { type: '#text', content: [n] },
  );
}

/** Is this box a picture box? */
export function isPictureBox(geom: Pick<BoxGeom, 'wide'>, fragment: Y.XmlFragment): boolean {
  return !geom.wide && pictureOf(fragmentBlocks(fragment)) !== null;
}

/** The ids of a page's picture boxes. */
export function pictureBoxIds(doc: Y.Doc): string[] {
  return boxGeoms(doc)
    .filter((g) => !g.wide && isPictureBox(g, doc.getXmlFragment(boxField(g.id))))
    .map((g) => g.id);
}

/** Where moveImage puts the picture: into a box's text before its top-level block `index` (the block count: at the end),
 * or onto the canvas as a picture box with its top-left at (x, y) page px, `w` wide (the picture's width). */
export type ImageTarget = { box: string; index: number } | { canvas: { x: number; y: number; w: number } };

export interface MoveImageOptions {
  /** The canvas undo (canvasUndoManager): the fragments touched join its scope and the move is a step of its own. */
  undo?: Y.UndoManager | null;
  /** Transaction origin; the canvas undo's tracked one by default. */
  origin?: unknown;
  /** Id for a new picture box (tests). */
  newId?: () => string;
}

/**
 * Move the picture that is top-level block `index` of box `fromBox` to `to`, as one transaction (one undo step). A
 * picture box dropped on the canvas only moves. The source box goes when it is left with only empty lines (unless it
 * is wide; a wide box keeps at least one line). Returns the id of the box the picture is in afterwards (a new picture
 * box for a canvas target), or null when nothing was done (no such box, block `index` is not an image, a number is
 * not finite).
 */
export function moveImage(doc: Y.Doc, fromBox: string, index: number, to: ImageTarget, opts: MoveImageOptions = {}): string | null {
  const origin = opts.origin ?? GEOM_ORIGIN;
  const boxes = doc.getMap<unknown>(BOXES_KEY);
  const geoms = boxGeoms(doc);
  const src = geoms.find((g) => g.id === fromBox);
  if (!src) return null;
  const fromFrag = doc.getXmlFragment(boxField(fromBox));
  const blocks = fragmentBlocks(fromFrag);
  const image = index >= 0 && index < fromFrag.length ? fromFrag.get(index) : null;
  if (!(image instanceof Y.XmlElement) || image.nodeName !== 'image') return null;
  const wasPictureBox = !src.wide && pictureOf(blocks) === index;
  const rest = blocks.filter((_b, i) => i !== index);
  const removeSource = !src.wide && rest.every(isBlank);

  const undo = opts.undo ?? null;
  const step = (fn: () => void) => {
    undo?.stopCapturing();
    doc.transact(fn, origin);
    undo?.stopCapturing();
  };

  if ('canvas' in to) {
    const { x, y, w } = to.canvas;
    if (![x, y, w].every(Number.isFinite)) return null;
    const p = clampPos(x, y);
    // A picture box dropped on the canvas: only the box moves.
    if (wasPictureBox) {
      const m = boxes.get(fromBox);
      if (p.x === src.x && p.y === src.y) return fromBox; // where it was: nothing changes
      if (m instanceof Y.Map)
        step(() => {
          m.set('x', p.x);
          m.set('y', p.y);
        });
      return fromBox;
    }
    const id = (opts.newId ?? newBoxId)();
    const frag = doc.getXmlFragment(boxField(id));
    undo?.addToScope([fromFrag, frag]);
    step(() => {
      const moved = image.clone();
      // The picture keeps the size it was shown at (a picture box is as wide as its picture).
      // (read off the original: the clone isn't in the doc yet, and Yjs won't read a type that isn't)
      if (image.getAttribute('width') == null) moved.setAttribute('width', Math.round(w) as never);
      boxes.set(id, newBoxMap({ ...p, w: clampWidth(w), z: topZ(geoms) + 1 }));
      frag.insert(0, [moved]);
      endWithLine(frag);
      takeOut(boxes, fromBox, fromFrag, index, removeSource);
    });
    return id;
  }

  const target = to.box;
  if (target === fromBox) {
    let at = Math.max(0, Math.min(Math.floor(to.index), fromFrag.length));
    if (at > index) at--;
    if (at === index) return fromBox; // where it was: nothing changes
    undo?.addToScope(fromFrag);
    step(() => {
      const moved = image.clone();
      fromFrag.delete(index, 1);
      fromFrag.insert(Math.min(at, fromFrag.length), [moved]);
      endWithLine(fromFrag);
    });
    return fromBox;
  }
  if (!geoms.some((g) => g.id === target)) return null;
  const toFrag = doc.getXmlFragment(boxField(target));
  const at = Math.max(0, Math.min(Math.floor(to.index), toFrag.length));
  undo?.addToScope([fromFrag, toFrag]);
  step(() => {
    toFrag.insert(at, [image.clone()]);
    endWithLine(toFrag);
    takeOut(boxes, fromBox, fromFrag, index, removeSource);
  });
  return target;
}

/** The picture leaves its box: the whole box when nothing else is left in it, else just the picture (a box keeps one line). */
function takeOut(boxes: Y.Map<unknown>, id: string, frag: Y.XmlFragment, index: number, removeBox: boolean) {
  if (removeBox) {
    boxes.delete(id);
    if (frag.length) frag.delete(0, frag.length);
    return;
  }
  frag.delete(index, 1);
  if (!frag.length) frag.insert(0, [new Y.XmlElement('paragraph')]);
  endWithLine(frag);
}

/**
 * A box's text ends with a line, as the editor's TrailingNode would make it. Written here, in the move's own transaction:
 * left to the editor, the line would be a text-undo step of its own, newer than the move, and the first Ctrl+Z would
 * take back that invisible line instead of the move.
 */
function endWithLine(frag: Y.XmlFragment) {
  const last = frag.length ? frag.get(frag.length - 1) : null;
  if (last && !(last instanceof Y.XmlElement && last.nodeName === 'paragraph')) frag.insert(frag.length, [new Y.XmlElement('paragraph')]);
}

// ───────────── Pure placement rules (the DOM measures, these decide) ─────────────

/**
 * The gap a pointer at height `y` picks among a box's top-level blocks (their tops and bottoms, top to bottom): the
 * block at that height (or the nearest one), before it in its top half, after it in its bottom half. Returns the index
 * to insert at (0..rows.length). docs/design/drag-drop-rules.md, rule 2.
 */
export function gapIndex(rows: readonly { top: number; bottom: number }[], y: number): number {
  if (!rows.length) return 0;
  let hit = 0;
  let best = Infinity;
  rows.forEach((r, i) => {
    const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    if (d < best) {
      best = d;
      hit = i;
    }
  });
  const r = rows[hit]!;
  return y >= r.top + (r.bottom - r.top) / 2 ? hit + 1 : hit;
}

/** A box where it is drawn, with its height (page px). */
export interface PlacedBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  wide?: boolean;
}

/**
 * "Put back in text": the box a picture at (x, y) (its top-left, page px) goes into: the topmost other box whose
 * rectangle holds that point, else the page's wide box, else the nearest box. Null when there is no other box.
 */
export function putBackBox(boxes: readonly PlacedBox[], from: string, x: number, y: number): string | null {
  const others = boxes.filter((b) => b.id !== from);
  let hit: PlacedBox | null = null;
  for (const b of others) {
    if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h && (!hit || b.z > hit.z)) hit = b;
  }
  if (hit) return hit.id;
  const wide = others.find((b) => b.wide);
  if (wide) return wide.id;
  let near: PlacedBox | null = null;
  let best = Infinity;
  for (const b of others) {
    const dx = x < b.x ? b.x - x : x > b.x + b.w ? x - b.x - b.w : 0;
    const dy = y < b.y ? b.y - y : y > b.y + b.h ? y - b.y - b.h : 0;
    const d = Math.hypot(dx, dy);
    if (d < best) {
      best = d;
      near = b;
    }
  }
  return near?.id ?? null;
}

/** Where in a box a picture put back at height `y` goes: before the first top-level block whose top is below `y`, else at the end. */
export function indexBelow(tops: readonly number[], y: number): number {
  const i = tops.findIndex((t) => t > y);
  return i < 0 ? tops.length : i;
}
