// Task state and optimistic task actions.
import { api, patch, post } from '../api.ts';
import { cached } from './cache.ts';
import { describeDue } from '../lib/format.ts';
import { set, st } from './state.ts';
import { errorToast, toast } from './toasts.ts';
import type { Task, TaskPatch } from '../../shared/types.ts';
import { TaskWrites } from './taskWrites.ts';
import type { TaskLineAnchor } from '../editor/taskRefIds.ts';

/** Orders each task's create / update / delete requests (see taskWrites.ts, BUG-6). */
const writes = new TaskWrites<Task, TaskPatch>();

/**
 * Tasks on pages shared from workspaces I'm not working in (#98) live in their own store
 * (components/sharing/sharedPages.ts), which plugs itself in here so the same task actions
 * (create, tick, edit, delete) work on them: they go to the task's own workspace.
 */
export interface ForeignTasks {
  get(id: string): Task | undefined;
  put(t: Task): void;
  remove(id: string): void;
  /** The workspace of a shared page that isn't the current workspace, if `pageId` is one. */
  workspaceOfPage(pageId: string): string | undefined;
}
let foreign: ForeignTasks | null = null;
export function setForeignTasks(f: ForeignTasks) {
  foreign = f;
}
/** A task from the workspace store, or else from a shared page's (with `own` saying which). */
function lookup(id: string): { t: Task | undefined; own: boolean } {
  const t = st().tasks[id];
  return t ? { t, own: true } : { t: foreign?.get(id), own: false };
}
function store(t: Task, own: boolean) {
  if (own) set((s) => ({ tasks: { ...s.tasks, [t.id]: t } }));
  else foreign?.put(t);
}

/** The local copy of a task from the server, with edits that are still on their way laid over it. */
function withUnsaved(t: Task): Task {
  const o = writes.overlay(t.id);
  return o ? { ...t, ...o } : t;
}

export async function loadTasks() {
  const wsId = st().wsId;
  if (!wsId) return;
  const list = await cached<Task[]>(`tasks:${wsId}`, `/workspaces/${wsId}/tasks`);
  if (st().wsId !== wsId) return;
  const tasks: Record<string, Task> = {};
  for (const t of list) tasks[t.id] = t;
  set({ tasks, tasksLoaded: true });
}

export function upsertTask(t: Task) {
  // A task deleted here stays deleted, even if its create response or an echo arrives later.
  if (writes.isDeleted(t.id)) return;
  const prev = st().tasks[t.id];
  // Ignore stale echoes older than what we already have.
  if (prev && prev.updatedAt > t.updatedAt) return;
  set((s) => ({ tasks: { ...s.tasks, [t.id]: withUnsaved(t) } }));
}

export function removeTaskLocal(id: string) {
  set((s) => {
    const tasks = { ...s.tasks };
    delete tasks[id];
    return { tasks, taskDetailId: s.taskDetailId === id ? null : s.taskDetailId };
  });
}

export function newTaskId(): string {
  return crypto.randomUUID();
}

export async function createTask(input: TaskPatch & { title: string; id?: string }): Promise<Task | null> {
  const { wsId: current, user } = st();
  if (!current || !user) return null;
  // On a page shared from another workspace, the task belongs to that workspace (#98).
  const other = input.pageId ? foreign?.workspaceOfPage(input.pageId) : undefined;
  const wsId = other ?? current;
  const own = !other;
  const id = input.id ?? newTaskId();
  const ts = new Date().toISOString();
  const optimistic: Task = {
    id,
    workspaceId: wsId,
    title: input.title,
    description: input.description ?? '',
    status: 'open',
    priority: input.priority ?? 4,
    dueDate: input.dueDate ?? null,
    dueTime: input.dueTime ?? null,
    recurrence: input.recurrence ?? null,
    reminderAt: input.reminderAt ?? null,
    assigneeId: input.assigneeId ?? null,
    createdBy: user.id,
    pageId: input.pageId ?? null,
    parentId: input.parentId ?? null,
    teamId: input.teamId ?? null,
    tagIds: input.tagIds ?? [],
    assignedBy: input.assigneeId ? user.id : null,
    completedAt: null,
    completedBy: null,
    createdAt: ts,
    updatedAt: '', // so the server's copy always wins
  };
  store(optimistic, own);
  try {
    const t = await writes.create(id, () => post<Task>(`/workspaces/${wsId}/tasks`, { ...input, id }));
    if (writes.isDeleted(id)) return null; // deleted while the create was in flight; the DELETE follows
    if (own) upsertTask(t);
    else foreign?.put(t);
    return t;
  } catch (e) {
    if (writes.isDeleted(id)) return null;
    if (own) removeTaskLocal(id);
    else foreign?.remove(id);
    errorToast(e);
    return null;
  }
}

