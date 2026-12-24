// Task state and optimistic task actions.
import { useEffect } from 'react';
import { api, patch, post } from '../api.ts';
import { cached } from './cache.ts';
import { describeDue } from '../lib/format.ts';
import { set, st, useStore } from './state.ts';
import { errorToast, toast } from './toasts.ts';
import type { Task, TaskPatch } from '../../shared/types.ts';
import { TaskWrites } from './taskWrites.ts';
import { taskHistory, type Entry } from './taskHistory.ts';
import { uuidv7 } from '../../shared/uuid.ts';
import { t as tr } from '../i18n/index.ts';
import type { TaskLineAnchor } from '../editor/taskRefIds.ts';
import { subtaskIndex } from '../lib/taskViews.ts';
import { detectUnified, inTaskFilter, loadAllTasks, loadUnifiedTree, setUnifiedTaskEcho, unifiedTaskDeleted, useUnified } from './unified.ts';

/** Orders each task's create / update / delete requests (see taskWrites.ts, BUG-6). */
const writes = new TaskWrites<Task, TaskPatch>();

// Live echoes into the cross-workspace list get the same treatment as this workspace's (upsertTask):
// a task deleted here stays deleted, and edits still on their way are laid over the server's copy.
setUnifiedTaskEcho((t) => (writes.isDeleted(t.id) ? null : withUnsaved(t)));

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
/**
 * Where a task lives on this device (unified workspaces, chunk D): `own` = the current workspace's store
 * (page task chips, the per-workspace views on older servers), `unified` = only the cross-workspace list
 * (src/store/unified.ts), `foreign` = a page shared from a workspace I'm not a member of. A task can be in both
 * `own` and the cross-workspace list; every write goes to each list that holds it.
 */
type Home = 'own' | 'unified' | 'foreign';

/** A task from the workspace store, the cross-workspace list, or a shared page's (with `home` saying which). */
function lookup(id: string): { t: Task | undefined; home: Home } {
  const t = st().tasks[id];
  if (t) return { t, home: 'own' };
  const u = useUnified.getState().tasks[id];
  if (u) return { t: u, home: 'unified' };
  return { t: foreign?.get(id), home: 'foreign' };
}
/** A task from any list this device holds (the workspace's, the cross-workspace list, a shared page's). */
export const lookupTask = (id: string): Task | undefined => lookup(id).t;
function store(t: Task, home: Home) {
  if (home === 'own' || st().tasks[t.id]) set((s) => ({ tasks: { ...s.tasks, [t.id]: t } }));
  const u = useUnified.getState();
  if (u.tasks[t.id] || (home !== 'foreign' && u.tasksLoaded && inTaskFilter(t))) useUnified.setState((s) => ({ tasks: { ...s.tasks, [t.id]: t } }));
  if (home === 'foreign' || foreign?.get(t.id)) foreign?.put(t);
}
/**
 * Tasks as the server returned them from a move, detach, duplicate or batch (task-model phase 3): into whichever lists
 * hold them, or this workspace's / the cross-workspace list for new ones. Live events bring the same a moment later.
 */
export function absorbTasks(list: Task[]) {
  for (const t of list) {
    if (writes.isDeleted(t.id)) continue;
    const { t: had, home } = lookup(t.id);
    if (had && had.updatedAt > t.updatedAt) continue;
    store(withUnsaved(t), had ? home : t.workspaceId === st().wsId ? 'own' : 'unified');
  }
}

/** Drop a task from every list on this device. */
function unstore(id: string) {
  if (st().tasks[id] || st().taskDetailId === id) removeTaskLocal(id);
  unifiedTaskDeleted(id);
  if (foreign?.get(id)) foreign.remove(id);
}
/** Every task this device holds for the dashboard: the cross-workspace list with the current workspace's laid over it. */
function allKnown(): Record<string, Task> {
  return { ...useUnified.getState().tasks, ...st().tasks };
}

/** Is the dashboard showing tasks across workspaces (the server has unified workspaces)? */
export function useUnifiedTasks(): boolean {
  return useUnified((s) => s.unified === true);
}

/**
 * The tasks the dashboard and the Tasks/Calendar panels show: across every workspace (narrowed by the workspace
 * chips) on servers with unified workspaces, else the current workspace's. Loads the cross-workspace list on first use.
 */
