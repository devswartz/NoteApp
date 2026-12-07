// Card sizes and placement on the canvas. The layout engine itself (elkjs, auto layout with hints) is shared with the
// server in shared/flowLayout.ts, so "Auto layout" here and flow_arrange's auto mode give the same result.
import {
  CARD_MAX_W,
  NODE_H,
  NODE_W,
  cardSize as sharedCardSize,
  snapTo,
  snapUp,
  type MeasureText,
  type Positions,
  type Size,
  type Sizes,
} from '../../shared/flowLayout.ts';

export { CARD_MAX_W, CARD_MIN_W, NODE_H, NODE_W, autoLayout, placeMissing, snapTo, snapUp } from '../../shared/flowLayout.ts';
export type { Positions, Size, Sizes } from '../../shared/flowLayout.ts';

let ctx: CanvasRenderingContext2D | null | undefined;
/** Text width measured with a canvas (the shared estimate without one). */
const measure: MeasureText = (text, font) => {
  if (ctx === undefined) ctx = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  if (!ctx) return text.length * (font.startsWith('600') ? 7.6 : 6.4);
  ctx.font = font;
  return ctx.measureText(text).width;
};
/** What a card needs for its text (the CSS in flow.css wraps to the same two lines), rounded up to whole grid steps
 *  when the grid is on so card edges line up. */
export const cardSize = (n: { name: string; description: string }, over?: Size, grid = 0): Size => sharedCardSize(n, over, grid, measure);
/** Sizes for every node; `custom` holds the ones people resized. */
export function sizesOf(nodes: { id: string; name: string; description: string }[], custom: Sizes = {}, grid = 0): Sizes {
  const out: Sizes = {};
  for (const n of nodes) out[n.id] = cardSize(n, custom[n.id], grid);
  return out;
}

/** The resize limits of a card (FlowNodeCard's NodeResizer). */
export const RESIZE = { minW: 160, maxW: CARD_MAX_W * 2, minH: 60, maxH: 240 };
export type Rect = { x: number; y: number; w: number; h: number };
/**
 * A card being resized, on the grid: width and height in whole grid steps (within the limits). When the left or top
 * edge is the one moving (`movedX` / `movedY`) the opposite edge stays put and the moving edge lands on a grid line,
 * so a card's edges line up with its neighbours'. Without a grid only the limits apply.
 */
export function snapResize(r: Rect, movedX: boolean, movedY: boolean, grid: number): Rect {
  const fit = (v: number, min: number, max: number) => {
    const lo = snapUp(min, grid);
    const hi = grid > 0 ? Math.floor(max / grid) * grid : max;
    return Math.min(hi, Math.max(lo, snapTo(v, grid)));
  };
  const w = fit(r.w, RESIZE.minW, RESIZE.maxW);
  const h = fit(r.h, RESIZE.minH, RESIZE.maxH);
  return {
    x: movedX ? snapTo(r.x + r.w - w, grid) : r.x,
    y: movedY ? snapTo(r.y + r.h - h, grid) : r.y,
    w,
    h,
  };
}

/** The nearest free place at or below `at`, so a new node doesn't land on top of another. */
export function freeSpot(at: { x: number; y: number }, positions: Positions): { x: number; y: number } {
  const taken = Object.values(positions);
  const p = { ...at };
  for (let i = 0; i < 80; i++) {
    if (!taken.some((q) => Math.abs(q.x - p.x) < NODE_W + 24 && Math.abs(q.y - p.y) < NODE_H + 24)) break;
    p.y += NODE_H + 28;
  }
  return p;
}
