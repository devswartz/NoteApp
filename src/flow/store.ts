// Flow's own zustand store: the graph list, the open graph (with positions), selection and filters.
// Writes are optimistic (the local copy changes first, a failed call reloads the graph), like tasks.
import { create } from 'zustand';
import { errorToast } from '../store.ts';
import { ApiError } from '../api.ts';
import type {
  FlowEdge,
  FlowEdgeInput,
  FlowEdgeType,
  FlowGraph,
  FlowGraphFull,
  FlowGroup,
  FlowNode,
  FlowNodeInput,
  FlowNodeType,
  FlowStatus,
} from '../../shared/flow.ts';
import * as api from './api.ts';
import { autoLayout, groupSlots, inferGroups, placeMissing, sameGroups, sizesOf, snapTo, type Positions, type Size, type Sizes } from './layout.ts';

/** A node, a relationship, or a bundle (the edges between two groups, drawn as one line in the overview; id = its key). */
export type Selection = { kind: 'node' | 'edge' | 'bundle'; id: string } | null;
export interface Filters {
  nodeTypes: FlowNodeType[];
  edgeTypes: FlowEdgeType[];
  statuses: FlowStatus[];
}
export const noFilters: Filters = { nodeTypes: [], edgeTypes: [], statuses: [] };

interface FlowState {
  graphs: FlowGraph[];
  graphsWs: string | null;
  graphsLoaded: boolean;
  full: FlowGraphFull | null;
  /** The open graph was deleted (here or elsewhere). */
  gone: boolean;
  loading: boolean;
  error: string | null;
  positions: Positions;
  /** Card sizes people set by resizing (per node, saved in the layout); the others size to their text. */
  custom: Sizes;
  selection: Selection;
  filters: Filters;
  /** Bumped when the view should re-fit (after an auto layout or the first placement). */
  fitTick: number;
  /** Draw every relationship with its label instead of the bundled overview. */
  showAll: boolean;
}

export const useFlow = create<FlowState>(() => ({
  graphs: [],
  graphsWs: null,
  graphsLoaded: false,
  full: null,
  gone: false,
  loading: false,
  error: null,
  positions: {},
  custom: {},
  selection: null,
  filters: noFilters,
  fitTick: 0,
  showAll: false,
}));
const set = useFlow.setState;
const st = useFlow.getState;

/** Effective card sizes of the open graph (resized or measured from the text). */
const curSizes = (): Sizes => sizesOf(st().full?.nodes ?? [], st().custom);
const gridOf = (f: FlowGraphFull | null) => (f?.snapToGrid ? f.gridSize : 0);

const msg = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

// ───────────── Graph list ─────────────

export async function loadGraphs(wsId: string) {
  if (st().graphsWs !== wsId) set({ graphs: [], graphsLoaded: false, graphsWs: wsId });
  try {
    const graphs = await api.listGraphs(wsId);
    if (st().graphsWs === wsId) set({ graphs, graphsLoaded: true, error: null });
  } catch (e) {
    if (st().graphsWs === wsId) set({ graphsLoaded: true, error: msg(e) });
  }
}

export async function newGraph(wsId: string, name: string): Promise<FlowGraph | null> {
  try {
    const g = await api.createGraph(wsId, { id: crypto.randomUUID(), name });
    await loadGraphs(wsId);
    return g;
  } catch (e) {
    errorToast(e);
    return null;
  }
}

export async function removeGraph(g: FlowGraph) {
  try {
    await api.deleteGraph(g.id);
    set({ graphs: st().graphs.filter((x) => x.id !== g.id) });
  } catch (e) {
    errorToast(e);
  }
}

export async function renameGraph(g: FlowGraph, name: string) {
  try {
    const next = await api.patchGraph(g.id, { name });
    const full = st().full;
    set({
      graphs: st().graphs.map((x) => (x.id === g.id ? { ...x, ...next } : x)),
      full: full?.graph.id === g.id ? { ...full, graph: { ...full.graph, ...next } } : full,
    });
  } catch (e) {
    errorToast(e);
  }
}

// ───────────── The open graph ─────────────

/** Layout positions changed here and not saved yet; they win over what the server sends. */
const dirty = new Map<string, { x: number; y: number }>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;
/** Highest layoutVersion we caused ourselves (the PUT answers with it): events at or below it are our own drags. */
let ownLayoutVersion = 0;
let loadSeq = 0;
/** Nodes this client placed itself (auto layout of ungrouped nodes): they keep that place across reloads. */
const autoPlaced = new Set<string>();

export function closeGraph() {
  void flushLayout();
  loadSeq++;
  set({ full: null, gone: false, loading: false, error: null, positions: {}, selection: null, filters: noFilters });
}

