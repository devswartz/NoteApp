// Deleting from the notes tree moves the item to Trash (server/trash.ts); the toast offers Undo. A page's tasks go to
// Trash with it (and come back with it); when it has open tasks, the confirm offers to keep them instead.
import { del, post } from '../api.ts';
import { errorToast, toast, useStore } from '../store.ts';
import { threeWayDialog } from '../components/shell/dialogs.tsx';
import { restoreTrashedTask } from '../store/tasks.ts';
import { useUnified } from '../store/unified.ts';
import { t } from '../i18n/index.ts';
import type { TrashKind } from '../../shared/types.ts';

/** Open top-level tasks on a page, as this tab knows them. */
const openTasksOn = (pageId: string) =>
  Object.values({ ...useUnified.getState().tasks, ...useStore.getState().tasks }).filter((t) => t.pageId === pageId && !t.parentId && t.status === 'open').length;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export async function moveToTrash(kind: Exclude<TrashKind, 'task'>, id: string, name: string, after?: () => void): Promise<void> {
  let keepOpenTasks = false;
  if (kind === 'page') {
    const open = openTasksOn(id);
    if (open) {
      const choice = await threeWayDialog({
        title: `Delete “${name || 'Untitled'}”?`,
        message: `It has ${plural(open, 'open task')}. They go to the Trash with the page and come back if you restore it. Or keep them: they stay in your task list without a page.`,
        confirmLabel: 'Move all to Trash',
        altLabel: `Keep the ${plural(open, 'open task')}`,
        danger: true,
      });
      if (!choice) return;
      keepOpenTasks = choice === 'alt';
    }
  }
  try {
    const r = await del<{ tasks?: number; kept?: number }>(`/${kind}s/${id}${keepOpenTasks ? '?keepOpenTasks=1' : ''}`);
    after?.();
    const n = r.tasks ?? 0;
    const kept = r.kept ?? 0;
    const bits = [n ? `with its ${plural(n, 'task')}` : '', kept ? `${plural(kept, 'open task')} kept in your task list` : ''].filter(Boolean);
    toast(`Moved to Trash${bits.length ? ` ${bits.join('; ')}` : ''}.`, {
      action: { label: 'Undo', run: () => void restoreFromTrash(kind, id) },
    });
  } catch (e) {
    errorToast(e);
  }
}

/** What the toast says after several pages went to the Trash at once. */
export function pagesTrashedText(count: number, tasks: number, kept: number): string {
  if (tasks && kept) return t('deletePages.doneTasksKept', { count, tasks, kept });
  if (tasks) return t('deletePages.doneTasks', { count, tasks });
  if (kept) return t('deletePages.doneKept', { count, kept });
  return t('deletePages.done', { count });
}

/**
 * Several pages (a multi-selection) go to the Trash at once, as `moveToTrash` does for one: the same question when they
 * have open tasks (asked once, for all of them), one request (all of the pages or none: the server says so when one of
 * them may not be deleted), one toast, and one Undo that puts every page back. `after` runs once they are gone.
 */
export async function movePagesToTrash(ids: string[], after?: () => void): Promise<void> {
  if (!ids.length) return;
  const count = ids.length;
  const open = ids.reduce((n, id) => n + openTasksOn(id), 0);
  let keepOpenTasks = false;
  if (open) {
    const choice = await threeWayDialog({
      title: t('deletePages.confirmTitle', { count }),
      message: t('deletePages.confirmMessage', { open }),
      confirmLabel: t('deletePages.confirmAll'),
      altLabel: t('deletePages.keepOpen', { open }),
      danger: true,
    });
    if (!choice) return;
    keepOpenTasks = choice === 'alt';
  }
  try {
    const r = await post<{ pages: number; tasks: number; kept: number }>('/pages/trash', { pageIds: ids, keepOpenTasks });
    after?.();
    toast(pagesTrashedText(r.pages ?? count, r.tasks, r.kept), { action: { label: t('common.undo'), run: () => void restorePagesFromTrash(ids) } });
  } catch (e) {
    errorToast(e);
  }
}

/** Undo of `movePagesToTrash`: every page back, with one message. */
export async function restorePagesFromTrash(ids: string[]): Promise<boolean> {
  let done = 0;
  let failed: unknown;
  for (const id of ids) {
    try {
      await post(`/trash/page/${id}/restore`);
      done++;
    } catch (e) {
      failed = e;
    }
  }
  if (!done) {
    errorToast(failed); // none came back: the server's reason
    return false;
  }
  toast(done === ids.length ? t('deletePages.restored', { count: done }) : t('deletePages.restoredSome', { done, count: ids.length }));
  return done === ids.length;
}

/** Puts an item back; says where it went when its old place is gone. */
export async function restoreFromTrash(kind: TrashKind, id: string): Promise<boolean> {
  if (kind === 'task') return restoreTrashedTask(id); // the same call as a delete's Undo
  try {
    const r = await post<{ movedTo: string }>(`/trash/${kind}/${id}/restore`);
    toast(r.movedTo ? `Restored to ${r.movedTo}` : 'Restored');
    return true;
  } catch (e) {
    errorToast(e);
    return false;
  }
}