/** Optimistic update with rollback. */
export async function updateTask(id: string, p: TaskPatch, opts: { silent?: boolean } = {}) {
  const { t: prev, own } = lookup(id);
  if (!prev) return;
  const optimistic: Task = { ...prev, ...p };
  if (p.assigneeId !== undefined && p.assigneeId !== prev.assigneeId) optimistic.assignedBy = p.assigneeId ? (st().user?.id ?? null) : null;
  if (p.status === 'done' && prev.status === 'open') {
    optimistic.completedAt = new Date().toISOString();
    optimistic.completedBy = st().user?.id ?? null;
  }
  store(optimistic, own);
  try {
    // Waits behind the task's create (and earlier writes); patches queued meanwhile go as one PATCH.
    const t = await writes.update(id, p, (merged) => patch<Task>(`/tasks/${id}`, merged));
    if (!t || writes.isDeleted(id)) return; // dropped: the task was deleted or never created
    store(withUnsaved(t), own);
    if (!opts.silent && p.status === 'done' && prev.recurrence && t.status === 'open') {
      toast(`Recurring task — next due ${describeDue(t.dueDate).toLowerCase()}`);
    }
    return t;
  } catch (e) {
    if (writes.isDeleted(id) || !lookup(id).t) return;
    store(prev, own);
    errorToast(e);
  }
}

export function toggleTask(id: string) {
  const { t } = lookup(id);
  if (!t) return;
  if (t.status === 'open') {
    set((s) => ({ lingering: { ...s.lingering, [id]: true } }));
    setTimeout(() => {
      set((s) => {
        const lingering = { ...s.lingering };
        delete lingering[id];
        return { lingering };
      });
    }, 1400);
    void updateTask(id, { status: 'done' });
    if (!t.recurrence) toast('Task completed', { action: { label: 'Undo', run: () => void updateTask(id, { status: 'open' }) } });
  } else {
    void updateTask(id, { status: 'open' });
  }
}

/**
 * Delete a task: it goes to Trash on the server with its subtasks, and its line leaves its page (server/taskTrash.ts).
 * `anchor` is where its line was, when the editor has already taken it out (the server can't see it any more).
 * No toast: callers that are a user's delete use deleteTasksWithUndo / deleteTasksRemovedFromPage.
 */
export async function deleteTask(id: string, opts: { anchor?: TaskLineAnchor | null } = {}) {
  const { t: prev, own } = lookup(id);
  const send = () => api<void>(`/tasks/${id}`, { method: 'DELETE', json: opts.anchor ? { anchor: opts.anchor } : {} });
  if (!own) {
    foreign?.remove(id);
    const run = writes.remove(id, send);
    inFlight.set(id, run);
    try {
      await run;
    } catch (e) {
      writes.undelete(id);
      if (prev) foreign?.put(prev);
      errorToast(e);
    }
    return;
  }
  const children = Object.values(st().tasks).filter((t) => t.parentId === id);
  trashedWith.set(id, children.map((c) => c.id));
  removeTaskLocal(id);
  for (const c of children) removeTaskLocal(c.id); // the server trashes subtasks with their parent
  try {
    // Waits for a create still in flight, so the server never sees DELETE before POST.
    const run = writes.remove(id, send);
    inFlight.set(id, run);
    await run;
  } catch (e) {
    writes.undelete(id);
    if (prev) set((s) => ({ tasks: { ...s.tasks, [id]: prev, ...Object.fromEntries(children.map((c) => [c.id, c])) } }));
    errorToast(e);
  }
}

/** Deletes on their way to the server, so a quick Undo waits for its delete. */
const inFlight = new Map<string, Promise<void>>();
/** The subtasks each deleted task took with it (they come back with it). */
const trashedWith = new Map<string, string[]>();

/**
 * Bring a task back from Trash (Undo, Restore): the same call wherever it was deleted from. The server puts it, its
 * subtasks and its line back (`placeLine: false` when the editor's own undo already put the line back) and sends the
 * tasks as live events.
 */
export async function restoreTrashedTask(id: string, opts: { placeLine?: boolean; quiet?: boolean } = {}): Promise<boolean> {
  await inFlight.get(id)?.catch(() => undefined);
  inFlight.delete(id);
  for (const tid of [id, ...(trashedWith.get(id) ?? [])]) writes.undelete(tid);
  try {
    const r = await post<{ movedTo: string }>(`/trash/task/${id}/restore`, opts.placeLine === false ? { placeLine: false } : {});
    trashedWith.delete(id);
    if (!opts.quiet) toast(r.movedTo ? 'Restored as a task without a page (its page is gone or in the Trash)' : 'Restored');
    return true;
  } catch (e) {
    errorToast(e);
    return false;
  }
}

