// Unified workspaces (phase 3, chunk A): the notebook dropdown's contents when the server has the account-wide
// calls. Every notebook the user can see, grouped by workspace (GET /tree, server order): one collapsible header
// per workspace (collapsed state kept per device), its notebooks ("Only you" lock, a hint for view-only), and
// "New notebook" at the end of each group. Owners/admins also see the workspace's other notebooks greyed, with their
// owner: never openable (decision 3). Picking a notebook of another workspace opens it under that workspace's
// route (no workspace switching). Plan: docs/design/unified-workspaces-web-plan.md §3 A.
//
// Selector contract for other chunks' specs: `.nb-menu .nb-ws-group[data-ws-id]`, with a header button named
// after the workspace.
import { useRef, type HTMLAttributes } from 'react';
import { useNavigate } from 'react-router-dom';
import { BookPlus, ChevronDown, Eye, GripVertical, Lock } from 'lucide-react';
import { useStore } from '../../store.ts';
import { notebooksByWorkspace, useUnified, type WorkspaceGroup } from '../../store/unified.ts';
import { MenuItem, MenuLabel, useIsMobile } from '../ui.tsx';
import { ui } from '../../store/ui.ts';
import type { OtherNotebook, TreeNotebook } from '../../../shared/types.ts';
import { sidebar, useSidebar } from './sidebarState.ts';
import { dragProps, dropClass, dropProps, moveNotebook, useDnd } from './treeDnd.ts';
import { canMoveNotebook, workspaceDropFilter, workspaceDropVerdict } from './notebookDrop.ts';
import { startMoveNotebook } from './MoveNotebookDialog.tsx';
import { notebookScreen, notebookTarget } from './navState.ts';
import { openNewNotebook } from './NewNotebookDialog.tsx';
import { openNotebookAccess } from '../sharing/NotebookAccess.tsx';
import { setWorkspaceOrder, useWorkspaceOrder } from '../../store/workspaceOrder.ts';
import { useListReorder, type ListReorder } from './useListReorder.tsx';
import { NotebookGlyph, WorkspaceIcon } from '../WorkspaceIcon.tsx';
import './NotebookGroups.css';

/** platform-kv-backed collapsed state (sidebarState `collapsed`) for a workspace group in the dropdown. */
export const groupKey = (wsId: string) => `nbws:${wsId}`;

/** "New notebook" in a given workspace (C's dialog creates it there, private, then opens its Share step). */
export function newNotebookIn(workspaceId: string) {
  openNewNotebook({ workspaceId });
}

/**
 * A notebook of the workspace the user has no grant on (owners/admins): C's access dialog shows its owner,
 * "Ask <owner> to share it with you", and Take over when nobody can manage it any more.
 */
export function openOtherNotebook(nb: OtherNotebook & { workspaceId: string }) {
  openNotebookAccess(nb);
}

/** What the picker adds to each notebook row (its right-click / long-press menu). */
interface RowProps {
  (notebookId: string): HTMLAttributes<HTMLDivElement>;
}

export function NotebookGroups({ currentNbId, canDrag, onClose, rowProps }: { currentNbId: string | null; canDrag: boolean; onClose?: () => void; rowProps?: RowProps }) {
  const tree = useUnified((s) => s.tree);
  const order = useWorkspaceOrder((s) => s.order);
  const groups = notebooksByWorkspace(tree, order);
  const box = useRef<HTMLDivElement>(null);
  // Workspaces are dragged into the user's own order by the grip in their header (saved per user).
  const reorder = useListReorder(
    box,
    groups.map((g) => g.workspace.id),
    setWorkspaceOrder,
  );
  return (
    <div className="nb-ws-groups" ref={box}>
      {groups.map((g) => (
        <WorkspaceNotebooks key={g.workspace.id} group={g} currentNbId={currentNbId} canDrag={canDrag} reorder={groups.length > 1 ? reorder : null} onClose={onClose} rowProps={rowProps} />
      ))}
      {reorder.indicator}
    </div>
  );
}

