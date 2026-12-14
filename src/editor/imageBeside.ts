// The space beside a picture starts a new box there (docs/design/images.md, phase A).
//
// A picture is a block in a box's text, so the blank space to its right still belongs to the box
// (the page's main box spans the whole page width): a click there only ever put the caret after
// the picture. Now a click well right of a picture, more than BESIDE_IMAGE_GAP page px past its
// right edge and level with it, makes a new box at that spot, its top level with the picture's,
// as a click on empty canvas does (an empty box still goes away when you leave it). A click
// closer to the picture keeps the caret after it (./imageClick.ts).

/** Page px right of a picture that still put the caret after it; past this a click starts a box. */
export const BESIDE_IMAGE_GAP = 48;

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Is (x, y) in the blank band beside `picture`: level with it, more than `gap` past its right edge, inside `box`? */
export function inBesideBand(picture: Rect, box: Rect, x: number, y: number, gap: number): boolean {
  return y >= picture.top && y <= picture.bottom && x > picture.right + gap && x <= box.right;
}

/** The picture inside a top-level block of a box's text, when that block is only a picture. */
function pictureIn(block: Element): HTMLElement | null {
  const img = block.tagName === 'IMG' ? block : block.querySelector('img');
  if (!(img instanceof HTMLElement)) return null;
  // An image block (or its resize container), not a line of text with something drawn in it.
  if (block.tagName === 'P' || (block.textContent ?? '').trim() !== '') return null;
  return img;
}

/**
 * The picture whose blank band (inBesideBand) a mouse press at (clientX, clientY) on `target` is
 * in: `target` must be the box itself, its text root, or the picture's own block (not another
 * line, a table cell or a handle). `gap` is in client px (BESIDE_IMAGE_GAP times the zoom).
 */
export function pictureBeside(target: Element, clientX: number, clientY: number, gap: number): { box: HTMLElement; picture: DOMRect } | null {
  const box = target.closest<HTMLElement>('.canvas-box');
  const root = box?.querySelector('.ProseMirror');
  if (!box || !root || target.closest('[data-resize-handle]')) return null;
  // The box's padding or its text, not its move / width handles or anything else drawn on it.
  if (target !== box && !target.classList.contains('canvas-box-content') && !root.contains(target)) return null;
  const block = target === root ? null : target.closest('.ProseMirror > *');
  if (block && block.parentElement !== root) return null;
  const boxRect = box.getBoundingClientRect();
  for (const child of Array.from(root.children)) {
    if (block && block !== child) continue;
    const img = pictureIn(child);
    if (!img) continue;
    const r = img.getBoundingClientRect();
    if (inBesideBand(r, boxRect, clientX, clientY, gap)) return { box, picture: r };
  }
  return null;
}
