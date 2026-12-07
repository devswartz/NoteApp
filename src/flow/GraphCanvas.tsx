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
  type Connection,
  type NodeChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useStore } from '../store.ts';
import { useTheme } from '../store/ui.ts';
import { FlowNodeCard, type CardMode, type CardNode } from './nodes/FlowNodeCard.tsx';
import { RelEdge, type EdgeMode, type RelEdgeType } from './edges/RelEdge.tsx';
import { GroupLabel, type GroupLabelNode } from './nodes/GroupLabel.tsx';
import { EDGE_COLOR, GROUP_COLORS, IN_COLOR, NODE_COLOR, OUT_COLOR } from './meta.ts';
import { NODE_H, NODE_W } from './layout.ts';
import { addEdge, dropNodes, select, useFlow, visibleIds } from './store.ts';
import { flowGroupLabel } from '../../shared/flow.ts';

const nodeTypes = { card: FlowNodeCard, glabel: GroupLabel };
type AnyNode = CardNode | GroupLabelNode;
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
  const selection = useFlow((s) => s.selection);
  const filters = useFlow((s) => s.filters);
  const fitTick = useFlow((s) => s.fitTick);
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
    if (!full) return { nodes: [] as AnyNode[], edges: [] as RelEdgeType[] };
    const vis = visibleIds(full, filters);
    const nameById = new Map(full.nodes.map((n) => [n.id, n.name]));
    const sel = selection;
    // Which nodes and edges stand out for the selection.
    const edgeMode = new Map<string, EdgeMode>();
    const keep = new Set<string>();
    if (sel?.kind === 'node') {
      keep.add(sel.id);
      for (const e of full.edges) {
        if (!vis.edges.has(e.id)) continue;
        if (e.sourceId === sel.id) (edgeMode.set(e.id, 'out'), keep.add(e.targetId));
        else if (e.targetId === sel.id) (edgeMode.set(e.id, 'in'), keep.add(e.sourceId));
      }
    } else if (sel?.kind === 'edge') {
      const e = full.edges.find((x) => x.id === sel.id);
      if (e) (edgeMode.set(e.id, 'selected'), keep.add(e.sourceId), keep.add(e.targetId));
    }
    // Parallel edges between one pair fan out.
    const groups = new Map<string, string[]>();
    for (const e of full.edges) {
      if (!vis.edges.has(e.id)) continue;
      const key = e.sourceId < e.targetId ? `${e.sourceId}|${e.targetId}` : `${e.targetId}|${e.sourceId}`;
      groups.set(key, [...(groups.get(key) ?? []), e.id]);
    }
    const slot = new Map<string, { i: number; n: number }>();
    for (const ids of groups.values()) ids.sort().forEach((id, i) => slot.set(id, { i, n: ids.length }));

    // Groups: a soft accent colour per group (in order) on its cards, and a faint name above each cluster.
    const fgroups = full.groups ?? [];
    const groupColor = new Map<string, string>();
    fgroups.forEach((g, i) => g.nodeIds.forEach((id) => groupColor.set(id, GROUP_COLORS[i % GROUP_COLORS.length]!)));
    const labels: GroupLabelNode[] = [];
    fgroups.forEach((g, i) => {
      const members = g.nodeIds.filter((id) => vis.nodes.has(id) && positions[id]);
      if (!members.length) return;
      const xs = members.map((id) => positions[id]!.x);
      const ys = members.map((id) => positions[id]!.y);
      const x = Math.min(...xs);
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
          color: GROUP_COLORS[i % GROUP_COLORS.length]!,
          width: Math.max(...xs) + NODE_W - x - 8,
          canEdit: canEdit && !!g.id,
          dim: !!sel && !members.some((id) => keep.has(id)),
        },
      });
    });
    const cards: CardNode[] = full.nodes.map((n) => {
      const mode: CardMode = sel ? (sel.kind === 'node' && sel.id === n.id ? 'selected' : keep.has(n.id) ? 'normal' : 'dim') : 'normal';
      return {
        id: n.id,
        type: 'card',
        position: positions[n.id] ?? { x: 0, y: 0 },
        hidden: !vis.nodes.has(n.id) || !positions[n.id],
        selected: sel?.kind === 'node' && sel.id === n.id,
        data: { node: n, mode, parentName: n.parentId ? (nameById.get(n.parentId) ?? null) : null, groupColor: groupColor.get(n.id) ?? null },
      };
    });
    const nodes: AnyNode[] = [...labels, ...cards];
    const edges: RelEdgeType[] = full.edges.map((e) => {
      const mode: EdgeMode = sel ? (edgeMode.get(e.id) ?? 'dim') : 'normal';
      const color = mode === 'out' ? OUT_COLOR : mode === 'in' ? IN_COLOR : EDGE_COLOR[e.type];
      const s = slot.get(e.id) ?? { i: 0, n: 1 };
      const offset = e.sourceId === e.targetId ? s.i * 40 : (s.i - (s.n - 1) / 2) * 56;
      return {
        id: e.id,
        type: 'rel',
        source: e.sourceId,
        target: e.targetId,
        hidden: !vis.edges.has(e.id),
        selected: sel?.kind === 'edge' && sel.id === e.id,
        markerEnd: { type: MarkerType.ArrowClosed, color, width: 18, height: 18 },
        data: { edge: e, offset, flip: e.sourceId < e.targetId ? 1 : -1, mode, color },
      };
    });
    return { nodes, edges };
  }, [full, positions, selection, filters, canEdit]);

  // The nodes React Flow draws keep their measured size and in-flight drag position across our updates.
  const [nodes, setNodes] = useState<AnyNode[]>([]);
  useEffect(() => {
    setNodes((prev) => {
      const byId = new Map(prev.map((n) => [n.id, n]));
      return derived.nodes.map((d) => {
        const p = byId.get(d.id);
        return (p ? { ...p, position: p.dragging ? p.position : d.position, data: d.data, hidden: d.hidden, selected: d.selected } : d) as AnyNode;
      });
    });
  }, [derived.nodes]);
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
        onEdgeClick={(_, e) => select({ kind: 'edge', id: e.id })}
        onPaneClick={() => select(null)}
        onNodeDragStop={(_, __, dragged) => {
          const moved: Record<string, { x: number; y: number }> = {};
          for (const n of dragged) if (n.type === 'card') moved[n.id] = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
          // Dropping cards next to others groups them (store.dropNodes infers the groups from the positions).
          if (Object.keys(moved).length) dropNodes(moved);
        }}
        onConnect={onConnect}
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
        <Background gap={22} size={1.4} className="flow-bg" />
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
