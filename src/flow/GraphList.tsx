// /flow: the graphs of the current workspace, and "New graph". A workspace can hold any number of graphs.
import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Network, Plus, Trash2 } from 'lucide-react';
import { useStore } from '../store.ts';
import { Button, EmptyState, IconButton, SkeletonList } from '../components/ui.tsx';
import { confirmDialog, promptDialog } from '../components/shell/dialogs.tsx';
import { loadGraphs, newGraph, removeGraph, useFlow } from './store.ts';

export function GraphList() {
  const wsId = useStore((s) => s.wsId);
  const role = useStore((s) => s.workspaces.find((w) => w.id === s.wsId)?.role);
  const graphs = useFlow((s) => s.graphs);
  const loaded = useFlow((s) => s.graphsLoaded && s.graphsWs === wsId);
  const error = useFlow((s) => s.error);
  const nav = useNavigate();
  const canEdit = role !== 'viewer';
  useEffect(() => {
    if (wsId) void loadGraphs(wsId);
  }, [wsId]);

  const create = async () => {
    if (!wsId) return;
    const name = await promptDialog({ title: 'New graph', label: 'Name', placeholder: 'e.g. Platform architecture', confirmLabel: 'Create' });
    if (!name) return;
    const g = await newGraph(wsId, name);
    if (g) nav(`/flow/g/${g.id}`);
  };

  return (
    <div className="flow-list" data-testid="flow-list">
      <div className="flow-list-head">
        <div>
          <h1>Graphs</h1>
          <p className="flow-muted">Maps of applications, services, databases and how they relate.</p>
        </div>
        {canEdit && (
          <Button variant="primary" icon={<Plus size={16} />} onClick={() => void create()}>
            New graph
          </Button>
        )}
      </div>
      {!loaded ? (
        <SkeletonList rows={3} />
      ) : error && !graphs.length ? (
        <EmptyState title="Couldn’t load graphs" description={error} />
      ) : !graphs.length ? (
        <EmptyState
          icon={<Network size={22} />}
          title="No graphs yet"
          description="Create a graph to map your architecture, or ask your AI assistant to draw one from your notes."
          action={
            canEdit && (
              <Button variant="primary" icon={<Plus size={16} />} onClick={() => void create()}>
                New graph
              </Button>
            )
          }
        />
      ) : (
        <ul className="flow-cards">
          {graphs.map((g) => (
            <li key={g.id} className="flow-card">
              <button type="button" className="flow-card-main" onClick={() => nav(`/flow/g/${g.id}`)}>
                <span className="flow-card-icon">
                  <Network size={18} />
                </span>
                <span className="flow-card-name">{g.name}</span>
                <span className="flow-card-meta">
                  {g.nodeCount} node{g.nodeCount === 1 ? '' : 's'} · {g.edgeCount} relationship{g.edgeCount === 1 ? '' : 's'}
                </span>
                {g.description && <span className="flow-card-desc">{g.description}</span>}
              </button>
              {canEdit && (
                <IconButton
                  label={`Delete ${g.name}`}
                  size="sm"
                  className="flow-card-del"
                  onClick={async () => {
                    const ok = await confirmDialog({
                      title: `Delete “${g.name}”?`,
                      message: 'Its nodes and relationships are deleted with it. This can’t be undone.',
                      confirmLabel: 'Delete',
                      danger: true,
                    });
                    if (ok) void removeGraph(g);
                  }}
                >
                  <Trash2 size={15} />
                </IconButton>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
