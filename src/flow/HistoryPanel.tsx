// The History panel: every revision of the open graph (server/flow/history.ts), newest first, with who made it (a
// person, or an AI app through the connector), when and what. Members can restore any revision; a restore is
// recorded as a new revision, so nothing is lost.
import { format, formatDistanceToNowStrict } from 'date-fns';
import { Bot, History, RotateCcw, X } from 'lucide-react';
import { Button, IconButton } from '../components/ui.tsx';
import { useStore } from '../store.ts';
import type { FlowRevision } from '../../shared/flow.ts';
import { actorName, restoreTo, toggleHistory, useFlow } from './store.ts';

const KIND: Record<FlowRevision['kind'], string> = {
  base: 'Before history',
  created: 'Created',
  edit: 'Edit',
  batch: 'Several changes',
  layout: 'Layout',
  arrange: 'Arrange',
  graph: 'Name',
  undo: 'Undo',
  redo: 'Redo',
  restore: 'Restore',
};

export function HistoryPanel() {
  const history = useFlow((s) => s.history);
  const restoring = useFlow((s) => s.restoring);
  const me = useStore((s) => s.user?.id);
  const revisions = history?.revisions ?? [];
  return (
    <aside className="flow-panel flow-history" aria-label="History" data-testid="flow-history">
      <div className="flow-panel-head">
        <div className="flow-panel-title">
          <History size={18} />
          <h2>History</h2>
        </div>
        <IconButton label="Close history" size="sm" onClick={() => toggleHistory(false)}>
          <X size={16} />
        </IconButton>
      </div>
      <div className="flow-panel-body">
        <p className="flow-history-note">
          Every change to this graph, by people and AI apps. Restoring a version is itself recorded here, so it can be undone too.
        </p>
        {!history && <p className="flow-history-note">Loading…</p>}
        <ol className="flow-history-list">
          {revisions.map((r) => {
            const mine = r.actor.kind === 'user' && !!me && r.actor.userId === me;
            const at = new Date(r.createdAt);
            return (
              <li key={r.id} className={`flow-history-item ${r.current ? 'is-current' : ''}`} data-testid="flow-history-item">
                <div className="flow-history-meta">
                  <span className="flow-history-kind">{KIND[r.kind] ?? r.kind}</span>
                  <span className="flow-history-who" title={r.actor.kind === 'agent' ? 'Made by an AI app through the Notivelo connector' : undefined}>
                    {r.actor.kind === 'agent' && <Bot size={13} aria-label="AI app" />}
                    {actorName(r, mine)}
                  </span>
                  <time dateTime={r.createdAt} title={format(at, 'PPpp')}>
                    {formatDistanceToNowStrict(at, { addSuffix: true })}
                  </time>
                </div>
                <div className="flow-history-summary">{r.summary}</div>
                <div className="flow-history-actions">
                  {r.current ? (
                    <span className="flow-history-current">Current</span>
                  ) : (
                    history?.canRestore && (
                      <Button size="sm" variant="ghost" icon={<RotateCcw size={13} />} disabled={restoring} onClick={() => void restoreTo(r)}>
                        Restore this version
                      </Button>
                    )
                  )}
                  <span className="flow-history-id">#{r.id}</span>
                </div>
              </li>
            );
          })}
        </ol>
      </div>
    </aside>
  );
}
