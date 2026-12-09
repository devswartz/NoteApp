// Server-side entry point for rolling a recurring task forward when a recurring task is completed:
//
//   const next = nextDueDate(recurrence, task.dueDate, task.id, userId);
//   if (next === null) → the series has ended (until/count): complete the task normally
//   else               → insert the completed copy (occurrence_of) as today, set due_date = next
//
// "Today" is the completing user's today in their time zone (notification
// settings), so completing at 23:30 in Los Angeles doesn't count as tomorrow.
// The completed-occurrence count for `count` rules comes from the copies
// already recorded (occurrence_of = task id) plus this one.
//
// The logic is dual-mode (server/data/reminders/core.ts): server/data/tasks/core.ts yields it inside its
// transaction; this synchronous runner is kept for tests and code not ported yet.
import { db } from '../db.ts';
import { runSync } from '../platform/db/dual.ts';
import * as core from '../data/reminders/core.ts';
import type { Recurrence } from '../../shared/types.ts';

export function nextDueDate(rule: Recurrence, dueDate: string | null, taskId: string, userId: string, now: number = Date.now()): string | null {
  return runSync(db, core.nextDueDate(rule, dueDate, taskId, userId, now));
}
