// Auto layout with elkjs: layered, left to right. Runs on the main thread (elk.bundled.js needs no worker or eval).
import ELK from 'elkjs/lib/elk.bundled.js';
import type { FlowEdge, FlowNode } from '../../shared/flow.ts';

export const NODE_W = 232;
export const NODE_H = 76;

export type Positions = Record<string, { x: number; y: number }>;
export type Size = { w: number; h: number };
/** The size of each card (by node id): measured from its text, or the width/height somebody dragged it to. */
export type Sizes = Record<string, Size>;
const DEF: Size = { w: NODE_W, h: NODE_H };
const sz = (sizes: Sizes | undefined, id: string): Size => sizes?.[id] ?? DEF;

/** Card width range (px) and the text clamp: a title and a description wrap to at most two lines each. */
export const CARD_MIN_W = 200;
export const CARD_MAX_W = 320;
const CHROME_W = 88; // icon, paddings and the status dot beside the text
let ctx: CanvasRenderingContext2D | null | undefined;
function textW(text: string, font: string): number {
  if (ctx === undefined) ctx = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  if (!ctx) return text.length * (font.startsWith('600') ? 7.6 : 6.4);
  ctx.font = font;
  return ctx.measureText(text).width;
}
/** What a card needs for its text (the CSS in flow.css wraps to the same two lines). */
export function cardSize(n: { name: string; description: string }, over?: Size): Size {
  const title = textW(n.name, '600 14px system-ui, sans-serif');
  const desc = n.description ? textW(n.description, '400 12px system-ui, sans-serif') : 0;
  const w = over?.w ?? Math.round(Math.min(CARD_MAX_W, Math.max(CARD_MIN_W, Math.max(title, desc) + CHROME_W)));
  const avail = Math.max(60, w - CHROME_W);
  const tl = Math.min(2, Math.max(1, Math.ceil(title / avail)));
  const dl = n.description ? Math.min(2, Math.max(1, Math.ceil(desc / avail))) : 1;
  const h = over?.h ?? Math.max(NODE_H, Math.ceil(26 + 18 * tl + 3 + 15 * dl));
  return { w, h };
}
/** Sizes for every node; `custom` holds the ones people resized. */
export function sizesOf(nodes: { id: string; name: string; description: string }[], custom: Sizes = {}): Sizes {
  const out: Sizes = {};
  for (const n of nodes) out[n.id] = cardSize(n, custom[n.id]);
  return out;
}
/** `v` on the grid (0 = no grid). */
export const snapTo = (v: number, grid: number) => (grid > 0 ? Math.round(v / grid) * grid : v);

let elk: InstanceType<typeof ELK> | null = null;

/** Positions (top-left) for every node. Relationship direction decides the layers. */
export async function autoLayout(nodes: FlowNode[], edges: FlowEdge[], sizes?: Sizes): Promise<Positions> {
  if (!nodes.length) return {};
  elk ??= new ELK();
  const ids = new Set(nodes.map((n) => n.id));
  const graph = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.spacing.nodeNode': '56',
      'elk.layered.spacing.nodeNodeBetweenLayers': '180',
      'elk.layered.spacing.edgeNodeBetweenLayers': '40',
      'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
      'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
      'elk.edgeRouting': 'SPLINES',
      'elk.separateConnectedComponents': 'true',
      'elk.spacing.componentComponent': '72',
    },
    children: nodes.map((n) => ({ id: n.id, width: sz(sizes, n.id).w, height: sz(sizes, n.id).h })),
    edges: edges
      .filter((e) => e.sourceId !== e.targetId && ids.has(e.sourceId) && ids.has(e.targetId))
      .map((e) => ({ id: e.id, sources: [e.sourceId], targets: [e.targetId] })),
  };
  const out = await elk.layout(graph);
  const pos: Positions = {};
  for (const c of out.children ?? []) pos[c.id] = { x: Math.round(c.x ?? 0), y: Math.round(c.y ?? 0) };
  return pos;
}

/**
 * Fill in positions for nodes that have none. With nothing stored the whole graph is laid out; otherwise the new nodes
 * are laid out among themselves and placed in a column to the right of what is already there.
 */
export async function placeMissing(nodes: FlowNode[], edges: FlowEdge[], stored: Positions, sizes?: Sizes): Promise<Positions> {
  const missing = nodes.filter((n) => !stored[n.id]);
  if (!missing.length) return stored;
  const have = nodes.filter((n) => stored[n.id]);
  if (!have.length) return autoLayout(nodes, edges, sizes);
  const fresh = await autoLayout(missing, edges, sizes);
  const ys = have.map((n) => stored[n.id]!.y);
  const maxX = Math.max(...have.map((n) => stored[n.id]!.x + sz(sizes, n.id).w));
  const minY = Math.min(...ys);
  const fx = Math.min(...missing.map((n) => fresh[n.id]!.x));
  const fy = Math.min(...missing.map((n) => fresh[n.id]!.y));
  const next: Positions = { ...stored };
  for (const n of missing) next[n.id] = { x: maxX + 120 + fresh[n.id]!.x - fx, y: minY + fresh[n.id]!.y - fy };
  return next;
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
