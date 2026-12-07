// Unified workspaces (phase 3, chunk A): the notebook dropdown's contents when the server has the account-wide
// calls. Every notebook the user can see, grouped by workspace (GET /tree, server order): one collapsible header
// per workspace (collapsed state kept per device), its notebooks ("Only you" lock, a hint for view-only), and
// "New notebook" at the end of each group. Owners/admins also see the workspace's other notebooks greyed, with their
// owner: never openable (decision 3). Picking a notebook of another workspace opens it under that workspace's
// route (no workspace switching). Plan: docs/design/unified-workspaces-web-plan.md §3 A.
//
// Selector contract for other chunks' specs: `.nb-menu .nb-ws-group[data-ws-id]`, with a header button named
// after the workspace.
import { useNavigate } from 'react-router-dom';
import { BookPlus, ChevronDown, Eye, Lock } from 'lucide-react';
import { toast, useStore } from '../../store.ts';
import { notebooksByWorkspace, useUnified, type WorkspaceGroup } from '../../store/unified.ts';
import { MenuItem, MenuLabel } from '../ui.tsx';
import type { OtherNotebook, TreeNotebook } from '../../../shared/types.ts';
import { sidebar, useSidebar } from './sidebarState.ts';
import { dragProps, dropClass, dropProps, moveNotebook, useDnd } from './treeDnd.ts';
import { notebookTarget } from './navState.ts';
import { openNewNotebook } from './NewNotebookDialog.tsx';
import './NotebookGroups.css';

/** platform-kv-backed collapsed state (sidebarState `collapsed`) for a workspace group in the dropdown. */
export const groupKey = (wsId: string) => `nbws:${wsId}`;

/**
 * "New notebook" in a given workspace. Chunk C provides `openNewNotebook({ workspaceId })`; until it lands, open
 * that workspace first (its route), then today's dialog, which creates in the current workspace.
 */
export function newNotebookIn(workspaceId: string, navigate: (to: string) => void) {
  if (useStore.getState().wsId === workspaceId) return openNewNotebook();
  navigate(`/w/${workspaceId}/notes`);
  const unsub = useStore.subscribe((s) => {
    if (s.wsId !== workspaceId) return;
    unsub();
    openNewNotebook();
  });
  setTimeout(unsub, 10_000); // never opened (offline, removed meanwhile): stop waiting
}

/**
 * A notebook of the workspace the user has no grant on (owners/admins): chunk C's `openNotebookAccess(nb)` shows
 * its owner and access options. Until it lands, say whom to ask.
 */
export function openOtherNotebook(nb: OtherNotebook & { workspaceId: string }) {
  toast(`“${nb.name}” belongs to ${nb.createdByName ?? 'someone else'}. Ask them to share it with you.`);
}

export function NotebookGroups({ currentNbId, canDrag }: { currentNbId: string | null; canDrag: boolean }) {
  const tree = useUnified((s) => s.tree);
  const groups = notebooksByWorkspace(tree);
  return (
    <>
      {groups.map((g) => (
        <WorkspaceNotebooks key={g.workspace.id} group={g} currentNbId={currentNbId} canDrag={canDrag} />
      ))}
    </>
  );
}

function WorkspaceNotebooks({ group, currentNbId, canDrag }: { group: WorkspaceGroup; currentNbId: string | null; canDrag: boolean }) {
  const { workspace: w, notebooks, otherNotebooks } = group;
  const closed = useSidebar((s) => !!s.collapsed[groupKey(w.id)]);
  const wsId = useStore((s) => s.wsId);
  const navigate = useNavigate();
  const drop = useDnd((s) => s.drop);
  const canCreate = w.role !== 'viewer';
  // Reordering by drag works on the open workspace's tree (treeDnd.ts), so only there.
  const draggable = canDrag && w.id === wsId;
  const item = (n: TreeNotebook) => (
    <div
      key={n.id}
      className={`nb-option ${dropClass(`pick-${n.id}`, drop)}`}
      {...dragProps('notebook', n.id, draggable)}
      {...(draggable
        ? dropProps('notebook', `pick-${n.id}`, (where) => {
            const drag = useDnd.getState().drag;
            if (drag?.kind === 'notebook') void moveNotebook(drag.id, n.id, where === 'inside' ? 'after' : where);
          })
        : {})}
    >
      <MenuItem
        icon={
          <span className="nb-icon" aria-hidden="true" style={{ background: n.color }}>
            {n.name[0]?.toUpperCase()}
          </span>
        }
        checked={n.id === currentNbId}
        hint={
          n.onlyMe || n.myRole === 'view' ? (
            <span className="nb-ws-hints">
              {n.myRole === 'view' && (
                <span className="nb-ws-role" title="You can view this notebook">
                  <Eye size={12} aria-hidden="true" /> View
                </span>
              )}
              {n.onlyMe && <Lock size={12} aria-label="Only you" />}
            </span>
          ) : undefined
        }
        onSelect={() => navigate(notebookTarget(wsId ?? w.id, n.id))}
      >
        {n.name}
      </MenuItem>
    </div>
  );
  return (
    <div className={`nb-ws-group ${closed ? 'is-closed' : ''}`} data-ws-id={w.id} role="group" aria-label={w.name}>
      <button
        type="button"
        className="menu-item nb-ws-head"
        aria-expanded={!closed}
        title={closed ? `Show ${w.name}` : `Hide ${w.name}`}
        onClick={(e) => {
          e.stopPropagation();
          sidebar.toggleNode(groupKey(w.id), !closed);
        }}
      >
        <span className="ws-logo sm" aria-hidden="true">
          {w.name[0]?.toUpperCase()}
        </span>
        <span className="truncate nb-ws-name">{w.name}</span>
        <ChevronDown size={13} aria-hidden="true" className={`nb-ws-chev ${closed ? 'is-closed' : ''}`} />
      </button>
      {!closed && (
        <div className="nb-ws-body">
          {notebooks.map(item)}
          {!notebooks.length && <div className="nb-ws-empty muted small">No notebooks you can open</div>}
          {otherNotebooks.length > 0 && (
            <>
              <MenuLabel>Other notebooks in {w.name}</MenuLabel>
              {otherNotebooks.map((o) => (
                <div key={o.id} className="nb-other">
                  <MenuItem
                    icon={
                      <span className="nb-icon" aria-hidden="true" style={{ background: o.color }}>
                        {o.name[0]?.toUpperCase()}
                      </span>
                    }
                    hint={<span className="truncate nb-other-owner">{o.createdByName ?? 'Unknown'}</span>}
                    onSelect={() => openOtherNotebook({ ...o, workspaceId: w.id })}
                  >
                    {o.name}
                  </MenuItem>
                </div>
              ))}
            </>
          )}
          {canCreate && (
            <div className="nb-ws-new">
              <MenuItem icon={<BookPlus size={15} />} onSelect={() => newNotebookIn(w.id, navigate)}>
                New notebook
              </MenuItem>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
