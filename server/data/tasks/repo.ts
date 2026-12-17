// Tasks for repository code: the dual-mode computations in core.ts, placement.ts and trash.ts, run through Kysely.
// Each takes a scoped handle first (server/data/db.ts). Transactions inside them (`tx`) open one, or a savepoint
// inside the caller's.
import { runAsync, runSync } from '../../platform/db/dual.ts';
import { db as sqlite } from '../../db.ts';
import { holdEvents } from '../../events.ts';
import * as core from './core.ts';
import * as place from './placement.ts';
import * as trash from './trash.ts';
import type { Task, TaskPatch } from '../../../shared/types.ts';
import type { Db } from '../db.ts';

export const getTask = (exec: Db, id: string): Promise<Task | null> => runAsync(exec, core.getTask(id));
export const isTrashed = (exec: Db, id: string): Promise<boolean> => runAsync(exec, core.isTrashed(id));
export const listTasks = (exec: Db, workspaceId: string, userId: string): Promise<Task[]> => runAsync(exec, core.listTasks(workspaceId, userId));
export const listCompleted = (exec: Db, workspaceId: string, userId: string, before: string | null, limit = 100): Promise<Task[]> =>
  runAsync(exec, core.listCompleted(workspaceId, userId, before, limit));
export const listTasksIn = (exec: Db, workspaceIds: string[], userId: string): Promise<Task[]> => runAsync(exec, core.listTasksIn(workspaceIds, userId));
export const listCompletedIn = (exec: Db, workspaceIds: string[], userId: string, before: string | null, limit = 100): Promise<Task[]> =>
  runAsync(exec, core.listCompletedIn(workspaceIds, userId, before, limit));
export const createTask = (exec: Db, userId: string, workspaceId: string, input: TaskPatch & { title: string; id?: string }): Promise<Task> =>
  runAsync(exec, core.createTask(userId, workspaceId, input));
export const checkCreate = (exec: Db, userId: string, workspaceId: string, input: TaskPatch & { title: string }): Promise<void> =>
  runAsync(exec, core.checkCreate(userId, workspaceId, input));
export const updateTask = (exec: Db, userId: string, id: string, input: TaskPatch): Promise<Task> => runAsync(exec, core.updateTask(userId, id, input));

export const moveTasks = (exec: Db, userId: string, ids: string[], to: place.PlaceTo): Promise<place.MoveResult> => runAsync(exec, place.moveTasks(userId, ids, to));
export const detachTasks = (exec: Db, userId: string, ids: string[]): Promise<Task[]> => runAsync(exec, place.detachTasks(userId, ids));
export const duplicateTasks = (exec: Db, userId: string, ids: string[], opts: { subtasks?: boolean; to?: place.PlaceTo } = {}): Promise<place.DuplicateResult> =>
  runAsync(exec, place.duplicateTasks(userId, ids, opts));
/**
 * The bulk bar. Its "set" step holds events until it commits, which events.ts can only do synchronously today
 * (domain 13e): that one step runs synchronously on the connection, as before. Everything else runs through Kysely.
 */
export const batchTasks = (exec: Db, userId: string, body: Record<string, unknown>): Promise<place.BatchResult> =>
  runAsync(
    exec,
    place.batchTasks(userId, body, function* (ids, patch) {
      return holdEvents(() => runSync(sqlite, place.updateMany(userId, ids, patch)));
    }),
  );
export const readTaskNotes = (exec: Db, userId: string, task: Task): Promise<place.TaskNotes> => runAsync(exec, place.readTaskNotes(userId, task));
export const writeTaskNotes = (exec: Db, userId: string, id: string, input: unknown): Promise<place.TaskNotes> => runAsync(exec, place.writeTaskNotes(userId, id, input));

export const trashTask = (exec: Db, userId: string, id: string, opts: { clientAnchor?: trash.ClientAnchor } = {}): Promise<trash.TaskTrashed> =>
  runAsync(exec, trash.trashTask(userId, id, opts));
export const trashBatchOf = (exec: Db, id: string): Promise<string | null> => runAsync(exec, trash.trashBatchOf(id));
export const taskTrashRoot = (exec: Db, id: string): Promise<trash.TaskTrashRoot | null> => runAsync(exec, trash.taskTrashRoot(id));
export const restoreTask = (exec: Db, userId: string, id: string, opts: { placeLine?: boolean } = {}): Promise<trash.TaskRestored> =>
  runAsync(exec, trash.restoreTask(userId, id, opts));
export const rowToTask = (exec: Db, r: core.TaskRow): Promise<Task> => runAsync(exec, core.rowToTask(r));
export const unassignOutsiders = (exec: Db, where: string, ...args: unknown[]): Promise<string[]> => runAsync(exec, core.unassignOutsiders(where, ...args));
