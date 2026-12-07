// How good a Flow layout is (docs/flow/DESIGN.md §Quality report): overlapping cards, edge crossings, edges running
// under cards, edge lengths and the bounding box, plus a one-line verdict. Returned by every arrange call and by
// flow_get_graph (include_quality); flow_snapshot draws the same geometry.
//
// Edge geometry is the canvas's own (shared/flowEdgeRoute.ts: the same sides, spread ends, stubs and curve choice as
// src/flow/edges/RelEdge.tsx, including the lane offset of parallel relationships), sampled as a polyline (24 points per
// curve). Self-loops are left out. Above ROUTE_LIMIT relationships the lines are taken as straight port-to-port
// segments instead (`geometry: 'straight'`), to keep the report fast.
import { planPorts, routeEdge, type Pt, type Rect } from './flowEdgeRoute.ts';

export const ROUTE_LIMIT = 3000;
/** flow_snapshot: the picture's longest side in px, by default and at most. */
export const SNAPSHOT_DEFAULT_PX = 2000;
export const SNAPSHOT_MAX_PX = 4000;
const LIST = 20; // at most this many examples per finding

export interface QualityEdge {
  id: string;
  sourceId: string;
  targetId: string;
}
export interface QualityReport {
  verdict: string;
  nodes: number;
  edges: number;
  overlaps: { count: number; pairs: [string, string][] };
  crossings: { count: number; pairs: [string, string][] };
  /** Relationships whose line runs under a card other than its own two (by more than a few px). */
  edgesThroughCards: { count: number; items: { edge: string; node: string }[] };
  edgeLength: { total: number; longest: number; longestEdge: string | null; mean: number };
  bounds: { x: number; y: number; w: number; h: number };
  /** Width : height of the bounding box (2 decimals; 1.6 is a 16:10 screen), 0 when empty. */
  aspectRatio: number;
  geometry: 'routed' | 'straight';
}

export type EdgeLine = { id: string; source: string; target: string; pts: Pt[]; path: string; label: Pt };

/** The drawn line of every relationship (not self-loops), as the canvas draws it. */
export function edgeLines(rects: Map<string, Rect>, edges: QualityEdge[]): { lines: EdgeLine[]; geometry: 'routed' | 'straight' } {
  const live = edges.filter((e) => e.sourceId !== e.targetId && rects.has(e.sourceId) && rects.has(e.targetId));
  const ports = planPorts(rects, live.map((e) => ({ id: e.id, source: e.sourceId, target: e.targetId })));
  const routed = live.length <= ROUTE_LIMIT;
  // Lines of one pair of cards run side by side (GraphCanvas: slot i of n, offset (i - (n-1)/2) * 56; RelEdge: lane).
  const pairs = new Map<string, string[]>();
  for (const e of live) {
    const k = e.sourceId < e.targetId ? `${e.sourceId}|${e.targetId}` : `${e.targetId}|${e.sourceId}`;
    pairs.set(k, [...(pairs.get(k) ?? []), e.id]);
  }
  const rank = new Map<string, number>();
  for (const ids of pairs.values()) ids.sort().forEach((id, i) => rank.set(id, i - (ids.length - 1) / 2));
  const all = [...rects];
  const lines: EdgeLine[] = [];
  for (const e of live) {
    const ends = ports.get(e.id);
    if (!ends) continue;
    if (!routed) {
      const pts = [{ x: ends.s.x, y: ends.s.y }, { x: ends.t.x, y: ends.t.y }];
      lines.push({ id: e.id, source: e.sourceId, target: e.targetId, pts, path: `M ${pts[0]!.x} ${pts[0]!.y} L ${pts[1]!.x} ${pts[1]!.y}`, label: { x: (pts[0]!.x + pts[1]!.x) / 2, y: (pts[0]!.y + pts[1]!.y) / 2 } });
      continue;
    }
    const along = ends.s.side === 'left' || ends.s.side === 'right' ? ends.t.y - ends.s.y : ends.t.x - ends.s.x;
    const lane = -(rank.get(e.id) ?? 0) * 10 * (along >= 0 ? 1 : -1);
    const obstacles: Rect[] = [];
    for (const [nid, r] of all) if (nid !== e.sourceId && nid !== e.targetId) obstacles.push(r);
    const r = routeEdge(ends.s, ends.t, obstacles, lane);
    lines.push({ id: e.id, source: e.sourceId, target: e.targetId, pts: r.pts, path: r.path, label: { x: r.x, y: r.y } });
  }
  return { lines, geometry: routed ? 'routed' : 'straight' };
}

