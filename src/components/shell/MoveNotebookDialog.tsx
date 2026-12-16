// "Move to workspace…" (notebook menu): pick another of your workspaces, see what the move changes, confirm.
// POST /notebooks/:id/move-workspace (server/data/tree/moveWorkspace.ts) runs first as a dry run, so the confirm step
// lists exactly what the move will do: people who lose access, grants removed, tasks unassigned, tags dropped.
// Open it with openMoveNotebook(nb); <MoveNotebookHost /> is mounted once in the app shell. The picker looks like the
// page and section "Move to…" dialog (MoveDialog.tsx).
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { create } from 'zustand';
import { Check, Search } from 'lucide-react';
import { ApiError, post } from '../../api.ts';
import { errorToast, toast, useStore } from '../../store.ts';
import { loadUnifiedTree, useUnified } from '../../store/unified.ts';
import { Button, Dialog, Input } from '../ui.tsx';
import { WorkspaceIcon } from '../WorkspaceIcon.tsx';
import { t } from '../../i18n/index.ts';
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

/** `direct`: opened by a drop on a workspace (the picker is skipped; a failed dry run just closes). */
const useMoveNotebook = create<{ nb: Target | null; step: Step; direct: boolean }>(() => ({ nb: null, step: { kind: 'pick' }, direct: false }));

/** Opens "Move to workspace…" for a notebook. */
export const openMoveNotebook = (nb: Target) => useMoveNotebook.setState({ nb, step: { kind: 'pick' }, direct: false });
const close = () => useMoveNotebook.setState({ nb: null, step: { kind: 'pick' }, direct: false });

/** A notebook dropped on a workspace (the switcher): straight to the confirm step. Nothing moves without it. */
export function startMoveNotebook(nb: Target, to: Workspace) {
  useMoveNotebook.setState({ nb, step: { kind: 'loading', to }, direct: true });
  return planMove(nb, to);
}

async function planMove(nb: Target, to: Workspace) {
  useMoveNotebook.setState({ step: { kind: 'loading', to } });
  try {
    const plan = await post<MoveNotebookResult>(`/notebooks/${nb.id}/move-workspace`, { workspaceId: to.id, dryRun: true });
    if (useMoveNotebook.getState().nb?.id === nb.id) useMoveNotebook.setState({ step: { kind: 'confirm', to, plan } });
  } catch (e) {
    if (useMoveNotebook.getState().direct) close();
    else useMoveNotebook.setState({ step: { kind: 'pick' } });
    errorToast(moveError(e));
  }
}

/** Workspaces a notebook could move into: the user's others where they can add notebooks (member or above). */
export function moveTargets(workspaces: Workspace[] | undefined, fromId: string): Workspace[] {
  return (workspaces ?? []).filter((w) => w.id !== fromId && w.role !== 'viewer');
}

/** A server from before move-workspace answers 404 with no code (the route doesn't exist). */
function moveError(e: unknown): unknown {
  if (e instanceof ApiError && e.status === 404 && !e.code) return new Error(t('moveNotebook.oldServer'));
  return e;
}

/**
 * Where the open view goes once its notebook has moved: the same page, or the same section's page list, under the new
 * workspace. Null when what is open isn't in the moved notebook. Read before the move, while the open tree still has it.
 */
function followMovedNotebook(nbId: string, from: string, to: string): string | null {
  const { pathname, search } = window.location;
  const prefix = `/w/${from}/`;
  if (!pathname.startsWith(prefix)) return null;
  const tree = useStore.getState().tree;
  const inNotebook = (sectionId: string | null | undefined) => !!sectionId && tree.sections.find((x) => x.id === sectionId)?.notebookId === nbId;
  const page = /^p\/([^/]+)/.exec(pathname.slice(prefix.length))?.[1];
  const sec = new URLSearchParams(search).get('sec');
  const ours = page ? inNotebook(tree.pages.find((x) => x.id === page)?.sectionId) : inNotebook(sec);
  return ours ? `/w/${to}/${pathname.slice(prefix.length)}${search}` : null;
}

const people = (list: { name: string }[]) => list.map((p) => p.name).join(', ');

