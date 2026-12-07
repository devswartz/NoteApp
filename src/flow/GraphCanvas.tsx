// The canvas: nodes and relationships with pan, zoom, drag, connect-by-dragging and selection highlighting.
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  useReactFlow,
  useStore as useRfStore,
  type Connection,
  type NodeChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useStore } from '../store.ts';
import { MenuItem, useContextMenu } from '../components/ui.tsx';
import { ArrowLeftRight } from 'lucide-react';
import { useTheme } from '../store/ui.ts';
import { FlowNodeCard, type CardMode, type CardNode } from './nodes/FlowNodeCard.tsx';
import { RelEdge, type EdgeMode, type RelEdgeType } from './edges/RelEdge.tsx';
import { EDGE_COLOR, IN_COLOR, NODE_COLOR, OUT_COLOR } from './meta.ts';
import { NODE_H, NODE_W, sizesOf, snapResize } from './layout.ts';
import { planLabels, setSpots, truncateLabel, type LabelReq } from './labelPlacement.tsx';
import { addEdge, dropNodes, reverseEdge, select, useFlow, visibleIds } from './store.ts';

const nodeTypes = { card: FlowNodeCard };
type AnyNode = CardNode;
type AnyEdge = RelEdgeType;
const edgeTypes = { rel: RelEdge };

export interface CanvasApi {
  /** Centre of what is on screen, as a flow position for a new node. */
  centre: () => { x: number; y: number };
  fit: () => void;
}

export function GraphCanvas({ apiRef, canEdit }: { apiRef: React.MutableRefObject<CanvasApi | null>; canEdit: boolean }) {
  return (
    <ReactFlowProvider>
      <Inner apiRef={apiRef} canEdit={canEdit} />
    </ReactFlowProvider>
  );
}

