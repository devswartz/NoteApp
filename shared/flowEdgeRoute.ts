// Where relationships leave and enter cards, and the line between them (docs/flow/DESIGN.md §Edges).
//
// Sides: chosen by the real gap between the card edges, not by the angle between centres. If one card lies clearly
// beside the other (its left edge past the other's right edge, with room for the two stubs), the line uses the
// facing left/right sides; top/bottom only when the cards overlap horizontally (stacked). Ends: the middle of the
// side, or spread evenly along it when several lines use the same side (ordered by where their other end is, so
// they don't cross), never near a corner. Each end leaves/enters perpendicular to its side with a short straight
// stub, so it's obvious which card a line belongs to and the arrowhead enters square. The line between the stubs is
// a smooth curve, for every relationship (one style, so lines sharing a side never mix curves and right angles); if
// it runs under another card, a flatter or rounder curve, or an S-curve through the free space, that crosses less.

export type Side = 'top' | 'right' | 'bottom' | 'left';
export type Rect = { x: number; y: number; w: number; h: number };
export type Port = { x: number; y: number; side: Side };
/** `pts`: the drawn line as a polyline (each curve sampled 24 times), for measuring it (shared/flowQuality.ts). */
export type Route = { path: string; x: number; y: number; s: Port; t: Port; pts: Pt[] };
export type Pt = { x: number; y: number };

/** The straight bit at each end before the line turns (flow px). */
export const STUB = 16;
/** Ends keep at least this far from a card's corner (flow px), and at most this far apart. */
const CORNER = 12;
const SPREAD = 22;

const right = (r: Rect) => r.x + r.w;
const bottom = (r: Rect) => r.y + r.h;
const centre = (r: Rect): Pt => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
const NORMAL: Record<Side, Pt> = { top: { x: 0, y: -1 }, right: { x: 1, y: 0 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 } };
const horizontal = (s: Side) => s === 'left' || s === 'right';

/** The sides a line from card `a` to card `b` leaves and enters by. */
export function chooseSides(a: Rect, b: Rect): [Side, Side] {
  const gapX = Math.max(b.x - right(a), a.x - right(b)); // < 0: they overlap horizontally
  const gapY = Math.max(b.y - bottom(a), a.y - bottom(b));
  const ca = centre(a);
  const cb = centre(b);
  const lr = (): [Side, Side] => (cb.x >= ca.x ? ['right', 'left'] : ['left', 'right']);
  const tb = (): [Side, Side] => (cb.y >= ca.y ? ['bottom', 'top'] : ['top', 'bottom']);
  // Clearly beside: room between them for both stubs (or level with each other, whatever the gap).
  if (gapX >= 2 * STUB || (gapX >= 0 && gapY < 0)) return lr();
  // Stacked (or only just beside, with the other one well above/below).
  if (gapY >= 0) return tb();
  // The cards overlap: fall back to the direction between the centres, scaled to the card shapes.
  return Math.abs(cb.x - ca.x) / (a.w + b.w) >= Math.abs(cb.y - ca.y) / (a.h + b.h) ? lr() : tb();
}

export type EdgeEnds = { id: string; source: string; target: string };

/**
 * The two ends of every edge (self-loops are left out: they keep their own drawing). Several ends on one side of a
 * card are spread along it, ordered by where each edge's other end is (by y on the left and right sides, by x on top
 * and bottom), so lines fanning into one side don't cross. The other end's position is first taken as its card's
 * centre, then refined once with the spread-out end itself. Ties (lines of one pair of cards) go by edge id, so they
 * keep the same order at both ends and run side by side.
 */
