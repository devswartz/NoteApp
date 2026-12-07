// Flow auto layout (docs/flow/DESIGN.md §Auto layout), shared by the server (flow_arrange auto, PUT …/arrange) and the
// web app (cards placed for the first time). elkjs, layered algorithm with crossing minimisation; agents steer it
// with hints. elk.bundled.js needs no worker or eval, so the same code runs in Node and in the browser.
//
// ELK's own per-node layer/order constraints are ignored by elkjs 0.10's layered algorithm (checked), so hints work
// in passes instead:
//   A. a normal layered run gives each node a layer (by where it sits on the main axis);
//   B. the hints move nodes between layers (same_layer, aligned_with, left_of/above along the main axis), relationship
//      directions are kept where the hints allow, and ELK runs again with those layers fixed (INTERACTIVE layering)
//      and its own crossing minimisation (LAYER_SWEEP) picking the order within each layer;
//   C. order hints (`order`, above/left_of across the main axis) and `centre` then rearrange the order within a layer
//      and ELK runs once more with that order fixed (INTERACTIVE crossing minimisation), only to place the cards.
// `pin` is applied afterwards: pinned cards stay where they are, the rest is moved to line up with them and pushed
// clear of them. Hints that could not be met are listed in `unmet`.
//
// Spacing (density): compact (the default), normal or roomy. The gap between layers is what the relationship labels
// need: the canvas places a label on its line where it clears every card (src/flow/labelPlacement.tsx), so between
// layers a left-to-right layout needs about one label width, a top-to-bottom one about one label height. Compact
// leaves room for the typical (median) label, normal for the longest, roomy a little more; explicit spacing and
// layer_spacing still win.
// Wrapping: a long chain is cut between layers into bands (rows for left to right, columns for top to bottom; every
// other band runs back the other way, like a snake, so the line from one band to the next is short) stacked
// so the whole graph can be seen on a screen of shape `aspectRatio` (default 1.6, 16:10) at a larger zoom instead of
// one very wide strip. Only when that zoom is clearly larger (a graph that fits stays as it is); never with pins.
import ELK from 'elkjs/lib/elk.bundled.js';

/** The card size used when nothing better is known: a card is 200–320 px wide and at least 76 high. */
export const NODE_W = 232;
export const NODE_H = 76;
/** Card width range (px). A card's title and description wrap to at most two lines each. */
export const CARD_MIN_W = 200;
export const CARD_MAX_W = 320;
const CHROME_W = 88; // icon, paddings and the status dot beside the text

export type Pos = { x: number; y: number };
export type Positions = Record<string, Pos>;
export type Size = { w: number; h: number };
/** The size of each card (by node id): measured from its text, or the width/height somebody dragged it to. */
export type Sizes = Record<string, Size>;
const DEF: Size = { w: NODE_W, h: NODE_H };
const sz = (sizes: Sizes | undefined, id: string): Size => sizes?.[id] ?? DEF;

/** `v` on the grid (0 = no grid). */
export const snapTo = (v: number, grid: number) => (grid > 0 ? Math.round(v / grid) * grid : v);
/** `v` rounded up to the next grid line (0 = no grid). */
export const snapUp = (v: number, grid: number) => (grid > 0 ? Math.ceil(v / grid) * grid : v);

/** Text width in px. The web app measures with a canvas; without one (the server) this average-glyph estimate. */
export type MeasureText = (text: string, font: string) => number;
export const estimateText: MeasureText = (text, font) => text.length * (font.startsWith('600') ? 7.6 : 6.4);

/** What a card needs for its text (flow.css wraps to the same two lines), rounded up to whole grid steps when the grid
 *  is on so card edges line up. `over`: a size somebody gave the card by hand. */
export function cardSize(n: { name: string; description: string }, over?: Size, grid = 0, measure: MeasureText = estimateText): Size {
  const title = measure(n.name, '600 14px system-ui, sans-serif');
  const desc = n.description ? measure(n.description, '400 12px system-ui, sans-serif') : 0;
  const w = over?.w ?? snapUp(Math.round(Math.min(CARD_MAX_W, Math.max(CARD_MIN_W, Math.max(title, desc) + CHROME_W))), grid);
  const avail = Math.max(60, w - CHROME_W);
  const tl = Math.min(2, Math.max(1, Math.ceil(title / avail)));
  const dl = n.description ? Math.min(2, Math.max(1, Math.ceil(desc / avail))) : 1;
  const h = over?.h ?? snapUp(Math.max(NODE_H, Math.ceil(26 + 18 * tl + 3 + 15 * dl)), grid);
  return { w, h };
}