export async function openGraph(gid: string) {
  if (st().full?.graph.id !== gid) {
    dirty.clear();
    autoPlaced.clear();
    set({ custom: {} });
    ownLayoutVersion = 0;
    set({ full: null, gone: false, loading: true, error: null, positions: {}, selection: null, filters: noFilters });
  }
  await refetch(gid);
}

/** Reload the open graph. Selection, filters and unsaved drags survive; nodes without a position get one placed. */
export async function refetch(gid: string) {
  const seq = ++loadSeq;
  let full: FlowGraphFull;
  try {
    full = await api.getGraph(gid);
  } catch (e) {
    if (seq !== loadSeq) return;
    if (e instanceof ApiError && e.status === 404) set({ full: null, gone: true, loading: false });
    else set({ loading: false, error: msg(e) });
    return;
  }
  if (seq !== loadSeq) return;
  full.groups ??= [];
  full.groupDirection ??= 'left_to_right';
  full.snapToGrid ??= false;
  full.gridSize ??= 16;
  const custom: Sizes = {};
  for (const l of full.layout) {
    const w = Number(l.style?.w);
    const h = Number(l.style?.h);
    if (w > 0 && h > 0) custom[l.nodeId] = { w, h };
  }
  const sizes = sizesOf(full.nodes, custom);
  const ids = new Set(full.nodes.map((n) => n.id));
  const prev = st().positions;
  // Where each node goes, strongest first: an unsaved drag here, a saved position (dragged, or pinned by an
  // agent), its group's slot (groups side by side, members in order), where this client auto-placed it before.
  const stored: Positions = {};
  const slots = groupSlots(full.groups, full.groupDirection, new Map(full.nodes.map((n) => [n.id, n.parentId])), sizes, gridOf(full));
  for (const id of ids) {
    if (slots[id]) stored[id] = slots[id];
    else if (autoPlaced.has(id) && prev[id]) stored[id] = prev[id];
  }
  for (const l of full.layout) if (ids.has(l.nodeId)) stored[l.nodeId] = { x: l.x, y: l.y };
  for (const [id, p] of dirty) if (ids.has(id)) stored[id] = p;
  const hadAny = Object.keys(prev).length > 0;
  const sel = st().selection;
  set({
    full,
    gone: false,
    loading: false,
    error: null,
    positions: stored,
    custom,
    selection: sel && (sel.kind === 'bundle' || (sel.kind === 'node' ? ids.has(sel.id) : full.edges.some((e) => e.id === sel.id))) ? sel : null,
  });
  if (full.nodes.some((n) => !stored[n.id])) {
    const placed = await placeMissing(full.nodes, full.edges, stored, sizes);
    if (seq !== loadSeq) return;
    const g = gridOf(full);
    if (g) for (const n of full.nodes) if (!stored[n.id] && placed[n.id]) placed[n.id] = { x: snapTo(placed[n.id]!.x, g), y: snapTo(placed[n.id]!.y, g) };
    for (const n of full.nodes) if (!stored[n.id]) autoPlaced.add(n.id);
    set({ positions: { ...placed, ...Object.fromEntries(dirty) }, fitTick: hadAny ? st().fitTick : st().fitTick + 1 });
  } else if (!hadAny) set({ fitTick: st().fitTick + 1 });
}

let eventTimer: ReturnType<typeof setTimeout> | null = null;
/** A `flow` event from the server: refetch the open graph when its version moved (our own drags don't count). */
export function onFlowEvent(ev: { workspaceId: string; graphId: string; version: number; layoutVersion: number; deleted?: boolean }) {
  if (st().graphsWs === ev.workspaceId) void loadGraphs(ev.workspaceId);
  const cur = st().full?.graph;
  if (!cur || cur.id !== ev.graphId) return;
  if (ev.deleted) {
    set({ full: null, gone: true });
    return;
  }
  const newer = ev.version > cur.version || ev.layoutVersion > Math.max(cur.layoutVersion, ownLayoutVersion);
  if (!newer) return;
  if (eventTimer) clearTimeout(eventTimer);
  eventTimer = setTimeout(() => void refetch(ev.graphId), 300);
}

/** Reload shortly after our own write (the echoing event is folded into the same timer). */
function afterWrite() {
  const gid = st().full?.graph.id;
  if (!gid) return;
  if (eventTimer) clearTimeout(eventTimer);
  eventTimer = setTimeout(() => void refetch(gid), 300);
}

// ───────────── Layout ─────────────

