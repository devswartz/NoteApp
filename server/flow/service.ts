// Notivelo Flow: architecture maps (graphs of nodes and edges) inside a workspace. docs/flow/DESIGN.md.
//
// ONE service, two front doors: the REST routes (server/routes/flow.ts) and the AI connector's flow_* tools
// (server/mcp/flowTools.ts) both call these functions, so validation (zod), permissions and live events can't
// differ between people and agents. Every function takes the acting `userId` first and throws HttpError.
//
//   Permissions: workspace roles (server/access.ts). Viewers read; members and up write. Graphs are
//   workspace-wide. A graph/node/edge in a workspace you're not in is a 404, like everything else.
//   Versions: each committed semantic write (a batch counts once) bumps flow_graphs.version; layout writes
//   bump only layout_version, so agents polling `version` ignore drags. Where nodes sit (flow_layout, arrange,
//   the grid settings) is layout. Writes may pass expectedVersion: a
//   mismatch is a 409 (code version_conflict) and nothing changes.
//   Events: after each commit, publish({type:'flow', …}) on /api/events (workspace members only).
//   History: every committed change records a revision (./history.ts): undo, redo and restore of any revision, by
//   people and agents alike. A restore is a new revision; nothing is rewound.
import { z } from 'zod';
import { newId, now } from '../db.ts';
import { HttpError } from '../access.ts';
import { requireRole } from '../data/access/repo.ts';
import { withAccountScope, withOrgScope, type Db } from '../data/db.ts';
import { all, column, first, inTx, run } from '../platform/db/index.ts';
import { publish } from '../events.ts';
import type { Role } from '../../shared/types.ts';
import {
  FLOW_EDGE_TYPES,
  FLOW_NODE_TYPES,
  FLOW_STATUSES,
  type FlowGridSize,
  type FlowBatchResult,
  type FlowEdge,
  type FlowEdgeType,
  type FlowEdgeWithPeer,
  type FlowGraph,
  type FlowGraphFull,
  type FlowLayout,
  type FlowLink,
  type FlowNode,
  type FlowNodeType,
  type FlowRelationships,
  type FlowSearchHit,
  type FlowStatus,
  type FlowTraversal,
  type FlowVersion,
  type FlowArrangeResult,
  type FlowHistory,
  type FlowRestoreResult,
  type FlowRevision,
  type FlowUndoStep,
} from '../../shared/flow.ts';
import { autoLayout, placeMissing, savedSize, sizesOf, snapTo, unmetHints, type AutoLayoutHints, type Positions, type Sizes } from '../../shared/flowLayout.ts';
import { layoutQuality, type QualityReport } from '../../shared/flowQuality.ts';
import * as history from './history.ts';

// ───────── Limits ─────────

export const FLOW_LIMITS = {
  name: 200,
  description: 5_000,
  customType: 100,
  label: 200,
  metadataBytes: 16 * 1024,
  links: 20,
  nodesPerGraph: 2_000,
  edgesPerGraph: 10_000,
  opsPerBatch: 500,
  maxDepth: 10,
  styleBytes: 4 * 1024,
  coordinate: 1_000_000,
} as const;

/** A batch op failed: everything was rolled back. `opIndex` is the 0-based index of the failing op. */
export class FlowBatchError extends HttpError {
  constructor(
    message: string,
    public opIndex: number,
  ) {
    super(400, message, 'flow_batch_failed');
  }
}

// ───────── Validation (zod) ─────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REF_RE = /^\$[A-Za-z0-9_-]{1,64}$/;

const nodeTypeZ = z.enum(FLOW_NODE_TYPES as [FlowNodeType, ...FlowNodeType[]]);
const edgeTypeZ = z.enum(FLOW_EDGE_TYPES as [FlowEdgeType, ...FlowEdgeType[]]);
const statusZ = z.enum(FLOW_STATUSES as [FlowStatus, ...FlowStatus[]]);
const nameZ = z.string().trim().min(1, 'name is required').max(FLOW_LIMITS.name, `name is longer than ${FLOW_LIMITS.name} characters`);
const descriptionZ = z.string().max(FLOW_LIMITS.description, `description is longer than ${FLOW_LIMITS.description} characters`);
const customTypeZ = z.string().trim().min(1).max(FLOW_LIMITS.customType).nullable();
const metadataZ = z
  .record(z.string(), z.unknown())
  .refine((m) => JSON.stringify(m).length <= FLOW_LIMITS.metadataBytes, `metadata is larger than ${FLOW_LIMITS.metadataBytes / 1024} KB`);
const linkZ = z.object({
  label: z.string().max(FLOW_LIMITS.label).optional(),
  url: z
    .string()
    .max(2_000)
    .refine((u) => {
      if (u.startsWith('/w/')) return true;
      try {
        const p = new URL(u).protocol;
        return p === 'http:' || p === 'https:';
      } catch {
        return false;
      }
    }, 'links must be http(s) URLs or in-app /w/… paths'),
});
const linksZ = z.array(linkZ).max(FLOW_LIMITS.links, `at most ${FLOW_LIMITS.links} links`);
/** A node/edge id, or a "$ref" to one created earlier in the same batch. */
const idOrRefZ = z.string().min(1).max(80);
const clientIdZ = z.string().regex(UUID_RE, 'id must be a UUID');

const nodeFields = {
  name: nameZ,
  description: descriptionZ,
  type: nodeTypeZ,
  customType: customTypeZ,
  status: statusZ,
  metadata: metadataZ,
  links: linksZ,
  parentId: idOrRefZ.nullable(),
};
const nodeCreateZ = z.object({ ...nodeFields, id: clientIdZ }).partial().required({ name: true, type: true });
const nodePatchZ = z.object(nodeFields).partial();

const edgeFields = {
  sourceId: idOrRefZ,
  targetId: idOrRefZ,
  type: edgeTypeZ,
  customType: customTypeZ,
  label: z.string().trim().max(FLOW_LIMITS.label, `label is longer than ${FLOW_LIMITS.label} characters`),
  description: descriptionZ,
  metadata: metadataZ,
  status: statusZ,
};
const edgeCreateZ = z.object({ ...edgeFields, id: clientIdZ }).partial().required({ sourceId: true, targetId: true, type: true });
const edgePatchZ = z.object(edgeFields).partial();

const graphCreateZ = z.object({ id: clientIdZ.optional(), name: nameZ, description: descriptionZ.optional() });
const graphPatchZ = z.object({ name: nameZ.optional(), description: descriptionZ.optional(), expectedVersion: z.number().int().optional() });
const expectedVersionZ = z.number().int().optional();

const refZ = z.string().regex(REF_RE, 'ref must look like "$name" (letters, digits, _ or -)');
const opZ = z.discriminatedUnion('op', [
  z.object({ op: z.literal('create_node'), ref: refZ.optional(), node: nodeCreateZ }),
  z.object({ op: z.literal('update_node'), id: idOrRefZ, patch: nodePatchZ }),
  z.object({ op: z.literal('delete_node'), id: idOrRefZ }),
  z.object({ op: z.literal('create_edge'), ref: refZ.optional(), edge: edgeCreateZ }),
  z.object({ op: z.literal('update_edge'), id: idOrRefZ, patch: edgePatchZ }),
  z.object({ op: z.literal('delete_edge'), id: idOrRefZ }),
]);
type Op = z.infer<typeof opZ>;
type NodeCreate = z.infer<typeof nodeCreateZ>;
type NodePatch = z.infer<typeof nodePatchZ>;
type EdgeCreate = z.infer<typeof edgeCreateZ>;
type EdgePatch = z.infer<typeof edgePatchZ>;

const layoutZ = z.object({
  positions: z
    .array(
      z.object({
        nodeId: z.string().min(1).max(80),
        x: z.number(),
        y: z.number(),
        style: z
          .record(z.string(), z.unknown())
          .refine((s) => JSON.stringify(s).length <= FLOW_LIMITS.styleBytes, 'style is too large')
          .optional(),
      }),
    )
    .max(FLOW_LIMITS.nodesPerGraph)
    .default([]),
  remove: z.array(z.string().min(1).max(80)).max(FLOW_LIMITS.nodesPerGraph).optional(),
  /** Layout settings shared by everyone who opens the graph. */
  snapToGrid: z.boolean().optional(),
  gridSize: z.union([z.literal(8), z.literal(16), z.literal(24), z.literal(32)]).optional(),
});

/** Parse with zod; a failure is a 400 naming the first bad field. */
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  // A missing body is an empty object for object schemas; scalars (expectedVersion, direction) stay undefined.
  const r = schema.safeParse(input === undefined && schema instanceof z.ZodObject ? {} : input);
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  const where = issue.path.length ? `${issue.path.join('.')}: ` : '';
  throw new HttpError(400, `${where}${issue.message}`, 'invalid');
}

// ───────── Rows ─────────

