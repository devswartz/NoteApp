// Reminders per task: persistence and next_fire_at computation.
//
// next_fire_at is a cache of "when does this reminder fire next". It is
// recomputed by syncReminders() for any reminder whose task changed since it
// was last computed (tasks.updated_at > synced_at), or whose settings changed
// (synced_at reset to ''). So moving a due date, rolling a recurring task
// forward or completing it all update reminders without hooks in server/tasks.ts.
//
// tasks.reminder_at (the original single reminder field) is mirrored as a
// 'legacy' reminder (id = task id) for the assignee, or the creator.
//
// SQL: server/data/reminders/repo.ts. syncReminders touches every user's reminders, so it runs in a system scope.
import { newId, now } from '../db.ts';
import { HttpError } from '../access.ts';
import { isISODate, zonedTimeToUtc } from '../../shared/recurrence.ts';
import { withAccountScope, withSystemScope, type Db } from '../data/db.ts';
import { inTx } from '../platform/db/index.ts';
import * as repo from '../data/reminders/repo.ts';
import type { ReminderRow, TaskBits } from '../data/reminders/repo.ts';
import type { NotificationSettings, Reminder, ReminderSpec } from '../../shared/types.ts';

export type { ReminderRow };

export const MAX_BEFORE_MINUTES = 60 * 24 * 60; // 60 days
export const MAX_REMINDERS_PER_TASK = 10;

export function rowToReminder(r: ReminderRow): Reminder {
  const base = { id: r.id, taskId: r.task_id, userId: r.user_id, nextFireAt: r.next_fire_at, lastFiredAt: r.last_fired_at, createdAt: r.created_at };
  return r.kind === 'before' ? { kind: 'before', minutes: r.minutes ?? 0, ...base } : { kind: 'at', at: r.at ?? '', ...base };
}

/** The instant the reminder should fire next, or null. Pure; exported for tests. */
export function computeFireAt(r: Pick<ReminderRow, 'kind' | 'at' | 'minutes' | 'last_fired_at'>, t: TaskBits, s: NotificationSettings): string | null {
  if (t.status !== 'open') return null;
  let at: string | null = null;
  if (r.kind === 'at') at = r.at;
  else if (r.kind === 'legacy') at = t.reminder_at;
  else if (r.kind === 'before' && t.due_date && isISODate(t.due_date)) {
    const time = t.due_time && /^\d{2}:\d{2}$/.test(t.due_time) ? t.due_time : s.defaultReminderTime;
    at = new Date(zonedTimeToUtc(t.due_date, time, s.timeZone).getTime() - (r.minutes ?? 0) * 60_000).toISOString();
  }
  if (!at || Number.isNaN(Date.parse(at))) return null;
  at = new Date(at).toISOString();
  // Already fired for exactly this instant (the due date hasn't moved since).
  // A different instant — later, or earlier because the due date moved back —
  // is a new occurrence; notification_log keys on the instant, so it's sent once.
  if (r.last_fired_at && Date.parse(at) === Date.parse(r.last_fired_at)) return null;
  return at;
}

function validateSpec(spec: ReminderSpec): ReminderSpec {
  if (spec?.kind === 'at') {
    if (typeof spec.at !== 'string' || Number.isNaN(Date.parse(spec.at))) throw new HttpError(400, 'Invalid reminder time');
    return { kind: 'at', at: new Date(spec.at).toISOString() };
  }
  if (spec?.kind === 'before') {
    if (!Number.isInteger(spec.minutes) || spec.minutes < 0 || spec.minutes > MAX_BEFORE_MINUTES) throw new HttpError(400, 'Invalid reminder offset');
    return { kind: 'before', minutes: spec.minutes };
  }
  throw new HttpError(400, 'Invalid reminder');
}

/** Throws 404 unless the user can see the task. */
export async function requireVisibleTask(exec: Db, taskId: string, userId: string) {
  if (!(await repo.taskVisible(exec, taskId, userId))) throw new HttpError(404, 'Task not found');
}

export async function listReminders(taskId: string, userId: string): Promise<Reminder[]> {
  await withAccountScope(userId, (exec) => requireVisibleTask(exec, taskId, userId));
  await syncReminders();
  return withAccountScope(userId, async (exec) => (await repo.ownTaskReminders(exec, taskId, userId)).map(rowToReminder));
}

/** Your upcoming reminders in a workspace, for task-row indicators: taskId → earliest next fire time. */
export async function reminderIndex(workspaceId: string, userId: string): Promise<Record<string, string>> {
  await syncReminders();
  const rows = await withAccountScope(userId, (exec) => repo.reminderIndexRows(exec, workspaceId, userId));
  return Object.fromEntries(rows.map((r) => [r.task_id, r.next]));
}

export async function createReminder(taskId: string, userId: string, input: ReminderSpec & { id?: string }): Promise<Reminder> {
  const id = await withAccountScope(userId, async (exec) => {
    await requireVisibleTask(exec, taskId, userId);
    const spec = validateSpec(input);
    // The cap check and the insert were one uninterrupted run: one transaction.
    return inTx(exec, async (tx) => {
      if ((await repo.countOwnTaskReminders(tx, taskId, userId)) >= MAX_REMINDERS_PER_TASK) throw new HttpError(400, 'Too many reminders on this task');
      const id = newId();
      await repo.insertReminder(tx, {
        id,
        taskId,
        userId,
        kind: spec.kind,
        at: spec.kind === 'at' ? spec.at : null,
        minutes: spec.kind === 'before' ? spec.minutes : null,
        ts: now(),
      });
      return id;
    });
  });
  await syncReminders();
  return withAccountScope(userId, async (exec) => rowToReminder((await repo.reminderRow(exec, id))!));
}

async function ownReminder(exec: Db, id: string, userId: string): Promise<ReminderRow> {
  const r = await repo.ownReminderRow(exec, id, userId);
  if (!r) throw new HttpError(404, 'Reminder not found');
  return r;
}

export async function updateReminder(id: string, userId: string, input: ReminderSpec): Promise<Reminder> {
  await withAccountScope(userId, async (exec) => {
    await ownReminder(exec, id, userId);
    const spec = validateSpec(input);
    await repo.updateReminderSpec(exec, { id, kind: spec.kind, at: spec.kind === 'at' ? spec.at : null, minutes: spec.kind === 'before' ? spec.minutes : null });
  });
  await syncReminders();
  return withAccountScope(userId, async (exec) => rowToReminder((await repo.reminderRow(exec, id))!));
}

export function deleteReminder(id: string, userId: string): Promise<void> {
  return withAccountScope(userId, async (exec) => {
    await ownReminder(exec, id, userId);
    await repo.deleteReminderRow(exec, id);
  });
}

/**
 * Brings reminders up to date with their tasks: mirrors tasks.reminder_at into
 * 'legacy' rows and recomputes next_fire_at where the task or settings changed.
 * Cheap when nothing changed (indexed comparison), so it runs every tick.
 * One transaction. `exec`: run inside the caller's scope (and transaction).
 */
export function syncReminders(nowIso = now(), exec?: Db): Promise<void> {
  // nowIso only stamps created_at of new legacy rows.
  if (exec) return repo.syncReminders(exec, nowIso, computeFireAt);
  return withSystemScope('reminders', (sys) => repo.syncReminders(sys, nowIso, computeFireAt));
}