export function moveNodes(moved: Positions) {
  const gid = st().full?.graph.id;
  if (!gid) return;
  for (const [id, p] of Object.entries(moved)) dirty.set(id, p);
  set({ positions: { ...st().positions, ...moved } });
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void flushLayout(), 700);
}

/** The saved style of a card: its size when somebody resized it (an empty style clears it). */
const styleOf = (id: string): Record<string, unknown> => {
  const c = st().custom[id];
  return c ? { w: Math.round(c.w), h: Math.round(c.h) } : {};
};

/** A card was resized by hand: remember the size and save it with the layout. */
export function resizeCard(id: string, size: Size) {
  const p = st().positions[id];
  if (!p) return;
  set({ custom: { ...st().custom, [id]: { w: Math.round(size.w), h: Math.round(size.h) } } });
  moveNodes({ [id]: p });
}

/** Snap to grid on/off and the grid size: shared by everyone (saved with the layout). */
export function setGrid(patch: { snapToGrid?: boolean; gridSize?: 8 | 16 | 24 | 32 }) {
  const full = st().full;
  if (!full) return;
  patchFull((f) => ({ ...f, ...patch }));
  void guarded(async () => {
    const r = await api.putGroups(full.graph.id, patch);
    ownLayoutVersion = Math.max(ownLayoutVersion, r.layoutVersion);
  });
}

export async function flushLayout() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  const gid = st().full?.graph.id;
  if (!gid || !dirty.size) return;
  const batch = [...dirty.entries()];
  try {
    const r = await api.putLayout(
      gid,
      batch.map(([nodeId, p]) => ({ nodeId, x: p.x, y: p.y, style: styleOf(nodeId) })),
    );
    ownLayoutVersion = Math.max(ownLayoutVersion, r.layoutVersion);
    for (const [id, p] of batch) {
      const d = dirty.get(id);
      if (d && d.x === p.x && d.y === p.y) dirty.delete(id);
    }
  } catch (e) {
    errorToast(e);
  }
}

/**
 * People group nodes by dropping them next to each other: after a drop, work out the groups from where the cards
 * are (inferGroups) and save them if they changed, pinning the grouped cards where they are now so nothing jumps.
 */
export function dropNodes(moved: Positions) {
  moveNodes(moved);
  const full = st().full;
  if (!full) return;
  const pos = st().positions;
  const cur = full.groups;
  const next = inferGroups(full.nodes.map((n) => n.id), pos, cur, full.groupDirection, new Set(Object.keys(moved)), curSizes());
  if (sameGroups(cur, next)) return;
  const pin = [...new Set([...cur, ...next].flatMap((g) => g.nodeIds))].filter((id) => pos[id]);
  patchFull((f) => ({ ...f, groups: next }));
  void guarded(async () => {
    const r = await api.putGroups(full.graph.id, {
      groups: next.map((g) => ({ ...(g.id ? { id: g.id } : {}), name: g.name, description: g.description, nodeIds: g.nodeIds })),
      positions: pin.map((id) => ({ nodeId: id, x: pos[id]!.x, y: pos[id]!.y })),
      keepManualPositions: true,
    });
    ownLayoutVersion = Math.max(ownLayoutVersion, r.layoutVersion);
  });
}

/** Rename a group (its faint label on the canvas). An empty name makes it unnamed. */
export async function renameGroup(id: string, name: string) {
  patchFull((f) => ({ ...f, groups: f.groups.map((g: FlowGroup) => (g.id === id ? { ...g, name } : g)) }));
  await guarded(() => api.patchGroup(id, { name }));
}

/**
 * "Auto layout". With groups: forget every saved position so the groups sit side by side again (in their order)
 * and the ungrouped nodes are placed beside them. Without: lay out every node afresh (elkjs) and save it.
 */
export async function runAutoLayout() {
  const full = st().full;
  if (!full) return;
  if (full.groups.length) {
    const remove = full.nodes.map((n) => n.id); // every position, including ones saved since the last reload
    dirty.clear();
    autoPlaced.clear();
    if (remove.length) {
      try {
        const r = await api.removeLayout(full.graph.id, remove);
        ownLayoutVersion = Math.max(ownLayoutVersion, r.layoutVersion);
      } catch (e) {
        errorToast(e);
      }
    }
    set({ positions: {}, fitTick: st().fitTick + 1 });
    await refetch(full.graph.id);
    return;
  }
  set({ custom: {} });
  const pos = await autoLayout(full.nodes, full.edges, sizesOf(full.nodes));
  if (st().full?.graph.id !== full.graph.id) return;
  moveNodes(pos);
  set({ fitTick: st().fitTick + 1 });
  await flushLayout();
}

// ───────────── Selection and filters ─────────────