interface GraphRow {
  id: string;
  workspace_id: string;
  name: string;
  description: string;
  created_at: string;
  updated_at: string;
  version: number;
  layout_version: number;
  node_count: number;
  edge_count: number;
}
interface NodeRow {
  id: string;
  graph_id: string;
  name: string;
  description: string;
  type: FlowNodeType;
  custom_type: string | null;
  status: FlowStatus;
  metadata: string;
  links: string;
  parent_id: string | null;
  created_at: string;
  updated_at: string;
}
interface EdgeRow {
  id: string;
  graph_id: string;
  source_id: string;
  target_id: string;
  type: FlowEdgeType;
  custom_type: string | null;
  label: string;
  description: string;
  metadata: string;
  status: FlowStatus;
  created_at: string;
  updated_at: string;
}

const GRAPH_SELECT = `SELECT g.id, g.workspace_id, g.name, g.description, g.created_at, g.updated_at, g.version, g.layout_version,
  (SELECT COUNT(*) FROM flow_nodes n WHERE n.graph_id = g.id) AS node_count,
  (SELECT COUNT(*) FROM flow_edges e WHERE e.graph_id = g.id) AS edge_count
  FROM flow_graphs g`;

const json = <T>(s: string, fallback: T): T => {
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

const toGraph = (r: GraphRow): FlowGraph => ({
  id: r.id,
  workspaceId: r.workspace_id,
  name: r.name,
  description: r.description,
  version: r.version,
  layoutVersion: r.layout_version,
  nodeCount: r.node_count,
  edgeCount: r.edge_count,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
const toNode = (r: NodeRow): FlowNode => ({
  id: r.id,
  graphId: r.graph_id,
  name: r.name,
  description: r.description,
  type: r.type,
  customType: r.custom_type,
  status: r.status,
  metadata: json(r.metadata, {}),
  links: json<FlowLink[]>(r.links, []),
  parentId: r.parent_id,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
const toEdge = (r: EdgeRow): FlowEdge => ({
  id: r.id,
  graphId: r.graph_id,
  sourceId: r.source_id,
  targetId: r.target_id,
  type: r.type,
  customType: r.custom_type,
  label: r.label,
  description: r.description,
  metadata: json(r.metadata, {}),
  status: r.status,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const graphRow = (x: Db, id: string) => first<GraphRow>(x, `${GRAPH_SELECT} WHERE g.id = ?`, [id]);
const nodeRow = (x: Db, id: string) => first<NodeRow>(x, 'SELECT * FROM flow_nodes WHERE id = ?', [id]);
const edgeRow = (x: Db, id: string) => first<EdgeRow>(x, 'SELECT * FROM flow_edges WHERE id = ?', [id]);

/**
 * Every exported function is one run against the database, as it was when it was synchronous: one scope and one
 * transaction (reads included, so nothing changes between its queries). Live events go out after the commit, with
 * the version read inside the transaction. Entity routes (graph, node, edge ids) run in the user's account scope;
 * those naming a workspace in that workspace's scope.
 */
const asUser = <T>(userId: string, fn: (x: Db) => Promise<T>): Promise<T> => withAccountScope(userId, (db) => inTx(db, fn));
const inWorkspace = <T>(workspaceId: string, fn: (x: Db) => Promise<T>): Promise<T> => withOrgScope(workspaceId, (db) => inTx(db, fn));

// ───────── Access ─────────

interface GraphCtx {
  graphId: string;
  workspaceId: string;
  role: Role;
}

/** The graph's workspace and the user's role there; 404 if either is missing (no leaks), 403 below `min`. */
export async function graphAccess(x: Db, graphId: string, userId: string, min: Role = 'viewer'): Promise<GraphCtx> {
  const g = await first<{ workspace_id: string }>(x, 'SELECT workspace_id FROM flow_graphs WHERE id = ?', [graphId]);
  if (!g) throw new HttpError(404, 'Graph not found');
  let role: Role;
  try {
    role = await requireRole(x, g.workspace_id, userId, min);
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) throw new HttpError(404, 'Graph not found');
    throw e;
  }
  return { graphId, workspaceId: g.workspace_id, role };
}

async function nodeAccess(x: Db, nodeId: string, userId: string, min: Role): Promise<GraphCtx> {
  const n = await first<{ graph_id: string }>(x, 'SELECT graph_id FROM flow_nodes WHERE id = ?', [nodeId]);
  if (!n) throw new HttpError(404, 'Node not found');
  try {
    return await graphAccess(x, n.graph_id, userId, min);
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) throw new HttpError(404, 'Node not found');
    throw e;
  }
}

async function edgeAccess(x: Db, edgeId: string, userId: string, min: Role): Promise<GraphCtx> {
  const r = await first<{ graph_id: string }>(x, 'SELECT graph_id FROM flow_edges WHERE id = ?', [edgeId]);
  if (!r) throw new HttpError(404, 'Relationship not found');
  try {
    return await graphAccess(x, r.graph_id, userId, min);
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) throw new HttpError(404, 'Relationship not found');
    throw e;
  }
}

// ───────── Versions and events ─────────

async function versionOf(x: Db, graphId: string): Promise<FlowVersion> {
  const r = (await first<{ version: number; layout_version: number }>(x, 'SELECT version, layout_version FROM flow_graphs WHERE id = ?', [graphId]))!;
  return { version: r.version, layoutVersion: r.layout_version };
}

async function checkExpected(x: Db, graphId: string, expected: number | undefined) {
  if (expected === undefined) return;
  const { version } = await versionOf(x, graphId);
  if (version !== expected) throw new HttpError(409, `The graph changed (version ${version}, expected ${expected}). Reload it and try again.`, 'version_conflict');
}

async function bump(x: Db, graphId: string) {
  await run(x, 'UPDATE flow_graphs SET version = version + 1, updated_at = ? WHERE id = ?', [now(), graphId]);
}

/** A live event to send after the commit (`v` read inside the transaction, right after the write). */
type Announcement = { ctx: GraphCtx; v: FlowVersion; deleted?: true };
const announcement = async (x: Db, ctx: GraphCtx): Promise<Announcement> => ({ ctx, v: await versionOf(x, ctx.graphId) });
function announce(a: Announcement | null) {
  if (!a) return;
  const { ctx, v, deleted } = a;
  publish({ type: 'flow', workspaceId: ctx.workspaceId, graphId: ctx.graphId, version: v.version, layoutVersion: v.layoutVersion, ...(deleted ? { deleted: true as const } : {}) });
}

/** Run `fn` as one write on a graph (after expectedVersion), inside the caller's transaction; an announcement if it changed anything. */
async function write<T>(x: Db, userId: string, ctx: GraphCtx, expectedVersion: number | undefined, fn: (w: WriteCtx) => Promise<T>): Promise<{ value: T; a: Announcement | null }> {
  await checkExpected(x, ctx.graphId, expectedVersion);
  const before = await history.beginChange(x, ctx.graphId);
  const w: WriteCtx = { ...ctx, x, userId, refs: new Map(), changed: false, notes: [] };
  const value = await fn(w);
  if (w.changed) await history.recordChange(x, ctx.graphId, userId, 'graph', summaryOf(w), before);
  return { value, a: w.changed ? await announcement(x, ctx) : null };
}

// ───────── Graphs ─────────

/** Graphs in one workspace, or in every workspace the user belongs to. */
export function listGraphs(userId: string, workspaceId?: string): Promise<FlowGraph[]> {
  if (workspaceId)
    return inWorkspace(workspaceId, async (x) => {
      await requireRole(x, workspaceId, userId, 'viewer');
      return (await all<GraphRow>(x, `${GRAPH_SELECT} WHERE g.workspace_id = ? ORDER BY g.name COLLATE NOCASE, g.created_at, g.id`, [workspaceId])).map(toGraph);
    });
  return asUser(userId, async (x) =>
    (
      await all<GraphRow>(x, `${GRAPH_SELECT} JOIN workspace_members m ON m.workspace_id = g.workspace_id AND m.user_id = ? ORDER BY g.name COLLATE NOCASE, g.created_at, g.id`, [
        userId,
      ])
    ).map(toGraph),
  );
}

export async function createGraph(userId: string, workspaceId: string, input: unknown): Promise<FlowGraph> {
  const out = await inWorkspace(workspaceId, async (x) => {
    await requireRole(x, workspaceId, userId, 'member');
    const data = parse(graphCreateZ, input);
    if (data.id) {
      const existing = await first<{ workspace_id: string }>(x, 'SELECT workspace_id FROM flow_graphs WHERE id = ?', [data.id]);
      if (existing) {
        if (existing.workspace_id !== workspaceId) throw new HttpError(409, 'Graph id already used');
        return { graph: toGraph((await graphRow(x, data.id))!), a: null };
      }
    }
    const id = data.id ?? newId();
    const ts = now();
    await run(
      x,
      `INSERT INTO flow_graphs (id, workspace_id, name, description, created_by, created_at, updated_at, version, layout_version)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1)`,
      [id, workspaceId, data.name, data.description ?? '', userId, ts, ts],
    );
    await history.recordCreated(x, id, userId);
    const a = await announcement(x, { graphId: id, workspaceId, role: 'member' });
    return { graph: toGraph((await graphRow(x, id))!), a };
  });
  announce(out.a);
  return out.graph;
}

/** The whole graph: nodes, edges and saved layout. */
export const getGraph = (userId: string, graphId: string): Promise<FlowGraphFull> => asUser(userId, (x) => readGraph(x, userId, graphId));

async function readGraph(x: Db, userId: string, graphId: string): Promise<FlowGraphFull> {
  await graphAccess(x, graphId, userId, 'viewer');
  return {
    graph: toGraph((await graphRow(x, graphId))!),
    nodes: (await all<NodeRow>(x, 'SELECT * FROM flow_nodes WHERE graph_id = ? ORDER BY created_at, id', [graphId])).map(toNode),
    edges: (await all<EdgeRow>(x, 'SELECT * FROM flow_edges WHERE graph_id = ? ORDER BY created_at, id', [graphId])).map(toEdge),
    layout: (await all<{ node_id: string; x: number; y: number; style: string }>(x, 'SELECT node_id, x, y, style FROM flow_layout WHERE graph_id = ? ORDER BY node_id', [graphId])).map(
      (r): FlowLayout => {
        const style = json<Record<string, unknown>>(r.style, {});
        return { nodeId: r.node_id, x: r.x, y: r.y, ...(Object.keys(style).length ? { style } : {}) };
      },
    ),
    ...(await gridOf(x, graphId)),
  };
}

export function getGraphVersion(userId: string, graphId: string): Promise<FlowVersion> {
  return asUser(userId, async (x) => {
    await graphAccess(x, graphId, userId, 'viewer');
    return versionOf(x, graphId);
  });
}

export async function updateGraph(userId: string, graphId: string, input: unknown): Promise<FlowGraph> {
  const out = await asUser(userId, async (x) => {
    const ctx = await graphAccess(x, graphId, userId, 'member');
    const data = parse(graphPatchZ, input);
    const { a } = await write(x, userId, ctx, data.expectedVersion, async (w) => {
      if (data.name !== undefined) await run(x, 'UPDATE flow_graphs SET name = ? WHERE id = ?', [data.name, graphId]);
      if (data.description !== undefined) await run(x, 'UPDATE flow_graphs SET description = ? WHERE id = ?', [data.description, graphId]);
      if (data.name !== undefined || data.description !== undefined) {
        await bump(x, graphId);
        w.changed = true;
        w.notes.push(data.name !== undefined ? `renamed the graph to ${q(data.name)}` : 'edited the graph description');
      }
    });
    return { graph: toGraph((await graphRow(x, graphId))!), a };
  });
  announce(out.a);
  return out.graph;
}

/** Deletes the graph with all its nodes, edges and layout (no Trash in v1). */
export async function deleteGraph(userId: string, graphId: string, expectedVersion?: number): Promise<void> {
  const a = await asUser(userId, async (x): Promise<Announcement> => {
    const ctx = await graphAccess(x, graphId, userId, 'member');
    await checkExpected(x, graphId, parse(expectedVersionZ, expectedVersion));
    const before = await versionOf(x, graphId);
    await run(x, 'DELETE FROM flow_graphs WHERE id = ?', [graphId]);
    return { ctx, v: { version: before.version + 1, layoutVersion: before.layoutVersion }, deleted: true };
  });
  announce(a);
}

// ───────── Ops (inside a write transaction) ─────────

interface WriteCtx extends GraphCtx {
  /** The write transaction. */
  x: Db;
  userId: string;
  /** "$ref" → real id, for batches. */
  refs: Map<string, string>;
  /** Set when something was written (the version is then bumped once). */
  changed: boolean;
  /** What each op did, in words, for the history (e.g. 'added card "Billing"'). */
  notes: string[];
}

const q = (s: string) => `“${s.length > 60 ? `${s.slice(0, 59)}…` : s}”`;
const nodeName = async (x: Db, id: string) => (await first<{ name: string }>(x, 'SELECT name FROM flow_nodes WHERE id = ?', [id]))?.name ?? '?';
const cap1 = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** The history summary of a write: its op notes ("Added card “A”; …"), or what changed when there are none. */
function summaryOf(w: WriteCtx): string | ((before: history.GraphState, after: history.GraphState) => string) {
  if (!w.notes.length) return (b, a) => cap1(history.describeDiff(b, a));
  if (w.notes.length <= 3) return cap1(w.notes.join('; '));
  return `${w.notes.length} changes: ${w.notes.slice(0, 2).join('; ')} and ${w.notes.length - 2} more`;
}

/** An id that may be a "$ref" to something created earlier in this batch. */
function resolve(w: WriteCtx, id: string): string {
  if (!id.startsWith('$')) return id;
  const real = w.refs.get(id);
  if (!real) throw new HttpError(400, `Unknown ref ${id} (refs must be created by an earlier op in the same batch)`);
  return real;
}

async function nodeInGraph(w: WriteCtx, id: string, what: string): Promise<NodeRow> {
  const n = await nodeRow(w.x, id);
  if (!n || n.graph_id !== w.graphId) throw new HttpError(400, `${what} ${id} is not a node in this graph`);
  return n;
}

/** Custom types: customType required for 'custom', and only then. */
function typePair(type: string, customType: string | null | undefined, explicit: boolean): string | null {
  if (type === 'custom') {
    if (!customType) throw new HttpError(400, 'customType is required when type is "custom"', 'invalid');
    return customType;
  }
  if (explicit && customType) throw new HttpError(400, 'customType is only allowed when type is "custom"', 'invalid');
  return null;
}

/** A parent in the same graph that doesn't make `nodeId` its own ancestor. */
async function checkParent(w: WriteCtx, nodeId: string, parentId: string | null) {
  if (!parentId) return;
  if (parentId === nodeId) throw new HttpError(400, 'A node cannot be its own parent');
  await nodeInGraph(w, parentId, 'Parent');
  let cur: string | null = parentId;
  for (let i = 0; cur && i <= FLOW_LIMITS.nodesPerGraph; i++) {
    if (cur === nodeId) throw new HttpError(400, 'That parent would make a cycle (a node cannot be inside its own descendant)');
    cur = (await first<{ parent_id: string | null }>(w.x, 'SELECT parent_id FROM flow_nodes WHERE id = ?', [cur]))?.parent_id ?? null;
  }
}

async function count(x: Db, table: 'flow_nodes' | 'flow_edges', graphId: string): Promise<number> {
  return (await first<{ c: number }>(x, `SELECT COUNT(*) AS c FROM ${table} WHERE graph_id = ?`, [graphId]))!.c;
}

async function opCreateNode(w: WriteCtx, input: NodeCreate, ref?: string): Promise<string> {
  if (ref && w.refs.has(ref)) throw new HttpError(400, `ref ${ref} is used twice`);
  if (input.id) {
    const existing = await first<{ graph_id: string }>(w.x, 'SELECT graph_id FROM flow_nodes WHERE id = ?', [input.id]);
    if (existing) {
      // Retrying a create with the same client id is idempotent.
      if (existing.graph_id !== w.graphId) throw new HttpError(409, 'Node id already used');
      if (ref) w.refs.set(ref, input.id);
      return input.id;
    }
  }
  if ((await count(w.x, 'flow_nodes', w.graphId)) >= FLOW_LIMITS.nodesPerGraph) throw new HttpError(400, `A graph can have at most ${FLOW_LIMITS.nodesPerGraph} nodes`);
  const id = input.id ?? newId();
  const customType = typePair(input.type, input.customType, true);
  const parentId = input.parentId ? resolve(w, input.parentId) : null;
  await checkParent(w, id, parentId);
  const ts = now();
  await run(
    w.x,
    `INSERT INTO flow_nodes (id, graph_id, name, description, type, custom_type, status, metadata, links, parent_id, created_at, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
    id,
    w.graphId,
    input.name,
    input.description ?? '',
    input.type,
    customType,
    input.status ?? 'planned',
    JSON.stringify(input.metadata ?? {}),
    JSON.stringify(input.links ?? []),
    parentId,
    ts,
    ts,
    w.userId,
    ],
  );
  if (ref) w.refs.set(ref, id);
  w.changed = true;
  w.notes.push(`added card ${q(input.name)}`);
  return id;
}

async function opUpdateNode(w: WriteCtx, rawId: string, patch: NodePatch): Promise<string> {
  const id = resolve(w, rawId);
  const cur = await nodeInGraph(w, id, 'Node');
  const type = patch.type ?? cur.type;
  const customType = typePair(type, patch.customType !== undefined ? patch.customType : patch.type && patch.type !== 'custom' ? null : cur.custom_type, patch.customType !== undefined);
  let parentId = cur.parent_id;
  if (patch.parentId !== undefined) {
    parentId = patch.parentId === null ? null : resolve(w, patch.parentId);
    await checkParent(w, id, parentId);
  }
  await run(
    w.x,
    `UPDATE flow_nodes SET name = ?, description = ?, type = ?, custom_type = ?, status = ?, metadata = ?, links = ?, parent_id = ?,
       updated_at = ?, updated_by = ? WHERE id = ?`,
    [
    patch.name ?? cur.name,
    patch.description ?? cur.description,
    type,
    customType,
    patch.status ?? cur.status,
    patch.metadata !== undefined ? JSON.stringify(patch.metadata) : cur.metadata,
    patch.links !== undefined ? JSON.stringify(patch.links) : cur.links,
    parentId,
    now(),
    w.userId,
    id,
    ],
  );
  w.changed = true;
  const fields = Object.keys(patch).filter((k) => (patch as Record<string, unknown>)[k] !== undefined);
  w.notes.push(`edited card ${q(patch.name ?? cur.name)}${fields.length ? ` (${fields.join(', ')})` : ''}`);
  return id;
}

/** Deletes the node; its edges and layout cascade, its children move up to no parent. */
async function opDeleteNode(w: WriteCtx, rawId: string): Promise<string> {
  const id = resolve(w, rawId);
  const n = await nodeInGraph(w, id, 'Node');
  await run(w.x, 'DELETE FROM flow_nodes WHERE id = ?', [id]);
  w.changed = true;
  w.notes.push(`deleted card ${q(n.name)}`);
  return id;
}

async function opCreateEdge(w: WriteCtx, input: EdgeCreate, ref?: string): Promise<string> {
  if (ref && w.refs.has(ref)) throw new HttpError(400, `ref ${ref} is used twice`);
  if (input.id) {
    const existing = await first<{ graph_id: string }>(w.x, 'SELECT graph_id FROM flow_edges WHERE id = ?', [input.id]);
    if (existing) {
      if (existing.graph_id !== w.graphId) throw new HttpError(409, 'Relationship id already used');
      if (ref) w.refs.set(ref, input.id);
      return input.id;
    }
  }
  if ((await count(w.x, 'flow_edges', w.graphId)) >= FLOW_LIMITS.edgesPerGraph) throw new HttpError(400, `A graph can have at most ${FLOW_LIMITS.edgesPerGraph} relationships`);
  const sourceId = resolve(w, input.sourceId);
  const targetId = resolve(w, input.targetId);
  await nodeInGraph(w, sourceId, 'Source');
  await nodeInGraph(w, targetId, 'Target');
  const customType = typePair(input.type, input.customType, true);
  const id = input.id ?? newId();
  const ts = now();
  await run(
    w.x,
    `INSERT INTO flow_edges (id, graph_id, source_id, target_id, type, custom_type, label, description, metadata, status, created_at, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
    id,
    w.graphId,
    sourceId,
    targetId,
    input.type,
    customType,
    input.label ?? '',
    input.description ?? '',
    JSON.stringify(input.metadata ?? {}),
    input.status ?? 'planned',
    ts,
    ts,
    w.userId,
    ],
  );
  if (ref) w.refs.set(ref, id);
  w.changed = true;
  w.notes.push(`added relationship ${q(await nodeName(w.x, sourceId))} → ${q(await nodeName(w.x, targetId))} (${input.label || (customType ?? input.type)})`);
  return id;
}

async function edgeInGraph(w: WriteCtx, id: string): Promise<EdgeRow> {
  const e = await edgeRow(w.x, id);
  if (!e || e.graph_id !== w.graphId) throw new HttpError(400, `Relationship ${id} is not in this graph`);
  return e;
}

async function opUpdateEdge(w: WriteCtx, rawId: string, patch: EdgePatch): Promise<string> {
  const id = resolve(w, rawId);
  const cur = await edgeInGraph(w, id);
  const type = patch.type ?? cur.type;
  const customType = typePair(type, patch.customType !== undefined ? patch.customType : patch.type && patch.type !== 'custom' ? null : cur.custom_type, patch.customType !== undefined);
  const sourceId = patch.sourceId !== undefined ? resolve(w, patch.sourceId) : cur.source_id;
  const targetId = patch.targetId !== undefined ? resolve(w, patch.targetId) : cur.target_id;
  if (patch.sourceId !== undefined) await nodeInGraph(w, sourceId, 'Source');
  if (patch.targetId !== undefined) await nodeInGraph(w, targetId, 'Target');
  await run(
    w.x,
    `UPDATE flow_edges SET source_id = ?, target_id = ?, type = ?, custom_type = ?, label = ?, description = ?, metadata = ?, status = ?,
       updated_at = ?, updated_by = ? WHERE id = ?`,
    [
    sourceId,
    targetId,
    type,
    customType,
    patch.label ?? cur.label,
    patch.description ?? cur.description,
    patch.metadata !== undefined ? JSON.stringify(patch.metadata) : cur.metadata,
    patch.status ?? cur.status,
    now(),
    w.userId,
    id,
    ],
  );
  w.changed = true;
  const fields = Object.keys(patch).filter((k) => (patch as Record<string, unknown>)[k] !== undefined);
  const reversed = patch.sourceId !== undefined && sourceId === cur.target_id && targetId === cur.source_id;
  w.notes.push(`${reversed ? 'reversed' : 'edited'} relationship ${q(await nodeName(w.x, sourceId))} → ${q(await nodeName(w.x, targetId))}${!reversed && fields.length ? ` (${fields.join(', ')})` : ''}`);
  return id;
}

async function opDeleteEdge(w: WriteCtx, rawId: string): Promise<string> {
  const id = resolve(w, rawId);
  const e = await edgeInGraph(w, id);
  await run(w.x, 'DELETE FROM flow_edges WHERE id = ?', [id]);
  w.changed = true;
  w.notes.push(`deleted relationship ${q(await nodeName(w.x, e.source_id))} → ${q(await nodeName(w.x, e.target_id))}`);
  return id;
}

function applyOp(w: WriteCtx, op: Op): Promise<string> {
  switch (op.op) {
    case 'create_node':
      return opCreateNode(w, op.node, op.ref);
    case 'update_node':
      return opUpdateNode(w, op.id, op.patch);
    case 'delete_node':
      return opDeleteNode(w, op.id);
    case 'create_edge':
      return opCreateEdge(w, op.edge, op.ref);
    case 'update_edge':
      return opUpdateEdge(w, op.id, op.patch);
    case 'delete_edge':
      return opDeleteEdge(w, op.id);
  }
}

/** One op as its own write transaction (the single-item REST routes and MCP tools). */
async function single(x: Db, userId: string, ctx: GraphCtx, expectedVersion: unknown, fn: (w: WriteCtx) => Promise<string>): Promise<{ value: string; a: Announcement | null }> {
  const ev = parse(expectedVersionZ, expectedVersion);
  await checkExpected(x, ctx.graphId, ev);
  const before = await history.beginChange(x, ctx.graphId);
  const w: WriteCtx = { ...ctx, x, userId, refs: new Map(), changed: false, notes: [] };
  const id = await fn(w);
  if (w.changed) {
    await bump(x, ctx.graphId);
    await history.recordChange(x, ctx.graphId, userId, 'edit', summaryOf(w), before);
  }
  return { value: id, a: w.changed ? await announcement(x, ctx) : null };
}

/** Run a write as the user (one transaction), publish its event after the commit, return its result. */
async function committed<T>(userId: string, fn: (x: Db) => Promise<{ value: T; a: Announcement | null }>): Promise<T> {
  const out = await asUser(userId, fn);
  announce(out.a);
  return out.value;
}

// ───────── Nodes ─────────

export function getNode(userId: string, nodeId: string): Promise<FlowNode> {
  return asUser(userId, async (x) => {
    await nodeAccess(x, nodeId, userId, 'viewer');
    return toNode((await nodeRow(x, nodeId))!);
  });
}

export function createNode(userId: string, graphId: string, input: unknown, expectedVersion?: unknown): Promise<FlowNode> {
  return committed(userId, async (x) => {
    const ctx = await graphAccess(x, graphId, userId, 'member');
    const data = parse(nodeCreateZ, input);
    if (data.parentId?.startsWith('$')) throw new HttpError(400, 'parentId: refs are only for batches');
    const r = await single(x, userId, ctx, expectedVersion, (w) => opCreateNode(w, data));
    return { value: toNode((await nodeRow(x, r.value))!), a: r.a };
  });
}

export function updateNode(userId: string, nodeId: string, patch: unknown, expectedVersion?: unknown): Promise<FlowNode> {
  return committed(userId, async (x) => {
    const ctx = await nodeAccess(x, nodeId, userId, 'member');
    const data = parse(nodePatchZ, patch);
    const r = await single(x, userId, ctx, expectedVersion, (w) => opUpdateNode(w, nodeId, data));
    return { value: toNode((await nodeRow(x, r.value))!), a: r.a };
  });
}

export async function deleteNode(userId: string, nodeId: string, expectedVersion?: unknown): Promise<void> {
  await committed(userId, async (x) => {
    const ctx = await nodeAccess(x, nodeId, userId, 'member');
    return single(x, userId, ctx, expectedVersion, (w) => opDeleteNode(w, nodeId));
  });
}

// ───────── Edges ─────────

export function getEdge(userId: string, edgeId: string): Promise<FlowEdge> {
  return asUser(userId, async (x) => {
    await edgeAccess(x, edgeId, userId, 'viewer');
    return toEdge((await edgeRow(x, edgeId))!);
  });
}

export function createEdge(userId: string, graphId: string, input: unknown, expectedVersion?: unknown): Promise<FlowEdge> {
  return committed(userId, async (x) => {
    const ctx = await graphAccess(x, graphId, userId, 'member');
    const data = parse(edgeCreateZ, input);
    if (data.sourceId.startsWith('$') || data.targetId.startsWith('$')) throw new HttpError(400, 'refs are only for batches');
    const r = await single(x, userId, ctx, expectedVersion, (w) => opCreateEdge(w, data));
    return { value: toEdge((await edgeRow(x, r.value))!), a: r.a };
  });
}

export function updateEdge(userId: string, edgeId: string, patch: unknown, expectedVersion?: unknown): Promise<FlowEdge> {
  return committed(userId, async (x) => {
    const ctx = await edgeAccess(x, edgeId, userId, 'member');
    const data = parse(edgePatchZ, patch);
    const r = await single(x, userId, ctx, expectedVersion, (w) => opUpdateEdge(w, edgeId, data));
    return { value: toEdge((await edgeRow(x, r.value))!), a: r.a };
  });
}

export async function deleteEdge(userId: string, edgeId: string, expectedVersion?: unknown): Promise<void> {
  await committed(userId, async (x) => {
    const ctx = await edgeAccess(x, edgeId, userId, 'member');
    return single(x, userId, ctx, expectedVersion, (w) => opDeleteEdge(w, edgeId));
  });
}

// ───────── Batch ─────────

/**
 * Several ops as ONE transaction: in order, all or nothing. A failing op rolls everything back and throws
 * FlowBatchError (400, with opIndex). New nodes/edges may carry `ref: "$name"`; later ops may use "$name"
 * wherever a node or edge id goes. The version is bumped once.
 */
export function batch(userId: string, graphId: string, rawOps: unknown, expectedVersion?: unknown): Promise<FlowBatchResult> {
  return committed(userId, async (x) => {
    const ctx = await graphAccess(x, graphId, userId, 'member');
    if (!Array.isArray(rawOps) || rawOps.length === 0) throw new HttpError(400, 'ops must be a non-empty array', 'invalid');
    if (rawOps.length > FLOW_LIMITS.opsPerBatch) throw new HttpError(400, `At most ${FLOW_LIMITS.opsPerBatch} ops per batch`, 'invalid');
    const ops = rawOps.map((op, i) => {
      try {
        return parse(opZ, op);
      } catch (e) {
        throw new FlowBatchError(`op ${i}: ${(e as Error).message}`, i);
      }
    });
    const ev = parse(expectedVersionZ, expectedVersion);
    await checkExpected(x, graphId, ev);
    const before = await history.beginChange(x, graphId);
    const w: WriteCtx = { ...ctx, x, userId, refs: new Map(), changed: false, notes: [] };
    const results: FlowBatchResult['results'] = [];
    for (const [i, op] of ops.entries()) {
      try {
        results.push({ op: op.op, id: await applyOp(w, op) });
      } catch (e) {
        if (e instanceof HttpError) throw new FlowBatchError(`op ${i} (${op.op}): ${e.message}`, i);
        throw e;
      }
    }
    if (w.changed) {
      await bump(x, graphId);
      await history.recordChange(x, graphId, userId, ops.length > 1 ? 'batch' : 'edit', summaryOf(w), before);
    }
    const refs = Object.fromEntries(w.refs);
    return { value: { version: (await versionOf(x, graphId)).version, refs, results }, a: w.changed ? await announcement(x, ctx) : null };
  });
}

// ───────── Layout (positions people dragged; agents use arrange) ─────────

/** Upserts positions (and removes `remove`); bumps only layoutVersion. Unknown node ids are a 400. */
export function saveLayout(userId: string, graphId: string, input: unknown): Promise<{ layoutVersion: number }> {
  return committed(userId, async (x) => {
    const ctx = await graphAccess(x, graphId, userId, 'member');
    const data = parse(layoutZ, input);
    const before = await history.beginChange(x, graphId);
    for (const p of data.positions) {
      if (!(await first(x, 'SELECT 1 FROM flow_nodes WHERE id = ? AND graph_id = ?', [p.nodeId, graphId]))) throw new HttpError(400, `Node ${p.nodeId} is not in this graph`);
      const style = p.style === undefined ? null : JSON.stringify(p.style);
      await run(
        x,
        `INSERT INTO flow_layout (graph_id, node_id, x, y, style) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (graph_id, node_id) DO UPDATE SET x = excluded.x, y = excluded.y, style = COALESCE(?, flow_layout.style)`,
        [graphId, p.nodeId, p.x, p.y, style ?? '{}', style],
      );
    }
    for (const id of data.remove ?? []) await run(x, 'DELETE FROM flow_layout WHERE graph_id = ? AND node_id = ?', [graphId, id]);
    if (data.snapToGrid !== undefined || data.gridSize !== undefined) {
      const cur = (await first<{ snap_to_grid: number; grid_size: number }>(x, 'SELECT snap_to_grid, grid_size FROM flow_graphs WHERE id = ?', [graphId]))!;
      const snap = data.snapToGrid === undefined ? cur.snap_to_grid : data.snapToGrid ? 1 : 0;
      await run(x, 'UPDATE flow_graphs SET snap_to_grid = ?, grid_size = ? WHERE id = ?', [snap, data.gridSize ?? cur.grid_size, graphId]);
    }
    await run(x, 'UPDATE flow_graphs SET layout_version = layout_version + 1 WHERE id = ?', [graphId]);
    await history.recordChange(x, graphId, userId, 'layout', (b, a) => cap1(history.describeDiff(b, a)), before);
    const a = await announcement(x, ctx);
    return { value: { layoutVersion: a.v.layoutVersion }, a };
  });
}

const gridOf = async (x: Db, graphId: string): Promise<{ snapToGrid: boolean; gridSize: FlowGridSize }> => {
  const r = (await first<{ snap_to_grid: number; grid_size: number }>(x, 'SELECT snap_to_grid, grid_size FROM flow_graphs WHERE id = ?', [graphId]))!;
  return { snapToGrid: !!r.snap_to_grid, gridSize: r.grid_size as FlowGridSize };
};

// ───────── Arrange (layout only: exact positions or a pattern; docs/flow/DESIGN.md §Layout) ─────────

const nodeIdZ = z.string().min(1).max(80);
const coordZ = z.number().finite().min(-FLOW_LIMITS.coordinate).max(FLOW_LIMITS.coordinate);
const pointZ = z.object({ x: coordZ, y: coordZ }).strict();
const arrangeZ = z
  .object({
    /** Exact top-left positions. */
    positions: z.array(z.object({ nodeId: nodeIdZ, x: coordZ, y: coordZ }).strict()).max(FLOW_LIMITS.nodesPerGraph).optional(),
    pattern: z.enum(['row', 'column', 'grid', 'circle']).optional(),
    nodeIds: z.array(nodeIdZ).max(FLOW_LIMITS.nodesPerGraph).optional(),
    /** circle: the node in the middle (it is placed at `origin`, the ring is `nodeIds` in order). */
    centreNodeId: nodeIdZ.optional(),
    radius: z.number().finite().min(40).max(5_000).optional(),
    /** Where the pattern starts (row/column/grid: the first card's top-left; circle: the centre point). */
    origin: pointZ.optional(),
    /** Gap in px between cards (row/column/grid), default 40. */
    spacing: z.number().finite().min(0).max(1_000).optional(),
    columns: z.number().int().min(1).max(100).optional(),
    /** Forget every saved position and card size: the app lays the graph out afresh. */
    clear: z.boolean().optional(),
    /** Auto layout (elkjs, layered) with hints: shared/flowLayout.ts. */
    auto: z
      .object({
        direction: z.enum(['left_to_right', 'top_to_bottom']).optional(),
        sameLayer: z.array(z.array(nodeIdZ).min(1).max(FLOW_LIMITS.nodesPerGraph)).max(100).optional(),
        order: z.array(z.array(nodeIdZ).min(1).max(FLOW_LIMITS.nodesPerGraph)).max(100).optional(),
        relative: z
          .array(z.object({ node: nodeIdZ, relation: z.enum(['left_of', 'right_of', 'above', 'below', 'aligned_with']), other: nodeIdZ }).strict())
          .max(500)
          .optional(),
        centre: nodeIdZ.optional(),
        pin: z.array(nodeIdZ).max(FLOW_LIMITS.nodesPerGraph).optional(),
        spacing: z.number().finite().min(8).max(1_000).optional(),
        layerSpacing: z.number().finite().min(16).max(2_000).optional(),
        density: z.enum(['compact', 'normal', 'roomy']).optional(),
        aspectRatio: z.number().finite().min(0.25).max(8).optional(),
        wrap: z.boolean().optional(),
      })
      .strict()
      .optional(),
    /** auto: card sizes the web app measured (saved hand-made sizes still win unless resetSizes). */
    sizes: z.record(nodeIdZ, z.object({ w: z.number().finite().min(20).max(2_000), h: z.number().finite().min(20).max(2_000) }).strict()).optional(),
    /** auto: forget hand-made card sizes (the web app's "Auto layout" button). */
    resetSizes: z.boolean().optional(),
    expectedVersion: z.number().int().optional(),
  })
  .strict();

/** Space a card is planned to take (the app's cards are 200–320 wide, 76+ high): the widest, so none overlap. */
const CELL_W = 320;
const CELL_H = 100;

/** Positions (top-left) for a pattern. `have` are the stored positions, used for the default origin. */
export function patternPositions(
  data: { pattern: 'row' | 'column' | 'grid' | 'circle'; nodeIds: string[]; centreNodeId?: string; radius?: number; origin?: { x: number; y: number }; spacing?: number; columns?: number },
  have: Map<string, { x: number; y: number }>,
  snap: number,
): { nodeId: string; x: number; y: number }[] {
  const sp = data.spacing ?? 40;
  const sn = (v: number) => (snap > 0 ? Math.round(v / snap) * snap : Math.round(v));
  const out: { nodeId: string; x: number; y: number }[] = [];
  if (data.pattern === 'circle') {
    const ring = data.nodeIds.filter((id) => id !== data.centreNodeId);
    const c = data.centreNodeId ? have.get(data.centreNodeId) : undefined;
    const centre = data.origin ?? (c ? { x: c.x + CELL_W / 2, y: c.y + CELL_H / 2 } : { x: 0, y: 0 });
    const r = data.radius ?? Math.max(260, Math.ceil((ring.length * (CELL_W + sp)) / (2 * Math.PI)));
    if (data.centreNodeId) out.push({ nodeId: data.centreNodeId, x: sn(centre.x - CELL_W / 2), y: sn(centre.y - CELL_H / 2) });
    ring.forEach((id, i) => {
      const t = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, ring.length);
      out.push({ nodeId: id, x: sn(centre.x + r * Math.cos(t) - CELL_W / 2), y: sn(centre.y + r * Math.sin(t) - CELL_H / 2) });
    });
    return out;
  }
  const first = have.get(data.nodeIds[0] ?? '');
  const o = data.origin ?? (first ? { x: first.x, y: first.y } : { x: 0, y: 0 });
  const cols = data.pattern === 'row' ? data.nodeIds.length : data.pattern === 'column' ? 1 : (data.columns ?? Math.max(1, Math.ceil(Math.sqrt(data.nodeIds.length))));
  data.nodeIds.forEach((id, i) => out.push({ nodeId: id, x: sn(o.x + (i % cols) * (CELL_W + sp)), y: sn(o.y + Math.floor(i / cols) * (CELL_H + sp)) }));
  return out;
}

// ───────── Effective layout and quality (docs/flow/DESIGN.md §Quality report) ─────────

const gridPx = (full: { snapToGrid: boolean; gridSize: number }) => (full.snapToGrid ? full.gridSize : 0);

/** Hand-made card sizes saved with the layout. */
function savedSizes(full: FlowGraphFull): Sizes {
  const out: Sizes = {};
  for (const l of full.layout) {
    const s = savedSize(l.style);
    if (s) out[l.nodeId] = s;
  }
  return out;
}

/**
 * Where every card is and how big, as the app would draw it now: saved positions and sizes; a card without a saved
 * size gets the size its text needs (estimated without a browser: average glyph widths); a node without a saved
 * position is placed the way the app places it (`estimated` counts those).
 */
export async function effectiveLayout(full: FlowGraphFull): Promise<{ positions: Positions; sizes: Sizes; estimated: number }> {
  const grid = gridPx(full);
  const sizes = sizesOf(full.nodes, savedSizes(full), grid);
  const ids = new Set(full.nodes.map((n) => n.id));
  const stored: Positions = {};
  for (const l of full.layout) if (ids.has(l.nodeId)) stored[l.nodeId] = { x: l.x, y: l.y };
  const missing = full.nodes.filter((n) => !stored[n.id]);
  if (!missing.length) return { positions: stored, sizes, estimated: 0 };
  const placed = await placeMissing(full.nodes, full.edges, stored, sizes);
  if (grid) for (const n of missing) placed[n.id] = { x: snapTo(placed[n.id]!.x, grid), y: snapTo(placed[n.id]!.y, grid) };
  return { positions: placed, sizes, estimated: missing.length };
}

/** The quality report for these positions and sizes. */
export function qualityOf(full: FlowGraphFull, positions: Positions, sizes: Sizes): QualityReport {
  const rects = new Map<string, { x: number; y: number; w: number; h: number }>();
  for (const n of full.nodes) {
    const p = positions[n.id];
    if (p) rects.set(n.id, { x: p.x, y: p.y, w: sizes[n.id]!.w, h: sizes[n.id]!.h });
  }
  return layoutQuality(rects, full.edges);
}

/** The quality of the graph's layout as it is now (viewer). `estimatedPositions`: nodes without a saved position. */
export async function graphQuality(userId: string, graphId: string): Promise<QualityReport & { estimatedPositions: number }> {
  const full = await getGraph(userId, graphId);
  const eff = await effectiveLayout(full);
  return { ...qualityOf(full, eff.positions, eff.sizes), estimatedPositions: eff.estimated };
}

/**
 * Arrange: layout only (flow_arrange tool and PUT /flow/graphs/:gid/arrange). Exact `positions`, a `pattern` (row,
 * column, grid, circle around `centreNodeId`) over `nodeIds` in order, `auto` (elkjs layered layout with hints,
 * shared/flowLayout.ts), or `clear`. Where cards sit says nothing about the graph, so this bumps only layoutVersion.
 * Returns the positions it saved and the quality report of the result.
 */
export async function arrange(userId: string, graphId: string, input: unknown): Promise<FlowArrangeResult> {
  // Checks (and for auto, the graph to lay out) as one run; auto then lays out outside any transaction (elkjs is
  // asynchronous) and saves in a second one, as before. The other modes check and save in one transaction.
  const prepare = async (x: Db) => {
    const ctx = await graphAccess(x, graphId, userId, 'member');
    const data = parse(arrangeZ, input);
    const modes = [data.positions !== undefined, data.pattern !== undefined, data.auto !== undefined, !!data.clear].filter(Boolean).length;
    if (modes !== 1) throw new HttpError(400, 'Give exactly one of positions, pattern (with node_ids), auto or clear', 'invalid');
    if (data.pattern && !(data.nodeIds?.length || data.centreNodeId)) throw new HttpError(400, 'A pattern needs node_ids', 'invalid');
    if ((data.sizes || data.resetSizes) && !data.auto) throw new HttpError(400, 'sizes and resetSizes go with auto', 'invalid');
    return { ctx, data };
  };
  let placed: { nodeId: string; x: number; y: number }[] = [];
  let unmet: string[] | undefined;
  let undoRevisionId: number | null = null;

  const save = async (x: Db, ctx: GraphCtx, data: z.infer<typeof arrangeZ>) => {
    await checkExpected(x, graphId, data.expectedVersion);
    const before = await history.beginChange(x, graphId);
    undoRevisionId = await history.headId(x, graphId);
    const ids = new Set(await column<string>(x, 'SELECT id FROM flow_nodes WHERE graph_id = ?', [graphId]));
    const known = (id: string, where: string) => {
      if (!ids.has(id)) throw new HttpError(400, `${where}: ${id} is not a node in this graph`, 'invalid');
    };
    if (data.clear) {
      await run(x, 'DELETE FROM flow_layout WHERE graph_id = ?', [graphId]);
    } else {
      if (data.positions) {
        const seen = new Set<string>();
        data.positions.forEach((p, i) => {
          known(p.nodeId, `positions.${i}`);
          if (seen.has(p.nodeId)) throw new HttpError(400, `positions.${i}: node ${p.nodeId} has more than one position`, 'invalid');
          seen.add(p.nodeId);
        });
        placed = data.positions.map((p) => ({ nodeId: p.nodeId, x: Math.round(p.x), y: Math.round(p.y) }));
      } else if (data.pattern) {
        const list = [...new Set([...(data.centreNodeId ? [data.centreNodeId] : []), ...(data.nodeIds ?? [])])];
        list.forEach((id) => known(id, 'node_ids'));
        if (data.pattern === 'circle' && !data.centreNodeId && list.length < 1) throw new HttpError(400, 'circle needs node_ids', 'invalid');
        const have = new Map(
          (await all<{ node_id: string; x: number; y: number }>(x, 'SELECT node_id, x, y FROM flow_layout WHERE graph_id = ?', [graphId])).map((r) => [r.node_id, { x: r.x, y: r.y }]),
        );
        const g = await gridOf(x, graphId);
        placed = patternPositions({ ...data, pattern: data.pattern!, nodeIds: data.nodeIds ?? [] }, have, g.snapToGrid ? g.gridSize : 0);
        if (placed.some((p) => Math.abs(p.x) > FLOW_LIMITS.coordinate || Math.abs(p.y) > FLOW_LIMITS.coordinate)) throw new HttpError(400, 'The pattern is too large (positions out of range)', 'invalid');
      } else {
        // auto: a node deleted while the layout ran is skipped; one added meanwhile is placed by the app.
        placed = placed.filter((p) => ids.has(p.nodeId));
      }
      const upsert = `INSERT INTO flow_layout (graph_id, node_id, x, y, style) VALUES (?, ?, ?, ?, '{}')
         ON CONFLICT (graph_id, node_id) DO UPDATE SET x = excluded.x, y = excluded.y${data.resetSizes ? ", style = '{}'" : ''}`;
      for (const p of placed) await run(x, upsert, [graphId, p.nodeId, p.x, p.y]);
    }
    await run(x, 'UPDATE flow_graphs SET layout_version = layout_version + 1 WHERE id = ?', [graphId]);
    const what = data.clear
      ? 'Cleared every saved position and card size'
      : data.auto
        ? `Auto layout of ${placed.length} cards (${data.auto.density ?? 'compact'}${data.auto.direction === 'top_to_bottom' ? ', top to bottom' : ''}${data.auto.wrap === false ? ', no wrapping' : ''})`
        : data.pattern
          ? `Arranged ${placed.length} cards in a ${data.pattern}`
          : `Placed ${placed.length} cards at exact positions`;
    const revisionId = await history.recordChange(x, graphId, userId, 'arrange', what, before);
    return { revisionId, a: await announcement(x, ctx) };
  };

  let saved: { revisionId: number; a: Announcement };
  const prep = await asUser(userId, async (x) => {
    const p = await prepare(x);
    if (p.data.auto) {
      const full = await readGraph(x, userId, graphId);
      await checkExpected(x, graphId, p.data.expectedVersion);
      return { ...p, full, saved: null };
    }
    return { ...p, full: null, saved: await save(x, p.ctx, p.data) };
  });
  const { ctx, data } = prep;
  if (prep.full && data.auto) {
    const full = prep.full;
    const ids = new Set(full.nodes.map((n) => n.id));
    const known = (id: string, where: string) => {
      if (!ids.has(id)) throw new HttpError(400, `auto.${where}: ${id} is not a node in this graph`, 'invalid');
    };
    const a = data.auto;
    a.sameLayer?.forEach((l, i) => l.forEach((id) => known(id, `same_layer.${i}`)));
    a.order?.forEach((l, i) => l.forEach((id) => known(id, `order.${i}`)));
    a.relative?.forEach((r, i) => {
      known(r.node, `relative.${i}`);
      known(r.other, `relative.${i}`);
    });
    if (a.centre) known(a.centre, 'centre');
    const savedPos = new Map(full.layout.map((l) => [l.nodeId, l]));
    const pin: Positions = {};
    for (const id of a.pin ?? []) {
      known(id, 'pin');
      const l = savedPos.get(id);
      if (!l) throw new HttpError(400, `auto.pin: ${id} has no saved position to keep`, 'invalid');
      pin[id] = { x: l.x, y: l.y };
    }
    const grid = gridPx(full);
    const custom = data.resetSizes ? {} : savedSizes(full);
    const measured: Sizes = {};
    for (const [id, sz] of Object.entries(data.sizes ?? {})) if (ids.has(id)) measured[id] = sz;
    const sizes = sizesOf(full.nodes, { ...measured, ...custom }, grid);
    const hints: AutoLayoutHints = { ...a, pin, grid };
    const r = await autoLayout(full.nodes, full.edges, sizes, hints);
    const nameOf = new Map(full.nodes.map((n) => [n.id, n.name]));
    unmet = unmetHints(r.positions, sizes, hints, (id) => `"${nameOf.get(id) ?? id}"`);
    placed = full.nodes.map((n) => ({ nodeId: n.id, x: Math.round(r.positions[n.id]!.x), y: Math.round(r.positions[n.id]!.y) }));
    if (placed.some((p) => Math.abs(p.x) > FLOW_LIMITS.coordinate || Math.abs(p.y) > FLOW_LIMITS.coordinate)) throw new HttpError(400, 'The layout is too large (positions out of range)', 'invalid');
    saved = await asUser(userId, (x) => save(x, ctx, data));
  } else saved = prep.saved!;
  announce(saved.a);
  const full = await getGraph(userId, graphId);
  const eff = await effectiveLayout(full);
  return {
    ...(await asUser(userId, (x) => versionOf(x, graphId))),
    positions: placed,
    cleared: !!data.clear,
    ...(unmet ? { unmet } : {}),
    quality: qualityOf(full, eff.positions, eff.sizes),
    revisionId: saved.revisionId,
    undoRevisionId,
  };
}

// ───────── History (./history.ts; docs/flow/DESIGN.md §History) ─────────

const HISTORY_LIST_MAX = 200;

function toRevision(r: history.RevisionRow, names: Map<string, string | null>, current: boolean): FlowRevision {
  return {
    id: r.id,
    createdAt: r.created_at,
    kind: r.kind,
    summary: r.summary,
    actor: { kind: r.actor_kind === 'agent' ? 'agent' : 'user', userId: r.user_id, name: r.user_id ? (names.get(r.user_id) ?? null) : null, client: r.client_name },
    targetId: r.target_id,
    version: r.version,
    layoutVersion: r.layout_version,
    current,
  };
}

async function userNames(x: Db, rows: history.RevisionRow[]): Promise<Map<string, string | null>> {
  const ids = [...new Set(rows.map((r) => r.user_id).filter((x): x is string => !!x))];
  const out = new Map<string, string | null>();
  for (const id of ids) out.set(id, (await first<{ name: string }>(x, 'SELECT name FROM users WHERE id = ?', [id]))?.name ?? null);
  return out;
}

/** What undo and redo would do now (who made the change they take back, and the revision whose state they restore). */
function steps(rows: history.RevisionRow[], userId: string, names: Map<string, string | null>) {
  const { applied, redo } = history.stackOf(rows);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const head = rows[rows.length - 1]?.id;
  const step = (revId: number, restoresId: number): FlowUndoStep => {
    const r = byId.get(revId)!;
    return { revision: toRevision(r, names, r.id === head), restoresId, mine: r.actor_kind !== 'agent' && r.user_id === userId };
  };
  return {
    undo: applied.length > 1 ? step(applied[applied.length - 1]!, applied[applied.length - 2]!) : null,
    redo: redo.length ? step(redo[redo.length - 1]!, redo[redo.length - 1]!) : null,
  };
}

/** The graph's revisions, newest first (viewer), with what Undo and Redo would do now. */
export function getHistory(userId: string, graphId: string, opts: { limit?: unknown } = {}): Promise<FlowHistory> {
  return asUser(userId, async (x) => {
    const ctx = await graphAccess(x, graphId, userId, 'viewer');
    const limit = parse(z.coerce.number().int().min(1).max(HISTORY_LIST_MAX).default(50), opts.limit);
    const rows = await history.revisionRows(x, graphId);
    const names = await userNames(x, rows);
    const head = rows[rows.length - 1]?.id;
    const s = steps(rows, userId, names);
    return {
      revisions: rows.slice(-limit).reverse().map((r) => toRevision(r, names, r.id === head)),
      undo: s.undo,
      redo: s.redo,
      canRestore: ctx.role !== 'viewer',
    };
  });
}

/** Put revision `targetId`'s state back as a new revision (member). Shared by restore, undo and redo. */
async function restoreTo(
  x: Db,
  userId: string,
  ctx: GraphCtx,
  kind: 'undo' | 'redo' | 'restore',
  targetId: number,
  restoresId: number,
  label: string,
): Promise<{ value: FlowRestoreResult; a: Announcement }> {
  const before = await history.beginChange(x, ctx.graphId);
  const state = await history.revisionState(x, restoresId);
  const { semantic } = await history.applyState(x, ctx.graphId, state);
  if (semantic) await bump(x, ctx.graphId);
  else await run(x, 'UPDATE flow_graphs SET updated_at = ? WHERE id = ?', [now(), ctx.graphId]);
  await run(x, 'UPDATE flow_graphs SET layout_version = layout_version + 1 WHERE id = ?', [ctx.graphId]);
  let summary = '';
  const id = await history.recordChange(x, ctx.graphId, userId, kind, (b, a) => (summary = `${label}: ${history.describeDiff(b, a)}`), before, targetId);
  const a = await announcement(x, ctx);
  const row = (await history.revisionRow(x, id))!;
  return { value: { revision: toRevision(row, await userNames(x, [row]), true), ...a.v, summary }, a };
}

const historyConflict = () => new HttpError(409, 'The history changed since you looked (someone else edited the graph). Look again and retry.', 'history_changed');

/** Restore the graph to how it was right after revision `revisionId` (member). A new revision; nothing is lost. */
export function restoreRevision(userId: string, graphId: string, revisionId: unknown): Promise<FlowRestoreResult> {
  return committed(userId, async (x) => {
    const ctx = await graphAccess(x, graphId, userId, 'member');
    const id = parse(z.coerce.number().int().min(1), revisionId);
    const row = await history.revisionRow(x, id);
    if (!row || row.graph_id !== graphId) throw new HttpError(404, 'Revision not found (it may be older than the history keeps)');
    return restoreTo(x, userId, ctx, 'restore', id, id, `Restored revision #${id} (${row.summary.slice(0, 80)})`);
  });
}

/**
 * Undo the latest change still in effect, whoever made it (member). `expected`: the revision id the client showed as
 * the one to undo; if the history moved on since, nothing happens (409), so nobody undoes a change they haven't seen.
 */
export function undo(userId: string, graphId: string, expected?: unknown): Promise<FlowRestoreResult> {
  return committed(userId, async (x) => {
    const ctx = await graphAccess(x, graphId, userId, 'member');
    const want = parse(z.coerce.number().int().optional(), expected);
    const rows = await history.revisionRows(x, graphId);
    const s = steps(rows, userId, new Map());
    if (!s.undo) throw new HttpError(409, 'Nothing to undo', 'nothing_to_undo');
    if (want !== undefined && want !== s.undo.revision.id) throw historyConflict();
    return restoreTo(x, userId, ctx, 'undo', s.undo.revision.id, s.undo.restoresId, `Undid #${s.undo.revision.id} (${s.undo.revision.summary.slice(0, 80)})`);
  });
}

/** Redo the change undone last, if nothing changed since (member). `expected` as for undo. */
export function redo(userId: string, graphId: string, expected?: unknown): Promise<FlowRestoreResult> {
  return committed(userId, async (x) => {
    const ctx = await graphAccess(x, graphId, userId, 'member');
    const want = parse(z.coerce.number().int().optional(), expected);
    const rows = await history.revisionRows(x, graphId);
    const s = steps(rows, userId, new Map());
    if (!s.redo) throw new HttpError(409, 'Nothing to redo', 'nothing_to_redo');
    if (want !== undefined && want !== s.redo.revision.id) throw historyConflict();
    return restoreTo(x, userId, ctx, 'redo', s.redo.revision.id, s.redo.restoresId, `Redid #${s.redo.revision.id} (${s.redo.revision.summary.slice(0, 80)})`);
  });
}

// ───────── Search ─────────

const searchZ = z.object({
  q: z.string().trim().min(1, 'q is required').max(200),
  workspaceId: z.string().max(80).optional(),
  graphId: z.string().max(80).optional(),
  type: z.string().max(FLOW_LIMITS.customType).optional(),
  status: statusZ.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});

const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * Nodes and edges whose name/label, description or custom type contain `q` (case-insensitive), in the
 * workspace(s) the user belongs to. `type` matches a node/edge type or a custom type.
 */
export function search(userId: string, input: unknown): Promise<FlowSearchHit[]> {
  return asUser(userId, async (x) => {
    const p = parse(searchZ, input);
    if (p.workspaceId) await requireRole(x, p.workspaceId, userId, 'viewer');
    if (p.graphId) await graphAccess(x, p.graphId, userId, 'viewer');
    const args = { userId, q: like(p.q), ws: p.workspaceId ?? null, graph: p.graphId ?? null, type: p.type ?? null, status: p.status ?? null, limit: p.limit, offset: p.offset };
    const scope = `g.workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = @userId)
      AND (@ws IS NULL OR g.workspace_id = @ws) AND (@graph IS NULL OR g.id = @graph)`;
    const rows = await all<FlowSearchHit & { customType: string | null }>(
      x,
        `SELECT * FROM (
           SELECT 'node' AS kind, n.id, n.graph_id AS graphId, g.name AS graphName, n.name, n.type, n.custom_type AS customType, n.status
           FROM flow_nodes n JOIN flow_graphs g ON g.id = n.graph_id
           WHERE ${scope} AND (n.name LIKE @q ESCAPE '\\' OR n.description LIKE @q ESCAPE '\\' OR n.custom_type LIKE @q ESCAPE '\\')
             AND (@type IS NULL OR n.type = @type OR n.custom_type = @type) AND (@status IS NULL OR n.status = @status)
           UNION ALL
           SELECT 'edge' AS kind, e.id, e.graph_id, g.name, CASE WHEN e.label <> '' THEN e.label ELSE e.type END, e.type, e.custom_type, e.status
           FROM flow_edges e JOIN flow_graphs g ON g.id = e.graph_id
           WHERE ${scope} AND (e.label LIKE @q ESCAPE '\\' OR e.description LIKE @q ESCAPE '\\' OR e.custom_type LIKE @q ESCAPE '\\')
             AND (@type IS NULL OR e.type = @type OR e.custom_type = @type) AND (@status IS NULL OR e.status = @status)
         ) ORDER BY kind DESC, name COLLATE NOCASE, id LIMIT @limit OFFSET @offset`,
      args,
    );
    return rows.map(({ customType, ...h }) => ({ ...h, type: h.type === 'custom' && customType ? customType : h.type }));
  });
}

// ───────── Relationships and traversal ─────────

type Peer = FlowEdgeWithPeer['peer'];

/** A node with its incoming and/or outgoing edges, each with the node at the other end. */
export function relationships(userId: string, nodeId: string, direction: 'in' | 'out' | 'both' = 'both'): Promise<FlowRelationships> {
  return asUser(userId, async (x) => {
    await nodeAccess(x, nodeId, userId, 'viewer');
    const dir = parse(z.enum(['in', 'out', 'both']), direction);
    const node = toNode((await nodeRow(x, nodeId))!);
    const peer = async (id: string): Promise<Peer> => {
      const n = (await nodeRow(x, id))!;
      return { id: n.id, name: n.name, type: n.type, customType: n.custom_type, status: n.status };
    };
    const edges = async (col: 'source_id' | 'target_id', other: 'sourceId' | 'targetId') => {
      const out: FlowEdgeWithPeer[] = [];
      for (const e of (await all<EdgeRow>(x, `SELECT * FROM flow_edges WHERE ${col} = ? ORDER BY created_at, id`, [nodeId])).map(toEdge)) out.push({ ...e, peer: await peer(e[other]) });
      return out;
    };
    return {
      node,
      incoming: dir === 'out' ? [] : await edges('target_id', 'sourceId'),
      outgoing: dir === 'in' ? [] : await edges('source_id', 'targetId'),
    };
  });
}

const traverseZ = z.object({
  direction: z.enum(['up', 'down', 'both']).default('down'),
  depth: z.coerce.number().int().min(1).max(FLOW_LIMITS.maxDepth).default(3),
  edgeTypes: z.array(z.string().max(FLOW_LIMITS.customType)).max(20).optional(),
});

/**
 * Breadth-first from a node, up to `depth` steps. `down` follows outgoing edges and parent→children;
 * `up` follows incoming edges and child→parent; `both` does both. `edgeTypes` limits which edges are
 * followed (by type or custom type); parent links are always followed. Each node is listed once, at its
 * shortest distance (the start node has depth 0); edges are the ones followed.
 */
export async function traverse(userId: string, nodeId: string, opts: unknown = {}): Promise<FlowTraversal> {
  // The reads as one run; the walk itself needs no database.
  const { o, nodeRows, edgeRows } = await asUser(userId, async (x) => {
    const ctx = await nodeAccess(x, nodeId, userId, 'viewer');
    const o = parse(traverseZ, opts);
    const nodeRows = await all<NodeRow>(x, 'SELECT * FROM flow_nodes WHERE graph_id = ? ORDER BY created_at, id', [ctx.graphId]);
    const edgeRows = await all<EdgeRow>(x, 'SELECT * FROM flow_edges WHERE graph_id = ? ORDER BY created_at, id', [ctx.graphId]);
    return { o, nodeRows, edgeRows };
  });
  const types = o.edgeTypes?.length ? new Set(o.edgeTypes) : null;
  const nodes = new Map(nodeRows.map((r) => [r.id, r]));
  const allEdges = edgeRows.filter(
    (e) => !types || types.has(e.type) || (e.custom_type !== null && types.has(e.custom_type)),
  );
  const out = new Map<string, EdgeRow[]>();
  const inc = new Map<string, EdgeRow[]>();
  const children = new Map<string, string[]>();
  for (const e of allEdges) {
    (out.get(e.source_id) ?? out.set(e.source_id, []).get(e.source_id)!).push(e);
    (inc.get(e.target_id) ?? inc.set(e.target_id, []).get(e.target_id)!).push(e);
  }
  for (const n of nodes.values()) if (n.parent_id) (children.get(n.parent_id) ?? children.set(n.parent_id, []).get(n.parent_id)!).push(n.id);
  const down = o.direction !== 'up';
  const up = o.direction !== 'down';
  const depthOf = new Map<string, number>([[nodeId, 0]]);
  const followed = new Map<string, EdgeRow>();
  let frontier = [nodeId];
  for (let d = 1; d <= o.depth && frontier.length; d++) {
    const next: string[] = [];
    const visit = (id: string) => {
      if (depthOf.has(id)) return;
      depthOf.set(id, d);
      next.push(id);
    };
    for (const cur of frontier) {
      if (down) {
        for (const e of out.get(cur) ?? []) {
          followed.set(e.id, e);
          visit(e.target_id);
        }
        for (const c of children.get(cur) ?? []) visit(c);
      }
      if (up) {
        for (const e of inc.get(cur) ?? []) {
          followed.set(e.id, e);
          visit(e.source_id);
        }
        const p = nodes.get(cur)?.parent_id;
        if (p) visit(p);
      }
    }
    frontier = next;
  }
  return {
    nodes: [...depthOf].map(([id, depth]) => ({ ...toNode(nodes.get(id)!), depth })),
    edges: [...followed.values()].map(toEdge),
  };
}

// ───────── Snapshot (flow_snapshot: a PNG of the graph as laid out; read-only) ─────────

/** A PNG of the graph as the app would draw it now (viewer). The renderer (resvg-js) is loaded on first use only. */
export async function snapshot(userId: string, graphId: string, opts: { labels?: boolean; maxPx?: number } = {}) {
  const full = await getGraph(userId, graphId);
  const eff = await effectiveLayout(full);
  const { snapshotPng } = await import('./snapshot.ts');
  return { ...snapshotPng(full, eff.positions, eff.sizes, opts), estimatedPositions: eff.estimated };
}