const polyLen = (pts: Pt[]) => {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
  return l;
};

/** Length of segment a-b inside rectangle r (Liang–Barsky clip). */
function insideLen(a: Pt, b: Pt, r: Rect): number {
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const clip = (p: number, q: number) => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  if (clip(-dx, a.x - r.x) && clip(dx, r.x + r.w - a.x) && clip(-dy, a.y - r.y) && clip(dy, r.y + r.h - a.y)) return Math.hypot(dx, dy) * Math.max(0, t1 - t0);
  return 0;
}

/** Where segments p1-p2 and p3-p4 cross (not just touch end to end), or null. */
function cross(p1: Pt, p2: Pt, p3: Pt, p4: Pt): Pt | null {
  const d = (p2.x - p1.x) * (p4.y - p3.y) - (p2.y - p1.y) * (p4.x - p3.x);
  if (Math.abs(d) < 1e-9) return null;
  const t = ((p3.x - p1.x) * (p4.y - p3.y) - (p3.y - p1.y) * (p4.x - p3.x)) / d;
  const u = ((p3.x - p1.x) * (p2.y - p1.y) - (p3.y - p1.y) * (p2.x - p1.x)) / d;
  if (t < 0 || t >= 1 || u < 0 || u >= 1) return null;
  return { x: p1.x + t * (p2.x - p1.x), y: p1.y + t * (p2.y - p1.y) };
}

/** Crossings between the lines (a pair that crosses twice counts twice). Near a line's own ends (≤ 3 px) a touch
 *  doesn't count. Segments are bucketed in a grid so big graphs stay fast. */
