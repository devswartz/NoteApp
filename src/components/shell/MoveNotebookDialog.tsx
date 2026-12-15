// "Move to workspace…" (notebook menu): pick another of your workspaces, see what the move changes, confirm.
// POST /notebooks/:id/move-workspace (server/data/tree/moveWorkspace.ts) runs first as a dry run, so the confirm step
// lists exactly what the move will do: people who lose access, grants removed, tasks unassigned, tags dropped.
// Open it with openMoveNotebook(nb); <MoveNotebookHost /> is mounted once in the app shell. The picker looks like the
// page and section "Move to…" dialog (MoveDialog.tsx).
import { useState } from 'react';
import { create } from 'zustand';
import { Check, Search } from 'lucide-react';
import { ApiError, post } from '../../api.ts';
import { errorToast, toast } from '../../store.ts';
import { loadUnifiedTree, useUnified } from '../../store/unified.ts';
import { Button, Dialog, Input } from '../ui.tsx';
import { WorkspaceIcon } from '../WorkspaceIcon.tsx';
import type { Workspace } from '../../../shared/types.ts';

/** The server's answer (dry run or done). */
export interface MoveNotebookResult {
  ok: true;
  dryRun: boolean;
  workspaceId: string;
  removedAccess: { id: string; name: string }[];
  removedGrants: { kind: 'user' | 'team'; id: string; name: string }[];
  unassigned: { taskId: string; title: string; userId: string; name: string }[];
  droppedTags: string[];
  teamsRemoved: number;
  sharedWithWorkspace: boolean;
  movedTasks: number;
}

interface Target {
  id: string;
  name: string;
  workspaceId: string;
}
type Step = { kind: 'pick' } | { kind: 'loading'; to: Workspace } | { kind: 'confirm'; to: Workspace; plan: MoveNotebookResult } | { kind: 'moving'; to: Workspace; plan: MoveNotebookResult };

const useMoveNotebook = create<{ nb: Target | null; step: Step }>(() => ({ nb: null, step: { kind: 'pick' } }));

/** Opens "Move to workspace…" for a notebook. */
export const openMoveNotebook = (nb: Target) => useMoveNotebook.setState({ nb, step: { kind: 'pick' } });
const close = () => useMoveNotebook.setState({ nb: null, step: { kind: 'pick' } });

/** Workspaces a notebook could move into: the user's others where they can add notebooks (member or above). */
export function moveTargets(workspaces: Workspace[] | undefined, fromId: string): Workspace[] {
  return (workspaces ?? []).filter((w) => w.id !== fromId && w.role !== 'viewer');
}

/** A server from before move-workspace answers 404 with no code (the route doesn't exist). */
function moveError(e: unknown): unknown {
  if (e instanceof ApiError && e.status === 404 && !e.code) return new Error('This server can’t move notebooks between workspaces yet.');
  return e;
}

const people = (list: { name: string }[]) => list.map((p) => p.name).join(', ');

