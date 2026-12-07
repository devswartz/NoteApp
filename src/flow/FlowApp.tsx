// Notivelo Flow: the /flow/* routes. Loaded lazily (src/App.tsx) so React Flow and elkjs stay out of the notes bundle.
import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { ChevronLeft, GitMerge, Grid3x3, History, LayoutGrid, Maximize2, Network, Pencil, Plus, Redo2, Spline, Undo2 } from 'lucide-react';
import { selectWorkspace, useStore } from '../store.ts';
import { platform } from '../platform/index.ts';
import { Button, EmptyState, IconButton, Skeleton } from '../components/ui.tsx';
import { DialogHost, promptDialog } from '../components/shell/dialogs.tsx';
import { APP_NAME } from '../../shared/config.ts';
import { freeSpot } from './layout.ts';
import { GraphList } from './GraphList.tsx';
import { GraphCanvas, useCanEdit, type CanvasApi } from './GraphCanvas.tsx';
import { SidePanel } from './SidePanel.tsx';
import { FilterBar } from './FilterBar.tsx';
import { GraphEditDialog } from './GraphEditDialog.tsx';
import { RelationshipDialog } from './RelationshipDialog.tsx';
import { useFlowEvents, useFlowPoll } from './events.ts';
import { HistoryPanel } from './HistoryPanel.tsx';
import { actorName, addNode, closeGraph, openGraph, redoLast, runAutoLayout, select, setDensity, setGrid, toggleHistory, toggleShowAll, undoLast, useFlow } from './store.ts';
import type { FlowDensity } from '../../shared/flow.ts';
import './flow.css';

/** A small popover from a grid icon: snap to grid on/off and the grid size (saved with the graph). */
function GridControl({ snap, size }: { snap: boolean; size: number }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <div className="flow-grid" ref={box}>
      <Button size="sm" icon={<Grid3x3 size={15} />} aria-pressed={snap} aria-expanded={open} className={snap ? 'is-on' : ''} onClick={() => setOpen(!open)} title="Snap to grid">
        {snap ? `Grid ${size}` : 'Grid'}
      </Button>
      {open && (
        <div className="flow-grid-pop" role="dialog" aria-label="Snap to grid">
          <label className="flow-grid-row">
            <input type="checkbox" checked={snap} onChange={(e) => setGrid({ snapToGrid: e.target.checked })} data-testid="flow-snap-toggle" />
            Snap to grid
          </label>
          <div className="flow-grid-sizes" role="group" aria-label="Grid size">
            {([8, 16, 24, 32] as const).map((n) => (
              <button key={n} type="button" className={`flow-grid-size ${size === n ? 'is-on' : ''}`} aria-pressed={size === n} onClick={() => setGrid({ gridSize: n })}>
                {n}
              </button>
            ))}
            <span>px</span>
          </div>
        </div>
      )}
    </div>
  );
}

export default function FlowApp() {
  useFlowEvents();
  useFlowPoll();
  const wsId = useStore((s) => s.wsId);
  const workspaces = useStore((s) => s.workspaces);
  // Flow follows the app's current workspace; with none picked yet, the last one used (or the first).
  useEffect(() => {
    if (wsId || !workspaces.length) return;
    const last = platform.kv.get('noteapp.lastWs');
    void selectWorkspace((workspaces.find((w) => w.id === last) ?? workspaces[0]!).id);
  }, [wsId, workspaces]);
  return (
    <div className="flow-app">
      <header className="flow-top">
        <Link to="/" className="flow-brand" aria-label={`${APP_NAME} home`}>
          <img src="/icon.svg" alt="" width={22} height={22} />
          <span>{APP_NAME}</span>
          <b>Flow</b>
        </Link>
        <div className="flow-top-right">
          {workspaces.length > 1 && (
            <select
              className="input input-sm flow-ws"
              aria-label="Workspace"
              value={wsId ?? ''}
              onChange={(e) => void selectWorkspace(e.target.value)}
            >
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          )}
          <Link to="/" className="btn-ghost flow-back">
            <ChevronLeft size={15} /> Notes
          </Link>
        </div>
      </header>
      <main className="flow-main">
        <Routes>
          <Route index element={<GraphList />} />
          <Route path="g/:graphId" element={<GraphView />} />
          <Route path="*" element={<Navigate to="/flow" replace />} />
        </Routes>
      </main>
      <DialogHost />
    </div>
  );
}

