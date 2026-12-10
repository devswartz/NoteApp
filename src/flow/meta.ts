// Labels, icons and colours for Flow's node types, relationship types and statuses.
import type { FlowEdgeType, FlowNodeType, FlowStatus } from '../../shared/flow.ts';
export { NODE_TYPE_LABEL, EDGE_TYPE_LABEL, EDGE_COLOR, NODE_COLOR, nodeTypeName, edgeTypeName } from '../../shared/flowMeta.ts';

export const NODE_TYPES: FlowNodeType[] = ['application', 'service', 'module', 'database', 'data_entity', 'process', 'custom'];
export const EDGE_TYPES: FlowEdgeType[] = ['depends_on', 'communicates_with', 'reads', 'writes', 'imports', 'exports', 'contains', 'custom'];
export const STATUSES: FlowStatus[] = ['planned', 'in_development', 'implemented', 'deprecated'];

export const STATUS_LABEL: Record<FlowStatus, string> = {
  planned: 'Planned',
  in_development: 'In development',
  implemented: 'Implemented',
  deprecated: 'Deprecated',
};

/** Selected node: outgoing relationships get one tint, incoming the other. */
export const OUT_COLOR = '#4f7cff';
export const IN_COLOR = '#f2a20c';

export const STATUS_DOT: Record<FlowStatus, string> = {
  planned: 'var(--text-muted)',
  in_development: 'var(--warn)',
  implemented: 'var(--success)',
  deprecated: 'var(--danger)',
};
