// Task actions on several tasks at once: the ribbon's Task group and the bulk bar (the selection, or the focused row).
import { bulkDelete, bulkUpdate, lookupTask, toggleTask, updateTask } from '../../store/tasks.ts';
import { toast } from '../../store/toasts.ts';
import { selection } from './selection.ts';

/** Complete (or reopen, when every one is done). One task keeps its check animation. */
export function completeTasks(ids: string[], allDone: boolean) {
  if (ids.length === 1) toggleTask(ids[0]);
  else void bulkUpdate(ids, { status: allDone ? 'open' : 'done' }, allDone ? 'Reopened' : 'Completed');
  selection.clear();
}

/** The tags every one of the tasks has. */
export function commonTags(ids: string[]): string[] {
  const lists = ids.map((id) => lookupTask(id)?.tagIds ?? []);
  if (!lists.length) return [];
  return lists[0].filter((t) => lists.every((l) => l.includes(t)));
}

/** The tag menu changed the common tags from `before` to `after`: add or remove that tag on every task, with Undo. */
export function setTags(ids: string[], before: string[], after: string[]) {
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

export function deleteTasks(ids: string[]) {
  void bulkDelete(ids);
  selection.clear();
}
