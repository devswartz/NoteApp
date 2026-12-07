// Names and colours of Flow's node and relationship types, shared by the web app (src/flow/meta.ts) and the
// server's snapshot renderer (server/flow/snapshot.ts).
import type { FlowEdgeType, FlowNodeType } from './flow.ts';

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

export const NODE_COLOR: Record<FlowNodeType, string> = {
  application: '#6366f1',
  service: '#0ea5e9',
  module: '#8b5cf6',
  database: '#f59e0b',
  data_entity: '#14b8a6',
  process: '#ec4899',
  custom: '#64748b',
};

export const nodeTypeName = (t: FlowNodeType, custom: string | null) => (t === 'custom' && custom ? custom : NODE_TYPE_LABEL[t]);
export const edgeTypeName = (t: FlowEdgeType, custom: string | null) => (t === 'custom' && custom ? custom : EDGE_TYPE_LABEL[t]);