function crossings(lines: EdgeLine[]): { count: number; pairs: [string, string][] } {
  const CELL = 160;
  type Seg = { line: number; a: Pt; b: Pt };
  const grid = new Map<string, Seg[]>();
  lines.forEach((l, li) => {
    for (let i = 1; i < l.pts.length; i++) {
      const a = l.pts[i - 1]!;
      const b = l.pts[i]!;
      const s: Seg = { line: li, a, b };
      for (let cx = Math.floor(Math.min(a.x, b.x) / CELL); cx <= Math.floor(Math.max(a.x, b.x) / CELL); cx++)
        for (let cy = Math.floor(Math.min(a.y, b.y) / CELL); cy <= Math.floor(Math.max(a.y, b.y) / CELL); cy++) {
          const k = `${cx},${cy}`;
          const list = grid.get(k);
          if (list) list.push(s);
          else grid.set(k, [s]);
        }
    }
  });
  const nearEnd = (p: Pt, l: EdgeLine) => {
    const f = l.pts[0]!;
    const t = l.pts[l.pts.length - 1]!;
    return Math.hypot(p.x - f.x, p.y - f.y) <= 3 || Math.hypot(p.x - t.x, p.y - t.y) <= 3;
  };
  let count = 0;
  const pairs: [string, string][] = [];
  const seenPair = new Set<string>();
  for (const [k, segs] of grid) {
    const [cx, cy] = k.split(',').map(Number) as [number, number];
    for (let i = 0; i < segs.length; i++)
      for (let j = i + 1; j < segs.length; j++) {
        const s = segs[i]!;
        const t = segs[j]!;
        if (s.line === t.line) continue;
        const p = cross(s.a, s.b, t.a, t.b);
        // Count each crossing once: in the cell that holds the crossing point.
        if (!p || Math.floor(p.x / CELL) !== cx || Math.floor(p.y / CELL) !== cy) continue;
        if (nearEnd(p, lines[s.line]!) || nearEnd(p, lines[t.line]!)) continue;
        count++;
        const a = lines[s.line]!.id;
        const b = lines[t.line]!.id;
        const key = a < b ? `${a}|${b}` : `${b}|${a}`;
        if (!seenPair.has(key) && pairs.length < LIST) pairs.push(a < b ? [a, b] : [b, a]);
        seenPair.add(key);
      }
  }
  return { count, pairs };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The report for cards at `rects` (top-left + size, by node id) and these relationships. */
export function layoutQuality(rects: Map<string, Rect>, edges: QualityEdge[], pre?: { lines: EdgeLine[]; geometry: 'routed' | 'straight' }): QualityReport {
  const ids = [...rects.keys()];
  // Overlapping cards (sharing an edge exactly doesn't count).
  const byX = ids.map((id) => ({ id, r: rects.get(id)! })).sort((a, b) => a.r.x - b.r.x);
  const ov: [string, string][] = [];
  let ovCount = 0;
  for (let i = 0; i < byX.length; i++) {
    const a = byX[i]!;
    for (let j = i + 1; j < byX.length && byX[j]!.r.x < a.r.x + a.r.w; j++) {
      const b = byX[j]!;
      if (a.r.y < b.r.y + b.r.h && b.r.y < a.r.y + a.r.h) {
        ovCount++;
        if (ov.length < LIST) ov.push(a.id < b.id ? [a.id, b.id] : [b.id, a.id]);
      }
    }
  }
  const { lines, geometry } = pre ?? edgeLines(rects, edges);
  // Lines under cards: more than 4 px of the line inside a card that isn't one of its ends.
  const through: { edge: string; node: string }[] = [];
  let throughCount = 0;
  let total = 0;
  let longest = 0;
  let longestEdge: string | null = null;
  for (const l of lines) {
    const len = polyLen(l.pts);
    total += len;
    if (len > longest) {
      longest = len;
      longestEdge = l.id;
    }
    const xs = l.pts.map((p) => p.x);
    const ys = l.pts.map((p) => p.y);
    const x0 = Math.min(...xs);
    const x1 = Math.max(...xs);
    const y0 = Math.min(...ys);
    const y1 = Math.max(...ys);
    for (const [nid, r] of rects) {
      if (nid === l.source || nid === l.target || r.x > x1 || r.x + r.w < x0 || r.y > y1 || r.y + r.h < y0) continue;
      let inside = 0;
      for (let i = 1; i < l.pts.length && inside <= 4; i++) inside += insideLen(l.pts[i - 1]!, l.pts[i]!, r);
      if (inside > 4) {
        throughCount++;
        if (through.length < LIST) through.push({ edge: l.id, node: nid });
      }
    }
  }
  const cr = crossings(lines);
  let bx0 = Infinity;
  let by0 = Infinity;
  let bx1 = -Infinity;
  let by1 = -Infinity;
  for (const r of rects.values()) {
    bx0 = Math.min(bx0, r.x);
    by0 = Math.min(by0, r.y);
    bx1 = Math.max(bx1, r.x + r.w);
    by1 = Math.max(by1, r.y + r.h);
  }
  const bounds = ids.length ? { x: Math.round(bx0), y: Math.round(by0), w: Math.round(bx1 - bx0), h: Math.round(by1 - by0) } : { x: 0, y: 0, w: 0, h: 0 };
  const bad = [
    ovCount ? plural(ovCount, 'overlap') : '',
    cr.count ? plural(cr.count, 'crossing') : '',
    throughCount ? `${plural(throughCount, 'edge')} through cards` : '',
  ].filter(Boolean);
  return {
    verdict: bad.length ? bad.join(', ') : 'clean',
    nodes: ids.length,
    edges: lines.length,
    overlaps: { count: ovCount, pairs: ov },
    crossings: cr,
    edgesThroughCards: { count: throughCount, items: through },
    edgeLength: { total: Math.round(total), longest: Math.round(longest), longestEdge, mean: lines.length ? Math.round(total / lines.length) : 0 },
    bounds,
    aspectRatio: bounds.h > 0 ? Math.round((bounds.w / bounds.h) * 100) / 100 : 0,
    geometry,
  };
}