/** Sizes for every node; `custom` holds the ones people resized. */
export function sizesOf(nodes: { id: string; name: string; description: string }[], custom: Sizes = {}, grid = 0, measure?: MeasureText): Sizes {
  const out: Sizes = {};
  for (const n of nodes) out[n.id] = cardSize(n, custom[n.id], grid, measure);
  return out;
}

/** A saved card size (`flow_layout.style` `{w, h}`), if it has one. */
export function savedSize(style: Record<string, unknown> | undefined): Size | undefined {
  const w = Number(style?.w);
  const h = Number(style?.h);
  return w > 0 && h > 0 ? { w, h } : undefined;
}

// ───────── Hints ─────────

export type Direction = 'left_to_right' | 'top_to_bottom';
export type Relation = 'left_of' | 'right_of' | 'above' | 'below' | 'aligned_with';
export const RELATIONS: Relation[] = ['left_of', 'right_of', 'above', 'below', 'aligned_with'];
export interface RelativeHint {
  node: string;
  relation: Relation;
  other: string;
}
export interface AutoLayoutHints {
  /** Which way relationships flow (default left_to_right). */
  direction?: Direction;
  /** Each list: these nodes in one layer (one column left to right, one row top to bottom). */
  sameLayer?: string[][];
  /** Each list: these nodes in this order along their layer (top to bottom, or left to right). */
  order?: string[][];
  /** Best effort: `node` left_of / right_of / above / below / aligned_with (same layer as) `other`. */
  relative?: RelativeHint[];
  /** A node to place in the middle (of its layer, across the flow). */
  centre?: string;
  /** Nodes that stay exactly where they are (their current positions). */
  pin?: Positions;
  /** Gap between cards in a layer and between layers, px (default: from `density`). */
  spacing?: number;
  layerSpacing?: number;
  /** compact (default), normal or roomy: see the header. */
  density?: Density;
  /** Wrap a long chain to about this width:height (default 1.6). */
  aspectRatio?: number;
  /** false: never wrap (default true). */
  wrap?: boolean;
  /** Snap the result to this grid (0 = off). */
  grid?: number;
}
export interface AutoLayoutResult {
  positions: Positions;
  /** Hints that the result does not meet (checked on the final positions), in words. */
  unmet: string[];
}

type LNode = { id: string };
/** A relationship; its label (or type) sizes the gap between layers. */
type LEdge = { id: string; sourceId: string; targetId: string; label?: string; type?: string; customType?: string | null };

export type Density = 'compact' | 'normal' | 'roomy';
export const DEFAULT_ASPECT = 1.6;
/** The screen height (px) wrapping plans for: a laptop's canvas, about 1440 x 900 at 16:10. */
const VIEW_H = 900;
/** Labels show at most this many characters (src/flow/labelPlacement.tsx LABEL_MAX), about 6.6 px each plus 30 px. */
const LABEL_CHARS = 24;
const labelW = (e: LEdge) => Math.min(LABEL_CHARS, (e.label || (e.type === 'custom' && e.customType) || e.type || '').length) * 6.6 + 30;
const LABEL_H = 24;
const LABEL_PAD = 12; // 6 px clear of the cards on each side
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** The spacing a density gives this graph (see the header); explicit spacing / layerSpacing win. */
export function spacingFor(edges: LEdge[], h: Pick<AutoLayoutHints, 'density' | 'direction' | 'spacing' | 'layerSpacing'>): { node: number; layer: number; edgeNode: number } {
  const d = h.density ?? 'compact';
  const down = h.direction === 'top_to_bottom';
  const widths = edges.filter((e) => e.sourceId !== e.targetId).map(labelW).sort((a, b) => a - b);
  const median = widths.length ? widths[Math.floor(widths.length / 2)]! : 0;
  const longest = widths.length ? widths[widths.length - 1]! : 0;
  const need = down
    ? (widths.length ? LABEL_H + LABEL_PAD : 0)
    : d === 'compact' ? median + LABEL_PAD : longest + LABEL_PAD;
  const layer =
    d === 'compact' ? (down ? clamp(need + 20, 56, 96) : clamp(need, 72, 150))
    : d === 'normal' ? (down ? clamp(need + 50, 90, 140) : clamp(need, 120, 210))
    : down ? clamp(need + 110, 150, 220) : clamp(need + 80, 180, 300);
  const node = d === 'compact' ? 24 : d === 'normal' ? 40 : 72;
  const edgeNode = d === 'compact' ? 20 : d === 'normal' ? 32 : 40;
  return { node: h.spacing ?? node, layer: h.layerSpacing ?? layer, edgeNode };
}
type ElkNodeOut = { id: string; x?: number; y?: number; width?: number; height?: number };