function Inner({ apiRef, canEdit }: { apiRef: React.MutableRefObject<CanvasApi | null>; canEdit: boolean }) {
  const full = useFlow((s) => s.full);
  const positions = useFlow((s) => s.positions);
  const custom = useFlow((s) => s.custom);
  const selection = useFlow((s) => s.selection);
  const filters = useFlow((s) => s.filters);
  const fitTick = useFlow((s) => s.fitTick);
  const showAll = useFlow((s) => s.showAll);
  const snap = useFlow((s) => !!s.full?.snapToGrid);
  const grid = useFlow((s) => s.full?.gridSize ?? 16);
  // The relationship under the pointer shows its label in the overview.
  const [hoverEdge, setHoverEdge] = useState<string | null>(null);
  const resolved = useTheme((s) => s.resolved);
  const rf = useReactFlow();
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    apiRef.current = {
      centre: () => {
        const r = wrap.current?.getBoundingClientRect();
        const p = rf.screenToFlowPosition({ x: (r?.left ?? 0) + (r?.width ?? 600) / 2, y: (r?.top ?? 0) + (r?.height ?? 400) / 2 });
        return { x: Math.round(p.x - NODE_W / 2), y: Math.round(p.y - NODE_H / 2) };
      },
      fit: () => void rf.fitView({ padding: 0.18, duration: 250, maxZoom: 1.1 }),
    };
    return () => {
      apiRef.current = null;
    };
  }, [rf, apiRef]);

  // Re-fit after the first placement and after "Auto layout" (the nodes have to exist in the view first).
  const lastFit = useRef(0);
  useEffect(() => {
    if (!fitTick || fitTick === lastFit.current || !full?.nodes.length) return;
    lastFit.current = fitTick;
    const t = setTimeout(() => void rf.fitView({ padding: 0.18, duration: 300, maxZoom: 1.1 }), 60);
    return () => clearTimeout(t);
  }, [fitTick, full?.nodes.length, rf]);

  const derived = useMemo(() => {
    if (!full) return { nodes: [] as AnyNode[], edges: [] as AnyEdge[] };
    const vis = visibleIds(full, filters);
    const nameById = new Map(full.nodes.map((n) => [n.id, n.name]));
    const sel = selection;
    const sizes = sizesOf(full.nodes, custom, snap ? grid : 0);

    // ── Which relationships are drawn how (docs/flow/DESIGN.md §Overview) ──
    // Overview: every real relationship is drawn, floating from the facing sides of its cards; the label shows on
    // hover. Focus (a node or a relationship selected) shows that selection's relationships with labels and dims the
    // rest. "Show all connections" shows every label. Where cards sit means nothing: no grouping is drawn or inferred.
    const visEdges = full.edges.filter((e) => vis.edges.has(e.id));
    const related = new Set<string>();
    if (sel?.kind === 'node') visEdges.forEach((e) => (e.sourceId === sel.id || e.targetId === sel.id) && related.add(e.id));
    else if (sel?.kind === 'edge') related.add(sel.id);
    const focus = showAll ? new Set(visEdges.map((e) => e.id)) : related;
    const focusing = !!sel;

    const edgeMode = new Map<string, EdgeMode>();
    const keep = new Set<string>();
    for (const e of visEdges) {
      if (!related.has(e.id)) continue;
      if (sel?.kind === 'node') edgeMode.set(e.id, e.sourceId === sel.id ? 'out' : 'in');
      else if (sel) edgeMode.set(e.id, 'selected');
      keep.add(e.sourceId);
      keep.add(e.targetId);
    }
    if (sel?.kind === 'node') keep.add(sel.id);

    // Parallel edges between one pair fan out.
    const pairs = new Map<string, string[]>();
    for (const e of visEdges) {
      const key = e.sourceId < e.targetId ? `${e.sourceId}|${e.targetId}` : `${e.targetId}|${e.sourceId}`;
      pairs.set(key, [...(pairs.get(key) ?? []), e.id]);
    }
    const slot = new Map<string, { i: number; n: number }>();
    for (const ids of pairs.values()) ids.sort().forEach((id, i) => slot.set(id, { i, n: ids.length }));

    const cards: CardNode[] = full.nodes.map((n) => {
      const mode: CardMode = focusing ? (sel?.kind === 'node' && sel.id === n.id ? 'selected' : keep.has(n.id) ? 'normal' : 'dim') : 'normal';
      return {
        id: n.id,
        type: 'card',
        position: positions[n.id] ?? { x: 0, y: 0 },
        width: sizes[n.id]!.w,
        // On the grid every card gets its (rounded-up) height, so its bottom edge sits on a grid line too.
        ...(custom[n.id] || snap ? { height: sizes[n.id]!.h } : {}),
        hidden: !vis.nodes.has(n.id) || !positions[n.id],
        selected: sel?.kind === 'node' && sel.id === n.id,
        data: { node: n, mode, parentName: n.parentId ? (nameById.get(n.parentId) ?? null) : null, canEdit },
      };
    });

    const edges: AnyEdge[] = visEdges.map((e): RelEdgeType => {
      const mode: EdgeMode = focusing ? (edgeMode.get(e.id) ?? 'dim') : 'normal';
      const color = mode === 'out' ? OUT_COLOR : mode === 'in' ? IN_COLOR : EDGE_COLOR[e.type];
      const s = slot.get(e.id) ?? { i: 0, n: 1 };
      const offset = e.sourceId === e.targetId ? s.i * 40 : (s.i - (s.n - 1) / 2) * 56;
      return {
        id: e.id,
        type: 'rel',
        source: e.sourceId,
        target: e.targetId,
        selected: sel?.kind === 'edge' && sel.id === e.id,
        zIndex: focus.has(e.id) ? 2 : 0,
        markerEnd: { type: MarkerType.ArrowClosed, color, width: 18, height: 18 },
        data: { edge: e, offset, flip: e.sourceId < e.targetId ? 1 : -1, mode, color, quiet: !focus.has(e.id) && e.id !== hoverEdge },
      };
    });
    return { nodes: cards as AnyNode[], edges };
  }, [full, positions, custom, selection, filters, canEdit, showAll, hoverEdge, snap, grid]);

  // The nodes React Flow draws keep their measured size and in-flight drag position across our updates.
  const [nodes, setNodes] = useState<AnyNode[]>([]);
  useEffect(() => {
    setNodes((prev) => {
      const byId = new Map(prev.map((n) => [n.id, n]));
      return derived.nodes.map((d) => {
        const p = byId.get(d.id);
        return (p ? { ...p, position: p.dragging ? p.position : d.position, data: d.data, hidden: d.hidden, selected: d.selected, ...(p.resizing ? {} : { width: d.width, height: d.height }) } : d) as AnyNode;
      });
    });
  }, [derived.nodes]);
  // Label placement: re-plan (throttled) when cards move, edges change or the view zooms.
  const zoom = useRfStore((st) => Math.round(st.transform[2] * 50) / 50);
  const planTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (planTimer.current) clearTimeout(planTimer.current);
    planTimer.current = setTimeout(() => {
      const root = wrap.current;
      if (!root) return;
      const reqs: LabelReq[] = [];
      for (const e of derived.edges) {
        if (!e.data!.quiet) reqs.push({ id: e.id, chars: truncateLabel(e.data!.edge.label || e.data!.edge.type).length, first: e.selected });
      }
      const paths = new Map<string, SVGGeometryElement>();
      root.querySelectorAll<SVGGElement>('.react-flow__edge').forEach((g) => {
        const p = g.querySelector<SVGGeometryElement>('path.react-flow__edge-path');
        if (g.dataset.id && p) paths.set(g.dataset.id, p);
      });
      const cards = rf
        .getNodes()
        .filter((n) => n.type === 'card' && !n.hidden)
        .map((n) => {
          const i = rf.getInternalNode(n.id);
          const p = i?.internals.positionAbsolute ?? n.position;
          return { x0: p.x, y0: p.y, x1: p.x + (i?.measured.width ?? NODE_W), y1: p.y + (i?.measured.height ?? NODE_H) };
        });
      setSpots(planLabels(reqs, paths, cards, rf.getZoom()));
    }, 90);
    return () => {
      if (planTimer.current) clearTimeout(planTimer.current);
    };
  }, [derived.edges, nodes, zoom, rf]);

  const onNodesChange = (changes: NodeChange<AnyNode>[]) =>
    setNodes((ns) => applyNodeChanges(snap ? snapResizeChanges(changes, ns, grid) : changes, ns));

  const onConnect = (c: Connection) => {
    if (!c.source || !c.target) return;
    void addEdge({ sourceId: c.source, targetId: c.target, type: 'depends_on' });
  };

  const edgeMenuId = useRef<string | null>(null);
  const edgeMenu = useContextMenu((close) => (
    <div className="menu" role="menu" aria-label="Relationship">
      <MenuItem
        icon={<ArrowLeftRight size={15} />}
        onSelect={() => {
          if (edgeMenuId.current) void reverseEdge(edgeMenuId.current);
          close();
        }}
      >
        Reverse direction
      </MenuItem>
    </div>
  ));

  return (
    <div className="flow-canvas" ref={wrap} data-testid="flow-canvas">
      <ReactFlow
        nodes={nodes}
        edges={derived.edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onNodeClick={(_, n) => n.type === 'card' && select({ kind: 'node', id: n.id })}
        onEdgeClick={(_, e) => select({ kind: 'edge', id: e.id })}
        onEdgeContextMenu={(ev, e) => {
          ev.preventDefault();
          select({ kind: 'edge', id: e.id });
          if (!canEdit) return;
          edgeMenuId.current = e.id;
          edgeMenu.openAt(ev.clientX, ev.clientY);
        }}
        onEdgeMouseEnter={(_, e) => setHoverEdge(e.id)}
        onEdgeMouseLeave={() => setHoverEdge(null)}
        onPaneClick={() => select(null)}
        onNodeDragStop={(_, __, dragged) => {
          const moved: Record<string, { x: number; y: number }> = {};
          for (const n of dragged) if (n.type === 'card') moved[n.id] = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
          // Dropping cards next to others groups them (store.dropNodes infers the groups from the positions).
          if (Object.keys(moved).length) dropNodes(moved);
        }}
        onConnect={onConnect}
        snapToGrid={snap}
        snapGrid={[grid, grid]}
        nodesDraggable={canEdit}
        nodesConnectable={canEdit}
        edgesFocusable
        elementsSelectable
        deleteKeyCode={null}
        minZoom={0.15}
        maxZoom={2}
        fitView
        fitViewOptions={{ padding: 0.18, maxZoom: 1.1 }}
        colorMode={resolved === 'light' ? 'light' : 'dark'}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={snap ? grid : 22} size={1.4} className="flow-bg" />
        <Controls showInteractive={false} position="bottom-left" />
        <MiniMap
          position="bottom-right"
          pannable
          zoomable
          className="flow-minimap"
          nodeColor={(n) => (n.type === 'card' ? NODE_COLOR[(n.data as { node: { type: keyof typeof NODE_COLOR } }).node.type] : 'transparent')}
          maskColor="transparent"
        />
      </ReactFlow>
      {edgeMenu.menu}
      {selection && (
        <div className="flow-legend" aria-hidden="true">
          {selection.kind === 'node' ? (
            <>
              <span><i style={{ background: IN_COLOR }} />Incoming</span>
              <span><i style={{ background: OUT_COLOR }} />Outgoing</span>
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}

/**
 * Snap to grid while a card is resized (NodeResizer only snaps the pointer, so sizes that started off the grid stay
 * off it): width and height in whole grid steps, and a moved left/top edge on a grid line. store.resizeCard does the
 * same for the size that is saved.
 */
function snapResizeChanges(changes: NodeChange<AnyNode>[], ns: AnyNode[], grid: number): NodeChange<AnyNode>[] {
  if (!changes.some((c) => c.type === 'dimensions' && c.dimensions)) return changes;
  const byId = new Map(ns.map((n) => [n.id, n]));
  const out = [...changes];
  out.forEach((c, i) => {
    if (c.type !== 'dimensions' || !c.dimensions) return;
    const n = byId.get(c.id);
    // Only resizes (the resizer sets the size on the node); plain measurements of a card's content pass through.
    if (!n || !(c.resizing || c.setAttributes)) return;
    const pi = out.findIndex((p) => p.type === 'position' && p.id === c.id && !!p.position);
    const pos = pi >= 0 && out[pi]!.type === 'position' ? out[pi]!.position! : n.position;
    const s = snapResize({ x: pos.x, y: pos.y, w: c.dimensions.width, h: c.dimensions.height }, pos.x !== n.position.x, pos.y !== n.position.y, grid);
    out[i] = { ...c, dimensions: { width: s.w, height: s.h } };
    if (pi >= 0) out[pi] = { ...(out[pi] as Extract<NodeChange<AnyNode>, { type: 'position' }>), position: { x: s.x, y: s.y } };
  });
  return out;
}

/** The role that may edit: the workspace role of the open graph. */
export function useCanEdit(): boolean {
  const wsId = useFlow((s) => s.full?.graph.workspaceId);
  const role = useStore((s) => s.workspaces.find((w) => w.id === wsId)?.role);
  return role !== 'viewer';
}