export function planPorts(rects: Map<string, Rect>, edges: EdgeEnds[]): Map<string, { s: Port; t: Port }> {
  type End = { edge: string; end: 's' | 't'; other: Pt };
  const sides = new Map<string, [Side, Side]>();
  const live: EdgeEnds[] = [];
  for (const e of edges) {
    if (e.source === e.target) continue;
    const a = rects.get(e.source);
    const b = rects.get(e.target);
    if (!a || !b) continue;
    sides.set(e.id, chooseSides(a, b));
    live.push(e);
  }
  const place = (otherOf: (e: EdgeEnds, end: 's' | 't') => Pt): Map<string, Pt> => {
    const bySide = new Map<string, End[]>();
    const push = (node: string, side: Side, end: End) => {
      const k = `${node}|${side}`;
      bySide.set(k, [...(bySide.get(k) ?? []), end]);
    };
    for (const e of live) {
      const [ss, ts] = sides.get(e.id)!;
      push(e.source, ss, { edge: e.id, end: 's', other: otherOf(e, 's') });
      push(e.target, ts, { edge: e.id, end: 't', other: otherOf(e, 't') });
    }
    const at = new Map<string, Pt>();
    for (const [k, ends] of bySide) {
      const bar = k.lastIndexOf('|');
      const r = rects.get(k.slice(0, bar))!;
      const side = k.slice(bar + 1) as Side;
      const along = horizontal(side) ? 'y' : 'x';
      ends.sort((p, q) => p.other[along] - q.other[along] || (p.edge < q.edge ? -1 : p.edge > q.edge ? 1 : 0));
      const len = horizontal(side) ? r.h : r.w;
      const start = horizontal(side) ? r.y : r.x;
      const room = Math.max(0, len - 2 * Math.min(CORNER, len / 4));
      const n = ends.length;
      const step = n > 1 ? Math.min(SPREAD, room / (n - 1)) : 0;
      ends.forEach((end, i) => {
        const v = start + len / 2 + (i - (n - 1) / 2) * step;
        const fixed = side === 'left' ? r.x : side === 'right' ? right(r) : side === 'top' ? r.y : bottom(r);
        at.set(`${end.edge}|${end.end}`, horizontal(side) ? { x: fixed, y: v } : { x: v, y: fixed });
      });
    }
    return at;
  };
  // Pass 1: the other card's centre. Pass 2: the other end as pass 1 placed it (cards of different sizes, or ends
  // spread along the other card, can order differently from the centres).
  const first = place((e, end) => centre(rects.get(end === 's' ? e.target : e.source)!));
  const at = place((e, end) => first.get(`${e.id}|${end === 's' ? 't' : 's'}`)!);
  const out = new Map<string, { s: Port; t: Port }>();
  for (const [id, [ss, ts]] of sides) {
    const s = at.get(`${id}|s`)!;
    const t = at.get(`${id}|t`)!;
    out.set(id, { s: { ...s, side: ss }, t: { ...t, side: ts } });
  }
  return out;
}

const stubEnd = (p: Port, d = STUB): Pt => ({ x: p.x + NORMAL[p.side].x * d, y: p.y + NORMAL[p.side].y * d });

function cubicAt(p0: Pt, p1: Pt, p2: Pt, p3: Pt, t: number): Pt {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  };
}

/** How much of a polyline (in px) runs inside the obstacles (sampled every few px). */
function blocked(pts: Pt[], obstacles: Rect[], pad = 6): number {
  if (!obstacles.length) return 0;
  let hit = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.max(1, Math.ceil(len / 4));
    for (let k = 0; k < n; k++) {
      const x = a.x + ((b.x - a.x) * (k + 0.5)) / n;
      const y = a.y + ((b.y - a.y) * (k + 0.5)) / n;
      if (obstacles.some((r) => x > r.x - pad && x < right(r) + pad && y > r.y - pad && y < bottom(r) + pad)) hit += len / n;
    }
  }
  return hit;
}

/**
 * The line from `s` to `t`: straight stubs out of both sides and a smooth curve between them. Every relationship is
 * drawn in this one style (never a mix of curves and right-angle routes, which cross each other where they share a
 * side). If the curve runs under one of `obstacles`, flatter and rounder versions are tried, then an S-curve through
 * a free channel between the cards (where a right-angle route would have turned), and the one crossing the least card
 * area is drawn. `lane` moves that channel a little, so lines of one pair don't draw on top of each other.
 */