function WorkspaceNotebooks({
  group,
  currentNbId,
  canDrag,
  reorder,
  onClose,
  rowProps,
}: {
  group: WorkspaceGroup;
  currentNbId: string | null;
  canDrag: boolean;
  reorder: ListReorder | null;
  onClose?: () => void;
  rowProps?: RowProps;
}) {
  const { workspace: w, notebooks, otherNotebooks } = group;
  const closed = useSidebar((s) => !!s.collapsed[groupKey(w.id)]);
  const wsId = useStore((s) => s.wsId);
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const drop = useDnd((s) => s.drop);
  const canCreate = w.role !== 'viewer';
  // Reordering by drag works on the open workspace's tree (treeDnd.ts), so only there.
  const draggable = canDrag && w.id === wsId;
  // A notebook the user can Manage can also be dragged onto another workspace's group to move it there.
  const myRole = (id: string) => useUnified.getState().tree?.workspaces.flatMap((x) => x.notebooks).find((n) => n.id === id)?.myRole;
  const dragging = useDnd((s) => s.drag);
  const verdict = workspaceDropVerdict(dragging, w, myRole);
  const groupDrop = dropProps(
    'workspace',
    `ws-${w.id}`,
    () => {
      const drag = useDnd.getState().drag;
      const nb = useUnified.getState().tree?.workspaces.flatMap((x) => x.notebooks).find((n) => n.id === drag?.id);
      if (!drag?.wsId || !nb) return;
      onClose?.();
      void startMoveNotebook({ id: nb.id, name: nb.name, workspaceId: drag.wsId }, w);
    },
    workspaceDropFilter(w, myRole),
  );
  const item = (n: TreeNotebook) => (
    <div
      key={n.id}
      className={`nb-option ${dropClass(`pick-${n.id}`, drop)}`}
      {...rowProps?.(n.id)}
      {...dragProps('notebook', n.id, draggable || canMoveNotebook(n.myRole), w.id)}
      {...(draggable
        ? dropProps(
            'notebook',
            `pick-${n.id}`,
            (where) => {
              const drag = useDnd.getState().drag;
              if (drag?.kind === 'notebook') void moveNotebook(drag.id, n.id, where === 'inside' ? 'after' : where);
            },
            // Reordering is within one workspace; a notebook from another one is for the group's drop (move).
            (drag) => drag.wsId === w.id,
          )
        : {})}
    >
      <MenuItem
        icon={<NotebookGlyph color={n.color} name={n.name} />}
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
        onSelect={() => {
          if (!isMobile) return void navigate(notebookTarget(wsId ?? w.id, n.id));
          ui.setSidebar(false); // also when that screen is already open behind the drawer
          navigate(notebookScreen(wsId ?? w.id, n.id));
        }}
      >
        {n.name}
      </MenuItem>
    </div>
  );
  return (
    <div
      className={`nb-ws-group ${closed ? 'is-closed' : ''} ${reorder?.dragging === w.id ? 'is-reordering' : ''} ${dropClass(`ws-${w.id}`, drop)} ${verdict === 'deny' ? 'is-no-drop' : ''}`}
      {...groupDrop}
      data-ws-id={w.id}
      data-reorder-id={w.id}
      role="group"
      aria-label={w.name}
    >
      <div className="nb-ws-headrow">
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
          <WorkspaceIcon ws={w} size={20} />
          <span className="truncate nb-ws-name">{w.name}</span>
          <ChevronDown size={13} aria-hidden="true" className={`nb-ws-chev ${closed ? 'is-closed' : ''}`} />
        </button>
        {/* The grip sits at the header's right end, so the header starts at the left edge and its notebooks indent under it. */}
        {reorder && (
          <span {...reorder.gripProps(w.id, w.name)}>
            <GripVertical size={13} aria-hidden="true" />
          </span>
        )}
      </div>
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
                    icon={<NotebookGlyph color={o.color} name={o.name} className="is-other" />}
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
              <MenuItem icon={<BookPlus size={15} />} onSelect={() => newNotebookIn(w.id)}>
                New notebook
              </MenuItem>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
