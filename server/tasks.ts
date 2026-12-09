// Task persistence and business rules (completion, recurrence, linking to notes). The rules and SQL live once, in
// server/data/tasks/core.ts (dual-mode, Postgres migration domain 6). This module runs them synchronously for code
// not ported yet (collab saves, templates, the OneNote import, trash, the AI connector); repository code uses the
// async versions in server/data/tasks/repo.ts. Same names, signatures and behaviour as before.
import { db } from './db.ts';
import { runSync } from './platform/db/dual.ts';
import * as core from './data/tasks/core.ts';
import type { Task, TaskPatch } from '../shared/types.ts';

export type { TaskRow } from './data/tasks/core.ts';
type TaskRow = core.TaskRow;

/** Tag ids of one task (task_tags, migration 014). */
export const taskTagIds = (taskId: string): string[] => runSync(db, core.taskTagIds(taskId));
export const rowToTask = (r: TaskRow, tagIds?: string[]): Task => (tagIds !== undefined ? core.taskFromRow(r, tagIds) : runSync(db, core.rowToTask(r)));
/** Whether the task is in Trash (server/taskTrash.ts). */
export const isTrashed = (id: string): boolean => runSync(db, core.isTrashed(id));
export const getTask = (id: string): Task | null => runSync(db, core.getTask(id));
export const listTasks = (workspaceId: string, userId: string): Task[] => runSync(db, core.listTasks(workspaceId, userId));
export const listCompleted = (workspaceId: string, userId: string, before: string | null, limit = 100): Task[] =>
  runSync(db, core.listCompleted(workspaceId, userId, before, limit));
/** listTasks over several workspaces (callers pass only workspaces the user is a member of). */
export const listTasksIn = (workspaceIds: string[], userId: string): Task[] => runSync(db, core.listTasksIn(workspaceIds, userId));
/** listCompleted over several workspaces. */
export const listCompletedIn = (workspaceIds: string[], userId: string, before: string | null, limit = 100): Task[] =>
  runSync(db, core.listCompletedIn(workspaceIds, userId, before, limit));
/** See core.unassignOutsiders. */
export const unassignOutsiders = (where: string, ...args: unknown[]): string[] => runSync(db, core.unassignOutsiders(where, ...args));
/** See core.keepPrivateWhenDetaching. */
export const keepPrivateWhenDetaching = (where: string, ...args: unknown[]): void => runSync(db, core.keepPrivateWhenDetaching(where, ...args));
export const childIds = (parentId: string): string[] => runSync(db, core.childIds(parentId));
export const createTask = (userId: string, workspaceId: string, input: TaskPatch & { title: string; id?: string }): Task =>
  runSync(db, core.createTask(userId, workspaceId, input));
/** May `userId` move this task off its current note? */
export const canMoveTask = (taskId: string, userId: string): boolean => runSync(db, core.canMoveTask(taskId, userId));
/** Throws unless `userId` may change (or delete) the task. Returns whether they're a workspace member. */
export const mustEditTask = (task: Task, userId: string, patch?: TaskPatch): boolean => runSync(db, core.mustEditTask(task, userId, patch));
export const updateTask = (userId: string, id: string, input: TaskPatch): Task => runSync(db, core.updateTask(userId, id, input));

// Deleting a task moves it to Trash: server/taskTrash.ts (trashTask / restoreTask).

/** Called when a note is saved (see core.placePageTasks). */
export const placePageTasks = (pageId: string, places: { id: string; parent: string | null; depth: number }[]): string[] =>
  runSync(db, core.placePageTasks(pageId, places));
/** Called when a note is saved (see core.setChecklistCounts). */
export const setChecklistCounts = (pageId: string, places: { id: string; checklist: { done: number; total: number }; box?: string | null }[]): void =>
  runSync(db, core.setChecklistCounts(pageId, places));
/** Called whenever a note is saved (see core.syncPageTasks). */
export const syncPageTasks = (
  pageId: string,
  workspaceId: string,
  taskIds: Set<string>,
  mayAttach: (taskId: string) => boolean = () => true,
  mayDetach: (taskId: string) => boolean = () => true,
): void => runSync(db, core.syncPageTasks(pageId, workspaceId, taskIds, mayAttach, mayDetach));
