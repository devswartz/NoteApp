// Notivelo Flow: architecture maps (graphs of nodes and edges) inside a workspace. docs/flow/DESIGN.md.
//
// ONE service, two front doors: the REST routes (server/routes/flow.ts) and the AI connector's flow_* tools
// (server/mcp/flowTools.ts) both call these functions, so validation (zod), permissions and live events can't
// differ between people and agents. Every function takes the acting `userId` first and throws HttpError.
//
//   Permissions: workspace roles (server/access.ts). Viewers read; members and up write. Graphs are
//   workspace-wide. A graph/node/edge in a workspace you're not in is a 404, like everything else.
//   Versions: each committed semantic write (a batch counts once) bumps flow_graphs.version; layout writes
//   bump only layout_version, so agents polling `version` ignore drags. Groups (setGroups) are semantic and bump
//   `version`; where they sit (flow_layout, group_direction) is layout. Writes may pass expectedVersion: a
//   mismatch is a 409 (code version_conflict) and nothing changes.
//   Events: after each commit, publish({type:'flow', …}) on /api/events (workspace members only).
import { z } from 'zod';
import { db, newId, now } from '../db.ts';
import { HttpError, requireRole } from '../access.ts';
import { publish } from '../events.ts';
import type { Role } from '../../shared/types.ts';
import {
  FLOW_EDGE_TYPES,
  FLOW_NODE_TYPES,
  FLOW_STATUSES,
  FLOW_GROUP_DIRECTIONS,
  type FlowGroup,
  type FlowGridSize,
  type FlowGroupDirection,
  type FlowGroupsResult,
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
} from '../../shared/flow.ts';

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
  groups: 100,
  groupName: 100,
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
  group_id?: string | null;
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
  groupId: r.group_id ?? null,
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

const graphRow = (id: string) => db.prepare(`${GRAPH_SELECT} WHERE g.id = ?`).get(id) as GraphRow | undefined;
const nodeRow = (id: string) => db.prepare('SELECT * FROM flow_nodes WHERE id = ?').get(id) as NodeRow | undefined;
const edgeRow = (id: string) => db.prepare('SELECT * FROM flow_edges WHERE id = ?').get(id) as EdgeRow | undefined;

// ───────── Access ─────────

interface GraphCtx {
  graphId: string;
  workspaceId: string;
  role: Role;
}

/** The graph's workspace and the user's role there; 404 if either is missing (no leaks), 403 below `min`. */
export function graphAccess(graphId: string, userId: string, min: Role = 'viewer'): GraphCtx {
  const g = db.prepare('SELECT workspace_id FROM flow_graphs WHERE id = ?').get(graphId) as { workspace_id: string } | undefined;
  if (!g) throw new HttpError(404, 'Graph not found');
  let role: Role;
  try {
    role = requireRole(g.workspace_id, userId, min);
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) throw new HttpError(404, 'Graph not found');
    throw e;
  }
  return { graphId, workspaceId: g.workspace_id, role };
}

function nodeAccess(nodeId: string, userId: string, min: Role): GraphCtx {
  const n = db.prepare('SELECT graph_id FROM flow_nodes WHERE id = ?').get(nodeId) as { graph_id: string } | undefined;
  if (!n) throw new HttpError(404, 'Node not found');
  try {
    return graphAccess(n.graph_id, userId, min);
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) throw new HttpError(404, 'Node not found');
    throw e;
  }
}

function edgeAccess(edgeId: string, userId: string, min: Role): GraphCtx {
  const r = db.prepare('SELECT graph_id FROM flow_edges WHERE id = ?').get(edgeId) as { graph_id: string } | undefined;
  if (!r) throw new HttpError(404, 'Relationship not found');
  try {
    return graphAccess(r.graph_id, userId, min);
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) throw new HttpError(404, 'Relationship not found');
    throw e;
  }
}

// ───────── Versions and events ─────────

function versionOf(graphId: string): FlowVersion {
  const r = db.prepare('SELECT version, layout_version FROM flow_graphs WHERE id = ?').get(graphId) as { version: number; layout_version: number };
  return { version: r.version, layoutVersion: r.layout_version };
}

function checkExpected(graphId: string, expected: number | undefined) {
  if (expected === undefined) return;
  const { version } = versionOf(graphId);
  if (version !== expected) throw new HttpError(409, `The graph changed (version ${version}, expected ${expected}). Reload it and try again.`, 'version_conflict');
}

function bump(graphId: string) {
  db.prepare('UPDATE flow_graphs SET version = version + 1, updated_at = ? WHERE id = ?').run(now(), graphId);
}

