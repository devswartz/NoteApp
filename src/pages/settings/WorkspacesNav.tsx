// Settings → Workspaces: URLs and the actions other screens share (MembersPanel's Leave, the list's New workspace).
// The route is the contract other chunks link to (docs/design/unified-workspaces-web-plan.md §4).
import { Link, type NavigateFunction } from 'react-router-dom';
import { del, post } from '../../api.ts';
import { errorToast, loadUnifiedTree, loadWorkspaces, toast } from '../../store.ts';
import { confirmDialog, workspaceDialog } from '../../components/shell/dialogs.tsx';
import type { Workspace } from '../../../shared/types.ts';
import { WorkspaceIcon } from '../../components/WorkspaceIcon.tsx';
import './Workspaces.css';

export type WorkspaceTab = 'people' | 'teams' | 'tags' | 'notebooks' | 'general';

/** The Settings → Workspaces URL (the contract other chunks link to). Without `ws`: the list. */
export function workspacesUrl(routeWs: string, ws?: string | null, tab?: WorkspaceTab | null): string {
  const q = new URLSearchParams({ scope: 'workspaces' });
  if (ws) q.set('ws', ws);
  if (ws && tab) q.set('tab', tab);
  return `/w/${ws ?? routeWs}/settings?${q.toString()}`;
}

/**
 * Old settings links (`?scope=workspace`, `?s=workspace|members|teams|tags`) → the matching tab of the current
 * workspace in Settings → Workspaces; null when the link isn't an old one.
 */
export function oldWorkspaceLink(params: URLSearchParams, wsId: string): string | null {
  const s = params.get('s');
  const tab: WorkspaceTab | null =
    s === 'members' ? 'people' : s === 'teams' ? 'teams' : s === 'tags' ? 'tags' : s === 'workspace' ? 'general' : null;
  if (tab) return workspacesUrl(wsId, wsId, tab);
  if (params.get('scope') === 'workspace') return workspacesUrl(wsId, wsId, 'general');
  return null;
}

/** "New workspace": name it, create it, open its People tab (no switching: it shows up in the notebook list). */
export async function newWorkspace(navigate: NavigateFunction) {
  const draft = await workspaceDialog({ title: 'New workspace', confirmLabel: 'Create' });
  if (!draft) return;
  const { name } = draft;
  try {
    const { id } = await post<{ id: string }>('/workspaces', draft);
    await loadWorkspaces();
    void loadUnifiedTree().catch(() => {});
    toast(`Created “${name}”`);
    navigate(workspacesUrl(id, id, 'people'));
  } catch (e) {
    errorToast(e);
  }
}

/** Leave a workspace (asks first); then back to the list, in a workspace you still belong to. */
export async function leaveWorkspace(ws: Pick<Workspace, 'id' | 'name'>, userId: string, navigate: NavigateFunction) {
  const ok = await confirmDialog({
    title: `Leave ${ws.name}?`,
    message: 'You will lose access to its notebooks, pages and tasks until someone adds you again.',
    confirmLabel: 'Leave',
    danger: true,
  });
  if (!ok) return;
  try {
    await del(`/workspaces/${ws.id}/members/${userId}`);
    const left = await loadWorkspaces();
    void loadUnifiedTree().catch(() => {});
    toast(`You left ${ws.name}`);
    const next = left.find((w) => w.isDefault) ?? left[0];
    navigate(next ? workspacesUrl(next.id) : '/');
  } catch (e) {
    errorToast(e);
  }
}


/** Under the title of a per-workspace screen (Activity, Trash): which workspace it is, linking to its settings. */
export function WorkspaceContext({ ws }: { ws: Pick<Workspace, 'id' | 'name' | 'icon' | 'iconColor'> }) {
  return (
    <p className="wsx-context">
      <WorkspaceIcon ws={ws} size={16} />
      <Link to={workspacesUrl(ws.id, ws.id, 'general')} title={`${ws.name} in Settings → Workspaces`}>
        {ws.name}
      </Link>
    </p>
  );
}
