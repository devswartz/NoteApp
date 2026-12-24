// Where tasks are, from the web app (docs/design/task-model.md §3-§5, phase 3): move, attach, detach, duplicate, make
// subtask, promote and move to another workspace, each ONE request to the server (server/taskPlacement.ts) with one
// toast and one Undo. Used by the note's clipboard and bulk bar, the Tasks page's ribbon, bar and keys, and the task's
// details sheet.
import { ApiError, post } from '../api.ts';
import type { Task } from '../../shared/types.ts';
import { st, useStore } from './state.ts';
import { errorToast, toast } from './toasts.ts';
import { absorbTasks, bulkDelete, lookupTask } from './tasks.ts';
import { taskHistory } from './taskHistory.ts';
import { useUnified } from './unified.ts';

/** A destination (server PlaceTo): a page (box, position), a task's notes (it becomes a subtask), or off any page. */
export type PlaceTo =
  | { pageId: string; boxId?: string | null; index?: number; afterTaskId?: string }
  | { parentTaskId: string; index?: number; afterTaskId?: string }
  | { workspaceId: string };

/** Where a task is now, to put it back (Undo). */
export interface Where {
  id: string;
  to: PlaceTo;
}

/**
 * POST, and when `waitForBox` is set, retry a while on "no box with that id": a text box made on this device a moment
 * ago (a paste onto the empty canvas) reaches the server's copy of the page a little later.
 */
