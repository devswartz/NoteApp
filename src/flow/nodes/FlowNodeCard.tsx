// The compact card for one node: type icon, name, one-line description and a small status indicator.
import { memo } from 'react';
import { Handle, NodeResizer, Position, type Node, type NodeProps } from '@xyflow/react';
import { AppWindow, Database, Package, Server, Shapes, Table2, Workflow, type LucideIcon } from 'lucide-react';
import type { FlowNode, FlowNodeType } from '../../../shared/flow.ts';
import { resizeCard } from '../store.ts';
import { CARD_MAX_W } from '../layout.ts';
import { NODE_COLOR, STATUS_DOT, STATUS_LABEL, nodeTypeName } from '../meta.ts';

export const NODE_ICON: Record<FlowNodeType, LucideIcon> = {
  application: AppWindow,
  service: Server,
  module: Package,
  database: Database,
  data_entity: Table2,
  process: Workflow,
  custom: Shapes,
};

/** How the card is drawn while something is selected. */
export type CardMode = 'normal' | 'selected' | 'dim';
/** groupColor: the soft accent of the node's group (a thin strip on the card), or null when ungrouped. */
export type CardData = { node: FlowNode; mode: CardMode; parentName: string | null; groupColor?: string | null; canEdit?: boolean };
export type CardNode = Node<CardData, 'card'>;

function FlowNodeCardImpl({ id, data, selected }: NodeProps<CardNode>) {
  const { node, mode, parentName, groupColor, canEdit } = data;
  const Icon = NODE_ICON[node.type];
  const color = NODE_COLOR[node.type];
  return (
    <div
      className={`flow-node is-${node.status} ${mode === 'selected' ? 'is-selected' : ''} ${mode === 'dim' ? 'is-dim' : ''} ${groupColor ? 'has-group' : ''}`}
      style={{ ['--node-color' as string]: color, ...(groupColor ? { ['--group-color' as string]: groupColor } : {}) }}
      data-testid="flow-node"
      data-node-name={node.name}
    >
      <NodeResizer
        isVisible={!!selected && !!canEdit}
        minWidth={160}
        minHeight={60}
        maxWidth={CARD_MAX_W * 2}
        maxHeight={240}
        onResizeEnd={(_, p) => resizeCard(id, { w: p.width, h: p.height })}
      />
      <Handle type="target" position={Position.Left} className="flow-handle" />
      <span className="flow-node-icon" aria-hidden="true">
        <Icon size={17} strokeWidth={2} />
      </span>
      <div className="flow-node-body">
        <div className="flow-node-title" title={node.name}>
          {node.name}
        </div>
        <div className="flow-node-desc" title={node.description}>
          {node.description || <span className="flow-node-type">{nodeTypeName(node.type, node.customType)}</span>}
        </div>
      </div>
      <span className="flow-node-status" title={STATUS_LABEL[node.status]}>
        <i style={{ background: STATUS_DOT[node.status] }} />
        <span className="flow-sr">{STATUS_LABEL[node.status]}</span>
      </span>
      {parentName && <span className="flow-node-parent" title={`In ${parentName}`}>in {parentName}</span>}
      <Handle type="source" position={Position.Right} className="flow-handle" />
    </div>
  );
}

export const FlowNodeCard = memo(FlowNodeCardImpl);
