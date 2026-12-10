// Where a task is (docs/design/task-model.md §1, §3-§5). The rules and SQL live once, in
// server/data/tasks/placement.ts (dual-mode, Postgres migration domain 6), with the full description. This module
// runs them synchronously for code not ported yet (the AI connector); the task routes use the async versions in
// server/data/tasks/repo.ts. Same names, signatures and behaviour as before.
import { db } from './db.ts';
import { runSync } from './platform/db/dual.ts';
import { holdEvents } from './events.ts';
import * as place from './data/tasks/placement.ts';
import type { Task } from '../shared/types.ts';

export { MAX_BATCH, parseIds, parseTo, countChecklistJson, cleanNotes } from './data/tasks/placement.ts';
export type { PlaceTo, MoveResult, DuplicateResult, BatchAction, BatchResult, TaskNotes } from './data/tasks/placement.ts';

export const moveTasks = (userId: string, ids: string[], to: place.PlaceTo): place.MoveResult => runSync(db, place.moveTasks(userId, ids, to));
export const detachTasks = (userId: string, ids: string[]): Task[] => runSync(db, place.detachTasks(userId, ids));
export const duplicateTasks = (userId: string, ids: string[], opts: { subtasks?: boolean; to?: place.PlaceTo } = {}): place.DuplicateResult =>
  runSync(db, place.duplicateTasks(userId, ids, opts));
/** The bulk bar: one request, all or nothing (field changes inside one transaction, their events held until it commits). */
export const batchTasks = (userId: string, body: Record<string, unknown>): place.BatchResult =>
  runSync(
    db,
    place.batchTasks(userId, body, function* (ids, patch) {
      return holdEvents(() => runSync(db, place.updateMany(userId, ids, patch)));
    }),
  );
export const readTaskNotes = (userId: string, task: Task): place.TaskNotes => runSync(db, place.readTaskNotes(userId, task));
export const writeTaskNotes = (userId: string, id: string, input: unknown): place.TaskNotes => runSync(db, place.writeTaskNotes(userId, id, input));
/** Ids of task lines in a task's stored notes (tests, the connector). */
export const notesTaskIds = (id: string): string[] => runSync(db, place.notesTaskIds(id));
