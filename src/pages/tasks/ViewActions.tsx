// Saving and managing task views (docs/design/tasks-page.md §3.3), shared by the page header, the ribbon's Views
// group, the Tasks panel and the phone's view menu. A saved view stores its base, filters, search, sort, group and
// the Completed toggle; the workspace chips only when "Remember workspaces" was ticked.
import { MenuItem, MenuSeparator } from '../../components/ui.tsx';
import { confirmDialog, promptDialog, promptWithCheck } from '../../components/shell/dialogs.tsx';
import { useStore } from '../../store.ts';
import { useUnified } from '../../store/unified.ts';
import type { GroupKey, SortKey } from '../../lib/taskViews.ts';
import { createSavedView, deleteSavedView, savedViewPath, updateSavedView, type SavedView } from './savedViews.ts';
import { currentSetup, taskView, useTaskView } from './taskViewState.ts';
import { currentOrder } from './viewOrder.ts';

export const useIsWsAdmin = () => useStore((s) => ['owner', 'admin'].includes(s.workspaces.find((w) => w.id === s.wsId)?.role ?? ''));

/** May the signed-in user save over this view? Their own; a shared one only as owner or admin. */
export function useCanSaveOver(v: SavedView | undefined): boolean {
  const me = useStore((s) => s.user?.id);
  const isAdmin = useIsWsAdmin();
  return !!v && (v.ownerId === me || (v.shared && isAdmin));
}

/** Several workspaces to choose from: the save dialog offers "Remember workspaces". */
const showsWorkspaces = () => {
  const u = useUnified.getState();
  return u.unified === true && (u.tree?.workspaces.length ?? 0) > 1;
};

/** Ask for a name and save the view on screen as a new saved view, then open it. */
export async function saveViewAs(wsId: string, navigate: (to: string, o?: { replace?: boolean }) => void, initial = '') {
  const opts = { title: 'Save view', label: 'Name', initial, confirmLabel: 'Save' };
  let name: string | null | undefined;
  let remember = false;
  if (showsWorkspaces()) {
    const r = await promptWithCheck({ ...opts, check: { label: 'Remember workspaces', hint: 'opening the view picks the workspaces shown now' } });
    name = r?.value;
    remember = !!r?.checked;
  } else name = await promptDialog(opts);
  name = name?.trim();
  if (!name) return;
  const s = useTaskView.getState();
  const workspaces = remember ? useUnified.getState().taskWorkspaceFilter : undefined;
  const v = await createSavedView(wsId, { name: name.slice(0, 60), base: s.base, setup: currentSetup(s), workspaces, order: currentOrder() });
  if (!v) return;
  taskView.saved(v.id, workspaces);
  navigate(savedViewPath(wsId, v), { replace: true });
}

/** Save the changes to the saved view that is open (it keeps remembering workspaces if it did: the current ones). */
export async function saveOpenView(wsId: string, v: SavedView) {
  const s = useTaskView.getState();
  const workspaces = v.workspaces ? useUnified.getState().taskWorkspaceFilter : undefined;
  if (await updateSavedView(wsId, v.id, { query: { base: s.base, setup: currentSetup(s), workspaces, order: currentOrder() } })) taskView.saved(v.id, workspaces);
}

export const SORT_OPTIONS: [SortKey, string][] = [
  ['due', 'Due date'],
  ['priority', 'Priority'],
  ['created', 'Newest'],
  ['title', 'Name'],
  ['manual', 'Manual'],
];
export const GROUP_OPTIONS: [GroupKey, string][] = [
  ['none', 'None'],
  ['due', 'Due date'],
  ['assignee', 'Assignee'],
  ['team', 'Team'],
  ['note', 'Page'],
  ['place', 'Workspace & page'],
  ['priority', 'Priority'],
];

/** Rename / share / delete a saved view (its menu in the panel, the ribbon's Save menu and the phone's view menu). */
export function SavedViewActions({ v, wsId, isAdmin }: { v: SavedView; wsId: string; isAdmin: boolean }) {
  // Saved views belong to one workspace: "shared" means everyone in that workspace sees it.
  const wsName = useStore((s) => s.workspaces.find((w) => w.id === wsId)?.name);
  return (
    <>
      <MenuItem
        onSelect={async () => {
          const name = (await promptDialog({ title: 'Rename view', label: 'Name', initial: v.name, confirmLabel: 'Rename' }))?.trim();
          if (name && name !== v.name) void updateSavedView(wsId, v.id, { name: name.slice(0, 60) });
        }}
      >
        Rename…
      </MenuItem>
      {isAdmin && (
        <MenuItem checked={v.shared} onSelect={() => void updateSavedView(wsId, v.id, { shared: !v.shared })}>
          {wsName ? `Shared with everyone in ${wsName}` : 'Shared with everyone in this workspace'}
        </MenuItem>
      )}
      <MenuSeparator />
      <MenuItem
        danger
        onSelect={async () => {
          if (await confirmDialog({ title: 'Delete view?', message: `Delete the saved view “${v.name}”${v.shared ? ' for everyone' : ''}?`, confirmLabel: 'Delete', danger: true }))
            void deleteSavedView(wsId, v.id);
        }}
      >
        Delete view
      </MenuItem>
    </>
  );
}
