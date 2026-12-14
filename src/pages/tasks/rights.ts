// Who may change what in a task list that spans workspaces (docs/rewrite/tasks-workspaces-calendar.md §4
// Permissions): always the role in the TASK's own workspace (plus page grants, which TaskRow checks), never the role
// in the workspace the route happens to name.
import { useStore } from '../../store.ts';
import { st } from '../../store/state.ts';
import { lookupTask } from '../../store/tasks.ts';
import { toast } from '../../store/toasts.ts';
import { t } from '../../i18n/index.ts';
import type { Task } from '../../../shared/types.ts';
import { sharedPage } from '../../components/sharing/sharedPages.ts';
import { pageGrantEdits, roleCanEdit, splitEditable } from './scope.ts';
import { useSelectedWorkspaces } from './scopeFacets.ts';

/** The caller's role in a workspace (undefined: not a member). */
export const roleIn = (wsId: string | null | undefined) => (wsId ? st().workspaces.find((w) => w.id === wsId)?.role : undefined);

/** Does an editing page share (#98) let the caller change this task, without a role in its workspace? A note's task
 * bar on a page shared with someone who isn't a workspace member uses these same actions. */
export const sharedPageGrant = (task: Pick<Task, 'pageId' | 'parentId'>) =>
  pageGrantEdits(task, (pageId) => !!sharedPage(pageId)?.canEdit, (id) => lookupTask(id));

/** May the caller edit this task? By its workspace's role, or an editing share of its page. */
export const canEditTask = (task: Pick<Task, 'workspaceId' | 'pageId' | 'parentId'> | undefined) =>
  !!task && (roleCanEdit(roleIn(task.workspaceId)) || sharedPageGrant(task));

/** Is any of these tasks (ids) one the caller may edit? Row keys and the select-all key use it. */
export const anyEditable = (ids: readonly string[]) => ids.some((id) => canEditTask(lookupTask(id)));

/** The focused or selected tasks the caller may edit, and how many were left alone (view only). */
export function editableTargets(ids: readonly string[]): { ids: string[]; skipped: number } {
  const tasks = ids.map((id) => lookupTask(id)).filter((x): x is Task => !!x);
  const { editable, skipped } = splitEditable(tasks, (ws) => roleIn(ws), sharedPageGrant);
  return { ids: editable.map((x) => x.id), skipped: skipped.length };
}

/** "3 not changed: view only" after a bulk action that left some tasks alone. */
export function reportSkipped(n: number) {
  if (n > 0) toast(t('tasks.bulk.skippedViewOnly', { count: n }));
}

/** Run a bulk action on the tasks the caller may edit, and say how many were left alone. */
export function onEditable(ids: readonly string[], run: (ids: string[]) => void) {
  const r = editableTargets(ids);
  if (r.ids.length) run(r.ids);
  reportSkipped(r.skipped);
}

/** Can the caller add a task to any of the shown workspaces (New task, the empty state, a calendar day)? */
export function useCanAddTasks(): boolean {
  const shown = useSelectedWorkspaces();
  return useStore((s) => {
    const editable = (id: string) => roleCanEdit(s.workspaces.find((w) => w.id === id)?.role);
    return shown.length ? shown.some(editable) : s.workspaces.some((w) => editable(w.id));
  });
}

/** Can the caller edit any task in the list? (The bulk bar and Select tasks show only then.) */
export function useCanEditSome(): boolean {
  return useStore((s) => s.workspaces.some((w) => roleCanEdit(w.role)));
}