let elk: InstanceType<typeof ELK> | null = null;

const STEP = 100_000; // coordinate step that encodes a layer / an order slot for ELK's interactive phases

interface Pass {
  layers?: Map<string, number>;
  order?: Map<string, number>;
  separate: boolean;
}

async function runElk(ids: string[], edges: LEdge[], sizes: Sizes | undefined, h: AutoLayoutHints & { edgeNodeSpacing?: number }, pass: Pass): Promise<Positions> {
  elk ??= new ELK();
  const down = h.direction === 'top_to_bottom';
  const opts: Record<string, string> = {
    'elk.algorithm': 'layered',
    'elk.direction': down ? 'DOWN' : 'RIGHT',
    'elk.spacing.nodeNode': String(h.spacing ?? 56),
    'elk.layered.spacing.nodeNodeBetweenLayers': String(h.layerSpacing ?? 180),
    'elk.layered.spacing.edgeNodeBetweenLayers': String(h.edgeNodeSpacing ?? 40),
    'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
    'elk.layered.crossingMinimization.strategy': pass.order ? 'INTERACTIVE' : 'LAYER_SWEEP',
    'elk.edgeRouting': 'SPLINES',
    'elk.separateConnectedComponents': String(pass.separate),
    'elk.spacing.componentComponent': String(Math.max(40, Math.round((h.layerSpacing ?? 180) * 0.5))),
    // Unconnected parts are packed towards this shape too.
    'elk.aspectRatio': String(h.aspectRatio ?? DEFAULT_ASPECT),
  };
  if (pass.layers) {
    opts['elk.layered.layering.strategy'] = 'INTERACTIVE';
    opts['elk.layered.cycleBreaking.strategy'] = 'INTERACTIVE';
  }
  const children = ids.map((id) => {
    const s = sz(sizes, id);
    const c: Record<string, unknown> = { id, width: s.w, height: s.h };
    if (pass.layers) {
      const main = (pass.layers.get(id) ?? 0) * STEP;
      const cross = (pass.order?.get(id) ?? 0) * STEP;
      c.x = down ? cross : main;
      c.y = down ? main : cross;
    }
    return c;
  });
  const set = new Set(ids);
  // A relationship between two nodes the hints put in one layer is left out of the layout (ELK would split them into
  // two layers); the canvas still draws it, across the layer.
  const sameLayer = (e: LEdge) => !!pass.layers && pass.layers.get(e.sourceId) === pass.layers.get(e.targetId);
  const graph = {
    id: 'root',
    layoutOptions: opts,
    children,
    edges: edges
      .filter((e) => e.sourceId !== e.targetId && set.has(e.sourceId) && set.has(e.targetId) && !sameLayer(e))
      .map((e) => ({ id: e.id, sources: [e.sourceId], targets: [e.targetId] })),
  };
  const out = (await elk.layout(graph as never)) as { children?: ElkNodeOut[] };
  const pos: Positions = {};
  for (const c of out.children ?? []) pos[c.id] = { x: Math.round(c.x ?? 0), y: Math.round(c.y ?? 0) };
  return pos;
}