export function MoveNotebookHost() {
  const { nb, step } = useMoveNotebook();
  const workspaces = useUnified((s) => s.tree?.workspaces);
  const [q, setQ] = useState('');
  if (!nb) return null;
  const from = workspaces?.find((w) => w.id === nb.workspaceId);
  const needle = q.trim().toLowerCase();
  const targets = moveTargets(workspaces, nb.workspaceId).filter((w) => !needle || w.name.toLowerCase().includes(needle));

  const pick = async (to: Workspace) => {
    useMoveNotebook.setState({ step: { kind: 'loading', to } });
    try {
      const plan = await post<MoveNotebookResult>(`/notebooks/${nb.id}/move-workspace`, { workspaceId: to.id, dryRun: true });
      if (useMoveNotebook.getState().nb?.id === nb.id) useMoveNotebook.setState({ step: { kind: 'confirm', to, plan } });
    } catch (e) {
      useMoveNotebook.setState({ step: { kind: 'pick' } });
      errorToast(moveError(e));
    }
  };

  const confirm = async (to: Workspace, plan: MoveNotebookResult) => {
    useMoveNotebook.setState({ step: { kind: 'moving', to, plan } });
    try {
      const r = await post<MoveNotebookResult>(`/notebooks/${nb.id}/move-workspace`, { workspaceId: to.id });
      close();
      setQ('');
      void loadUnifiedTree();
      const lost = r.removedAccess.length;
      toast(`Moved “${nb.name}” to ${to.name}${lost ? `; ${lost} ${lost === 1 ? 'person' : 'people'} no longer have access` : ''}`);
    } catch (e) {
      useMoveNotebook.setState({ step: { kind: 'confirm', to, plan } });
      errorToast(moveError(e));
    }
  };

  if (step.kind === 'confirm' || step.kind === 'moving') {
    const { to, plan } = step;
    const effects: React.ReactNode[] = [];
    if (plan.removedAccess.length)
      effects.push(
        <li key="access">
          <strong>Losing access:</strong> {people(plan.removedAccess)} {plan.removedAccess.length === 1 ? 'isn’t' : 'aren’t'} in {to.name}.
        </li>,
      );
    const teams = plan.removedGrants.filter((g) => g.kind === 'team');
    if (teams.length)
      effects.push(
        <li key="teams">
          <strong>Team access removed:</strong> {people(teams)} (teams stay in {from?.name ?? 'the old workspace'}).
        </li>,
      );
    if (plan.sharedWithWorkspace)
      effects.push(
        <li key="ws">
          It’s shared with the whole workspace: everyone in {to.name} will be able to open it.
        </li>,
      );
    if (plan.unassigned.length)
      effects.push(
        <li key="unassigned">
          <strong>
            {plan.unassigned.length} {plan.unassigned.length === 1 ? 'task' : 'tasks'} unassigned:
          </strong>{' '}
          {plan.unassigned
            .slice(0, 5)
            .map((u) => `“${u.title || 'Untitled'}” (${u.name})`)
            .join(', ')}
          {plan.unassigned.length > 5 ? `, and ${plan.unassigned.length - 5} more` : ''}
        </li>,
      );
    if (plan.droppedTags.length)
      effects.push(
        <li key="tags">
          <strong>Tags removed from tasks</strong> ({to.name} has no tag of that name): {plan.droppedTags.join(', ')}
        </li>,
      );
    if (plan.teamsRemoved)
      effects.push(
        <li key="taskteams">
          {plan.teamsRemoved} {plan.teamsRemoved === 1 ? 'task loses its team' : 'tasks lose their team'}.
        </li>,
      );
    return (
      <Dialog
        open
        size="sm"
        onClose={() => step.kind === 'confirm' && close()}
        title={`Move “${nb.name}” to ${to.name}?`}
        description={`All its sections, pages, attachments and ${plan.movedTasks === 1 ? 'its task' : plan.movedTasks ? `its ${plan.movedTasks} tasks` : 'tasks'} move with it.`}
        footer={
          <>
            <Button variant="ghost" onClick={() => useMoveNotebook.setState({ step: { kind: 'pick' } })} disabled={step.kind === 'moving'}>
              Back
            </Button>
            <Button variant="primary" onClick={() => void confirm(to, plan)} loading={step.kind === 'moving'} autoFocus>
              Move notebook
            </Button>
          </>
        }
      >
        {effects.length ? <ul className="move-effects">{effects}</ul> : <p className="muted">Everyone who can open it now still can.</p>}
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onClose={() => {
        setQ('');
        close();
      }}
      title={`Move “${nb.name}” to workspace…`}
      size="sm"
    >
      <Input icon={<Search size={15} />} placeholder="Filter…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus aria-label="Filter workspaces" />
      <div className="move-list" role="listbox" aria-label="Workspaces">
        {from && (
          <div className="move-group">
            <div className="move-group-title">Now in</div>
            <button type="button" role="option" aria-selected className="move-option" disabled>
              <WorkspaceIcon ws={from} />
              <span className="grow truncate">{from.name}</span>
              <Check size={14} className="menu-check" />
            </button>
          </div>
        )}
        <div className="move-group">
          <div className="move-group-title">Move to</div>
          {targets.map((w) => (
            <button key={w.id} type="button" role="option" aria-selected={false} className="move-option" disabled={step.kind === 'loading'} onClick={() => void pick(w)}>
              <WorkspaceIcon ws={w} />
              <span className="grow truncate">{w.name}</span>
            </button>
          ))}
          {!targets.length && <p className="muted small move-empty">{needle ? 'No workspace matches.' : 'You have no other workspace where you can add notebooks.'}</p>}
        </div>
      </div>
    </Dialog>
  );
}
