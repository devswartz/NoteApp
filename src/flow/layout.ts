// Auto layout with elkjs: layered, left to right. Runs on the main thread (elk.bundled.js needs no worker or eval).
import ELK from 'elkjs/lib/elk.bundled.js';
import type { FlowEdge, FlowNode } from '../../shared/flow.ts';

export const NODE_W = 232;
export const NODE_H = 76;

export type Positions = Record<string, { x: number; y: number }>;

let elk: InstanceType<typeof ELK> | null = null;

/** Positions (top-left) for every node. Relationship direction decides the layers. */
export async function autoLayout(nodes: FlowNode[], edges: FlowEdge[]): Promise<Positions> {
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
    children: nodes.map((n) => ({ id: n.id, width: NODE_W, height: NODE_H })),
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
export async function placeMissing(nodes: FlowNode[], edges: FlowEdge[], stored: Positions): Promise<Positions> {
  const missing = nodes.filter((n) => !stored[n.id]);
  if (!missing.length) return stored;
  const have = nodes.filter((n) => stored[n.id]);
  if (!have.length) return autoLayout(nodes, edges);
  const fresh = await autoLayout(missing, edges);
  const xs = have.map((n) => stored[n.id]!.x);
  const ys = have.map((n) => stored[n.id]!.y);
  const maxX = Math.max(...xs) + NODE_W;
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
