/**
 * Notivelo Flow: the shared contract between the server (server/flow/service.ts,
 * REST /api/.../flow/..., MCP flow_* tools) and the web client (src/flow/).
 * REST is camelCase; MCP is snake_case. See docs/flow/DESIGN.md.
 */
import type { QualityReport } from './flowQuality.ts';
export type { QualityReport } from './flowQuality.ts';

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
export interface FlowGraphFull { graph: FlowGraph; nodes: FlowNode[]; edges: FlowEdge[]; layout: FlowLayout[];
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

// ── Layout (docs/flow/DESIGN.md §Layout) ─────────────────────────────────────
// Where cards sit is for people only: it says nothing about the graph, and nothing is inferred from it.

/** Grid sizes the toolbar offers (px). */
export type FlowGridSize = 8 | 16 | 24 | 32;
export const FLOW_GRID_SIZES: readonly FlowGridSize[] = [8, 16, 24, 32];
export const FLOW_GRID_DEFAULT: FlowGridSize = 16;
/** Auto layout hints (shared/flowLayout.ts): `pin` lists nodes that keep their saved position. */
export interface FlowAutoLayoutInput {
  direction?: 'left_to_right' | 'top_to_bottom';
  sameLayer?: string[][];
  order?: string[][];
  relative?: { node: string; relation: 'left_of' | 'right_of' | 'above' | 'below' | 'aligned_with'; other: string }[];
  centre?: string;
  pin?: string[];
  spacing?: number;
  layerSpacing?: number;
  /** How tightly cards are packed (default compact). `spacing`/`layerSpacing` override it. */
  density?: FlowDensity;
  /** Wrap a long chain into several rows (or columns) to fit about this width:height (default 1.6, i.e. 16:10). */
  aspectRatio?: number;
  /** false: one long strip, no wrapping (default true). */
  wrap?: boolean;
}
export type FlowDensity = 'compact' | 'normal' | 'roomy';
export const FLOW_DENSITIES: readonly FlowDensity[] = ['compact', 'normal', 'roomy'];
/** PUT /flow/graphs/:gid/arrange (the flow_arrange tool): exactly one of positions, pattern, auto or clear. `sizes`
 *  (card sizes measured by the web app) and `resetSizes` (forget hand-made card sizes) go with auto. */
export interface FlowArrangeInput { positions?: { nodeId: string; x: number; y: number }[]; pattern?: 'row' | 'column' | 'grid' | 'circle';
  nodeIds?: string[]; centreNodeId?: string; radius?: number; origin?: { x: number; y: number }; spacing?: number; columns?: number; clear?: boolean;
  auto?: FlowAutoLayoutInput; sizes?: Record<string, { w: number; h: number }>; resetSizes?: boolean; expectedVersion?: number }
export interface FlowArrangeResult { version: number; layoutVersion: number; positions: { nodeId: string; x: number; y: number }[]; cleared: boolean;
  /** Auto hints the result doesn't meet. */ unmet?: string[]; quality: QualityReport;
  /** History: the revision this arrange recorded, and the one holding the layout before it (restore it to undo). */
  revisionId?: number; undoRevisionId?: number | null }

// ── History (server/flow/history.ts; docs/flow/DESIGN.md §History) ───────────

export type FlowRevisionKind = 'base' | 'created' | 'edit' | 'batch' | 'layout' | 'arrange' | 'graph' | 'undo' | 'redo' | 'restore';
export interface FlowActorInfo {
  /** 'user': a person in the app (or the REST API); 'agent': an AI app through the connector (MCP). */
  kind: 'user' | 'agent';
  userId: string | null;
  /** The person's name (for an agent: whose account it acted for). */
  name: string | null;
  /** The AI app's name, for agents. */
  client: string | null;
}
export interface FlowRevision {
  id: number;
  createdAt: string;
  kind: FlowRevisionKind;
  summary: string;
  actor: FlowActorInfo;
  /** undo / redo / restore: the revision acted on. */
  targetId: number | null;
  version: number;
  layoutVersion: number;
  /** The graph is in this revision's state now (the newest revision). */
  current: boolean;
}
/** What Undo or Redo would do now: put back the state of `restoresId`, taking back (or redoing) `revision`. */
export interface FlowUndoStep { revision: FlowRevision; restoresId: number; mine: boolean }
/** GET /flow/graphs/:gid/history */
export interface FlowHistory { revisions: FlowRevision[]; undo: FlowUndoStep | null; redo: FlowUndoStep | null; canRestore: boolean }
/** POST …/undo, …/redo, …/history/:rid/restore */
export interface FlowRestoreResult { revision: FlowRevision; version: number; layoutVersion: number; summary: string }
/** PUT /flow/graphs/:gid/layout: positions (with optional card size style) and the shared grid settings. */
export interface FlowLayoutInput { positions?: FlowLayout[]; remove?: string[]; snapToGrid?: boolean; gridSize?: FlowGridSize }