async function send<T>(path: string, body: unknown, waitForBox = false): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await post<T>(path, body);
    } catch (e) {
      if (!waitForBox || i >= 16 || !(e instanceof ApiError) || e.status !== 404 || !/box/i.test(e.message)) throw e;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A page's title, from this workspace's tree or the cross-workspace one. */
export function pageTitle(pageId: string | null | undefined): string {
  if (!pageId) return '';
  const p = useStore.getState().tree.pages.find((x) => x.id === pageId) ?? useUnified.getState().tree?.pages.find((x) => x.id === pageId);
  return p?.title || 'Untitled';
}

/** Where a task's line is now (page, box, the line before it), read from the open page if it is on screen. */
export function whereNow(id: string): Where | null {
  const t = lookupTask(id);
  if (!t) return null;
  if (t.parentId) {
    const prev = prevTaskLine(id);
    return { id, to: { parentTaskId: t.parentId, ...(prev ? { afterTaskId: prev } : { index: lineIndex(id) ?? 0 }) } };
  }
  if (t.pageId) {
    const prev = prevTaskLine(id);
    const index = lineIndex(id);
    return { id, to: { pageId: t.pageId, boxId: t.boxId ?? null, ...(prev ? { afterTaskId: prev } : index !== null ? { index } : {}) } };
  }
  return { id, to: { workspaceId: t.workspaceId } };
}

/** The task line right before this one at the same level, on screen (null when it isn't a task or isn't shown). */
function prevTaskLine(id: string): string | undefined {
  const el = document.querySelector<HTMLElement>(`.ProseMirror .task-ref[data-task-id="${CSS.escape(id)}"]`);
  const prev = el?.previousElementSibling as HTMLElement | null;
  return prev?.classList.contains('task-ref') ? prev.dataset.taskId : undefined;
}
/** The line's position among its siblings (a box's blocks, or its parent's notes), on screen. */
function lineIndex(id: string): number | null {
  const el = document.querySelector<HTMLElement>(`.ProseMirror .task-ref[data-task-id="${CSS.escape(id)}"]`);
  if (!el?.parentElement) return null;
  return [...el.parentElement.children].indexOf(el);
}

/** Put tasks back where they were (Undo of a move or detach), one request per task, in order. */
export async function placeBack(list: Where[]) {
  try {
    for (const w of list) {
      const t = lookupTask(w.id);
      if (!t) continue;
      const r = 'workspaceId' in w.to && !t.pageId && !t.parentId && t.workspaceId === w.to.workspaceId ? null : await post<{ tasks: Task[] }>('/tasks/move', { ids: [w.id], to: w.to });
      if (r) absorbTasks(r.tasks);
    }
  } catch (e) {
    errorToast(e);
  }
}

/** Tasks among `ids` whose parent isn't listed too (a subtask goes with its parent). */
export function topLevel(ids: string[]): string[] {
  const set = new Set(ids);
  return ids.filter((id) => {
    const p = lookupTask(id)?.parentId;
    return !p || !set.has(p);
  });
}

/** Moves made one after the other (again, on redo). */
async function moveAll(moves: { ids: string[]; to: PlaceTo }[]) {
  try {
    for (const m of moves) absorbTasks((await post<{ tasks: Task[] }>('/tasks/move', m)).tasks);
  } catch (e) {
    errorToast(e);
  }
}

/** A move as a step on the undo stack; returns the toast's Undo, which takes that step back. */
function undoable(before: Where[], redo: () => unknown, scope: string) {
  const entry = taskHistory.record({ undo: () => placeBack(before), redo }, scope);
  return { label: 'Undo', run: () => taskHistory.undoEntry(entry) };
}

function changesToast(changes: string[] | undefined) {
  if (changes?.length) toast(changes.join(' · '), { tone: 'info' });
}

/** Describe a destination for a toast: "to Plan", "into “Write report”", "off the page". */
function destLabel(to: PlaceTo): string {
  if ('pageId' in to) return `to ${pageTitle(to.pageId)}`;
  if ('parentTaskId' in to) return `under “${lookupTask(to.parentTaskId)?.title || 'a task'}”`;
  const ws = useStore.getState().workspaces.find((w) => w.id === to.workspaceId);
  return ws && ws.id !== st().wsId ? `to ${ws.name}` : 'off the page';
}

/**
 * Move tasks (with their notes, checklists and subtasks) to a page, into a task's notes or off any page: a cut's paste,
 * "Move to page…", "Make subtask of…", "Promote", the Workspace menu. One request; the toast's Undo puts them back.
 */
export async function moveTasks(ids: string[], to: PlaceTo, opts: { label?: string; quiet?: boolean; undo?: boolean; waitForBox?: boolean } = {}): Promise<Task[] | null> {
  const tops = topLevel(ids);
  if (!tops.length) return null;
  const before = tops.map(whereNow).filter((w): w is Where => !!w);
  const scope = taskHistory.scope; // where it was asked for, however long the request takes
  try {
    const r = await send<{ tasks: Task[]; changes?: string[] }>('/tasks/move', { ids: tops, to }, opts.waitForBox);
    absorbTasks(r.tasks);
    if (!opts.quiet) {
      const action = opts.undo === false ? undefined : undoable(before, () => moveAll([{ ids: tops, to }]), scope);
      toast(opts.label ?? `Moved ${plural(tops.length, 'task')} ${destLabel(to)}`, { action });
      changesToast(r.changes);
    }
    return r.tasks;
  } catch (e) {
    errorToast(e);
    return null;
  }
}

/** "Place on page…" for tasks without a line: the same request as a move; their notes go into the page. */
export const attachTasks = (ids: string[], to: Extract<PlaceTo, { pageId: string }>) => moveTasks(ids, to, { label: `Placed on ${pageTitle(to.pageId)}` });

/** "Break free from page": the lines leave their pages, the notes go onto the tasks. Undo puts them back. */
export async function detachTasks(ids: string[]): Promise<boolean> {
  const tops = topLevel(ids).filter((id) => {
    const t = lookupTask(id);
    return !!t && (!!t.pageId || !!t.parentId);
  });
  if (!tops.length) {
    toast('Those tasks aren’t on a page');
    return false;
  }
  const before = tops.map(whereNow).filter((w): w is Where => !!w);
  const scope = taskHistory.scope;
  try {
    const r = await post<{ tasks: Task[] }>('/tasks/detach', { ids: tops });
    absorbTasks(r.tasks);
    toast(`${tops.length === 1 ? 'Task' : plural(tops.length, 'task')} taken off ${tops.length === 1 ? 'its page' : 'their pages'}`, {
      action: undoable(before, async () => absorbTasks((await post<{ tasks: Task[] }>('/tasks/detach', { ids: tops })).tasks), scope),
    });
    return true;
  } catch (e) {
    errorToast(e);
    return false;
  }
}

/** Copy then paste: new tasks with the same fields (open), notes and subtasks, at `to` (or right after each original). */
export async function duplicateTasks(ids: string[], to?: PlaceTo, opts: { quiet?: boolean; waitForBox?: boolean } = {}): Promise<Record<string, string> | null> {
  const tops = topLevel(ids);
  if (!tops.length) return null;
  try {
    const r = await send<{ tasks: Task[]; ids: Record<string, string>; changes?: string[] }>('/tasks/duplicate', { ids: tops, ...(to ? { to } : {}) }, opts.waitForBox);
    absorbTasks(r.tasks);
    const copies = tops.map((id) => r.ids[id]).filter(Boolean);
    if (!opts.quiet) {
      toast(`Pasted ${plural(copies.length, 'copy', 'copies')}`, { action: { label: 'Undo', run: () => void bulkDelete(copies) } });
      changesToast(r.changes);
    }
    return r.ids;
  } catch (e) {
    errorToast(e);
    return null;
  }
}

/** "Make subtask of…" / Tab: the tasks go into `parentId`'s notes (its line, or its notes on the task). */
export function makeSubtasks(ids: string[], parentId: string) {
  const own = ids.filter((id) => id !== parentId && lookupTask(id)?.parentId !== parentId);
  if (!own.length) return Promise.resolve(null);
  const parent = lookupTask(parentId);
  return moveTasks(own, { parentTaskId: parentId }, { label: `${own.length === 1 ? 'Now a subtask' : `${own.length} subtasks`} of “${parent?.title || 'a task'}”` });
}

/** "Promote" / Shift+Tab: subtasks become tasks of their own, right after their parent's line (or off any page). */
export async function promoteTasks(ids: string[]) {
  const subs = ids.map((id) => lookupTask(id)).filter((t): t is Task => !!t?.parentId);
  if (!subs.length) {
    toast('Only subtasks can be promoted');
    return;
  }
  const byParent = new Map<string, Task[]>();
  for (const t of subs) byParent.set(t.parentId!, [...(byParent.get(t.parentId!) ?? []), t]);
  const before = subs.map((t) => whereNow(t.id)).filter((w): w is Where => !!w);
  const scope = taskHistory.scope;
  const moves: { ids: string[]; to: PlaceTo }[] = [];
  try {
    for (const [pid, kids] of byParent) {
      const parent = lookupTask(pid);
      const to: PlaceTo = parent?.pageId ? { pageId: parent.pageId, boxId: parent.boxId ?? null, afterTaskId: pid } : { workspaceId: kids[0].workspaceId };
      const move = { ids: kids.map((k) => k.id), to };
      const r = await post<{ tasks: Task[] }>('/tasks/move', move);
      absorbTasks(r.tasks);
      moves.push(move);
    }
    toast(subs.length === 1 ? 'Promoted to a task of its own' : `${subs.length} subtasks promoted`, { action: undoable(before, () => moveAll(moves), scope) });
  } catch (e) {
    errorToast(e);
  }
}

/** The Workspace menu: tasks go to another workspace, off any page (a task on a page there: Move to page…). */
export function moveToWorkspace(ids: string[], workspaceId: string) {
  const move = topLevel(ids).filter((id) => lookupTask(id)?.workspaceId !== workspaceId);
  if (!move.length) return Promise.resolve(null);
  return moveTasks(move, { workspaceId });
}
