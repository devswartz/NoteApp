// A labelled, directed relationship. Several edges between the same two nodes fan out as separate curves
// (`offset`), and the label sits on its own curve so none overlap. `quiet` hides the label (the overview shows
// labels only on hover and in focus). An edge to a card in the same column (or further left) goes round the right
// side of the cards instead of through them.
import { memo } from 'react';
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type Edge, type EdgeProps } from '@xyflow/react';
import type { FlowEdge } from '../../../shared/flow.ts';
import { edgeTypeName } from '../meta.ts';
import { NODE_W } from '../layout.ts';
import { select } from '../store.ts';

export type EdgeMode = 'normal' | 'selected' | 'dim' | 'out' | 'in';
export type RelData = { edge: FlowEdge; offset: number; flip: 1 | -1; mode: EdgeMode; color: string; quiet?: boolean };
export type RelEdgeType = Edge<RelData, 'rel'>;

function curve(sx: number, sy: number, tx: number, ty: number, offset: number, flip: 1 | -1) {
  const dx = tx - sx;
  const dy = ty - sy;
  const len = Math.hypot(dx, dy) || 1;
  const nx = (-dy / len) * flip;
  const ny = (dx / len) * flip;
  const mx = (sx + tx) / 2;
  const my = (sy + ty) / 2;
  // A quadratic curve's apex is half way to its control point, so double the offset.
  const cx = mx + nx * offset * 2;
  const cy = my + ny * offset * 2;
  return { path: `M ${sx} ${sy} Q ${cx} ${cy} ${tx} ${ty}`, x: 0.25 * sx + 0.5 * cx + 0.25 * tx, y: 0.25 * sy + 0.5 * cy + 0.25 * ty };
}

function RelEdgeImpl({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, data }: EdgeProps<RelEdgeType>) {
  if (!data) return null;
  const { edge, offset, flip, mode, color, quiet } = data;
  let path: string;
  let lx: number;
  let ly: number;
  if (edge.sourceId === edge.targetId) {
    // Self-loop: out of the right handle, over the top, into the left handle.
    path = `M ${sourceX} ${sourceY} C ${sourceX + 70} ${sourceY - 110}, ${targetX - 70} ${targetY - 110}, ${targetX} ${targetY}`;
    lx = (sourceX + targetX) / 2;
    ly = sourceY - 84 - Math.abs(offset) * 0.6;
  } else if (targetX < sourceX + 24) {
    // Same column (or backwards): out of the source's right side, round, into the target's right side.
    const tr = targetX + NODE_W;
    const g = 44 + Math.min(90, Math.abs(targetY - sourceY) * 0.14) + Math.abs(offset) * 0.6;
    const right = Math.max(sourceX, tr) + g;
    path = `M ${sourceX} ${sourceY} C ${right} ${sourceY}, ${right} ${targetY}, ${tr} ${targetY}`;
    lx = 0.75 * right + 0.125 * (sourceX + tr);
    ly = (sourceY + targetY) / 2;
  } else if (offset === 0) {
    const [p, x, y] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
    path = p;
    lx = x;
    ly = y;
  } else {
    const c = curve(sourceX, sourceY, targetX, targetY, offset, flip);
    path = c.path;
    lx = c.x;
    ly = c.y;
  }
  const text = edge.label || edgeTypeName(edge.type, edge.customType);
  const planned = edge.status === 'planned';
  const deprecated = edge.status === 'deprecated';
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        interactionWidth={20}
        className={`flow-edge-path is-${mode} ${planned ? 'is-planned' : ''} ${deprecated ? 'is-deprecated' : ''}`}
        style={{ stroke: color }}
      />
      {!quiet && (
      <EdgeLabelRenderer>
        <button
          type="button"
          className={`flow-edge-label nodrag nopan is-${mode} ${deprecated ? 'is-deprecated' : ''}`}
          style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)`, ['--edge-color' as string]: color }}
          onClick={() => select({ kind: 'edge', id: edge.id })}
          data-testid="flow-edge-label"
          title={edgeTypeName(edge.type, edge.customType)}
        >
          <i />
          {text}
        </button>
      </EdgeLabelRenderer>
      )}
    </>
  );
}

export const RelEdge = memo(RelEdgeImpl);
