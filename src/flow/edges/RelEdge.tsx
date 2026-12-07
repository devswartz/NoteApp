// A labelled, directed relationship. Several edges between the same two nodes fan out as separate curves
// (`offset`), and the label sits on its own curve so none overlap. `quiet` hides the label (the overview shows
// labels only on hover and in focus). Edges are floating: each end sits on the side of its card that faces the other
// card (computed from the live positions), so stacked cards connect top to bottom and moving a card re-routes it.
import { memo } from 'react';
import { BaseEdge, EdgeLabelRenderer, Position, getBezierPath, useInternalNode, type Edge, type EdgeProps, type InternalNode } from '@xyflow/react';
import type { FlowEdge } from '../../../shared/flow.ts';
import { edgeTypeName } from '../meta.ts';
import { NODE_H, NODE_W } from '../layout.ts';
import { select } from '../store.ts';
import { LabelDot, truncateLabel, useLabelSpots } from '../labelPlacement.tsx';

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

type Rect = { x: number; y: number; w: number; h: number };
const rectOf = (n: InternalNode | undefined): Rect | null =>
  n ? { x: n.internals.positionAbsolute.x, y: n.internals.positionAbsolute.y, w: n.measured.width ?? NODE_W, h: n.measured.height ?? NODE_H } : null;

/** Where the line from a card's centre to `to` leaves the card's border, and which side that is. */
function borderPoint(r: Rect, to: { x: number; y: number }): { x: number; y: number; side: Position } {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const dx = to.x - cx;
  const dy = to.y - cy;
  const sx = dx === 0 ? Infinity : r.w / 2 / Math.abs(dx);
  const sy = dy === 0 ? Infinity : r.h / 2 / Math.abs(dy);
  if (sx === Infinity && sy === Infinity) return { x: cx, y: r.y, side: Position.Top };
  if (sx < sy) return { x: cx + dx * sx, y: cy + dy * sx, side: dx > 0 ? Position.Right : Position.Left };
  return { x: cx + dx * sy, y: cy + dy * sy, side: dy > 0 ? Position.Bottom : Position.Top };
}

function RelEdgeImpl({ id, source, target, sourceX, sourceY, targetX, targetY, markerEnd, data }: EdgeProps<RelEdgeType>) {
  const spot = useLabelSpots((st) => st.spots[id]);
  const sNode = useInternalNode(source);
  const tNode = useInternalNode(target);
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
  } else {
    const a = rectOf(sNode);
    const b = rectOf(tNode);
    if (!a || !b) return null;
    const ca = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
    const cb = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    const s = borderPoint(a, cb);
    const t = borderPoint(b, ca);
    // Parallel edges: slide both ends a little along the border so they stay visibly apart.
    const len = Math.hypot(cb.x - ca.x, cb.y - ca.y) || 1;
    const sh = Math.max(-26, Math.min(26, offset * 0.3)) * flip;
    const px = (-(cb.y - ca.y) / len) * sh;
    const py = ((cb.x - ca.x) / len) * sh;
    const horiz = (p: Position) => p === Position.Left || p === Position.Right;
    // Shift along the border only (not off it): sideways on top/bottom, up/down on left/right.
    const move = (pt: { x: number; y: number; side: Position }) => (horiz(pt.side) ? { x: pt.x, y: pt.y + py } : { x: pt.x + px, y: pt.y });
    const s2 = offset === 0 ? s : move(s);
    const t2 = offset === 0 ? t : move(t);
    if (offset === 0) {
      const [p, x, y] = getBezierPath({ sourceX: s2.x, sourceY: s2.y, targetX: t2.x, targetY: t2.y, sourcePosition: s.side, targetPosition: t.side });
      path = p;
      lx = x;
      ly = y;
    } else {
      const c = curve(s2.x, s2.y, t2.x, t2.y, offset * 0.5, flip);
      path = c.path;
      lx = c.x;
      ly = c.y;
    }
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
      {!quiet && spot?.dot && (
        <EdgeLabelRenderer>
          <LabelDot x={spot.x} y={spot.y} text={text} color={color} onClick={() => select({ kind: 'edge', id: edge.id })} />
        </EdgeLabelRenderer>
      )}
      {!quiet && !spot?.dot && (
      <EdgeLabelRenderer>
        <button
          type="button"
          className={`flow-edge-label nodrag nopan is-${mode} ${deprecated ? 'is-deprecated' : ''}`}
          style={{ transform: `translate(-50%, -50%) translate(${spot?.x ?? lx}px, ${spot?.y ?? ly}px)`, ['--edge-color' as string]: color }}
          onClick={() => select({ kind: 'edge', id: edge.id })}
          data-testid="flow-edge-label"
          title={`${text} (${edgeTypeName(edge.type, edge.customType)})`}
        >
          <i />
          {truncateLabel(text)}
        </button>
      </EdgeLabelRenderer>
      )}
    </>
  );
}

export const RelEdge = memo(RelEdgeImpl);
