/**
 * Notivelo Flow: the shared contract between the server (server/flow/service.ts,
 * REST /api/.../flow/..., MCP flow_* tools) and the web client (src/flow/).
 * REST is camelCase; MCP is snake_case. See docs/flow/DESIGN.md.
 */
export type FlowNodeType = 'application'|'database'|'service'|'module'|'process'|'data_entity'|'custom';
export type FlowEdgeType = 'reads'|'writes'|'exports'|'imports'|'depends_on'|'contains'|'communicates_with'|'custom';
export type FlowStatus = 'planned'|'in_development'|'implemented'|'deprecated';
export interface FlowLink { label?: string; url: string }
export interface FlowGraph { id: string; workspaceId: string; name: string; description: string; version: number;
  layoutVersion: number; nodeCount: number; edgeCount: number; createdAt: string; updatedAt: string }
export interface FlowNode { id: string; graphId: string; name: string; description: string; type: FlowNodeType;
  customType: string | null; status: FlowStatus; metadata: Record<string, unknown>; links: FlowLink[];
  parentId: string | null; /** The node's group (FlowGroup.id) or null. */ groupId?: string | null; createdAt: string; updatedAt: string }
export interface FlowEdge { id: string; graphId: string; sourceId: string; targetId: string; type: FlowEdgeType;
  customType: string | null; label: string; description: string; metadata: Record<string, unknown>; status: FlowStatus;
  createdAt: string; updatedAt: string }
export interface FlowLayout { nodeId: string; x: number; y: number; style?: Record<string, unknown> }
export interface FlowGraphFull { graph: FlowGraph; nodes: FlowNode[]; edges: FlowEdge[]; layout: FlowLayout[];
  /** Groups in reading order, each with its members in order (see FlowGroup). Empty groups are left out. */
  groups: FlowGroup[]; groupDirection: FlowGroupDirection;
  /** Layout setting shared by everyone: snap dragged cards to a grid of `gridSize` px. */ snapToGrid: boolean; gridSize: FlowGridSize }
export type FlowNodeInput = Partial<Omit<FlowNode, 'graphId'|'createdAt'|'updatedAt'>> & { name: string; type: FlowNodeType };
export type FlowEdgeInput = Partial<Omit<FlowEdge, 'graphId'|'createdAt'|'updatedAt'>> & { sourceId: string; targetId: string; type: FlowEdgeType };
export type FlowOp =
  | { op: 'create_node'; ref?: string; node: FlowNodeInput }
  | { op: 'update_node'; id: string; patch: Partial<FlowNodeInput> }
  | { op: 'delete_node'; id: string }
  | { op: 'create_edge'; ref?: string; edge: FlowEdgeInput }
  | { op: 'update_edge'; id: string; patch: Partial<FlowEdgeInput> }
  | { op: 'delete_edge'; id: string };
export interface FlowBatchResult { version: number; refs: Record<string, string>; results: { op: string; id: string }[] }
export interface FlowSearchHit { kind: 'node'|'edge'; id: string; graphId: string; graphName: string; name: string; type: string; status: FlowStatus }

// ── Additions beyond the design contract (purely additive) ───────────────────

export const FLOW_NODE_TYPES: readonly FlowNodeType[] = ['application', 'database', 'service', 'module', 'process', 'data_entity', 'custom'];
export const FLOW_EDGE_TYPES: readonly FlowEdgeType[] = ['reads', 'writes', 'exports', 'imports', 'depends_on', 'contains', 'communicates_with', 'custom'];
export const FLOW_STATUSES: readonly FlowStatus[] = ['planned', 'in_development', 'implemented', 'deprecated'];
/** GET /flow/graphs/:gid/version */
export interface FlowVersion { version: number; layoutVersion: number }
/** GET /flow/nodes/:nid/relationships: each edge with the node at its other end. */
export type FlowEdgeWithPeer = FlowEdge & { peer: Pick<FlowNode, 'id' | 'name' | 'type' | 'customType' | 'status'> };
export interface FlowRelationships { node: FlowNode; incoming: FlowEdgeWithPeer[]; outgoing: FlowEdgeWithPeer[] }
/** GET /flow/nodes/:nid/traverse */
export interface FlowTraversal { nodes: (FlowNode & { depth: number })[]; edges: FlowEdge[] }

// ── Groups (docs/flow/DESIGN.md §Groups) ─────────────────────────────────────