/** Layer index and order within the layer of every node, read back from positions (main axis: x left to right). */
function readLayers(ids: string[], pos: Positions, sizes: Sizes | undefined, down: boolean): { layer: Map<string, number>; order: Map<string, number> } {
  const main = (id: string) => (down ? pos[id]!.y : pos[id]!.x);
  const len = (id: string) => (down ? sz(sizes, id).h : sz(sizes, id).w);
  const cross = (id: string) => (down ? pos[id]!.x : pos[id]!.y);
  const sorted = [...ids].sort((a, b) => main(a) - main(b));
  const layer = new Map<string, number>();
  let cur = -1;
  let end = -Infinity;
  for (const id of sorted) {
    // A layer's cards overlap on the main axis (ELK aligns them in one column); a gap starts the next layer.
    if (main(id) >= end - 0.5) {
      cur++;
      end = main(id) + len(id);
    } else end = Math.max(end, main(id) + len(id));
    layer.set(id, cur);
  }
  const order = new Map<string, number>();
  const byLayer = new Map<number, string[]>();
  for (const id of ids) byLayer.set(layer.get(id)!, [...(byLayer.get(layer.get(id)!) ?? []), id]);
  for (const list of byLayer.values()) list.sort((a, b) => cross(a) - cross(b)).forEach((id, i) => order.set(id, i));
  return { layer, order };
}

/** Is `rel` a relation along the main axis (between layers) for this direction? */
const alongMain = (rel: Relation, down: boolean) => (down ? rel === 'above' || rel === 'below' : rel === 'left_of' || rel === 'right_of');

/** Layers that honour the hints (and keep relationship directions where they allow). */
function constrainLayers(ids: string[], edges: LEdge[], base: Map<string, number>, h: AutoLayoutHints): Map<string, number> {
  const down = h.direction === 'top_to_bottom';
  // Groups that must share a layer (union-find).
  const parent = new Map(ids.map((id) => [id, id]));
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  const join = (a: string, b: string) => parent.set(find(a), find(b));
  for (const list of h.sameLayer ?? []) for (let i = 1; i < list.length; i++) join(list[0]!, list[i]!);
  for (const r of h.relative ?? []) if (r.relation === 'aligned_with') join(r.node, r.other);
  // "b at least one layer after a".
  const after: [string, string][] = [];
  for (const r of h.relative ?? []) {
    if (!alongMain(r.relation, down)) continue;
    const first = r.relation === 'left_of' || r.relation === 'above';
    after.push(first ? [r.node, r.other] : [r.other, r.node]);
  }
  const edgeAfter: [string, string][] = edges
    .filter((e) => e.sourceId !== e.targetId && base.has(e.sourceId) && base.has(e.targetId) && base.get(e.sourceId)! < base.get(e.targetId)!)
    .map((e) => [e.sourceId, e.targetId]);
  const solve = (withEdges: boolean): Map<string, number> | null => {
    const L = new Map(base);
    const rules = withEdges ? [...after, ...edgeAfter] : after;
    for (let it = 0; it < ids.length + 5; it++) {
      let changed = false;
      const top = new Map<string, number>();
      for (const id of ids) top.set(find(id), Math.max(top.get(find(id)) ?? -1, L.get(id)!));
      for (const id of ids) {
        if (L.get(id) !== top.get(find(id))) {
          L.set(id, top.get(find(id))!);
          changed = true;
        }
      }
      for (const [a, b] of rules) {
        if (find(a) === find(b)) continue; // one layer: nothing to keep apart
        if (L.get(b)! < L.get(a)! + 1) {
          L.set(b, L.get(a)! + 1);
          changed = true;
        }
      }
      if (!changed) return L;
    }
    return null;
  };
  // Hints first; if they and the relationship directions can't both hold, the hints win.
  const L = solve(true) ?? solve(false) ?? new Map(base);
  const distinct = [...new Set(L.values())].sort((a, b) => a - b);
  const idx = new Map(distinct.map((v, i) => [v, i]));
  return new Map([...L].map(([id, v]) => [id, idx.get(v)!]));
}

