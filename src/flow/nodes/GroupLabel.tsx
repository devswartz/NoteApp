// A group's faint name above its cluster of cards (docs/flow/DESIGN.md §Groups). No box: the grouping itself is
// the cards sitting together. Double-click to rename (people who can edit); an unnamed group shows "Group N".
import { memo, useState } from 'react';
import type { Node, NodeProps } from '@xyflow/react';
import { renameGroup } from '../store.ts';

export type GroupLabelData = { groupId: string; name: string; fallback: string; color: string; width: number; canEdit: boolean; dim: boolean };
export type GroupLabelNode = Node<GroupLabelData, 'glabel'>;

function GroupLabelImpl({ data }: NodeProps<GroupLabelNode>) {
  const [editing, setEditing] = useState(false);
  const shown = data.name.trim();
  if (editing)
    return (
      <input
        className="flow-glabel-input nodrag"
        aria-label="Group name"
        defaultValue={data.name}
        autoFocus
        maxLength={100}
        style={{ width: data.width }}
        onBlur={(e) => {
          setEditing(false);
          if (e.target.value.trim() !== data.name.trim()) void renameGroup(data.groupId, e.target.value.trim());
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') setEditing(false);
        }}
      />
    );
  return (
    <div
      className={`flow-glabel ${shown ? '' : 'is-unnamed'} ${data.dim ? 'is-dim' : ''}`}
      style={{ ['--group-color' as string]: data.color, maxWidth: data.width }}
      data-testid="flow-group-label"
      title={data.canEdit ? 'Double-click to rename this group' : undefined}
      onDoubleClick={() => data.canEdit && setEditing(true)}
    >
      {shown || data.fallback}
    </div>
  );
}

export const GroupLabel = memo(GroupLabelImpl);
