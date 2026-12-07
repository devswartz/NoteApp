// Auto layout with elkjs: layered, left to right. Runs on the main thread (elk.bundled.js needs no worker or eval).
import ELK from 'elkjs/lib/elk.bundled.js';
import type { FlowEdge, FlowGroup, FlowGroupDirection, FlowNode } from '../../shared/flow.ts';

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

// ───────────── Groups (docs/flow/DESIGN.md §Groups) ─────────────
//
// A group is drawn the way people draw one: its members close together and aligned (a column when groups read
// left to right, a row when they read top to bottom), with a clear gap to the next group. No boxes.

/** Space between members of one group, and between groups. */
export const GROUP_GAP_IN = 36;
export const GROUP_GAP_COL = 150;
export const GROUP_GAP_ROW = 110;
/**
 * Two cards belong together when they are aligned (overlapping by at least half a card across) and the gap between
 * them is at most this. Larger than GROUP_GAP_IN, smaller than every other gap the app leaves (auto layout: 56).
 */
export const GROUP_NEAR = 48;

/** How far a "part of" child is indented under its parent in a column. */
export const CHILD_INDENT = 28;

/**
 * A group's members in display order: each node's children in the same group ("part of", parentId) come right
 * after it, deepest first-come; returns [id, depth] pairs. The stored member order is kept otherwise.
 */
export function displayOrder(nodeIds: string[], parentOf: Map<string, string | null>): [string, number][] {
  const inGroup = new Set(nodeIds);
  const kids = new Map<string, string[]>();
  const roots: string[] = [];
  for (const id of nodeIds) {
    const p = parentOf.get(id);
    if (p && inGroup.has(p) && p !== id) kids.set(p, [...(kids.get(p) ?? []), id]);
    else roots.push(id);
  }
  const out: [string, number][] = [];
  const seen = new Set<string>();
  const walk = (id: string, depth: number) => {
    if (seen.has(id)) return;
    seen.add(id);
    out.push([id, depth]);
    for (const k of kids.get(id) ?? []) walk(k, Math.min(depth + 1, 3));
  };
  for (const r of roots) walk(r, 0);
  for (const id of nodeIds) walk(id, 0); // cycles (not allowed, but be safe)
  return out;
}

/**
 * Where each group's members go when they have no stored position: groups side by side, members in order, and a
 * "part of" child stacked just below its parent, indented (in columns).
 */
export function groupSlots(groups: FlowGroup[], direction: FlowGroupDirection, parentOf: Map<string, string | null> = new Map()): Positions {
  const pos: Positions = {};
  const longest = Math.max(0, ...groups.map((g) => g.nodeIds.length));
  groups.forEach((g, i) => {
    displayOrder(g.nodeIds, parentOf).forEach(([id, depth], j) => {
      if (direction === 'top_to_bottom') {
        const x0 = ((longest - g.nodeIds.length) * (NODE_W + GROUP_GAP_IN)) / 2;
        pos[id] = { x: Math.round(x0 + j * (NODE_W + GROUP_GAP_IN)), y: i * (NODE_H + GROUP_GAP_ROW) + depth * 12 };
      } else {
        const y0 = ((longest - g.nodeIds.length) * (NODE_H + GROUP_GAP_IN)) / 2;
        pos[id] = { x: i * (NODE_W + GROUP_GAP_COL) + depth * CHILD_INDENT, y: Math.round(y0 + j * (NODE_H + GROUP_GAP_IN)) };
      }
    });
  });
  return pos;
}

/** True when two cards (top-left positions) sit together: aligned in a column or a row, at most GROUP_NEAR apart. */
export function near(a: { x: number; y: number }, b: { x: number; y: number }): boolean {
  const dx = Math.abs(a.x - b.x);
  const dy = Math.abs(a.y - b.y);
  if (dx <= NODE_W / 2 && dy - NODE_H <= GROUP_NEAR) return true;
  if (dy <= NODE_H / 2 && dx - NODE_W <= GROUP_NEAR) return true;
  return false;
}

