// One delete for tasks (docs/design/task-model.md §6). The rules and SQL live once, in server/data/tasks/trash.ts
// (dual-mode, Postgres migration domain 6), with the full description. This module runs them synchronously for code
// not ported yet (server/trash.ts, the AI connector); the task routes use the async versions in
// server/data/tasks/repo.ts. Same names, signatures and behaviour as before.
import { db } from './db.ts';
import { runSync } from './platform/db/dual.ts';
import * as trash from './data/tasks/trash.ts';
import type { Task } from '../shared/types.ts';

export { yToPm, pmToY } from './data/tasks/trash.ts';
export type { PmJson, TaskAnchor, ClientAnchor, TaskTrashed, TaskRestored, TaskTrashRoot } from './data/tasks/trash.ts';

export const trashTask = (userId: string, id: string, opts: { clientAnchor?: trash.ClientAnchor } = {}): trash.TaskTrashed => runSync(db, trash.trashTask(userId, id, opts));
export const mustTrash = (userId: string, id: string): Task => runSync(db, trash.mustTrash(userId, id));
export const trashTasks = (userId: string, ids: string[], opts: { clientAnchors?: Record<string, trash.ClientAnchor> } = {}): trash.TaskTrashed[] =>
  runSync(db, trash.trashTasks(userId, ids, opts));
export const trashBatchOf = (id: string): string | null => runSync(db, trash.trashBatchOf(id));
export const taskTrashRoot = (id: string): trash.TaskTrashRoot | null => runSync(db, trash.taskTrashRoot(id));
export const mayActOnTrashedTask = (id: string, userId: string): boolean => runSync(db, trash.mayActOnTrashedTask(id, userId));
export const restoreTask = (userId: string, id: string, opts: { placeLine?: boolean } = {}): trash.TaskRestored => runSync(db, trash.restoreTask(userId, id, opts));
export const purgeTask = (id: string, userId: string | null): boolean => runSync(db, trash.purgeTask(id, userId));