export function useTasks(): Record<string, Task> {
  const unified = useUnifiedTasks();
  const loaded = useUnified((s) => s.tasksLoaded);
  const all = useUnified((s) => s.tasks);
  const own = useStore((s) => s.tasks);
  useEnsureAllTasks();
  return unified && loaded ? all : own;
}

/** Whether the list useTasks returns has loaded. */
export function useTasksLoaded(): boolean {
  const unified = useUnifiedTasks();
  const loaded = useUnified((s) => s.tasksLoaded);
  const own = useStore((s) => s.tasksLoaded);
  return unified ? loaded : own;
}

/** One task, wherever this device holds it (current workspace first). */
export function useTask(id: string | null | undefined): Task | undefined {
  const own = useStore((s) => (id ? s.tasks[id] : undefined));
  const other = useUnified((s) => (id ? s.tasks[id] : undefined));
  return own ?? other;
}

/** A task's subtasks, from whichever list holds the task. */
export function useSubtasks(id: string): Task[] | undefined {
  const own = useStore((s) => subtaskIndex(s.tasks).get(id));
  const other = useUnified((s) => subtaskIndex(s.tasks).get(id));
  return own ?? other;
}

/** Load the cross-workspace task list once it is known the server has it (no-op afterwards). */
export function useEnsureAllTasks() {
  const unified = useUnified((s) => s.unified);
  const loaded = useUnified((s) => s.tasksLoaded);
  useEffect(() => {
    if (loaded || unified === false || ensuringAllTasks) return;
    // Many components (every task row) call this at once: one load for all of them, not one each.
    ensuringAllTasks = detectUnified()
      .then((yes) => {
        if (!yes) return;
        // Rows name pages in other workspaces from /tree.
        if (!useUnified.getState().treeLoaded) void loadUnifiedTree().catch(() => {});
        if (!useUnified.getState().tasksLoaded) return loadAllTasks();
      })
      .catch(() => {})
      .finally(() => (ensuringAllTasks = null));
  }, [unified, loaded]);
}
let ensuringAllTasks: Promise<void> | null = null;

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

/** Task ids are minted here (offline too): UUIDv7, as the server makes them. */
export function newTaskId(): string {
  return uuidv7();
}

/**
 * Create a task, optimistically. `opts.workspaceId` (unified workspaces) creates it in another workspace than the
 * current one: it then shows only in the cross-workspace list (src/store/unified.ts), not in this workspace's.
 * New UIs send `input.audience` for standalone tasks (decision 2); without it the server makes them workspace-wide.
 */
export async function createTask(input: TaskPatch & { title: string; id?: string }, opts: { workspaceId?: string } = {}): Promise<Task | null> {
  const { wsId: current, user } = st();
  if (!user || (!current && !opts.workspaceId)) return null;
  // On a page shared from another workspace, the task belongs to that workspace (#98).
  const other = input.pageId ? foreign?.workspaceOfPage(input.pageId) : undefined;
  const wsId = other ?? opts.workspaceId ?? current!;
  // Elsewhere: in a workspace that isn't the current one and isn't a shared page's: only the unified list has it.
  const elsewhere = !other && wsId !== current;
  const own = !other && !elsewhere;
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
    ...(input.audience ? { audience: input.audience } : {}),
    tagIds: input.tagIds ?? [],
    assignedBy: input.assigneeId ? user.id : null,
    completedAt: null,
    completedBy: null,
    createdAt: ts,
    updatedAt: '', // so the server's copy always wins
  };
  const home: Home = own ? 'own' : elsewhere ? 'unified' : 'foreign';
  store(optimistic, home);
  try {
    const t = await writes.create(id, () => post<Task>(`/workspaces/${wsId}/tasks`, { ...input, id }));
    if (writes.isDeleted(id)) return null; // deleted while the create was in flight; the DELETE follows
    if (own) upsertTask(t);
    if (!own || useUnified.getState().tasks[id]) store(withUnsaved(t), home);
    return t;
  } catch (e) {
    if (writes.isDeleted(id)) return null;
    unstore(id);
    errorToast(e);
    return null;
  }
}