function announce(ctx: GraphCtx, deleted?: { version: number; layoutVersion: number }) {
  const v = deleted ?? versionOf(ctx.graphId);
  publish({ type: 'flow', workspaceId: ctx.workspaceId, graphId: ctx.graphId, version: v.version, layoutVersion: v.layoutVersion, ...(deleted ? { deleted: true as const } : {}) });
}

/** Run `fn` as one write transaction on a graph (after expectedVersion), then publish if it changed anything. */
function write<T>(userId: string, ctx: GraphCtx, expectedVersion: number | undefined, fn: (w: WriteCtx) => T): T {
  const out = db.transaction(() => {
    checkExpected(ctx.graphId, expectedVersion);
    const w: WriteCtx = { ...ctx, userId, refs: new Map(), changed: false };
    return { value: fn(w), changed: w.changed };
  });
  return finish(ctx, out());
}
function finish<T>(ctx: GraphCtx, r: { value: T; changed: boolean }): T {
  if (r.changed) announce(ctx);
  return r.value;
}

// ───────── Graphs ─────────

/** Graphs in one workspace, or in every workspace the user belongs to. */
export function listGraphs(userId: string, workspaceId?: string): FlowGraph[] {
  if (workspaceId) {
    requireRole(workspaceId, userId, 'viewer');
    return (db.prepare(`${GRAPH_SELECT} WHERE g.workspace_id = ? ORDER BY g.name COLLATE NOCASE, g.created_at`).all(workspaceId) as GraphRow[]).map(toGraph);
  }
  return (
    db
      .prepare(`${GRAPH_SELECT} JOIN workspace_members m ON m.workspace_id = g.workspace_id AND m.user_id = ? ORDER BY g.name COLLATE NOCASE, g.created_at`)
      .all(userId) as GraphRow[]
  ).map(toGraph);
}

export function createGraph(userId: string, workspaceId: string, input: unknown): FlowGraph {
  requireRole(workspaceId, userId, 'member');
  const data = parse(graphCreateZ, input);
  if (data.id) {
    const existing = db.prepare('SELECT workspace_id FROM flow_graphs WHERE id = ?').get(data.id) as { workspace_id: string } | undefined;
    if (existing) {
      if (existing.workspace_id !== workspaceId) throw new HttpError(409, 'Graph id already used');
      return toGraph(graphRow(data.id)!);
    }
  }
  const id = data.id ?? newId();
  const ts = now();
  db.prepare(
    `INSERT INTO flow_graphs (id, workspace_id, name, description, created_by, created_at, updated_at, version, layout_version)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1)`,
  ).run(id, workspaceId, data.name, data.description ?? '', userId, ts, ts);
  announce({ graphId: id, workspaceId, role: 'member' });
  return toGraph(graphRow(id)!);
}

/** The whole graph: nodes, edges and saved layout. */
export function getGraph(userId: string, graphId: string): FlowGraphFull {
  graphAccess(graphId, userId, 'viewer');
  const read = db.transaction(() => ({
    graph: toGraph(graphRow(graphId)!),
    nodes: (db.prepare('SELECT * FROM flow_nodes WHERE graph_id = ? ORDER BY created_at, id').all(graphId) as NodeRow[]).map(toNode),
    edges: (db.prepare('SELECT * FROM flow_edges WHERE graph_id = ? ORDER BY created_at, id').all(graphId) as EdgeRow[]).map(toEdge),
    layout: (db.prepare('SELECT node_id, x, y, style FROM flow_layout WHERE graph_id = ?').all(graphId) as { node_id: string; x: number; y: number; style: string }[]).map(
      (r): FlowLayout => {
        const style = json<Record<string, unknown>>(r.style, {});
        return { nodeId: r.node_id, x: r.x, y: r.y, ...(Object.keys(style).length ? { style } : {}) };
      },
    ),
    groups: groupsOf(graphId),
    groupDirection: directionOf(graphId),
    ...gridOf(graphId),
  }));
  return read();
}

export function getGraphVersion(userId: string, graphId: string): FlowVersion {
  graphAccess(graphId, userId, 'viewer');
  return versionOf(graphId);
}

export function updateGraph(userId: string, graphId: string, input: unknown): FlowGraph {
  const ctx = graphAccess(graphId, userId, 'member');
  const data = parse(graphPatchZ, input);
  write(userId, ctx, data.expectedVersion, (w) => {
    if (data.name !== undefined) db.prepare('UPDATE flow_graphs SET name = ? WHERE id = ?').run(data.name, graphId);
    if (data.description !== undefined) db.prepare('UPDATE flow_graphs SET description = ? WHERE id = ?').run(data.description, graphId);
    if (data.name !== undefined || data.description !== undefined) {
      bump(graphId);
      w.changed = true;
    }
  });
  return toGraph(graphRow(graphId)!);
}