/** Rearrange the order within layers for `order` hints, above/left_of across the flow, and `centre`. */
function constrainOrder(layer: Map<string, number>, order: Map<string, number>, h: AutoLayoutHints): Map<string, number> {
  const down = h.direction === 'top_to_bottom';
  const byLayer = new Map<number, string[]>();
  for (const [id, l] of layer) byLayer.set(l, [...(byLayer.get(l) ?? []), id]);
  for (const list of byLayer.values()) list.sort((a, b) => order.get(a)! - order.get(b)!);
  const lists: string[][] = [...(h.order ?? [])];
  for (const r of h.relative ?? []) {
    if (r.relation === 'aligned_with' || alongMain(r.relation, down)) continue;
    const first = r.relation === 'left_of' || r.relation === 'above';
    lists.push(first ? [r.node, r.other] : [r.other, r.node]);
  }
  for (const want of lists) {
    // Per layer: the slots these nodes hold, refilled in the wanted order.
    for (const list of byLayer.values()) {
      const here = want.filter((id) => list.includes(id));
      if (here.length < 2) continue;
      const slots = here.map((id) => list.indexOf(id)).sort((a, b) => a - b);
      slots.forEach((s, i) => (list[s] = here[i]!));
    }
  }
  if (h.centre && layer.has(h.centre)) {
    const list = byLayer.get(layer.get(h.centre)!)!;
    list.splice(list.indexOf(h.centre), 1);
    list.splice(Math.floor(list.length / 2), 0, h.centre);
  }
  const out = new Map<string, number>();
  for (const list of byLayer.values()) list.forEach((id, i) => out.set(id, i));
  return out;
}

/** Pinned nodes keep their place; the rest moves (by the pinned nodes' median shift) to line up with them, and any card
 *  that lands on another is pushed across the flow until it is clear. */
function applyPins(pos: Positions, pin: Positions, sizes: Sizes | undefined, h: AutoLayoutHints): Positions {
  const ids = Object.keys(pos);
  const pinned = ids.filter((id) => pin[id]);
  if (!pinned.length) return pos;
  const down = h.direction === 'top_to_bottom';
  const median = (v: number[]) => v.sort((a, b) => a - b)[Math.floor(v.length / 2)]!;
  const dx = median(pinned.map((id) => pin[id]!.x - pos[id]!.x));
  const dy = median(pinned.map((id) => pin[id]!.y - pos[id]!.y));
  const gap = Math.max(16, (h.spacing ?? 56) / 2);
  const out: Positions = {};
  const placed: { x: number; y: number; w: number; h: number }[] = [];
  for (const id of pinned) {
    out[id] = { ...pin[id]! };
    placed.push({ ...out[id]!, w: sz(sizes, id).w, h: sz(sizes, id).h });
  }
  const free = ids.filter((id) => !pin[id]).sort((a, b) => (down ? pos[a]!.x - pos[b]!.x : pos[a]!.y - pos[b]!.y));
  for (const id of free) {
    const s = sz(sizes, id);
    const p = { x: pos[id]!.x + dx, y: pos[id]!.y + dy };
    for (let guard = 0; guard < 4 * ids.length + 10; guard++) {
      const hit = placed.find((r) => p.x < r.x + r.w + gap && p.x + s.w + gap > r.x && p.y < r.y + r.h + gap && p.y + s.h + gap > r.y);
      if (!hit) break;
      if (down) p.x = hit.x + hit.w + gap;
      else p.y = hit.y + hit.h + gap;
    }
    out[id] = p;
    placed.push({ ...p, w: s.w, h: s.h });
  }
  return out;
}

/**
 * Wrap a drawing too long to see whole on a screen of shape `target` (width:height): cut it between layers into
 * bands of whole layers and stack them (rows below each other, or columns side by side) in snake order: every
 * other band runs back the other way, so the line from one band's end to the next band's start is short. The band count is the fewest that lets the whole drawing be seen at the largest zoom; nothing changes
 * unless that zoom is at least 1.2x what one strip allows (a graph that already fits stays as it is).
 */
