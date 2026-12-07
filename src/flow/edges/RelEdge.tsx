// A labelled, directed relationship. Edges are floating: where each end sits on its card and how the line runs is
// worked out from the live card positions in ../edgeRoute.ts (left/right sides unless the cards are stacked, ends
// spread along a side, perpendicular stubs, no line under another card where avoidable), so moving a card re-routes
// it. Several edges between the same two nodes get their own ends and run side by side. `quiet` hides the label (the
// overview shows labels only on hover and in focus).
import { memo } from 'react';
import { BaseEdge, EdgeLabelRenderer, useStore, type Edge, type EdgeProps, type ReactFlowState } from '@xyflow/react';
import { planPorts, routeEdge, type Port } from '../edgeRoute.ts';
import type { FlowEdge } from '../../../shared/flow.ts';
import { edgeTypeName } from '../meta.ts';
import { NODE_H, NODE_W } from '../layout.ts';
import { select } from '../store.ts';
import { LabelDot, truncateLabel, useLabelSpots } from '../labelPlacement.tsx';

export type EdgeMode = 'normal' | 'selected' | 'dim' | 'out' | 'in';
export type RelData = { edge: FlowEdge; offset: number; flip: 1 | -1; mode: EdgeMode; color: string; quiet?: boolean };
export type RelEdgeType = Edge<RelData, 'rel'>;

type Rect = { x: number; y: number; w: number; h: number };
type Table = { ports: Map<string, { s: Port; t: Port }>; rects: Map<string, Rect> };

// Every edge's two ends, worked out once per change of the cards or edges (all edges share the table, because ends
// on one side of a card are spread out between them).
let last: { nodes: unknown; edges: unknown; table: Table } | null = null;
function tableOf(st: ReactFlowState): Table {
  if (last && last.nodes === st.nodes && last.edges === st.edges) return last.table;
  const rects = new Map<string, Rect>();
  for (const [id, n] of st.nodeLookup) {
    if (n.hidden) continue;
    rects.set(id, { x: n.internals.positionAbsolute.x, y: n.internals.positionAbsolute.y, w: n.measured.width ?? n.width ?? NODE_W, h: n.measured.height ?? n.height ?? NODE_H });
  }
  const ports = planPorts(rects, st.edges.filter((e) => !e.hidden && rects.has(e.source) && rects.has(e.target)));
  last = { nodes: st.nodes, edges: st.edges, table: { ports, rects } };
  return last.table;
}

function RelEdgeImpl({ id, source, target, sourceX, sourceY, targetX, targetY, markerEnd, data }: EdgeProps<RelEdgeType>) {
  const spot = useLabelSpots((st) => st.spots[id]);
  const table = useStore(tableOf);
  if (!data) return null;
  const { edge, offset, mode, color, quiet } = data;
  let path: string;
  let lx: number;
  let ly: number;
  if (edge.sourceId === edge.targetId) {
    // Self-loop: out of the right handle, over the top, into the left handle.
    path = `M ${sourceX} ${sourceY} C ${sourceX + 70} ${sourceY - 110}, ${targetX - 70} ${targetY - 110}, ${targetX} ${targetY}`;
    lx = (sourceX + targetX) / 2;
    ly = sourceY - 84 - Math.abs(offset) * 0.6;
  } else {
    const ends = table.ports.get(id);
    if (!ends) return null;
    // Lines between one pair run side by side: the middle run of an orthogonal route moves over a little for each.
    const rank = offset / 56;
    const along = ends.s.side === 'left' || ends.s.side === 'right' ? ends.t.y - ends.s.y : ends.t.x - ends.s.x;
    const lane = -rank * 10 * (along >= 0 ? 1 : -1);
    const obstacles: Rect[] = [];
    for (const [nid, r] of table.rects) if (nid !== source && nid !== target) obstacles.push(r);
    const r = routeEdge(ends.s, ends.t, obstacles, lane);
    path = r.path;
    lx = r.x;
    ly = r.y;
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