/** Deletes the graph with all its nodes, edges and layout (no Trash in v1). */
export function deleteGraph(userId: string, graphId: string, expectedVersion?: number): void {
  const ctx = graphAccess(graphId, userId, 'member');
  const v = db.transaction(() => {
    checkExpected(graphId, parse(expectedVersionZ, expectedVersion));
    const before = versionOf(graphId);
    db.prepare('DELETE FROM flow_graphs WHERE id = ?').run(graphId);
    return { version: before.version + 1, layoutVersion: before.layoutVersion };
  })();
  announce(ctx, v);
}

// ───────── Ops (inside a write transaction) ─────────

interface WriteCtx extends GraphCtx {
  userId: string;
  /** "$ref" → real id, for batches. */
  refs: Map<string, string>;
  /** Set when something was written (the version is then bumped once). */
  changed: boolean;
}

/** An id that may be a "$ref" to something created earlier in this batch. */
function resolve(w: WriteCtx, id: string): string {
  if (!id.startsWith('$')) return id;
  const real = w.refs.get(id);
  if (!real) throw new HttpError(400, `Unknown ref ${id} (refs must be created by an earlier op in the same batch)`);
  return real;
}

function nodeInGraph(w: WriteCtx, id: string, what: string): NodeRow {
  const n = nodeRow(id);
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
function checkParent(w: WriteCtx, nodeId: string, parentId: string | null) {
  if (!parentId) return;
  if (parentId === nodeId) throw new HttpError(400, 'A node cannot be its own parent');
  nodeInGraph(w, parentId, 'Parent');
  const up = db.prepare('SELECT parent_id FROM flow_nodes WHERE id = ?');
  let cur: string | null = parentId;
  for (let i = 0; cur && i <= FLOW_LIMITS.nodesPerGraph; i++) {
    if (cur === nodeId) throw new HttpError(400, 'That parent would make a cycle (a node cannot be inside its own descendant)');
    cur = (up.get(cur) as { parent_id: string | null } | undefined)?.parent_id ?? null;
  }
}

function count(table: 'flow_nodes' | 'flow_edges', graphId: string): number {
  return (db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE graph_id = ?`).get(graphId) as { c: number }).c;
}

function opCreateNode(w: WriteCtx, input: NodeCreate, ref?: string): string {
  if (ref && w.refs.has(ref)) throw new HttpError(400, `ref ${ref} is used twice`);
  if (input.id) {
    const existing = db.prepare('SELECT graph_id FROM flow_nodes WHERE id = ?').get(input.id) as { graph_id: string } | undefined;
    if (existing) {
      // Retrying a create with the same client id is idempotent.
      if (existing.graph_id !== w.graphId) throw new HttpError(409, 'Node id already used');
      if (ref) w.refs.set(ref, input.id);
      return input.id;
    }
  }
  if (count('flow_nodes', w.graphId) >= FLOW_LIMITS.nodesPerGraph) throw new HttpError(400, `A graph can have at most ${FLOW_LIMITS.nodesPerGraph} nodes`);
  const id = input.id ?? newId();
  const customType = typePair(input.type, input.customType, true);
  const parentId = input.parentId ? resolve(w, input.parentId) : null;
  checkParent(w, id, parentId);
  const ts = now();
  db.prepare(
    `INSERT INTO flow_nodes (id, graph_id, name, description, type, custom_type, status, metadata, links, parent_id, created_at, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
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
  );
  if (ref) w.refs.set(ref, id);
  w.changed = true;
  return id;
}

function opUpdateNode(w: WriteCtx, rawId: string, patch: NodePatch): string {
  const id = resolve(w, rawId);
  const cur = nodeInGraph(w, id, 'Node');
  const type = patch.type ?? cur.type;
  const customType = typePair(type, patch.customType !== undefined ? patch.customType : patch.type && patch.type !== 'custom' ? null : cur.custom_type, patch.customType !== undefined);
  let parentId = cur.parent_id;
  if (patch.parentId !== undefined) {
    parentId = patch.parentId === null ? null : resolve(w, patch.parentId);
    checkParent(w, id, parentId);
  }
  db.prepare(
    `UPDATE flow_nodes SET name = ?, description = ?, type = ?, custom_type = ?, status = ?, metadata = ?, links = ?, parent_id = ?,
       updated_at = ?, updated_by = ? WHERE id = ?`,
  ).run(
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
  );
  w.changed = true;
  return id;
}

/** Deletes the node; its edges and layout cascade, its children move up to no parent. */
function opDeleteNode(w: WriteCtx, rawId: string): string {
  const id = resolve(w, rawId);
  nodeInGraph(w, id, 'Node');
  db.prepare('DELETE FROM flow_nodes WHERE id = ?').run(id);
  w.changed = true;
  return id;
}

function opCreateEdge(w: WriteCtx, input: EdgeCreate, ref?: string): string {
  if (ref && w.refs.has(ref)) throw new HttpError(400, `ref ${ref} is used twice`);
  if (input.id) {
    const existing = db.prepare('SELECT graph_id FROM flow_edges WHERE id = ?').get(input.id) as { graph_id: string } | undefined;
    if (existing) {
      if (existing.graph_id !== w.graphId) throw new HttpError(409, 'Relationship id already used');
      if (ref) w.refs.set(ref, input.id);
      return input.id;
    }
  }
  if (count('flow_edges', w.graphId) >= FLOW_LIMITS.edgesPerGraph) throw new HttpError(400, `A graph can have at most ${FLOW_LIMITS.edgesPerGraph} relationships`);
  const sourceId = resolve(w, input.sourceId);
  const targetId = resolve(w, input.targetId);
  nodeInGraph(w, sourceId, 'Source');
  nodeInGraph(w, targetId, 'Target');
  const customType = typePair(input.type, input.customType, true);
  const id = input.id ?? newId();
  const ts = now();
  db.prepare(
    `INSERT INTO flow_edges (id, graph_id, source_id, target_id, type, custom_type, label, description, metadata, status, created_at, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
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
  );
  if (ref) w.refs.set(ref, id);
  w.changed = true;
  return id;
}

function edgeInGraph(w: WriteCtx, id: string): EdgeRow {
  const e = edgeRow(id);
  if (!e || e.graph_id !== w.graphId) throw new HttpError(400, `Relationship ${id} is not in this graph`);
  return e;
}

function opUpdateEdge(w: WriteCtx, rawId: string, patch: EdgePatch): string {
  const id = resolve(w, rawId);
  const cur = edgeInGraph(w, id);
  const type = patch.type ?? cur.type;
  const customType = typePair(type, patch.customType !== undefined ? patch.customType : patch.type && patch.type !== 'custom' ? null : cur.custom_type, patch.customType !== undefined);
  const sourceId = patch.sourceId !== undefined ? resolve(w, patch.sourceId) : cur.source_id;
  const targetId = patch.targetId !== undefined ? resolve(w, patch.targetId) : cur.target_id;
  if (patch.sourceId !== undefined) nodeInGraph(w, sourceId, 'Source');
  if (patch.targetId !== undefined) nodeInGraph(w, targetId, 'Target');
  db.prepare(
    `UPDATE flow_edges SET source_id = ?, target_id = ?, type = ?, custom_type = ?, label = ?, description = ?, metadata = ?, status = ?,
       updated_at = ?, updated_by = ? WHERE id = ?`,
  ).run(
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
  );
  w.changed = true;
  return id;
}

function opDeleteEdge(w: WriteCtx, rawId: string): string {
  const id = resolve(w, rawId);
  edgeInGraph(w, id);
  db.prepare('DELETE FROM flow_edges WHERE id = ?').run(id);
  w.changed = true;
  return id;
}

function applyOp(w: WriteCtx, op: Op): string {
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
function single(userId: string, ctx: GraphCtx, expectedVersion: unknown, fn: (w: WriteCtx) => string): string {
  const ev = parse(expectedVersionZ, expectedVersion);
  const out = db.transaction(() => {
    checkExpected(ctx.graphId, ev);
    const w: WriteCtx = { ...ctx, userId, refs: new Map(), changed: false };
    const id = fn(w);
    if (w.changed) bump(ctx.graphId);
    return { value: id, changed: w.changed };
  })();
  return finish(ctx, out);
}

// ───────── Nodes ─────────

export function getNode(userId: string, nodeId: string): FlowNode {
  nodeAccess(nodeId, userId, 'viewer');
  return toNode(nodeRow(nodeId)!);
}

export function createNode(userId: string, graphId: string, input: unknown, expectedVersion?: unknown): FlowNode {
  const ctx = graphAccess(graphId, userId, 'member');
  const data = parse(nodeCreateZ, input);
  if (data.parentId?.startsWith('$')) throw new HttpError(400, 'parentId: refs are only for batches');
  return toNode(nodeRow(single(userId, ctx, expectedVersion, (w) => opCreateNode(w, data)))!);
}

export function updateNode(userId: string, nodeId: string, patch: unknown, expectedVersion?: unknown): FlowNode {
  const ctx = nodeAccess(nodeId, userId, 'member');
  const data = parse(nodePatchZ, patch);
  return toNode(nodeRow(single(userId, ctx, expectedVersion, (w) => opUpdateNode(w, nodeId, data)))!);
}

export function deleteNode(userId: string, nodeId: string, expectedVersion?: unknown): void {
  const ctx = nodeAccess(nodeId, userId, 'member');
  single(userId, ctx, expectedVersion, (w) => opDeleteNode(w, nodeId));
}

// ───────── Edges ─────────

export function getEdge(userId: string, edgeId: string): FlowEdge {
  edgeAccess(edgeId, userId, 'viewer');
  return toEdge(edgeRow(edgeId)!);
}

export function createEdge(userId: string, graphId: string, input: unknown, expectedVersion?: unknown): FlowEdge {
  const ctx = graphAccess(graphId, userId, 'member');
  const data = parse(edgeCreateZ, input);
  if (data.sourceId.startsWith('$') || data.targetId.startsWith('$')) throw new HttpError(400, 'refs are only for batches');
  return toEdge(edgeRow(single(userId, ctx, expectedVersion, (w) => opCreateEdge(w, data)))!);
}

export function updateEdge(userId: string, edgeId: string, patch: unknown, expectedVersion?: unknown): FlowEdge {
  const ctx = edgeAccess(edgeId, userId, 'member');
  const data = parse(edgePatchZ, patch);
  return toEdge(edgeRow(single(userId, ctx, expectedVersion, (w) => opUpdateEdge(w, edgeId, data)))!);
}

export function deleteEdge(userId: string, edgeId: string, expectedVersion?: unknown): void {
  const ctx = edgeAccess(edgeId, userId, 'member');
  single(userId, ctx, expectedVersion, (w) => opDeleteEdge(w, edgeId));
}

// ───────── Batch ─────────

/**
 * Several ops as ONE transaction: in order, all or nothing. A failing op rolls everything back and throws
 * FlowBatchError (400, with opIndex). New nodes/edges may carry `ref: "$name"`; later ops may use "$name"
 * wherever a node or edge id goes. The version is bumped once.
 */
export function batch(userId: string, graphId: string, rawOps: unknown, expectedVersion?: unknown): FlowBatchResult {
  const ctx = graphAccess(graphId, userId, 'member');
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
  const out = db.transaction(() => {
    checkExpected(graphId, ev);
    const w: WriteCtx = { ...ctx, userId, refs: new Map(), changed: false };
    const results: FlowBatchResult['results'] = [];
    ops.forEach((op, i) => {
      try {
        results.push({ op: op.op, id: applyOp(w, op) });
      } catch (e) {
        if (e instanceof HttpError) throw new FlowBatchError(`op ${i} (${op.op}): ${e.message}`, i);
        throw e;
      }
    });
    if (w.changed) bump(graphId);
    return { value: { results, refs: Object.fromEntries(w.refs) }, changed: w.changed };
  })();
  finish(ctx, out);
  return { version: versionOf(graphId).version, refs: out.value.refs, results: out.value.results };
}

// ───────── Layout (positions people dragged; agents pin positions through setGroups) ─────────

/** Upserts positions (and removes `remove`); bumps only layoutVersion. Unknown node ids are a 400. */
export function saveLayout(userId: string, graphId: string, input: unknown): { layoutVersion: number } {
  const ctx = graphAccess(graphId, userId, 'member');
  const data = parse(layoutZ, input);
  db.transaction(() => {
    const inGraph = db.prepare('SELECT 1 FROM flow_nodes WHERE id = ? AND graph_id = ?');
    const upsert = db.prepare(
      `INSERT INTO flow_layout (graph_id, node_id, x, y, style) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (graph_id, node_id) DO UPDATE SET x = excluded.x, y = excluded.y, style = COALESCE(?, style)`,
    );
    for (const p of data.positions) {
      if (!inGraph.get(p.nodeId, graphId)) throw new HttpError(400, `Node ${p.nodeId} is not in this graph`);
      const style = p.style === undefined ? null : JSON.stringify(p.style);
      upsert.run(graphId, p.nodeId, p.x, p.y, style ?? '{}', style);
    }
    const del = db.prepare('DELETE FROM flow_layout WHERE graph_id = ? AND node_id = ?');
    for (const id of data.remove ?? []) del.run(graphId, id);
    db.prepare('UPDATE flow_graphs SET layout_version = layout_version + 1 WHERE id = ?').run(graphId);
  })();
  announce(ctx);
  return { layoutVersion: versionOf(graphId).layoutVersion };
}

// ───────── Groups (semantic; docs/flow/DESIGN.md §Groups) ─────────

const nodeIdZ = z.string().min(1).max(80);
const coordZ = z.number().finite().min(-FLOW_LIMITS.coordinate).max(FLOW_LIMITS.coordinate);
const groupNameZ = z.string().trim().max(FLOW_LIMITS.groupName, `group name is longer than ${FLOW_LIMITS.groupName} characters`);
const groupsZ = z
  .object({
    groups: z
      .array(
        z
          .object({
            id: z.string().min(1).max(80).optional(),
            name: groupNameZ.default(''),
            description: descriptionZ.default(''),
            nodeIds: z.array(nodeIdZ).max(FLOW_LIMITS.nodesPerGraph),
          })
          .strict(),
      )
      .max(FLOW_LIMITS.groups, `at most ${FLOW_LIMITS.groups} groups`)
      .optional(),
    direction: z.enum(FLOW_GROUP_DIRECTIONS as [FlowGroupDirection, ...FlowGroupDirection[]]).optional(),
    snapToGrid: z.boolean().optional(),
    gridSize: z.union([z.literal(8), z.literal(16), z.literal(24), z.literal(32)]).optional(),
    positions: z.array(z.object({ nodeId: nodeIdZ, x: coordZ, y: coordZ }).strict()).max(FLOW_LIMITS.nodesPerGraph).default([]),
    keepManualPositions: z.boolean().default(false),
    expectedVersion: z.number().int().optional(),
  })
  .strict();
const groupPatchZ = z.object({ name: groupNameZ.optional(), description: descriptionZ.optional(), expectedVersion: z.number().int().optional() }).strict();

/** The graph's non-empty groups in reading order, members in order. */
function groupsOf(graphId: string): FlowGroup[] {
  const groups = db.prepare('SELECT id, name, description FROM flow_groups WHERE graph_id = ? ORDER BY position, created_at, id').all(graphId) as {
    id: string;
    name: string;
    description: string;
  }[];
  const members = db
    .prepare('SELECT id, group_id FROM flow_nodes WHERE graph_id = ? AND group_id IS NOT NULL ORDER BY group_pos, created_at, id')
    .all(graphId) as { id: string; group_id: string }[];
  const by = new Map<string, string[]>();
  for (const m of members) by.set(m.group_id, [...(by.get(m.group_id) ?? []), m.id]);
  return groups.filter((g) => by.has(g.id)).map((g) => ({ id: g.id, name: g.name, description: g.description, nodeIds: by.get(g.id)! }));
}
const directionOf = (graphId: string) =>
  (db.prepare('SELECT group_direction FROM flow_graphs WHERE id = ?').get(graphId) as { group_direction: FlowGroupDirection }).group_direction;
const gridOf = (graphId: string): { snapToGrid: boolean; gridSize: FlowGridSize } => {
  const r = db.prepare('SELECT snap_to_grid, grid_size FROM flow_graphs WHERE id = ?').get(graphId) as { snap_to_grid: number; grid_size: number };
  return { snapToGrid: !!r.snap_to_grid, gridSize: r.grid_size as FlowGridSize };
};
const sameGroups = (a: FlowGroup[], b: FlowGroup[]) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Set the groups: the flow_arrange tool, PUT /flow/graphs/:gid/groups, and the web client after it infers groups
 * from where people dropped nodes. `groups` replaces them all, in order: an entry keeps an existing group when its
 * id (or, without an id, its name) matches; other existing groups go; nodes in no entry become ungrouped. Each node
 * id must be in the graph and in at most one entry; names are unique. Groups bump `version` (when they changed);
 * direction, positions and dropped manual positions bump `layoutVersion`.
 */
export function setGroups(userId: string, graphId: string, input: unknown): FlowGroupsResult {
  const ctx = graphAccess(graphId, userId, 'member');
  const data = parse(groupsZ, input);
  if (data.groups === undefined && data.direction === undefined && data.snapToGrid === undefined && data.gridSize === undefined && !data.positions.length)
    throw new HttpError(400, 'Give groups, direction, snapToGrid, gridSize and/or positions', 'invalid');
  const changed = db.transaction(() => {
    checkExpected(graphId, data.expectedVersion);
    const ids = new Set((db.prepare('SELECT id FROM flow_nodes WHERE graph_id = ?').all(graphId) as { id: string }[]).map((n) => n.id));
    const known = (id: string, where: string) => {
      if (!ids.has(id)) throw new HttpError(400, `${where}: ${id} is not a node in this graph`, 'invalid');
    };
    let semantic = false;
    let layout = false;
    const grouped = new Set<string>();
    if (data.groups) {
      const existing = db.prepare('SELECT id, name FROM flow_groups WHERE graph_id = ?').all(graphId) as { id: string; name: string }[];
      const byId = new Set(existing.map((g) => g.id));
      const byName = new Map(existing.filter((g) => g.name.trim()).map((g) => [g.name.trim().toLowerCase(), g.id]));
      const where = new Map<string, string>();
      const names = new Set<string>();
      const used = new Set<string>();
      const plan: { id: string | null; name: string; description: string; nodeIds: string[] }[] = [];
      for (const [i, g] of data.groups.entries()) {
        const label = `groups.${i}${g.name ? ` (${g.name})` : ''}`;
        const key = g.name.toLowerCase();
        if (key) {
          if (names.has(key)) throw new HttpError(400, `${label}: there is already a group named "${g.name}"`, 'invalid');
          names.add(key);
        }
        if (g.id !== undefined && !byId.has(g.id)) throw new HttpError(400, `${label}: ${g.id} is not a group in this graph`, 'invalid');
        let keep = g.id ?? null;
        if (!keep && key && byName.has(key) && !used.has(byName.get(key)!)) keep = byName.get(key)!;
        if (keep) {
          if (used.has(keep)) throw new HttpError(400, `${label}: group ${keep} is listed twice`, 'invalid');
          used.add(keep);
        }
        for (const id of g.nodeIds) {
          known(id, label);
          const other = where.get(id);
          if (other !== undefined) throw new HttpError(400, `${label}: node ${id} is already in ${other}`, 'invalid');
          where.set(id, g.name ? `group "${g.name}"` : `groups.${i}`);
          grouped.add(id);
        }
        plan.push({ id: keep, name: g.name, description: g.description, nodeIds: g.nodeIds });
      }
      const before = groupsOf(graphId);
      const ts = now();
      db.prepare('UPDATE flow_nodes SET group_id = NULL, group_pos = 0 WHERE graph_id = ?').run(graphId);
      const del = db.prepare('DELETE FROM flow_groups WHERE id = ?');
      for (const g of existing) if (!used.has(g.id)) del.run(g.id);
      const ins = db.prepare('INSERT INTO flow_groups (id, graph_id, name, description, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
      const upd = db.prepare('UPDATE flow_groups SET name = ?, description = ?, position = ?, updated_at = ? WHERE id = ?');
      const member = db.prepare('UPDATE flow_nodes SET group_id = ?, group_pos = ? WHERE id = ?');
      for (const [pos, g] of plan.entries()) {
        const gid = g.id ?? newId();
        if (g.id) upd.run(g.name, g.description, pos, ts, gid);
        else ins.run(gid, graphId, g.name, g.description, pos, ts, ts);
        g.nodeIds.forEach((nid, i) => member.run(gid, i, nid));
      }
      // A group with no members is not kept.
      db.prepare('DELETE FROM flow_groups WHERE graph_id = ? AND id NOT IN (SELECT group_id FROM flow_nodes WHERE graph_id = ? AND group_id IS NOT NULL)').run(
        graphId,
        graphId,
      );
      semantic = !sameGroups(before, groupsOf(graphId));
      if (semantic) bump(graphId);
    }
    if (data.direction !== undefined && data.direction !== directionOf(graphId)) {
      db.prepare('UPDATE flow_graphs SET group_direction = ? WHERE id = ?').run(data.direction, graphId);
      layout = true;
    }
    if (data.snapToGrid !== undefined || data.gridSize !== undefined) {
      const cur = db.prepare('SELECT snap_to_grid, grid_size FROM flow_graphs WHERE id = ?').get(graphId) as { snap_to_grid: number; grid_size: number };
      const snap = data.snapToGrid === undefined ? cur.snap_to_grid : data.snapToGrid ? 1 : 0;
      const size = data.gridSize ?? cur.grid_size;
      if (snap !== cur.snap_to_grid || size !== cur.grid_size) {
        db.prepare('UPDATE flow_graphs SET snap_to_grid = ?, grid_size = ? WHERE id = ?').run(snap, size, graphId);
        layout = true;
      }
    }
    const pinned = new Set<string>();
    const upsert = db.prepare(
      `INSERT INTO flow_layout (graph_id, node_id, x, y, style) VALUES (?, ?, ?, ?, '{}')
       ON CONFLICT (graph_id, node_id) DO UPDATE SET x = excluded.x, y = excluded.y`,
    );
    for (const [i, p] of data.positions.entries()) {
      known(p.nodeId, `positions.${i}`);
      if (pinned.has(p.nodeId)) throw new HttpError(400, `positions.${i}: node ${p.nodeId} has more than one position`, 'invalid');
      pinned.add(p.nodeId);
      upsert.run(graphId, p.nodeId, Math.round(p.x), Math.round(p.y));
      layout = true;
    }
    if (!data.keepManualPositions) {
      const drop = db.prepare('DELETE FROM flow_layout WHERE graph_id = ? AND node_id = ?');
      for (const id of grouped) if (!pinned.has(id) && drop.run(graphId, id).changes) layout = true;
    }
    if (layout) db.prepare('UPDATE flow_graphs SET layout_version = layout_version + 1 WHERE id = ?').run(graphId);
    return semantic || layout;
  })();
  if (changed) announce(ctx);
  const groups = groupsOf(graphId);
  const inGroup = new Set(groups.flatMap((g) => g.nodeIds));
  const all = (db.prepare('SELECT id FROM flow_nodes WHERE graph_id = ? ORDER BY created_at, id').all(graphId) as { id: string }[]).map((n) => n.id);
  return { ...versionOf(graphId), groups, ungroupedNodeIds: all.filter((id) => !inGroup.has(id)) };
}

/** Rename a group or change its description (PATCH /flow/groups/:id). An empty name means unnamed. */
export function updateGroup(userId: string, groupId: string, input: unknown): FlowGroup {
  const g = db.prepare('SELECT graph_id FROM flow_groups WHERE id = ?').get(groupId) as { graph_id: string } | undefined;
  if (!g) throw new HttpError(404, 'Group not found');
  let ctx: GraphCtx;
  try {
    ctx = graphAccess(g.graph_id, userId, 'member');
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) throw new HttpError(404, 'Group not found');
    throw e;
  }
  const data = parse(groupPatchZ, input);
  write(userId, ctx, data.expectedVersion, (w) => {
    if (data.name) {
      const clash = db.prepare('SELECT 1 FROM flow_groups WHERE graph_id = ? AND id != ? AND lower(trim(name)) = lower(?)').get(g.graph_id, groupId, data.name);
      if (clash) throw new HttpError(400, `There is already a group named "${data.name}"`, 'invalid');
    }
    if (data.name === undefined && data.description === undefined) return;
    const cur = db.prepare('SELECT name, description FROM flow_groups WHERE id = ?').get(groupId) as { name: string; description: string };
    db.prepare('UPDATE flow_groups SET name = ?, description = ?, updated_at = ? WHERE id = ?').run(data.name ?? cur.name, data.description ?? cur.description, now(), groupId);
    bump(g.graph_id);
    w.changed = true;
  });
  const row = db.prepare('SELECT name, description FROM flow_groups WHERE id = ?').get(groupId) as { name: string; description: string };
  return { id: groupId, name: row.name, description: row.description, nodeIds: groupsOf(g.graph_id).find((x) => x.id === groupId)?.nodeIds ?? [] };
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
export function search(userId: string, input: unknown): FlowSearchHit[] {
  const p = parse(searchZ, input);
  if (p.workspaceId) requireRole(p.workspaceId, userId, 'viewer');
  if (p.graphId) graphAccess(p.graphId, userId, 'viewer');
  const args = { userId, q: like(p.q), ws: p.workspaceId ?? null, graph: p.graphId ?? null, type: p.type ?? null, status: p.status ?? null, limit: p.limit, offset: p.offset };
  const scope = `g.workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = @userId)
    AND (@ws IS NULL OR g.workspace_id = @ws) AND (@graph IS NULL OR g.id = @graph)`;
  const rows = db
    .prepare(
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
       ) ORDER BY kind DESC, name COLLATE NOCASE LIMIT @limit OFFSET @offset`,
    )
    .all(args) as (FlowSearchHit & { customType: string | null })[];
  return rows.map(({ customType, ...h }) => ({ ...h, type: h.type === 'custom' && customType ? customType : h.type }));
}

// ───────── Relationships and traversal ─────────

type Peer = FlowEdgeWithPeer['peer'];

/** A node with its incoming and/or outgoing edges, each with the node at the other end. */
export function relationships(userId: string, nodeId: string, direction: 'in' | 'out' | 'both' = 'both'): FlowRelationships {
  nodeAccess(nodeId, userId, 'viewer');
  const dir = parse(z.enum(['in', 'out', 'both']), direction);
  const node = toNode(nodeRow(nodeId)!);
  const peer = (id: string): Peer => {
    const n = nodeRow(id)!;
    return { id: n.id, name: n.name, type: n.type, customType: n.custom_type, status: n.status };
  };
  const edges = (col: 'source_id' | 'target_id', other: 'sourceId' | 'targetId') =>
    (db.prepare(`SELECT * FROM flow_edges WHERE ${col} = ? ORDER BY created_at, id`).all(nodeId) as EdgeRow[]).map(toEdge).map((e) => ({ ...e, peer: peer(e[other]) }));
  return {
    node,
    incoming: dir === 'out' ? [] : edges('target_id', 'sourceId'),
    outgoing: dir === 'in' ? [] : edges('source_id', 'targetId'),
  };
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
export function traverse(userId: string, nodeId: string, opts: unknown = {}): FlowTraversal {
  const ctx = nodeAccess(nodeId, userId, 'viewer');
  const o = parse(traverseZ, opts);
  const types = o.edgeTypes?.length ? new Set(o.edgeTypes) : null;
  const nodes = new Map((db.prepare('SELECT * FROM flow_nodes WHERE graph_id = ?').all(ctx.graphId) as NodeRow[]).map((r) => [r.id, r]));
  const allEdges = (db.prepare('SELECT * FROM flow_edges WHERE graph_id = ? ORDER BY created_at, id').all(ctx.graphId) as EdgeRow[]).filter(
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