/**
 * A named, ordered cluster of nodes: semantic graph data (agents read and set it; it bumps `version`). Drawn as
 * members sitting close together, aligned, with a faint name above; no boxes. Agents set groups with flow_arrange
 * (PUT /flow/graphs/:gid/groups); people make them by dragging nodes next to each other (the client infers them).
 */
export interface FlowGroup { id: string; name: string; description: string; nodeIds: string[] }
/** The way the groups read: left_to_right = groups are columns (members top to bottom); top_to_bottom = rows. */
export type FlowGroupDirection = 'left_to_right' | 'top_to_bottom';
/** Grid sizes the toolbar offers (px). */
export type FlowGridSize = 8 | 16 | 24 | 32;
export const FLOW_GRID_SIZES: readonly FlowGridSize[] = [8, 16, 24, 32];
export const FLOW_GRID_DEFAULT: FlowGridSize = 16;
export const FLOW_GROUP_DIRECTIONS: readonly FlowGroupDirection[] = ['left_to_right', 'top_to_bottom'];
/**
 * PUT /flow/graphs/:gid/groups: set the groups. `groups` (when given) replaces them all, in order; an entry with an
 * existing `id` (or the same name as an existing group) keeps that group. Nodes in no entry become ungrouped;
 * `groups: []` removes every group. `positions` pin exact x/y (layout). Unless keepManualPositions, positions people
 * dragged for the grouped nodes are dropped so the client places the clusters.
 */
export interface FlowGroupsInput { groups?: { id?: string; name?: string; description?: string; nodeIds: string[] }[];
  direction?: FlowGroupDirection; snapToGrid?: boolean; gridSize?: FlowGridSize; positions?: { nodeId: string; x: number; y: number }[]; keepManualPositions?: boolean; expectedVersion?: number }
export interface FlowGroupsResult { version: number; layoutVersion: number; groups: FlowGroup[]; ungroupedNodeIds: string[] }
/** PATCH /flow/groups/:id */
export interface FlowGroupPatch { name?: string; description?: string; expectedVersion?: number }

/** A group's name for reading: its name, or "Group N" (1-based, in reading order) when it has none. */
export const flowGroupLabel = (g: Pick<FlowGroup, 'name'>, index: number) => g.name.trim() || `Group ${index + 1}`;

/**
 * A short text outline of the graph in reading order, for agents (and anyone without the picture):
 *   Interfaces: Web app, iOS app → Core: API server, Sync → Data: SQLite
 *   Ungrouped: Backup job
 *   Relationships: Web app → API server (communicates_with "REST /api"); …
 */
export function flowOutline(full: Pick<FlowGraphFull, 'nodes' | 'edges' | 'groups'>, maxRelationships = 60): string {
  const name = new Map(full.nodes.map((n) => [n.id, n.name]));
  const order = new Map<string, number>();
  let k = 0;
  const groups = full.groups.filter((g) => g.nodeIds.some((id) => name.has(id)));
  for (const g of groups) for (const id of g.nodeIds) if (name.has(id)) order.set(id, k++);
  const ungrouped = full.nodes.filter((n) => !order.has(n.id));
  for (const n of ungrouped) order.set(n.id, k++);
  const lines: string[] = [];
  if (groups.length) lines.push(groups.map((g, i) => `${flowGroupLabel(g, i)}: ${g.nodeIds.filter((id) => name.has(id)).map((id) => name.get(id)).join(', ')}`).join(' → '));
  if (ungrouped.length) lines.push(`${groups.length ? 'Ungrouped' : 'Nodes'}: ${ungrouped.map((n) => n.name).join(', ')}`);
  const edges = full.edges.filter((e) => name.has(e.sourceId) && name.has(e.targetId));
  edges.sort((a, b) => order.get(a.sourceId)! - order.get(b.sourceId)! || order.get(a.targetId)! - order.get(b.targetId)!);
  if (edges.length) {
    const shown = edges.slice(0, maxRelationships).map((e) => {
      const t = e.type === 'custom' && e.customType ? e.customType : e.type;
      return `${name.get(e.sourceId)} → ${name.get(e.targetId)} (${t}${e.label ? ` "${e.label}"` : ''})`;
    });
    lines.push(`Relationships: ${shown.join('; ')}${edges.length > shown.length ? `; … and ${edges.length - shown.length} more` : ''}`);
  }
  return lines.join('\n');
}
