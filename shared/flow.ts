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
  parentId: string | null; createdAt: string; updatedAt: string }
export interface FlowEdge { id: string; graphId: string; sourceId: string; targetId: string; type: FlowEdgeType;
  customType: string | null; label: string; description: string; metadata: Record<string, unknown>; status: FlowStatus;
  createdAt: string; updatedAt: string }
export interface FlowLayout { nodeId: string; x: number; y: number; style?: Record<string, unknown> }
export interface FlowGraphFull { graph: FlowGraph; nodes: FlowNode[]; edges: FlowEdge[]; layout: FlowLayout[] }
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
