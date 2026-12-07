// The side of a group cluster that bundled edges attach to in the overview: a faint bar along the cluster
// (left side = in, right side = out; top/bottom when groups read top to bottom). Not draggable or selectable.
import { memo } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';

export type GroupPortData = { side: 'in' | 'out'; rows: boolean; length: number; color: string; dim: boolean };
export type GroupPortNode = Node<GroupPortData, 'gport'>;

function GroupPortImpl({ data }: NodeProps<GroupPortNode>) {
  const { side, rows, length, color, dim } = data;
  const position = rows ? (side === 'in' ? Position.Top : Position.Bottom) : side === 'in' ? Position.Left : Position.Right;
  return (
    <div
      className={`flow-gport ${dim ? 'is-dim' : ''}`}
      style={{ width: rows ? length : 4, height: rows ? 4 : length, ['--group-color' as string]: color }}
      aria-hidden="true"
    >
      <Handle type={side === 'in' ? 'target' : 'source'} position={position} className="flow-gport-handle" isConnectable={false} />
    </div>
  );
}

export const GroupPort = memo(GroupPortImpl);