/** Optimistic update with rollback. */
export async function updateTask(id: string, p: TaskPatch, opts: { silent?: boolean } = {}) {
  const { t: prev, home } = lookup(id);
  if (!prev) return;
  const optimistic: Task = { ...prev, ...p };
  if (p.assigneeId !== undefined && p.assigneeId !== prev.assigneeId) optimistic.assignedBy = p.assigneeId ? (st().user?.id ?? null) : null;
  if (p.status === 'done' && prev.status === 'open') {
    optimistic.completedAt = new Date().toISOString();
    optimistic.completedBy = st().user?.id ?? null;
  }
  store(optimistic, home);
  try {
    // Waits behind the task's create (and earlier writes); patches queued meanwhile go as one PATCH.
    const t = await writes.update(id, p, (merged) => patch<Task>(`/tasks/${id}`, merged));
    if (!t || writes.isDeleted(id)) return; // dropped: the task was deleted or never created
    store(withUnsaved(t), home);
    if (!opts.silent && p.status === 'done' && prev.recurrence && t.status === 'open') {
      toast(`Recurring task — next due ${describeDue(t.dueDate).toLowerCase()}`);
    }
    return t;
  } catch (e) {
    if (writes.isDeleted(id) || !lookup(id).t) return;
    store(prev, home);
    errorToast(e);
  }
}