export function routeEdge(s: Port, t: Port, obstacles: Rect[] = [], lane = 0): Route {
  const a = stubEnd(s);
  const b = stubEnd(t);
  // Every candidate stays within REACH of the box around its two ends (its control points do), so cards further away
  // can't be in its way: leave them out (same result, much less work on big graphs).
  const REACH = STUB + 160 * 2.6 + 24 + Math.abs(lane);
  const bx0 = Math.min(s.x, t.x) - REACH;
  const bx1 = Math.max(s.x, t.x) + REACH;
  const by0 = Math.min(s.y, t.y) - REACH;
  const by1 = Math.max(s.y, t.y) + REACH;
  obstacles = obstacles.filter((r) => r.x < bx1 && right(r) > bx0 && r.y < by1 && bottom(r) > by0);
  // Control points continue straight out of the stubs, further the further apart the ends are along the direction
  // they leave in. (Using that distance only, lines fanning into one side from cards stacked beside it share their
  // control lengths and so never cross.)
  const hs = horizontal(s.side);
  const ht = horizontal(t.side);
  const span = hs && ht ? Math.abs(b.x - a.x) : !hs && !ht ? Math.abs(b.y - a.y) : Math.hypot(b.x - a.x, b.y - a.y) * 0.8;
  const k0 = Math.max(24, Math.min(160, span * 0.5));
  type Seg = [Pt, Pt, Pt, Pt];
  const cands: Seg[][] = [];
  for (const f of [1, 0.5, 1.8, 0.25, 2.6]) cands.push([[a, stubEnd(s, STUB + k0 * f), stubEnd(t, STUB + k0 * f), b]]);
  if (hs && ht) {
    const lo = Math.min(a.x, b.x);
    const hi = Math.max(a.x, b.x);
    for (const f of [0.5, 0.25, 0.75, 0, 1]) {
      const x = lo + (hi - lo) * f + lane;
      const m = { x, y: (a.y + b.y) / 2 };
      cands.push([[a, { x, y: a.y }, { x, y: a.y }, m], [m, { x, y: b.y }, { x, y: b.y }, b]]);
    }
  } else if (!hs && !ht) {
    const lo = Math.min(a.y, b.y);
    const hi = Math.max(a.y, b.y);
    for (const f of [0.5, 0.25, 0.75, 0, 1]) {
      const y = lo + (hi - lo) * f + lane;
      const m = { x: (a.x + b.x) / 2, y };
      cands.push([[a, { x: a.x, y }, { x: a.x, y }, m], [m, { x: b.x, y }, { x: b.x, y }, b]]);
    }
  } else {
    const corner = hs ? { x: b.x, y: a.y } : { x: a.x, y: b.y };
    cands.push([[a, corner, corner, b]]);
  }
  let best: Route | null = null;
  let bestHit = Infinity;
  for (const segs of cands) {
    const pts: Pt[] = [a];
    for (const [p0, c1, c2, p3] of segs) for (let i = 1; i <= 24; i++) pts.push(cubicAt(p0, c1, c2, p3, i / 24));
    const hit = blocked(pts, obstacles);
    if (hit < bestHit - 1) {
      const mid = pts[Math.floor(pts.length / 2)]!;
      const curve = segs.map(([, c1, c2, p3]) => `C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${p3.x} ${p3.y}`).join(' ');
      best = { path: `M ${s.x} ${s.y} L ${a.x} ${a.y} ${curve} L ${t.x} ${t.y}`, x: mid.x, y: mid.y, s, t, pts: [{ x: s.x, y: s.y }, ...pts, { x: t.x, y: t.y }] };
      bestHit = hit;
      if (hit === 0) break;
    }
  }
  return best!;
}
