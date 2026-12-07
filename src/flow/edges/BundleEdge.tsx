// The overview's one line for all the relationships from one group to another (or to the one node they all go to).
// Thicker with more relationships, no labels; a small count chip opens focus mode on the bundle (its real edges,
// with labels). Hovering the chip lists them.
import { memo } from 'react';
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type Edge, type EdgeProps } from '@xyflow/react';
import { select } from '../store.ts';

export type BundleData = { key: string; count: number; summary: string; dim: boolean };
export type BundleEdgeType = Edge<BundleData, 'bundle'>;

function BundleEdgeImpl({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, data }: EdgeProps<BundleEdgeType>) {
  if (!data) return null;
  const [path, lx, ly] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const width = 2 + Math.min(5, data.count * 0.45);
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} interactionWidth={24} className={`flow-bundle-path ${data.dim ? 'is-dim' : ''}`} style={{ strokeWidth: width }} />
      <EdgeLabelRenderer>
        <button
          type="button"
          className={`flow-bundle-chip nodrag nopan ${data.dim ? 'is-dim' : ''}`}
          style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }}
          onClick={(e) => {
            e.stopPropagation();
            select({ kind: 'bundle', id: data.key });
          }}
          title={data.summary}
          aria-label={`${data.count} relationships. Show them`}
          data-testid="flow-bundle"
        >
          {data.count}
        </button>
      </EdgeLabelRenderer>
    </>
  );
}

export const BundleEdge = memo(BundleEdgeImpl);