/** `history`: the toggle is a bulk action's (one task picked), so it goes on the undo stack. */
export function toggleTask(id: string, opts: { history?: boolean } = {}) {
  const { t } = lookup(id);
  if (!t) return;
  const entry = opts.history ? recordPatch([t], { status: t.status === 'open' ? 'done' : 'open' }) : null;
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
    if (!t.recurrence)
      toast('Task completed', { action: { label: tr('common.undo'), run: () => (entry ? taskHistory.undoEntry(entry) : void updateTask(id, { status: 'open' })) } });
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
  const { t: prev, home } = lookup(id);
  const send = () => api<void>(`/tasks/${id}`, { method: 'DELETE', json: opts.anchor ? { anchor: opts.anchor } : {} });
  const children = home === 'foreign' ? [] : Object.values(allKnown()).filter((t) => t.parentId === id);
  trashedWith.set(id, children.map((c) => c.id));
  unstore(id);
  for (const c of children) unstore(c.id); // the server trashes subtasks with their parent
  try {
    // Waits for a create still in flight, so the server never sees DELETE before POST.
    const run = writes.remove(id, send);
    inFlight.set(id, run);
    await run;
  } catch (e) {
    writes.undelete(id);
    if (prev) store(prev, home);
    for (const c of children) store(c, home);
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

/** One undo step for a patch applied to several tasks: undo puts each task's own old values back. */
function recordPatch(before: Task[], p: TaskPatch): Entry {
  const keys = Object.keys(p) as (keyof TaskPatch)[];
  const old = before.map((t) => {
    const back: TaskPatch = {};
    for (const k of keys) (back as Record<string, unknown>)[k] = t[k];
    // Completing a recurring task moves it to its next date instead.
    if (p.status !== undefined && t.recurrence) Object.assign(back, { dueDate: t.dueDate, reminderAt: t.reminderAt });
    return { id: t.id, back };
  });
  return taskHistory.record({
    undo: () => Promise.all(old.map((o) => updateTask(o.id, o.back, { silent: true }))),
    redo: () => Promise.all(old.map((o) => updateTask(o.id, p, { silent: true }))),
  });
}

/**
 * Apply one patch to many tasks (bulk actions). Each task is updated optimistically on its own; the batch is one step
 * on the undo stack (Ctrl+Z), and the toast's Undo takes back the same step.
 */
export async function bulkUpdate(ids: string[], p: TaskPatch, label: string) {
  const before = ids.map((id) => lookup(id).t).filter((t): t is Task => !!t);
  if (!before.length) return;
  const changed = before.filter((t) => (Object.keys(p) as (keyof TaskPatch)[]).some((k) => (t as unknown as Record<string, unknown>)[k] !== p[k]));
  const entry = changed.length ? recordPatch(changed, p) : null;
  await Promise.all(before.map((t) => updateTask(t.id, p, { silent: true })));
  toast(`${label} · ${before.length} task${before.length === 1 ? '' : 's'}`, entry ? { action: { label: tr('common.undo'), run: () => taskHistory.undoEntry(entry) } } : {});
}

/** One toast for every user delete: the tasks are in Trash, and Undo brings them back (lines included). */
function trashToast(ids: string[], opts: { placeLine?: boolean; undo?: () => void } = {}) {
  const n = ids.length;
  toast(`${n === 1 ? 'Task' : `${n} tasks`} moved to Trash`, { action: { label: tr('common.undo'), run: opts.undo ?? (() => void restoreAll(ids, opts)) } });
}

function restoreAll(ids: string[], opts: { placeLine?: boolean } = {}) {
  return Promise.all(
    ids.map((id) => {
      deletedFromPage.delete(id); // the line comes back from the server: not again from the editor's undo
      return restoreTrashedTask(id, { placeLine: opts.placeLine, quiet: true });
    }),
  );
}

/**
 * Delete tasks (and their subtasks) from the task panel, the Tasks view or the bulk bar: they go to Trash, and the
 * server takes their lines off their pages. The toast's Undo brings them back, lines and all.
 */
export async function deleteTasksWithUndo(ids: string[], opts: { history?: boolean } = {}) {
  const live = ids.filter((id) => lookup(id).t);
  if (!live.length) return;
  // A subtask whose parent goes too goes with it.
  const roots = live.filter((id) => {
    const p = lookup(id).t?.parentId;
    return !p || !live.includes(p);
  });
  const send = () => Promise.all(roots.map((id) => deleteTask(id)));
  if (!opts.history) {
    await send();
    trashToast(roots);
    return;
  }
  let sent = send();
  const entry = taskHistory.record({
    undo: () => sent.then(() => restoreAll(roots)),
    redo: () => (sent = send()),
  });
  await sent;
  trashToast(roots, { undo: () => taskHistory.undoEntry(entry) });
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

/**
 * Delete many tasks in ONE request (POST /tasks/batch, action delete): one Trash entry per workspace and one Undo that
 * restores those entries (docs/design/task-model.md §5-§6). The bulk bars in notes and on the Tasks page use it.
 * `history`: a user's delete of picked tasks, one step on the undo stack (not when it is itself an undo).
 */
export async function bulkDelete(ids: string[], opts: { history?: boolean } = {}) {
  const live = ids.filter((id) => lookup(id).t);
  if (!live.length) return;
  if (live.length === 1) return deleteTasksWithUndo(live, opts);
  if (!opts.history) {
    const trashed = await trashBatch(live);
    if (trashed) toast(`${live.length} tasks moved to Trash`, { action: { label: tr('common.undo'), run: () => void restoreEntries(trashed) } });
    return;
  }
  let sent = trashBatch(live);
  const entry = taskHistory.record({
    undo: () => sent.then((trashed) => trashed && restoreEntries(trashed)),
    redo: () => (sent = trashBatch(live)),
  });
  if (await sent) toast(`${live.length} tasks moved to Trash`, { action: { label: tr('common.undo'), run: () => taskHistory.undoEntry(entry) } });
  else taskHistory.drop(entry);
}

const restoreEntries = (trashIds: string[]) => Promise.all(trashIds.map((id) => restoreTrashedTask(id, { quiet: true })));

/** The batch delete itself: the Trash entries made, or null when it failed (everything is put back). */
async function trashBatch(ids: string[]): Promise<string[] | null> {
  const live = ids.filter((id) => lookup(id).t);
  if (!live.length) return null;
  const all = allKnown();
  const gone = new Map<string, { t: Task; home: Home }>();
  for (const id of live) {
    const { t, home } = lookup(id);
    if (t) gone.set(id, { t, home });
    for (const c of Object.values(all)) if (c.parentId === id) gone.set(c.id, { t: c, home });
  }
  for (const id of gone.keys()) {
    writes.markDeleted(id);
    unstore(id);
  }
  try {
    const r = await post<{ trash?: { trashId: string; ids: string[] }[] }>('/tasks/batch', { action: 'delete', ids: live });
    const entries = r.trash ?? [];
    for (const e of entries) trashedWith.set(e.trashId, e.ids.filter((x) => x !== e.trashId));
    return entries.map((e) => e.trashId);
  } catch (e) {
    for (const [id, { t, home }] of gone) {
      writes.undelete(id);
      store(t, home);
    }
    errorToast(e);
    return null;
  }
}
