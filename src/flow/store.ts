// Flow's own zustand store: the graph list, the open graph (with positions), selection and filters.
// Writes are optimistic (the local copy changes first, a failed call reloads the graph), like tasks.
import { create } from 'zustand';
import { errorToast, toast, useStore } from '../store.ts';
import { confirmDialog } from '../components/shell/dialogs.tsx';
import { ApiError } from '../api.ts';
import type {
  FlowEdge,
  FlowEdgeInput,
  FlowEdgeType,
  FlowGraph,
  FlowGraphFull,
  FlowNode,
  FlowNodeInput,
  FlowNodeType,
  FlowStatus,
  FlowDensity,
  FlowHistory,
  FlowRevision,
  FlowUndoStep,
} from '../../shared/flow.ts';
import * as api from './api.ts';
import { platform } from '../platform/index.ts';
import { placeMissing, sizesOf, snapResize, snapTo, type Positions, type Rect, type Sizes } from './layout.ts';

/** A node or a relationship. */
export type Selection = { kind: 'node' | 'edge'; id: string } | null;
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
  /** Draw every relationship with its label instead of only on hover. A toggle, remembered per graph on this device. */
  showAll: boolean;
  /** Auto layout density for this graph (remembered per graph on this device; default compact). */
  density: FlowDensity;
  /** The open graph's history (revisions, what Undo / Redo would do), reloaded after every change. */
  history: FlowHistory | null;
  /** The History panel is open. */
  historyOpen: boolean;
  /** An undo, redo or restore is running. */
  restoring: boolean;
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
  density: 'compact',
  history: null,
  historyOpen: false,
  restoring: false,
}));
const set = useFlow.setState;
const st = useFlow.getState;

// ───────────── View preferences (per graph, on this device) ─────────────

const prefKey = (gid: string, name: string) => `noteapp.flow.${name}.${gid}`;
export function readPref(gid: string, name: string): string | null {
  try {
    return platform.kv.get(prefKey(gid, name));
  } catch {
    return null;
  }
}
export function writePref(gid: string, name: string, value: string | null) {
  try {
    if (value === null) platform.kv.remove(prefKey(gid, name));
    else platform.kv.set(prefKey(gid, name), value);
  } catch {
    // storage full or blocked: the preference just isn't remembered
  }
}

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