export function wrapLayers(pos: Positions, sizes: Sizes | undefined, down: boolean, target: number, gap: number): Positions {
  const ids = Object.keys(pos);
  if (ids.length < 4 || !(target > 0)) return pos;
  const { layer } = readLayers(ids, pos, sizes, down);
  const L = Math.max(...layer.values()) + 1;
  if (L < 3) return pos;
  const r = (id: string) => ({ x: pos[id]!.x, y: pos[id]!.y, w: sz(sizes, id).w, h: sz(sizes, id).h });
  // Extent of each layer along the flow (main) and across it (cross).
  const lay = Array.from({ length: L }, () => ({ m0: Infinity, m1: -Infinity, c0: Infinity, c1: -Infinity }));
  for (const id of ids) {
    const b = r(id);
    const e = lay[layer.get(id)!]!;
    const [m0, m1, c0, c1] = down ? [b.y, b.y + b.h, b.x, b.x + b.w] : [b.x, b.x + b.w, b.y, b.y + b.h];
    e.m0 = Math.min(e.m0, m0);
    e.m1 = Math.max(e.m1, m1);
    e.c0 = Math.min(e.c0, c0);
    e.c1 = Math.max(e.c1, c1);
  }
  // How far the drawing must be zoomed to fit a screen of `target` shape (VIEW_H px high), capped at 1: wrapping
  // pays only when it lets the whole graph be seen at a clearly larger zoom.
  const plan = (k: number) => {
    const per = Math.ceil(L / k);
    const bands: { from: number; to: number; m0: number; m1: number; c0: number; c1: number }[] = [];
    for (let from = 0; from < L; from += per) {
      const part = lay.slice(from, from + per);
      bands.push({ from, to: Math.min(L, from + per), m0: Math.min(...part.map((p) => p.m0)), m1: Math.max(...part.map((p) => p.m1)), c0: Math.min(...part.map((p) => p.c0)), c1: Math.max(...part.map((p) => p.c1)) });
    }
    const along = Math.max(...bands.map((b) => b.m1 - b.m0));
    const across = bands.reduce((t, b) => t + (b.c1 - b.c0), 0) + gap * (bands.length - 1);
    const [w, h] = down ? [across, along] : [along, across];
    return { bands, zoom: Math.min(1, (target * VIEW_H) / w, VIEW_H / h) };
  };
  const single = plan(1);
  let best = single;
  for (let k = 2; k <= L; k++) {
    const p = plan(k);
    if (p.bands.length === k && p.zoom > best.zoom + 0.005) best = p;
  }
  if (best.bands.length < 2 || best.zoom < single.zoom * 1.2) return pos;
  // Snake order: every other band runs back the other way, so the relationship from the end of one band to the start
  // of the next drops straight across the gap instead of running back under the whole band.
  const out: Positions = {};
  const start = best.bands[0]!.m0;
  const along = Math.max(...best.bands.map((b) => b.m1 - b.m0));
  let offset = best.bands[0]!.c0;
  best.bands.forEach((b, i) => {
    const back = i % 2 === 1;
    const dc = offset - b.c0;
    for (const id of ids) {
      const l = layer.get(id)!;
      if (l < b.from || l >= b.to) continue;
      const len = down ? sz(sizes, id).h : sz(sizes, id).w;
      const m = (down ? pos[id]!.y : pos[id]!.x) - b.m0;
      const main = start + (back ? along - m - len : m);
      out[id] = down ? { x: pos[id]!.x + dc, y: main } : { x: main, y: pos[id]!.y + dc };
    }
    offset += b.c1 - b.c0 + gap;
  });
  return out;
}

/** Which hints the final positions don't meet (geometrically), in words naming the nodes. */
export function unmetHints(pos: Positions, sizes: Sizes | undefined, h: AutoLayoutHints, name: (id: string) => string = (id) => id): string[] {
  const down = h.direction === 'top_to_bottom';
  const r = (id: string) => ({ ...pos[id]!, w: sz(sizes, id).w, h: sz(sizes, id).h });
  // One layer: the cards overlap on the main axis.
  const sameLayer = (a: string, b: string) => {
    const p = r(a);
    const q = r(b);
    return down ? p.y < q.y + q.h && q.y < p.y + p.h : p.x < q.x + q.w && q.x < p.x + p.w;
  };
  const out: string[] = [];
  for (const list of h.sameLayer ?? []) {
    const ok = list.every((id) => pos[id]) && list.every((id) => sameLayer(list[0]!, id));
    if (!ok) out.push(`same_layer [${list.map(name).join(', ')}] not all in one layer`);
  }
  for (const list of h.order ?? []) {
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1]!;
      const b = list[i]!;
      if (!pos[a] || !pos[b] || !sameLayer(a, b)) continue; // order applies within a layer
      const before = down ? pos[a]!.x < pos[b]!.x : pos[a]!.y < pos[b]!.y;
      if (!before) out.push(`order: ${name(a)} is not before ${name(b)}`);
    }
  }
  for (const x of h.relative ?? []) {
    if (!pos[x.node] || !pos[x.other]) continue;
    const a = r(x.node);
    const b = r(x.other);
    const ok =
      x.relation === 'left_of' ? a.x + a.w <= b.x
      : x.relation === 'right_of' ? a.x >= b.x + b.w
      : x.relation === 'above' ? a.y + a.h <= b.y
      : x.relation === 'below' ? a.y >= b.y + b.h
      : sameLayer(x.node, x.other);
    if (!ok) out.push(`${name(x.node)} is not ${x.relation.replace('_', ' ')} ${name(x.other)}`);
  }
  if (h.pin) for (const [id, p] of Object.entries(h.pin)) if (pos[id] && (pos[id]!.x !== p.x || pos[id]!.y !== p.y)) out.push(`${name(id)} moved although pinned`);
  return out;
}