/** Clusters of two or more cards that sit together (connected through `near`). */
export function clusters(ids: string[], positions: Positions): string[][] {
  const parent = new Map(ids.map((id) => [id, id]));
  const find = (x: string): string => {
    while (parent.get(x) !== x) x = parent.get(x)!;
    return x;
  };
  for (let i = 0; i < ids.length; i++)
    for (let j = i + 1; j < ids.length; j++) if (near(positions[ids[i]!]!, positions[ids[j]!]!)) parent.set(find(ids[i]!), find(ids[j]!));
  const by = new Map<string, string[]>();
  for (const id of ids) by.set(find(id), [...(by.get(find(id)) ?? []), id]);
  return [...by.values()].filter((c) => c.length > 1);
}

/**
 * The groups people made by where they put the cards. Run after a drop; `moved` are the dropped cards.
 *  1. Clusters of cards that sit together (see `near`) are groups; a card on its own is ungrouped, except that a
 *     card nobody moved keeps the group it had (so an agent's one-node group, or a stray member, isn't lost).
 *  2. A cluster keeps the existing group most of its members were in (name and all); otherwise it is a new,
 *     unnamed group.
 *  3. Members are ordered top to bottom (columns) or left to right (rows); groups along the reading direction.
 */
export function inferGroups(
  nodeIds: string[],
  positions: Positions,
  current: FlowGroup[],
  direction: FlowGroupDirection,
  moved: Set<string>,
): FlowGroup[] {
  const placed = nodeIds.filter((id) => positions[id]);
  const was = new Map<string, string>();
  for (const g of current) for (const id of g.nodeIds) was.set(id, g.id);
  const byId = new Map(current.map((g) => [g.id, g]));
  const found = clusters(placed, positions).sort((a, b) => b.length - a.length);
  const used = new Set<string>();
  const out: FlowGroup[] = [];
  for (const c of found) {
    const votes = new Map<string, number>();
    for (const id of c) {
      const g = was.get(id);
      if (g && !used.has(g)) votes.set(g, (votes.get(g) ?? 0) + 1);
    }
    const best = [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (best) used.add(best);
    const old = best ? byId.get(best)! : null;
    out.push({ id: old?.id ?? '', name: old?.name ?? '', description: old?.description ?? '', nodeIds: c });
  }
  const inCluster = new Set(found.flat());
  for (const id of placed) {
    const g = was.get(id);
    if (inCluster.has(id) || moved.has(id) || !g) continue;
    const entry = out.find((e) => e.id === g);
    if (entry) entry.nodeIds.push(id);
    else {
      used.add(g);
      const old = byId.get(g)!;
      out.push({ id: g, name: old.name, description: old.description, nodeIds: [id] });
    }
  }
  const rows = direction === 'top_to_bottom';
  const along = (id: string) => (rows ? [positions[id]!.x, positions[id]!.y] : [positions[id]!.y, positions[id]!.x]);
  const cmp = (a: number[], b: number[]) => a[0]! - b[0]! || a[1]! - b[1]!;
  for (const e of out) e.nodeIds.sort((a, b) => cmp(along(a), along(b)));
  const centre = (e: FlowGroup) => {
    const xs = e.nodeIds.map((id) => positions[id]!.x);
    const ys = e.nodeIds.map((id) => positions[id]!.y);
    const cx = xs.reduce((s, v) => s + v, 0) / xs.length;
    const cy = ys.reduce((s, v) => s + v, 0) / ys.length;
    return rows ? [cy, cx] : [cx, cy];
  };
  return out.sort((a, b) => cmp(centre(a), centre(b)));
}

/** Same groups, members and order (ids of new groups don't count: they have none yet). */
export const sameGroups = (a: FlowGroup[], b: FlowGroup[]) =>
  a.length === b.length && a.every((g, i) => g.id === b[i]!.id && g.nodeIds.join() === b[i]!.nodeIds.join());
