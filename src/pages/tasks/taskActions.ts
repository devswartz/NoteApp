// Task actions on several tasks at once: the ribbon's Task, Clipboard and Place groups, the bulk bar and the row keys
// (the selection, or the focused row). docs/design/tasks-page.md §2 and §5; task-model phase 3.
import { bulkDelete, bulkUpdate, lookupTask, toggleTask, updateTask } from '../../store/tasks.ts';
import { toast } from '../../store/toasts.ts';
import { useStore } from '../../store/state.ts';
import { cancelCut, copyTaskLinks, copyTasks, cutTasks, pasteTasks, useTaskClip } from '../../store/taskClipboard.ts';
import { detachTasks, makeSubtasks, moveToWorkspace, promoteTasks } from '../../store/taskPlacement.ts';
import { openPlaceDialog } from '../../components/TaskPlaceDialog.tsx';
import { parentRowAbove } from '../../lib/taskViews.ts';
import { selection, useSelection } from './selection.ts';
import { subtaskFold } from './taskViewState.ts';
import { editableTargets, onEditable, reportSkipped } from './rights.ts';
import type { TaskPatch } from '../../../shared/types.ts';

// Across workspaces (docs/rewrite/tasks-workspaces-calendar.md §4) every action below changes only the tasks the caller
// may edit (by the role in each task's own workspace); the rest are skipped and counted ("3 not changed: view only").

/** Due, assignee, priority… on several tasks: one toast with Undo. */
export function bulkSet(ids: string[], p: TaskPatch, label: string) {
  onEditable(ids, (ok) => void bulkUpdate(ok, p, label));
}

/** What an action that is done with the selection does by default: the Tasks list's selection is let go. A note's bulk
 * bar passes its own (./NoteBulkBar: the picked lines). */
const clearSelection = () => selection.clear();

/** Complete (or reopen, when every one is done). One task keeps its check animation. */
export function completeTasks(all: string[], allDone: boolean, after: () => void = clearSelection) {
  const { ids, skipped } = editableTargets(all);
  reportSkipped(skipped);
  if (ids.length === 1) toggleTask(ids[0], { history: true });
  else if (ids.length) void bulkUpdate(ids, { status: allDone ? 'open' : 'done' }, allDone ? 'Reopened' : 'Completed');
  after();
}

/** The tags every one of the tasks has. */
export function commonTags(ids: string[]): string[] {
  const lists = ids.map((id) => lookupTask(id)?.tagIds ?? []);
  if (!lists.length) return [];
  return lists[0].filter((t) => lists.every((l) => l.includes(t)));
}

/** The tag menu changed the common tags from `before` to `after`: add or remove that tag on every task, with Undo. */
export function setTags(all: string[], before: string[], after: string[]) {
  const { ids, skipped } = editableTargets(all);
  reportSkipped(skipped);
  const added = after.filter((t) => !before.includes(t));
  const removed = before.filter((t) => !after.includes(t));
  if (!added.length && !removed.length) return;
  const prev = new Map(ids.map((id) => [id, lookupTask(id)?.tagIds ?? []]));
  for (const [id, tags] of prev) {
    const next = [...tags.filter((t) => !removed.includes(t)), ...added.filter((t) => !tags.includes(t))];
    if (next.length !== tags.length || next.some((t, i) => t !== tags[i])) void updateTask(id, { tagIds: next }, { silent: true });
  }
  if (ids.length > 1)
    toast(`Tags changed · ${ids.length} tasks`, {
      action: { label: 'Undo', run: () => prev.forEach((tagIds, id) => void updateTask(id, { tagIds }, { silent: true })) },
    });
}

/** Delete to Trash: one request for many (POST /tasks/batch), one toast with Undo. */
export function deleteTasks(ids: string[], after: () => void = clearSelection) {
  if (!ids.length) return;
  onEditable(ids, (ok) => void bulkDelete(ok, { history: true }));
  after();
}

// ── Clipboard ──

/** Where a paste in the task list goes: off any page, in the focused task's workspace (else the current one). */
export function pasteTarget(): { workspaceId: string } | null {
  const focus = useSelection.getState().focus;
  const ws = (focus && lookupTask(focus)?.workspaceId) || useStore.getState().wsId;
  return ws ? { workspaceId: ws } : null;
}

/** Paste the clipboard's tasks into the list: a cut from a page is taken off it, a copy makes standalone copies. */
export function pasteIntoList() {
  const to = pasteTarget();
  const clip = useTaskClip.getState().clip;
  if (!to || !clip) {
    toast('Nothing to paste: cut or copy tasks first');
    return;
  }
  void pasteTasks(clip, to).then((ok) => ok && selection.clear());
}

export const cutSelected = (ids: string[]) => void (ids.length && onEditable(ids, cutTasks));
export const copySelected = (ids: string[]) => void (ids.length && copyTasks(ids));
export const copyLinks = (ids: string[]) => void (ids.length && copyTaskLinks(ids));

/** Esc on the list: a pending cut is off first, then the selection. */
export function escape() {
  if (useTaskClip.getState().cut.size) cancelCut();
  else selection.clear();
}

// ── Place ──

/** Can any of these leave a page (Detach)? */
export const anyPlaced = (ids: string[]) =>
  ids.some((id) => {
    const t = lookupTask(id);
    return !!t && (!!t.pageId || !!t.parentId);
  });
/** Are any of these subtasks (Promote)? */
export const anySubtask = (ids: string[]) => ids.some((id) => !!lookupTask(id)?.parentId);

export function detachSelected(ids: string[], after: () => void = clearSelection) {
  onEditable(ids, (ok) => void detachTasks(ok).then((done) => done && after()));
}
export function promoteSelected(ids: string[], after: () => void = clearSelection) {
  onEditable(ids, (ok) => void promoteTasks(ok).then(() => after()));
}
export function moveSelectedToPage(ids: string[]) {
  if (ids.length) onEditable(ids, (ok) => openPlaceDialog(ok, 'page'));
}
export function makeSubtaskOf(ids: string[]) {
  if (ids.length) onEditable(ids, (ok) => openPlaceDialog(ok, 'parent'));
}
export function moveSelectedToWorkspace(ids: string[], workspaceId: string, after: () => void = clearSelection) {
  onEditable(ids, (ok) => void moveToWorkspace(ok, workspaceId).then(() => after()));
}

/**
 * Tab on a row: the tasks become subtasks of the nearest task row above the first of them that is on screen and stays
 * there (parentRowAbove: never a hidden row or a task completed a moment ago). Its subtasks unfold, so the tasks stay
 * in sight. Nothing above: a hint.
 */
export function indentUnderAbove(ids: string[]) {
  if (!ids.length) return;
  const rows = [...document.querySelectorAll<HTMLElement>('.tasks-page .task-row[data-task-id]:not(.is-subtask-row)')]
    .filter((el) => el.getClientRects().length > 0) // on screen: not in a hidden part of the page
    .map((el) => el.dataset.taskId!);
  const parent = parentRowAbove(rows, new Set(ids), lookupTask, useStore.getState().lingering);
  if (!parent) {
    toast('No task above to put it under');
    return;
  }
  onEditable(ids, (ok) => {
    subtaskFold.open(parent.id);
    void makeSubtasks(ok, parent.id).then(() => selection.clear());
  });
}
