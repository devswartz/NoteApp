// Saving and managing task views (docs/design/tasks-page.md §3.3), shared by the page header, the ribbon's Views
// group, the Tasks panel and the phone's view menu. A saved view stores its base, filters, search, sort, group, the
// Completed toggle and list or calendar. On servers with account-level views (docs/rewrite/tasks-workspaces-calendar.md
// §2) it always stores the workspaces shown (all, or the ones picked); on older servers only when "Remember
// workspaces" was ticked. A shared view belongs to one workspace: sharing a wider view narrows it to that workspace.
import { MenuItem, MenuSeparator } from '../../components/ui.tsx';
import { confirmDialog, promptDialog, promptWithCheck } from '../../components/shell/dialogs.tsx';
import { useStore } from '../../store.ts';
import { useUnified } from '../../store/unified.ts';
import type { GroupKey, SortKey } from '../../lib/taskViews.ts';
import { t } from '../../i18n/index.ts';
import { accountViews, createSavedView, deleteSavedView, savedViewPath, updateSavedView, useAccountViews, type SavedView } from './savedViews.ts';
import { currentSetup, taskView, useTaskView } from './taskViewState.ts';
import { currentOrder } from './viewOrder.ts';
import { useMyWorkspaces } from './WorkspaceChips.tsx';

const isAdminRole = (role: string | undefined) => role === 'owner' || role === 'admin';
export const useIsWsAdmin = () => useStore((s) => isAdminRole(s.workspaces.find((w) => w.id === s.wsId)?.role));

/** May the signed-in user save over this view? Their own; a shared one only as owner or admin of its workspace. */
export function useCanSaveOver(v: SavedView | undefined): boolean {
  const me = useStore((s) => s.user?.id);
  const adminThere = useStore((s) => !!v && isAdminRole(s.workspaces.find((w) => w.id === (v.sharedWorkspaceId ?? s.wsId))?.role));
  if (!v) return false;
  if (v.canEdit !== undefined) return v.canEdit;
  return v.ownerId === me || (v.shared && adminThere);
}

/** What is on screen, as a saved view stores it. */
function viewContent(workspaces: string[] | undefined) {
  const s = useTaskView.getState();
  return { base: s.base, setup: currentSetup(s), workspaces, order: currentOrder(), presentation: s.presentation, calendarMode: s.calendarMode };
}

/** Several workspaces to choose from: the save dialog offers "Remember workspaces". */
const showsWorkspaces = () => {
  const u = useUnified.getState();
  return !accountViews() && u.unified === true && (u.tree?.workspaces.length ?? 0) > 1;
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
  const chips = useUnified.getState().taskWorkspaceFilter;
  const workspaces = remember || accountViews() ? chips : undefined;
  const v = await createSavedView(wsId, { name: name.slice(0, 60), ...viewContent(workspaces) });
  if (!v) return;
  taskView.saved(v.id, v.workspaces);
  navigate(savedViewPath(wsId, v), { replace: true });
}

/**
 * Save the changes to the saved view that is open. Its workspaces become the ones shown (a shared view keeps its one
 * workspace; on older servers a view that didn't remember workspaces still doesn't).
 */
export async function saveOpenView(wsId: string, v: SavedView) {
  const chips = useUnified.getState().taskWorkspaceFilter;
  const workspaces = v.sharedWorkspaceId && accountViews() ? undefined : v.workspaces || v.scopeGone || accountViews() ? chips : undefined;
  if (await updateSavedView(wsId, v.id, { query: viewContent(workspaces) })) taskView.saved(v.id, workspaces ?? v.workspaces);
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
  const account = useAccountViews();
  if (account) return <AccountViewActions v={v} wsId={wsId} />;
  return <WorkspaceViewActions v={v} wsId={wsId} isAdmin={isAdmin} />;
}

/** Account-level views: share in one workspace (owners and admins there), stop sharing (the owner), rename, delete. */
function AccountViewActions({ v, wsId }: { v: SavedView; wsId: string }) {
  const me = useStore((s) => s.user?.id);
  const roles = useStore((s) => s.workspaces);
  const workspaces = useMyWorkspaces();
  const name = (id: string) => workspaces.find((w) => w.id === id)?.name ?? '';
  // Where it can be shared: workspaces in its scope (all of them for "all") where the user is an owner or admin.
  const inScope = v.workspaces?.length ? v.workspaces : workspaces.map((w) => w.id);
  const shareTo = v.sharedWorkspaceId || v.ownerId !== me ? [] : inScope.filter((id) => isAdminRole(roles.find((r) => r.id === id)?.role));
  const wide = !v.workspaces?.length || v.workspaces.length > 1;
  const share = async (to: string) => {
    if (wide && !(await confirmDialog({ title: t('tasks.views.shareTitle'), message: t('tasks.views.shareNarrows', { workspace: name(to) }), confirmLabel: t('tasks.views.share') }))) return;
    if (await updateSavedView(wsId, v.id, { share: to })) {
      // It now shows that workspace only.
      if (useTaskView.getState().savedId === v.id) taskView.open(useTaskView.getState().base, { id: v.id, setup: currentSetup(), workspaces: [to], presentation: useTaskView.getState().presentation, calendarMode: useTaskView.getState().calendarMode });
    }
  };
  return (
    <>
      <MenuItem
        onSelect={async () => {
          const next = (await promptDialog({ title: 'Rename view', label: 'Name', initial: v.name, confirmLabel: 'Rename' }))?.trim();
          if (next && next !== v.name) void updateSavedView(wsId, v.id, { name: next.slice(0, 60) });
        }}
      >
        {t('tasks.views.rename')}
      </MenuItem>
      {shareTo.map((id) => (
        <MenuItem key={id} onSelect={() => void share(id)}>
          {t('tasks.views.shareIn', { workspace: name(id) })}
        </MenuItem>
      ))}
      {v.sharedWorkspaceId && v.ownerId === me && (
        <MenuItem checked onSelect={() => void updateSavedView(wsId, v.id, { share: null })}>
          {t('tasks.views.sharedWith', { workspace: name(v.sharedWorkspaceId) })}
        </MenuItem>
      )}
      <MenuSeparator />
      <DeleteViewItem v={v} wsId={wsId} />
    </>
  );
}

function DeleteViewItem({ v, wsId }: { v: SavedView; wsId: string }) {
  return (
    <MenuItem
      danger
      onSelect={async () => {
        if (await confirmDialog({ title: 'Delete view?', message: `Delete the saved view “${v.name}”${v.shared ? ' for everyone' : ''}?`, confirmLabel: 'Delete', danger: true }))
          void deleteSavedView(wsId, v.id);
      }}
    >
      Delete view
    </MenuItem>
  );
}

/** Older servers: views belong to the current workspace; "shared" means everyone in it sees it. */
function WorkspaceViewActions({ v, wsId, isAdmin }: { v: SavedView; wsId: string; isAdmin: boolean }) {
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
        <MenuItem checked={v.shared} onSelect={() => void updateSavedView(wsId, v.id, { share: v.shared ? null : wsId })}>
          {wsName ? `Shared with everyone in ${wsName}` : 'Shared with everyone in this workspace'}
        </MenuItem>
      )}
      <MenuSeparator />
      <DeleteViewItem v={v} wsId={wsId} />
    </>
  );
}