/**
 * Positions (top-left) for every node, layered by relationship direction with ELK's crossing minimisation, steered by
 * `hints` (see the header). With no hints this is the plain layered layout the app has always used.
 */
export async function autoLayout(nodes: LNode[], edges: LEdge[], sizes?: Sizes, hints: AutoLayoutHints = {}): Promise<AutoLayoutResult> {
  if (!nodes.length) return { positions: {}, unmet: [] };
  const ids = nodes.map((n) => n.id);
  const down = hints.direction === 'top_to_bottom';
  const sp = spacingFor(edges, hints);
  const given = hints;
  hints = { ...hints, spacing: sp.node, layerSpacing: sp.layer, edgeNodeSpacing: sp.edgeNode } as AutoLayoutHints;
  const layerHints = !!(hints.sameLayer?.length || hints.relative?.some((r) => r.relation === 'aligned_with' || alongMain(r.relation, down)));
  const orderHints = !!(hints.order?.length || hints.centre || hints.relative?.some((r) => r.relation !== 'aligned_with' && !alongMain(r.relation, down)));
  let pos: Positions;
  if (!layerHints && !orderHints) {
    pos = await runElk(ids, edges, sizes, hints, { separate: true });
  } else {
    // A: natural layers (one drawing, so layers line up across unconnected parts too).
    const a = await runElk(ids, edges, sizes, hints, { separate: false });
    let { layer, order } = readLayers(ids, a, sizes, down);
    pos = a;
    if (layerHints) {
      // B: the hinted layers, ELK picks the order.
      layer = constrainLayers(ids, edges, layer, hints);
      pos = await runElk(ids, edges, sizes, hints, { separate: false, layers: layer });
      ({ layer, order } = readLayers(ids, pos, sizes, down));
    }
    if (orderHints) {
      // C: the hinted order within layers, ELK only places the cards.
      order = constrainOrder(layer, order, hints);
      pos = await runElk(ids, edges, sizes, hints, { separate: false, layers: layer, order });
    }
  }
  const pinned = !!(hints.pin && Object.keys(hints.pin).length);
  if (given.wrap !== false && !pinned) pos = wrapLayers(pos, sizes, down, given.aspectRatio ?? DEFAULT_ASPECT, Math.max(sp.layer, 64));
  if (pinned) pos = applyPins(pos, hints.pin!, sizes, hints);
  const g = hints.grid ?? 0;
  if (g > 0) for (const id of ids) if (!hints.pin?.[id]) pos[id] = { x: snapTo(pos[id]!.x, g), y: snapTo(pos[id]!.y, g) };
  return { positions: pos, unmet: unmetHints(pos, sizes, hints) };
}

/**
 * Fill in positions for nodes that have none. With nothing stored the whole graph is laid out; otherwise the new nodes
 * are laid out among themselves and placed in a column to the right of what is already there.
 */
export async function placeMissing(nodes: LNode[], edges: LEdge[], stored: Positions, sizes?: Sizes): Promise<Positions> {
  const missing = nodes.filter((n) => !stored[n.id]);
  if (!missing.length) return stored;
  const have = nodes.filter((n) => stored[n.id]);
  if (!have.length) return (await autoLayout(nodes, edges, sizes)).positions;
  const fresh = (await autoLayout(missing, edges, sizes)).positions;
  const ys = have.map((n) => stored[n.id]!.y);
  const maxX = Math.max(...have.map((n) => stored[n.id]!.x + sz(sizes, n.id).w));
  const minY = Math.min(...ys);
  const fx = Math.min(...missing.map((n) => fresh[n.id]!.x));
  const fy = Math.min(...missing.map((n) => fresh[n.id]!.y));
  const next: Positions = { ...stored };
  for (const n of missing) next[n.id] = { x: maxX + 120 + fresh[n.id]!.x - fx, y: minY + fresh[n.id]!.y - fy };
  return next;
}