/**
 * Apply one patch to many tasks (bulk actions). Each task is updated
 * optimistically on its own; one toast offers to undo the whole batch.
 */
export async function bulkUpdate(ids: string[], p: TaskPatch, label: string) {
  const before = ids.map((id) => st().tasks[id]).filter((t): t is Task => !!t);
  if (!before.length) return;
  await Promise.all(before.map((t) => updateTask(t.id, p, { silent: true })));
  toast(`${label} · ${before.length} task${before.length === 1 ? '' : 's'}`, {
    action: {
      label: 'Undo',
      run: () => {
        for (const t of before) {
          const undo: TaskPatch = {};
          for (const k of Object.keys(p) as (keyof TaskPatch)[]) (undo as Record<string, unknown>)[k] = t[k];
          void updateTask(t.id, undo, { silent: true });
        }
      },
    },
  });
}

/** One toast for every user delete: the tasks are in Trash, and Undo brings them back (lines included). */
function trashToast(ids: string[], opts: { placeLine?: boolean } = {}) {
  const n = ids.length;
  toast(`${n === 1 ? 'Task' : `${n} tasks`} moved to Trash`, {
    action: {
      label: 'Undo',
      run: () => {
        for (const id of ids) {
          deletedFromPage.delete(id); // the line comes back from the server: not again from the editor's undo
          void restoreTrashedTask(id, { placeLine: opts.placeLine, quiet: true });
        }
      },
    },
  });
}

/**
 * Delete tasks (and their subtasks) from the task panel, the Tasks view or the bulk bar: they go to Trash, and the
 * server takes their lines off their pages. The toast's Undo brings them back, lines and all.
 */
export async function deleteTasksWithUndo(ids: string[]) {
  const live = ids.filter((id) => lookup(id).t);
  if (!live.length) return;
  // A subtask whose parent goes too goes with it.
  const roots = live.filter((id) => {
    const p = lookup(id).t?.parentId;
    return !p || !live.includes(p);
  });
  await Promise.all(roots.map((id) => deleteTask(id)));
  trashToast(roots);
}

/**
 * Tasks deleted in this tab because their line was deleted from a page (a selection deleted, Backspace, a deleted
 * text box): bringing the line back (Ctrl+Z, a box's Undo) brings the task back too (restoreDeletedFromPage).
 */
const deletedFromPage = new Set<string>();
/** Tasks brought back that way: a redo that removes their line again deletes them again. */
const restoredFromPage = new Set<string>();

/**
 * A page edit deleted these tasks' lines: the tasks go to Trash (deleting a task's line from a note deletes the task),
 * with where each line was (`anchors`), so Restore in the Trash or the toast's Undo puts the line back. Ids this tab
 * doesn't know (already deleted, or never loaded) are skipped, and a subtask whose parent goes too goes with it.
 */
export function deleteTasksRemovedFromPage(ids: Iterable<string>, anchors?: Map<string, TaskLineAnchor>) {
  const gone = new Set([...ids].filter((id) => lookup(id).t));
  const roots: string[] = [];
  for (const id of gone) {
    let parent = lookup(id).t?.parentId;
    let underGone = false;
    while (parent) {
      if (gone.has(parent)) {
        underGone = true;
        break;
      }
      parent = lookup(parent).t?.parentId;
    }
    if (underGone) continue;
    deletedFromPage.add(id);
    restoredFromPage.delete(id);
    roots.push(id);
    void deleteTask(id, { anchor: anchors?.get(id) ?? null });
  }
  if (roots.length) trashToast(roots);
}

/** Whether a page edit deleted this task in this tab and it can be brought back. */
export const canRestoreDeletedFromPage = (id: string) => deletedFromPage.has(id) && !lookup(id).t;

/** A deleted task's line is back in its page (undo): bring the task back from Trash, leaving the line as it is. */
export function restoreDeletedFromPage(id: string): boolean {
  if (!canRestoreDeletedFromPage(id)) return false;
  deletedFromPage.delete(id);
  restoredFromPage.add(id);
  void restoreTrashedTask(id, { placeLine: false, quiet: true });
  return true;
}

/** Whether this task came back with its line by undo (so a redo that removes the line again deletes it again). */
export const wasRestoredFromPage = (id: string) => restoredFromPage.has(id);

export async function bulkDelete(ids: string[]) {
  await deleteTasksWithUndo(ids);
}