export const select = (selection: Selection) => set({ selection });
export const toggleShowAll = () => set({ showAll: !st().showAll });
export const setFilters = (filters: Filters) => set({ filters });

export function visibleIds(full: FlowGraphFull, f: Filters) {
  const nodes = new Set<string>();
  for (const n of full.nodes) {
    if (f.nodeTypes.length && !f.nodeTypes.includes(n.type)) continue;
    if (f.statuses.length && !f.statuses.includes(n.status)) continue;
    nodes.add(n.id);
  }
  const edges = new Set<string>();
  for (const e of full.edges) {
    if (!nodes.has(e.sourceId) || !nodes.has(e.targetId)) continue;
    if (f.edgeTypes.length && !f.edgeTypes.includes(e.type)) continue;
    if (f.statuses.length && !f.statuses.includes(e.status)) continue;
    edges.add(e.id);
  }
  return { nodes, edges };
}

// ───────────── Writes ─────────────

function patchFull(fn: (f: FlowGraphFull) => FlowGraphFull) {
  const f = st().full;
  if (f) set({ full: fn(f) });
}

async function guarded(run: () => Promise<unknown>) {
  try {
    await run();
    afterWrite();
  } catch (e) {
    errorToast(e);
    const gid = st().full?.graph.id;
    if (gid) void refetch(gid);
  }
}

export async function addNode(
  input: Pick<FlowNodeInput, 'name' | 'type'> & Partial<FlowNodeInput>,
  at: { x: number; y: number },
): Promise<string | null> {
  const full = st().full;
  if (!full) return null;
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const node: FlowNode = {
    id,
    graphId: full.graph.id,
    name: input.name,
    description: input.description ?? '',
    type: input.type,
    customType: input.customType ?? null,
    status: input.status ?? 'planned',
    metadata: input.metadata ?? {},
    links: input.links ?? [],
    parentId: input.parentId ?? null,
    createdAt: now,
    updatedAt: now,
  };
  patchFull((f) => ({ ...f, nodes: [...f.nodes, node] }));
  set({ positions: { ...st().positions, [id]: at }, selection: { kind: 'node', id } });
  dirty.set(id, at);
  try {
    await api.createNode(full.graph.id, { ...input, id });
    await flushLayout();
    afterWrite();
    return id;
  } catch (e) {
    errorToast(e);
    dirty.delete(id);
    void refetch(full.graph.id);
    return null;
  }
}

export async function updateNode(id: string, patch: Partial<FlowNodeInput>) {
  patchFull((f) => ({ ...f, nodes: f.nodes.map((n) => (n.id === id ? ({ ...n, ...patch } as FlowNode) : n)) }));
  await guarded(() => api.patchNode(id, patch));
}

export async function removeNode(id: string) {
  patchFull((f) => ({
    ...f,
    nodes: f.nodes.filter((n) => n.id !== id).map((n) => (n.parentId === id ? { ...n, parentId: null } : n)),
    edges: f.edges.filter((e) => e.sourceId !== id && e.targetId !== id),
  }));
  dirty.delete(id);
  if (st().selection?.id === id) select(null);
  await guarded(() => api.deleteNode(id));
}

export async function addEdge(
  input: Pick<FlowEdgeInput, 'sourceId' | 'targetId' | 'type'> & Partial<FlowEdgeInput>,
): Promise<string | null> {
  const full = st().full;
  if (!full) return null;
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const edge: FlowEdge = {
    id,
    graphId: full.graph.id,
    sourceId: input.sourceId,
    targetId: input.targetId,
    type: input.type,
    customType: input.customType ?? null,
    label: input.label ?? '',
    description: input.description ?? '',
    metadata: input.metadata ?? {},
    status: input.status ?? 'planned',
    createdAt: now,
    updatedAt: now,
  };
  patchFull((f) => ({ ...f, edges: [...f.edges, edge] }));
  set({ selection: { kind: 'edge', id } });
  try {
    await api.createEdge(full.graph.id, { ...input, id });
    afterWrite();
    return id;
  } catch (e) {
    errorToast(e);
    void refetch(full.graph.id);
    return null;
  }
}

export async function updateEdge(id: string, patch: Partial<FlowEdgeInput>) {
  patchFull((f) => ({ ...f, edges: f.edges.map((e) => (e.id === id ? ({ ...e, ...patch } as FlowEdge) : e)) }));
  await guarded(() => api.patchEdge(id, patch));
}

export async function removeEdge(id: string) {
  patchFull((f) => ({ ...f, edges: f.edges.filter((e) => e.id !== id) }));
  if (st().selection?.id === id) select(null);
  await guarded(() => api.deleteEdge(id));
}