export function MoveNotebookHost() {
  const { nb, step, direct } = useMoveNotebook();
  const workspaces = useUnified((s) => s.tree?.workspaces);
  const [q, setQ] = useState('');
  const navigate = useNavigate();
  if (!nb) return null;
  const from = workspaces?.find((w) => w.id === nb.workspaceId);
  const needle = q.trim().toLowerCase();
  const targets = moveTargets(workspaces, nb.workspaceId).filter((w) => !needle || w.name.toLowerCase().includes(needle));

  const pick = (to: Workspace) => planMove(nb, to);

  const runMove = async (to: Workspace, plan: MoveNotebookResult) => {
    useMoveNotebook.setState({ step: { kind: 'moving', to, plan } });
    const follow = followMovedNotebook(nb.id, nb.workspaceId, to.id);
    try {
      const r = await post<MoveNotebookResult>(`/notebooks/${nb.id}/move-workspace`, { workspaceId: to.id });
      close();
      // What is open was in the notebook: it follows the notebook into the new workspace.
      if (follow) navigate(follow, { replace: true });
      setQ('');
      void loadUnifiedTree();
      const lost = r.removedAccess.length;
      toast(lost ? t(lost === 1 ? 'moveNotebook.movedLostOne' : 'moveNotebook.movedLost', { name: nb.name, to: to.name, count: lost }) : t('moveNotebook.moved', { name: nb.name, to: to.name }));
    } catch (e) {
      useMoveNotebook.setState({ step: { kind: 'confirm', to, plan } });
      errorToast(moveError(e));
    }
  };

  if (direct && step.kind === 'loading') return null; // the dry run of a drop: the confirm step opens when it is back
  if (step.kind === 'confirm' || step.kind === 'moving') {
    const { to, plan } = step;
    const effects: React.ReactNode[] = [];
    if (plan.removedAccess.length)
      effects.push(
        <li key="access">
          <strong>{t('moveNotebook.losingAccess')}</strong> {t(plan.removedAccess.length === 1 ? 'moveNotebook.notInOne' : 'moveNotebook.notIn', { people: people(plan.removedAccess), to: to.name })}
        </li>,
      );
    const teams = plan.removedGrants.filter((g) => g.kind === 'team');
    if (teams.length)
      effects.push(
        <li key="teams">
          <strong>{t('moveNotebook.teamsRemoved')}</strong> {t('moveNotebook.teamsStay', { teams: people(teams), from: from?.name ?? t('moveNotebook.oldWorkspace') })}
        </li>,
      );
    if (plan.sharedWithWorkspace)
      effects.push(
        <li key="ws">
          {t('moveNotebook.sharedWithWorkspace', { to: to.name })}
        </li>,
      );
    if (plan.unassigned.length)
      effects.push(
        <li key="unassigned">
          <strong>{t(plan.unassigned.length === 1 ? 'moveNotebook.unassignedOne' : 'moveNotebook.unassigned', { count: plan.unassigned.length })}</strong>{' '}
          {plan.unassigned
            .slice(0, 5)
            .map((u) => `“${u.title || t('moveNotebook.untitled')}” (${u.name})`)
            .join(', ')}
          {plan.unassigned.length > 5 ? t('moveNotebook.andMore', { count: plan.unassigned.length - 5 }) : ''}
        </li>,
      );
    if (plan.droppedTags.length)
      effects.push(
        <li key="tags">
          <strong>{t('moveNotebook.tagsRemoved')}</strong> {t('moveNotebook.tagsRemovedWhy', { to: to.name, tags: plan.droppedTags.join(', ') })}
        </li>,
      );
    if (plan.teamsRemoved)
      effects.push(
        <li key="taskteams">
          {t(plan.teamsRemoved === 1 ? 'moveNotebook.taskTeamOne' : 'moveNotebook.taskTeam', { count: plan.teamsRemoved })}
        </li>,
      );
    return (
      <Dialog
        open
        size="sm"
        onClose={() => step.kind === 'confirm' && close()}
        title={t('moveNotebook.confirmTitle', { name: nb.name, to: to.name })}
        description={t(plan.movedTasks === 1 ? 'moveNotebook.whatMovesOne' : plan.movedTasks ? 'moveNotebook.whatMovesTasks' : 'moveNotebook.whatMoves', { count: plan.movedTasks })}
        footer={
          <>
            <Button variant="ghost" onClick={() => useMoveNotebook.setState({ step: { kind: 'pick' } })} disabled={step.kind === 'moving'}>
              {t('moveNotebook.back')}
            </Button>
            <Button variant="primary" onClick={() => void runMove(to, plan)} loading={step.kind === 'moving'} autoFocus>
              {t('moveNotebook.confirm')}
            </Button>
          </>
        }
      >
        {effects.length ? <ul className="move-effects">{effects}</ul> : <p className="muted">{t('moveNotebook.noEffects')}</p>}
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
      title={t('moveNotebook.title', { name: nb.name })}
      size="sm"
    >
      <Input icon={<Search size={15} />} placeholder={t('moveNotebook.filter')} value={q} onChange={(e) => setQ(e.target.value)} autoFocus aria-label={t('moveNotebook.filterLabel')} />
      <div className="move-list" role="listbox" aria-label={t('moveNotebook.listLabel')}>
        {from && (
          <div className="move-group">
            <div className="move-group-title">{t('moveNotebook.nowIn')}</div>
            <button type="button" role="option" aria-selected className="move-option" disabled>
              <WorkspaceIcon ws={from} />
              <span className="grow truncate">{from.name}</span>
              <Check size={14} className="menu-check" />
            </button>
          </div>
        )}
        <div className="move-group">
          <div className="move-group-title">{t('moveNotebook.moveTo')}</div>
          {targets.map((w) => (
            <button key={w.id} type="button" role="option" aria-selected={false} className="move-option" disabled={step.kind === 'loading'} onClick={() => void pick(w)}>
              <WorkspaceIcon ws={w} />
              <span className="grow truncate">{w.name}</span>
            </button>
          ))}
          {!targets.length && <p className="muted small move-empty">{needle ? t('moveNotebook.noMatch') : t('moveNotebook.noTargets')}</p>}
        </div>
      </div>
    </Dialog>
  );
}