export async function editGraph(g: FlowGraph, patch: { name?: string; description?: string }) {
  try {
    const next = await api.patchGraph(g.id, patch);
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
  set({ full: null, gone: false, loading: false, error: null, positions: {}, selection: null, filters: noFilters, history: null, historyOpen: false });
}

export async function openGraph(gid: string) {
  if (st().full?.graph.id !== gid) {
    dirty.clear();
    autoPlaced.clear();
    set({ custom: {} });
    ownLayoutVersion = 0;
    const d = readPref(gid, 'density');
    set({
      full: null,
      gone: false,
      loading: true,
      error: null,
      positions: {},
      selection: null,
      filters: noFilters,
      showAll: readPref(gid, 'showAll') === '1',
      density: d === 'normal' || d === 'roomy' ? d : 'compact',
      history: null,
    });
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
  void loadHistory(gid);
  // An agent may have changed the name or description: keep the graph list in step.
  if (st().graphs.some((x) => x.id === gid)) set({ graphs: st().graphs.map((x) => (x.id === gid ? { ...x, name: full.graph.name, description: full.graph.description } : x)) });
  full.snapToGrid ??= false;
  full.gridSize ??= 16;
  const custom: Sizes = {};
  for (const l of full.layout) {
    const w = Number(l.style?.w);
    const h = Number(l.style?.h);
    if (w > 0 && h > 0) custom[l.nodeId] = { w, h };
  }
  const sizes = sizesOf(full.nodes, custom, gridOf(full));
  const ids = new Set(full.nodes.map((n) => n.id));
  const prev = st().positions;
  // Where each node goes, strongest first: an unsaved drag here, a saved position (dragged, or set by an agent),
  // where this client auto-placed it before.
  const stored: Positions = {};
  for (const id of ids) {
    if (autoPlaced.has(id) && prev[id]) stored[id] = prev[id];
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
    selection: sel && ((sel.kind === 'node' ? ids.has(sel.id) : full.edges.some((e) => e.id === sel.id))) ? sel : null,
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

/** A card was resized by hand (`r`: where its resizer left it): remember the size, on the grid when snap is on, and
 *  save it with the layout. Resizing from the left or top moves the card too. */
export function resizeCard(id: string, r: Rect) {
  const p = st().positions[id];
  if (!p) return;
  const s = snapResize(r, r.x !== p.x, r.y !== p.y, gridOf(st().full));
  set({ custom: { ...st().custom, [id]: { w: Math.round(s.w), h: Math.round(s.h) } } });
  moveNodes({ [id]: { x: Math.round(s.x), y: Math.round(s.y) } });
}

/** Snap to grid on/off and the grid size: shared by everyone (saved with the layout). */
export function setGrid(patch: { snapToGrid?: boolean; gridSize?: 8 | 16 | 24 | 32 }) {
  const full = st().full;
  if (!full) return;
  patchFull((f) => ({ ...f, ...patch }));
  void guarded(async () => {
    const r = await api.putLayout(full.graph.id, patch);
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
      { positions: batch.map(([nodeId, p]) => ({ nodeId, x: p.x, y: p.y, style: styleOf(nodeId) })) },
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

/** A card was dropped: save its x/y. Nothing else follows from where it sits. */
export function dropNodes(moved: Positions) {
  moveNodes(moved);
}

/** "Auto layout": forget every saved card size and lay every node out afresh. The server runs the layout (the same
 *  engine and options as an agent's flow_arrange auto mode, shared/flowLayout.ts) with the card sizes measured here,
 *  saves it and returns the positions. */
export async function runAutoLayout() {
  const full = st().full;
  if (!full) return;
  await flushLayout();
  dirty.clear();
  autoPlaced.clear();
  const sizes = sizesOf(full.nodes, {}, gridOf(full));
  await guarded(async () => {
    const r = await api.arrange(full.graph.id, { auto: { density: st().density }, resetSizes: true, sizes });
    ownLayoutVersion = Math.max(ownLayoutVersion, r.layoutVersion);
    if (st().full?.graph.id !== full.graph.id) return;
    set({ custom: {}, positions: Object.fromEntries(r.positions.map((p) => [p.nodeId, { x: p.x, y: p.y }])), fitTick: st().fitTick + 1 });
  });
}

/** Compact / Normal / Roomy for this graph's Auto layout (remembered on this device). */
export function setDensity(density: FlowDensity) {
  set({ density });
  const gid = st().full?.graph.id;
  if (gid) writePref(gid, 'density', density === 'compact' ? null : density);
}

// ───────────── History, undo and redo (server/flow/history.ts) ─────────────

let historySeq = 0;
export async function loadHistory(gid: string) {
  const seq = ++historySeq;
  try {
    const history = await api.getHistory(gid);
    if (seq === historySeq && st().full?.graph.id === gid) set({ history });
  } catch {
    // History is a convenience: the graph works without it (an older server has none).
  }
}

export const toggleHistory = (open = !st().historyOpen) => set({ historyOpen: open, ...(open ? { selection: null } : {}) });

/** "Sam", "Claude (AI, for Sam)", "you". */
export function actorName(r: FlowRevision, mine?: boolean): string {
  if (mine) return 'you';
  const who = r.actor.name ?? (r.kind === 'base' ? 'before history' : 'a former member');
  return r.actor.kind === 'agent' ? `${r.actor.client || 'an AI app'} (AI, for ${who})` : who;
}

/** Ask before undoing or redoing a change somebody else (or an AI app) made. */
async function okToTake(step: FlowUndoStep, verb: 'Undo' | 'Redo'): Promise<boolean> {
  if (step.mine) return true;
  return confirmDialog({
    title: `${verb} a change by ${actorName(step.revision)}?`,
    message: `The last change ${verb === 'Undo' ? 'in effect' : 'undone'} was made by ${actorName(step.revision)}: “${step.revision.summary}”. ${verb} it anyway? (It is recorded in History and can be taken back.)`,
    confirmLabel: verb,
  });
}

/** After an undo/redo/restore: forget local layout state and load the graph as the server now has it. */
async function afterRestore(gid: string, summary: string) {
  dirty.clear();
  autoPlaced.clear();
  set({ positions: {}, custom: {} });
  await refetch(gid);
  toast(summary);
}

async function stepBack(kind: 'undo' | 'redo') {
  const gid = st().full?.graph.id;
  if (!gid || st().restoring) return;
  set({ restoring: true });
  try {
    // A drag still waiting to be saved is a change too: save it first, so undo takes back what was last done.
    await flushLayout();
    await loadHistory(gid);
    const step = st().history?.[kind];
    if (!step) {
      toast(kind === 'undo' ? 'Nothing to undo' : 'Nothing to redo');
      return;
    }
    if (!(await okToTake(step, kind === 'undo' ? 'Undo' : 'Redo'))) return;
    const r = await (kind === 'undo' ? api.undo : api.redo)(gid, step.revision.id);
    ownLayoutVersion = Math.max(ownLayoutVersion, r.layoutVersion);
    await afterRestore(gid, r.summary);
  } catch (e) {
    if (e instanceof ApiError && e.code === 'history_changed') toast('Someone else just changed the graph. Look at History and try again.');
    else errorToast(e);
    void loadHistory(gid);
  } finally {
    set({ restoring: false });
  }
}
export const undoLast = () => stepBack('undo');
export const redoLast = () => stepBack('redo');

/** Put the graph back as it was right after revision `r` (a new revision; nothing is lost). */
export async function restoreTo(r: FlowRevision) {
  const gid = st().full?.graph.id;
  if (!gid || st().restoring) return;
  const later = (st().history?.revisions ?? []).filter((x) => x.id > r.id);
  const others = [...new Set(later.filter((x) => x.actor.kind === 'agent' || x.actor.userId !== mineId()).map((x) => actorName(x)))];
  const ok = await confirmDialog({
    title: 'Restore this version?',
    message:
      `The graph goes back to how it was after “${r.summary}”${later.length ? `, taking back ${later.length} later change${later.length === 1 ? '' : 's'}` : ''}.` +
      (others.length ? ` That includes changes by ${others.join(', ')}.` : '') +
      ' The restore is recorded in History, so it can be undone.',
    confirmLabel: 'Restore',
  });
  if (!ok) return;
  set({ restoring: true });
  try {
    await flushLayout();
    const res = await api.restoreRevision(gid, r.id);
    ownLayoutVersion = Math.max(ownLayoutVersion, res.layoutVersion);
    await afterRestore(gid, res.summary);
  } catch (e) {
    errorToast(e);
    void loadHistory(gid);
  } finally {
    set({ restoring: false });
  }
}

/** The signed-in user's id (to tell whose changes a restore takes back). */
const mineId = () => useStore.getState().user?.id ?? null;

// ───────────── Selection and filters ─────────────

export const select = (selection: Selection) => set({ selection });
/** "Show all connections" on/off: stays as set until turned off, and is remembered for this graph. */
export function toggleShowAll() {
  const showAll = !st().showAll;
  set({ showAll });
  const gid = st().full?.graph.id;
  if (gid) writePref(gid, 'showAll', showAll ? '1' : null);
}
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

/** Swaps source and target; label, type, description, metadata and status stay. */
export async function reverseEdge(id: string) {
  const e = st().full?.edges.find((x) => x.id === id);
  if (!e) return;
  await updateEdge(id, { sourceId: e.targetId, targetId: e.sourceId });
}

export async function removeEdge(id: string) {
  patchFull((f) => ({ ...f, edges: f.edges.filter((e) => e.id !== id) }));
  if (st().selection?.id === id) select(null);
  await guarded(() => api.deleteEdge(id));
}
