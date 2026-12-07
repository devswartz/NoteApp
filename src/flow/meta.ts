// Labels, icons and colours for Flow's node types, relationship types and statuses.
import type { FlowEdgeType, FlowNodeType, FlowStatus } from '../../shared/flow.ts';

export const NODE_TYPES: FlowNodeType[] = ['application', 'service', 'module', 'database', 'data_entity', 'process', 'custom'];
export const EDGE_TYPES: FlowEdgeType[] = ['depends_on', 'communicates_with', 'reads', 'writes', 'imports', 'exports', 'contains', 'custom'];
export const STATUSES: FlowStatus[] = ['planned', 'in_development', 'implemented', 'deprecated'];

export const NODE_TYPE_LABEL: Record<FlowNodeType, string> = {
  application: 'Application',
  service: 'Service',
  module: 'Module',
  database: 'Database',
  data_entity: 'Data entity',
  process: 'Process',
  custom: 'Custom',
};

export const EDGE_TYPE_LABEL: Record<FlowEdgeType, string> = {
  depends_on: 'Depends on',
  communicates_with: 'Communicates with',
  reads: 'Reads',
  writes: 'Writes',
  imports: 'Imports',
  exports: 'Exports',
  contains: 'Contains',
  custom: 'Custom',
};

export const STATUS_LABEL: Record<FlowStatus, string> = {
  planned: 'Planned',
  in_development: 'In development',
  implemented: 'Implemented',
  deprecated: 'Deprecated',
};

/** Mid-tone colours that read on both the light and the dark canvas. */
export const EDGE_COLOR: Record<FlowEdgeType, string> = {
  depends_on: '#7c8aa5',
  communicates_with: '#16a34a',
  reads: '#2f7de1',
  writes: '#ea6a1e',
  imports: '#0d9488',
  exports: '#9b51e0',
  contains: '#a1a1aa',
  custom: '#d6407f',
};

/** Selected node: outgoing relationships get one tint, incoming the other. */
export const OUT_COLOR = '#4f7cff';
export const IN_COLOR = '#f2a20c';

export const NODE_COLOR: Record<FlowNodeType, string> = {
  application: '#6366f1',
  service: '#0ea5e9',
  module: '#8b5cf6',
  database: '#f59e0b',
  data_entity: '#14b8a6',
  process: '#ec4899',
  custom: '#64748b',
};

export const STATUS_DOT: Record<FlowStatus, string> = {
  planned: 'var(--text-muted)',
  in_development: 'var(--warn)',
  implemented: 'var(--success)',
  deprecated: 'var(--danger)',
};

export const nodeTypeName = (t: FlowNodeType, custom: string | null) => (t === 'custom' && custom ? custom : NODE_TYPE_LABEL[t]);
export const edgeTypeName = (t: FlowEdgeType, custom: string | null) => (t === 'custom' && custom ? custom : EDGE_TYPE_LABEL[t]);

/** Soft accents for groups, in group order (a thin strip on member cards and the colour of the group's name). */
export const GROUP_COLORS = ['#6366f1', '#0ea5e9', '#14b8a6', '#f59e0b', '#ec4899', '#8b5cf6', '#22c55e', '#f97316'];