function GraphView() {
  const { graphId = '' } = useParams();
  const nav = useNavigate();
  const full = useFlow((s) => s.full);
  const loading = useFlow((s) => s.loading);
  const gone = useFlow((s) => s.gone);
  const error = useFlow((s) => s.error);
  const hasSelection = useFlow((s) => !!s.selection);
  const showAll = useFlow((s) => s.showAll);
  const density = useFlow((s) => s.density);
  const historyOpen = useFlow((s) => s.historyOpen);
  const undoStep = useFlow((s) => s.history?.undo ?? null);
  const redoStep = useFlow((s) => s.history?.redo ?? null);
  const restoring = useFlow((s) => s.restoring);
  const canEdit = useCanEdit();
  const canvas = useRef<CanvasApi | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [relOpen, setRelOpen] = useState<{ sourceId?: string } | null>(null);
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;

  useEffect(() => {
    void openGraph(graphId);
    return closeGraph;
  }, [graphId]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || !!t?.isContentEditable;
      if (e.key === 'Escape' && !typing) select(null);
      // Undo / redo for the graph (Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z, Ctrl+Y). Text fields keep their own undo.
      if (typing || !(e.ctrlKey || e.metaKey) || e.altKey || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const k = e.key.toLowerCase();
      if (k === 'z' || (k === 'y' && e.ctrlKey && !e.metaKey)) {
        if (!canEditRef.current) return;
        e.preventDefault();
        void (k === 'y' || e.shiftKey ? redoLast() : undoLast());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (gone)
    return (
      <EmptyState
        icon={<Network size={22} />}
        title="This graph isn’t available"
        description="It was deleted, or you don’t have access to it."
        action={<Button onClick={() => nav('/flow')}>Back to graphs</Button>}
      />
    );
  if (!full)
    return error ? (
      <EmptyState title="Couldn’t load this graph" description={error} action={<Button onClick={() => void openGraph(graphId)}>Try again</Button>} />
    ) : (
      <div className="flow-loading" aria-busy={loading}>
        <Skeleton width={240} height={22} />
      </div>
    );

  const addNew = async () => {
    const name = await promptDialog({ title: 'New node', label: 'Name', placeholder: 'e.g. Billing service', confirmLabel: 'Add node' });
    if (!name) return;
    const at = freeSpot(canvas.current?.centre() ?? { x: 0, y: 0 }, useFlow.getState().positions);
    await addNode({ name, type: 'service' }, at);
  };

  return (
    <div className="flow-graph">
      <div className="flow-bar">
        <IconButton label="All graphs" size="sm" onClick={() => nav('/flow')}>
          <ChevronLeft size={17} />
        </IconButton>
        <div className="flow-titleblock">
          <h1 className="flow-title" data-testid="flow-title">
            {full.graph.name}
          </h1>
          {full.graph.description && (
            <p className="flow-subtitle" data-testid="flow-subtitle" title={full.graph.description}>
              {full.graph.description}
            </p>
          )}
        </div>
        {canEdit && (
          <IconButton label="Edit name and description" size="sm" onClick={() => setEditOpen(true)}>
            <Pencil size={14} />
          </IconButton>
        )}
        <span className="flow-count">
          {full.nodes.length} nodes · {full.edges.length} relationships
        </span>
        <div className="flow-bar-actions">
          {canEdit && (
            <>
              <Button size="sm" icon={<Plus size={15} />} onClick={() => void addNew()}>
                Add node
              </Button>
              <Button size="sm" icon={<Spline size={15} />} disabled={full.nodes.length < 1} onClick={() => setRelOpen({})}>
                Add relationship
              </Button>
            </>
          )}
          <Button
            size="sm"
            icon={<GitMerge size={15} />}
            aria-pressed={showAll}
            className={showAll ? 'is-on' : ''}
            disabled={!full.edges.length}
            onClick={toggleShowAll}
            data-testid="flow-show-all"
            title={showAll ? 'On: every relationship shows its label. Click to show labels only on hover again' : 'Show every relationship with its label (stays on until you turn it off)'}
          >
            Show all connections
          </Button>
          {canEdit && (
            <div className="flow-autolayout" role="group" aria-label="Auto layout">
              <Button size="sm" icon={<LayoutGrid size={15} />} disabled={!full.nodes.length} onClick={() => void runAutoLayout()}>
                Auto layout
              </Button>
              <select
                className="input input-sm flow-density"
                aria-label="Auto layout spacing"
                title="How tightly Auto layout packs the cards (remembered for this graph)"
                value={density}
                data-testid="flow-density"
                onChange={(e) => setDensity(e.target.value as FlowDensity)}
              >
                <option value="compact">Compact</option>
                <option value="normal">Normal</option>
                <option value="roomy">Roomy</option>
              </select>
            </div>
          )}
          {canEdit && <GridControl snap={full.snapToGrid} size={full.gridSize} />}
          {canEdit && (
            <>
              <IconButton
                label={undoStep ? `Undo: ${undoStep.revision.summary}${undoStep.mine ? '' : ` (by ${actorName(undoStep.revision)})`}` : 'Nothing to undo'}
                shortcut="Ctrl+Z"
                size="sm"
                disabled={!undoStep || restoring}
                onClick={() => void undoLast()}
                data-testid="flow-undo"
              >
                <Undo2 size={15} />
              </IconButton>
              <IconButton
                label={redoStep ? `Redo: ${redoStep.revision.summary}` : 'Nothing to redo'}
                shortcut="Shift+Ctrl+Z"
                size="sm"
                disabled={!redoStep || restoring}
                onClick={() => void redoLast()}
                data-testid="flow-redo"
              >
                <Redo2 size={15} />
              </IconButton>
            </>
          )}
          <Button
            size="sm"
            icon={<History size={15} />}
            aria-pressed={historyOpen}
            className={historyOpen ? 'is-on' : ''}
            onClick={() => toggleHistory()}
            data-testid="flow-history-toggle"
            title="Every change to this graph, by people and AI apps; restore any version"
          >
            History
          </Button>
          <IconButton label="Fit to screen" size="sm" onClick={() => canvas.current?.fit()}>
            <Maximize2 size={15} />
          </IconButton>
        </div>
      </div>
      <FilterBar />
      <div className={`flow-stage ${hasSelection || historyOpen ? 'has-panel' : ''}`}>
        {full.nodes.length === 0 && (
          <div className="flow-empty">
            <EmptyState
              icon={<Network size={22} />}
              title="An empty map"
              description="Add the first node, or ask your AI assistant to build this graph from your notes."
              action={
                canEdit && (
                  <Button variant="primary" icon={<Plus size={16} />} onClick={() => void addNew()}>
                    Add node
                  </Button>
                )
              }
            />
          </div>
        )}
        <GraphCanvas apiRef={canvas} canEdit={canEdit} />
        {historyOpen ? <HistoryPanel /> : <SidePanel canEdit={canEdit} onAddRelationship={(sourceId) => setRelOpen({ sourceId })} />}
      </div>
      <GraphEditDialog open={editOpen} graph={full.graph} onClose={() => setEditOpen(false)} />
      <RelationshipDialog open={!!relOpen} sourceId={relOpen?.sourceId} onClose={() => setRelOpen(null)} />
    </div>
  );
}
