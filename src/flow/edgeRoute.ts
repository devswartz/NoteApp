// Where relationships leave and enter cards, and the line between them (docs/flow/DESIGN.md §Edges).
//
// Sides: chosen by the real gap between the card edges, not by the angle between centres. If one card lies clearly
// beside the other (its left edge past the other's right edge, with room for the two stubs), the line uses the
// facing left/right sides; top/bottom only when the cards overlap horizontally (stacked). Ends: the middle of the
// side, or spread evenly along it when several lines use the same side (ordered by where their other end is, so
// they don't cross), never near a corner. Each end leaves/enters perpendicular to its side with a short straight
// stub, so it's obvious which card a line belongs to and the arrowhead enters square. The line between the stubs is
// a smooth curve; if that runs under another card an orthogonal route with rounded corners through the free space
// is used instead (the one crossing the fewest cards).

export type Side = 'top' | 'right' | 'bottom' | 'left';
export type Rect = { x: number; y: number; w: number; h: number };
export type Port = { x: number; y: number; side: Side };
export type Route = { path: string; x: number; y: number; s: Port; t: Port };
type Pt = { x: number; y: number };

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
 * card are spread along it, ordered by the position of the card at the other end (then by edge id, so the lines of
 * one pair of cards keep the same order at both ends and run side by side).
 */
export function planPorts(rects: Map<string, Rect>, edges: EdgeEnds[]): Map<string, { s: Port; t: Port }> {
  type End = { edge: string; end: 's' | 't'; other: Pt };
  const bySide = new Map<string, End[]>();
  const sides = new Map<string, [Side, Side]>();
  for (const e of edges) {
    if (e.source === e.target) continue;
    const a = rects.get(e.source);
    const b = rects.get(e.target);
    if (!a || !b) continue;
    const [ss, ts] = chooseSides(a, b);
    sides.set(e.id, [ss, ts]);
    const push = (node: string, side: Side, end: End) => {
      const k = `${node}|${side}`;
      bySide.set(k, [...(bySide.get(k) ?? []), end]);
    };
    push(e.source, ss, { edge: e.id, end: 's', other: centre(b) });
    push(e.target, ts, { edge: e.id, end: 't', other: centre(a) });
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

/** An orthogonal polyline drawn with rounded corners. */
function roundedPath(pts: Pt[], radius = 10): string {
  // Drop repeated and collinear points first.
  const p: Pt[] = [];
  for (const q of pts) {
    const last = p[p.length - 1];
    if (last && Math.abs(last.x - q.x) < 0.01 && Math.abs(last.y - q.y) < 0.01) continue;
    const prev = p[p.length - 2];
    if (last && prev && ((Math.abs(prev.x - last.x) < 0.01 && Math.abs(last.x - q.x) < 0.01) || (Math.abs(prev.y - last.y) < 0.01 && Math.abs(last.y - q.y) < 0.01))) p.pop();
    p.push(q);
  }
  let d = `M ${p[0]!.x} ${p[0]!.y}`;
  for (let i = 1; i < p.length - 1; i++) {
    const a = p[i - 1]!;
    const b = p[i]!;
    const c = p[i + 1]!;
    const r = Math.min(radius, Math.hypot(b.x - a.x, b.y - a.y) / 2, Math.hypot(c.x - b.x, c.y - b.y) / 2);
    const u1 = { x: Math.sign(b.x - a.x), y: Math.sign(b.y - a.y) };
    const u2 = { x: Math.sign(c.x - b.x), y: Math.sign(c.y - b.y) };
    d += ` L ${b.x - u1.x * r} ${b.y - u1.y * r} Q ${b.x} ${b.y} ${b.x + u2.x * r} ${b.y + u2.y * r}`;
  }
  const z = p[p.length - 1]!;
  return `${d} L ${z.x} ${z.y}`;
}

function midOf(pts: Pt[]): Pt {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
  let left = total / 2;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l >= left && l > 0) return { x: a.x + ((b.x - a.x) * left) / l, y: a.y + ((b.y - a.y) * left) / l };
    left -= l;
  }
  return pts[0]!;
}

/**
 * The line from `s` to `t`: straight stubs out of both sides, a smooth curve between them, or (if the curve runs
 * under one of `obstacles`) the orthogonal route through the free space that crosses the fewest cards. `lane` moves
 * the middle run of an orthogonal route a little, so parallel lines of one pair don't draw on top of each other.
 */
export function routeEdge(s: Port, t: Port, obstacles: Rect[] = [], lane = 0): Route {
  const a = stubEnd(s);
  const b = stubEnd(t);
  // Curve: control points continue straight out of the stubs, further the further apart the ends are along the
  // direction they leave in. (Using that distance only, lines fanning into one side from cards stacked beside it share
  // their control lengths and so never cross.)
  const hs = horizontal(s.side);
  const ht = horizontal(t.side);
  const span = hs && ht ? Math.abs(b.x - a.x) : !hs && !ht ? Math.abs(b.y - a.y) : Math.hypot(b.x - a.x, b.y - a.y) * 0.8;
  const k = Math.max(24, Math.min(160, span * 0.5));
  const c1 = stubEnd(s, STUB + k);
  const c2 = stubEnd(t, STUB + k);
  const curvePts: Pt[] = [s, a];
  for (let i = 1; i <= 24; i++) curvePts.push(cubicAt(a, c1, c2, b, i / 24));
  curvePts.push(t);
  const curveHit = blocked(curvePts.slice(1, -1), obstacles);
  const mid = cubicAt(a, c1, c2, b, 0.5);
  const curve: Route = { path: `M ${s.x} ${s.y} L ${a.x} ${a.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${b.x} ${b.y} L ${t.x} ${t.y}`, x: mid.x, y: mid.y, s, t };
  if (curveHit === 0) return curve;

  // Orthogonal candidates: one turn channel between the stubs (vertical run for left/right sides, horizontal run for
  // top/bottom), tried at several places; for sides that don't face, an L-shaped route.
  const cands: Pt[][] = [];
  if (hs && ht) {
    const lo = Math.min(a.x, b.x);
    const hi = Math.max(a.x, b.x);
    for (const f of [0.5, 0.25, 0.75, 0, 1]) {
      const x = lo + (hi - lo) * f + lane;
      cands.push([s, a, { x, y: a.y }, { x, y: b.y }, b, t]);
    }
  } else if (!hs && !ht) {
    const lo = Math.min(a.y, b.y);
    const hi = Math.max(a.y, b.y);
    for (const f of [0.5, 0.25, 0.75, 0, 1]) {
      const y = lo + (hi - lo) * f + lane;
      cands.push([s, a, { x: a.x, y }, { x: b.x, y }, b, t]);
    }
  } else {
    cands.push(hs ? [s, a, { x: b.x, y: a.y }, b, t] : [s, a, { x: a.x, y: b.y }, b, t]);
  }
  let best: Route = curve;
  let bestHit = curveHit;
  for (const pts of cands) {
    const h = blocked(pts.slice(1, -1), obstacles);
    if (h < bestHit - 1) {
      const m = midOf(pts);
      best = { path: roundedPath(pts), x: m.x, y: m.y, s, t };
      bestHit = h;
      if (h === 0) break;
    }
  }
  return best;
}
