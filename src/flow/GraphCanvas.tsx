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
import { useTheme } from '../store/ui.ts';
import { FlowNodeCard, type CardMode, type CardNode } from './nodes/FlowNodeCard.tsx';
import { RelEdge, type EdgeMode, type RelEdgeType } from './edges/RelEdge.tsx';
import { GroupLabel, type GroupLabelNode } from './nodes/GroupLabel.tsx';
import { GroupPort, type GroupPortNode } from './nodes/GroupPort.tsx';
import { BundleEdge, type BundleEdgeType } from './edges/BundleEdge.tsx';
import type { FlowEdge } from '../../shared/flow.ts';
import { EDGE_COLOR, GROUP_COLORS, IN_COLOR, NODE_COLOR, OUT_COLOR } from './meta.ts';
import { NODE_H, NODE_W, sizesOf } from './layout.ts';
import { planLabels, setSpots, truncateLabel, type LabelReq } from './labelPlacement.tsx';
import { addEdge, dropNodes, select, useFlow, visibleIds } from './store.ts';
import { flowGroupLabel } from '../../shared/flow.ts';

const nodeTypes = { card: FlowNodeCard, glabel: GroupLabel, gport: GroupPort };
type AnyNode = CardNode | GroupLabelNode | GroupPortNode;
type AnyEdge = RelEdgeType | BundleEdgeType;
const BUNDLE_COLOR = '#8a94a8';
const edgeTypes = { rel: RelEdge, bundle: BundleEdge };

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
    const parentOf = new Map(full.nodes.map((n) => [n.id, n.parentId]));
    const sel = selection;
    const sizes = sizesOf(full.nodes, custom);
    const fgroups = full.groups ?? [];
    const rows = full.groupDirection === 'top_to_bottom';
    const groupOf = new Map<string, string>();
    fgroups.forEach((g) => g.nodeIds.forEach((id) => groupOf.set(id, g.id)));
    const groupIdx = new Map(fgroups.map((g, i) => [g.id, i]));
    const colorOfGroup = (gid: string) => GROUP_COLORS[(groupIdx.get(gid) ?? 0) % GROUP_COLORS.length]!;

    // ── Which relationships are drawn how (docs/flow/DESIGN.md §Overview) ──
    // Overview: links between two groups (or a group and an ungrouped node) become one bundle; links inside a group
    // and between ungrouped nodes are drawn singly with no label (it shows on hover). A "contains" link between a
    // node and its parent is shown by placement only. Focus (a node, a relationship or a bundle selected) draws its
    // real relationships with labels and dims the rest. "Show all connections" draws everything with labels.
    const cluster = (id: string) => (groupOf.has(id) ? `g:${groupOf.get(id)}` : `n:${id}`);
    const crosses = (e: FlowEdge) => {
      const a = cluster(e.sourceId);
      const b = cluster(e.targetId);
      return a !== b && !(a.startsWith('n:') && b.startsWith('n:'));
    };
    const bundleKey = (e: FlowEdge) => `${cluster(e.sourceId)}>${cluster(e.targetId)}`;
    const partOf = (e: FlowEdge) => e.type === 'contains' && (parentOf.get(e.targetId) === e.sourceId || parentOf.get(e.sourceId) === e.targetId);
    const visEdges = full.edges.filter((e) => vis.edges.has(e.id));
    // `related`: what the selection is about; `focus`: drawn singly with a label (everything when showing all).
    const related = new Set<string>();
    if (sel?.kind === 'node') visEdges.forEach((e) => (e.sourceId === sel.id || e.targetId === sel.id) && related.add(e.id));
    else if (sel?.kind === 'edge') related.add(sel.id);
    else if (sel?.kind === 'bundle') visEdges.forEach((e) => crosses(e) && bundleKey(e) === sel.id && related.add(e.id));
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

    const singles: FlowEdge[] = [];
    const bundles = new Map<string, FlowEdge[]>();
    for (const e of visEdges) {
      if (focus.has(e.id)) singles.push(e);
      else if (partOf(e)) continue;
      else if (crosses(e)) bundles.set(bundleKey(e), [...(bundles.get(bundleKey(e)) ?? []), e]);
      else singles.push(e);
    }
    const quietIds = new Set<string>();
    for (const [key, list] of [...bundles]) {
      if (list.length > 1) continue;
      bundles.delete(key);
      singles.push(list[0]!);
    }
    for (const e of singles) if (!focus.has(e.id) && e.id !== hoverEdge) quietIds.add(e.id);

    // Parallel edges between one pair fan out.
    const pairs = new Map<string, string[]>();
    for (const e of singles) {
      const key = e.sourceId < e.targetId ? `${e.sourceId}|${e.targetId}` : `${e.targetId}|${e.sourceId}`;
      pairs.set(key, [...(pairs.get(key) ?? []), e.id]);
    }
    const slot = new Map<string, { i: number; n: number }>();
    for (const ids of pairs.values()) ids.sort().forEach((id, i) => slot.set(id, { i, n: ids.length }));

    // Groups: a soft accent colour per group (in order) on its cards, and a faint name above each cluster.
    const groupColor = new Map<string, string>();
    fgroups.forEach((g) => g.nodeIds.forEach((id) => groupColor.set(id, colorOfGroup(g.id))));
    const labels: GroupLabelNode[] = [];
    const ports: GroupPortNode[] = [];
    const bbox = new Map<string, { x0: number; y0: number; x1: number; y1: number }>();
    fgroups.forEach((g, i) => {
      const members = g.nodeIds.filter((id) => vis.nodes.has(id) && positions[id]);
      if (!members.length) return;
      const xs = members.map((id) => positions[id]!.x);
      const ys = members.map((id) => positions[id]!.y);
      const x = Math.min(...xs);
      bbox.set(g.id, { x0: x, y0: Math.min(...ys), x1: Math.max(...members.map((id) => positions[id]!.x + sizes[id]!.w)), y1: Math.max(...members.map((id) => positions[id]!.y + sizes[id]!.h)) });
      labels.push({
        id: `glabel:${g.id || i}`,
        type: 'glabel',
        position: { x: x + 4, y: Math.min(...ys) - 30 },
        draggable: false,
        selectable: false,
        connectable: false,
        focusable: false,
        data: {
          groupId: g.id,
          name: g.name,
          fallback: flowGroupLabel({ name: '' }, i),
          color: colorOfGroup(g.id),
          width: Math.max(...members.map((id) => positions[id]!.x + sizes[id]!.w)) - x - 8,
          canEdit: canEdit && !!g.id,
          dim: focusing && !members.some((id) => keep.has(id)),
        },
      });
    });
    const port = (gid: string, side: 'in' | 'out'): string => {
      const id = `gport:${side}:${gid}`;
      if (ports.some((p) => p.id === id)) return id;
      const b = bbox.get(gid)!;
      const position = rows
        ? { x: b.x0, y: side === 'in' ? b.y0 - 14 : b.y1 + 10 }
        : { x: side === 'in' ? b.x0 - 14 : b.x1 + 10, y: b.y0 };
      ports.push({
        id,
        type: 'gport',
        position,
        draggable: false,
        selectable: false,
        connectable: false,
        focusable: false,
        data: { side, rows, length: rows ? b.x1 - b.x0 : b.y1 - b.y0, color: colorOfGroup(gid), dim: focusing },
      });
      return id;
    };

    const cards: CardNode[] = full.nodes.map((n) => {
      const mode: CardMode = focusing ? (sel?.kind === 'node' && sel.id === n.id ? 'selected' : keep.has(n.id) ? 'normal' : 'dim') : 'normal';
      return {
        id: n.id,
        type: 'card',
        position: positions[n.id] ?? { x: 0, y: 0 },
        width: sizes[n.id]!.w,
        ...(custom[n.id] ? { height: custom[n.id]!.h } : {}),
        hidden: !vis.nodes.has(n.id) || !positions[n.id],
        selected: sel?.kind === 'node' && sel.id === n.id,
        data: { node: n, mode, parentName: n.parentId ? (nameById.get(n.parentId) ?? null) : null, groupColor: groupColor.get(n.id) ?? null, canEdit },
      };
    });

    const edges: AnyEdge[] = singles.map((e): RelEdgeType => {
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
        data: { edge: e, offset, flip: e.sourceId < e.targetId ? 1 : -1, mode, color, quiet: quietIds.has(e.id) },
      };
    });
    for (const [key, list] of bundles) {
      const sources = new Set(list.map((e) => e.sourceId));
      const targets = new Set(list.map((e) => e.targetId));
      const ga = groupOf.get(list[0]!.sourceId);
      const gb = groupOf.get(list[0]!.targetId);
      const source = sources.size === 1 || !ga || !bbox.has(ga) ? list[0]!.sourceId : port(ga, 'out');
      const target = targets.size === 1 || !gb || !bbox.has(gb) ? list[0]!.targetId : port(gb, 'in');
      const summary = list
        .map((e) => `${nameById.get(e.sourceId)} → ${nameById.get(e.targetId)}${e.label ? ` (${e.label})` : ''}`)
        .join('\n');
      edges.push({
        id: `bundle:${key}`,
        type: 'bundle',
        source,
        target,
        markerEnd: { type: MarkerType.ArrowClosed, color: BUNDLE_COLOR, width: 14, height: 14 },
        data: { key, count: list.length, summary, dim: focusing },
      } satisfies BundleEdgeType);
    }
    return { nodes: [...ports, ...labels, ...cards] as AnyNode[], edges };
  }, [full, positions, custom, selection, filters, canEdit, showAll, hoverEdge]);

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
        if (e.type === 'bundle') reqs.push({ id: e.id, chars: 0 });
        else if (e.type === 'rel' && !e.data!.quiet) reqs.push({ id: e.id, chars: truncateLabel(e.data!.edge.label || e.data!.edge.type).length, first: e.selected });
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

  const onNodesChange = (changes: NodeChange<AnyNode>[]) => setNodes((ns) => applyNodeChanges(changes, ns));

  const onConnect = (c: Connection) => {
    if (!c.source || !c.target) return;
    void addEdge({ sourceId: c.source, targetId: c.target, type: 'depends_on' });
  };

  return (
    <div className="flow-canvas" ref={wrap} data-testid="flow-canvas">
      <ReactFlow
        nodes={nodes}
        edges={derived.edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onNodeClick={(_, n) => n.type === 'card' && select({ kind: 'node', id: n.id })}
        onEdgeClick={(_, e) => select(e.type === 'bundle' ? { kind: 'bundle', id: (e.data as { key: string }).key } : { kind: 'edge', id: e.id })}
        onEdgeMouseEnter={(_, e) => e.type === 'rel' && setHoverEdge(e.id)}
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

/** The role that may edit: the workspace role of the open graph. */
export function useCanEdit(): boolean {
  const wsId = useFlow((s) => s.full?.graph.workspaceId);
  const role = useStore((s) => s.workspaces.find((w) => w.id === wsId)?.role);
  return role !== 'viewer';
}
