// Snooze from a push notification. The service worker has no access token,
// so each reminder push carries a random action token (stored hashed, valid
// 7 days, scoped to one user and task). POST /api/reminders/snooze with it
// sets (or moves) one snooze reminder per user and task.
import crypto from 'node:crypto';
//
// SQL: server/data/reminders/repo.ts. The token is the credential (no signed-in user), so snoozing runs in a
// system scope; the token itself names the user.
import { now } from '../db.ts';
import { HttpError } from '../access.ts';
import { addDays, todayIn, zonedTimeToUtc } from '../../shared/recurrence.ts';
import { withAccountScope, withSystemScope, type Db } from '../data/db.ts';
import * as repo from '../data/reminders/repo.ts';
import { syncReminders } from './store.ts';

export const SNOOZE_OPTIONS = ['10m', '1h', 'tomorrow'] as const;
export type SnoozeOption = (typeof SNOOZE_OPTIONS)[number];
const TOKEN_TTL_MS = 7 * 864e5;

const hash = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

/** Stores a new snooze token for the user and task (in the caller's scope or transaction) and returns it. */
export async function createSnoozeToken(exec: Db, userId: string, taskId: string, nowMs = Date.now()): Promise<string> {
  const token = crypto.randomBytes(24).toString('base64url');
  await repo.insertSnoozeToken(exec, hash(token), userId, taskId, new Date(nowMs + TOKEN_TTL_MS).toISOString(), new Date(nowMs).toISOString());
  return token;
}

export const snoozeReminderId = (userId: string, taskId: string) => `snooze-${userId}-${taskId}`;

/** When a snooze option fires: +10 min, +1 h, or tomorrow at the default reminder time. */
export async function snoozeUntil(option: SnoozeOption, userId: string, nowMs = Date.now(), exec?: Db): Promise<Date> {
  if (option === '10m') return new Date(nowMs + 10 * 60_000);
  if (option === '1h') return new Date(nowMs + 3600_000);
  const s = exec ? await repo.getSettings(exec, userId) : await withAccountScope(userId, (e) => repo.getSettings(e, userId));
  return zonedTimeToUtc(addDays(todayIn(s.timeZone, nowMs), 1), s.defaultReminderTime, s.timeZone);
}

export async function snooze(token: unknown, option: unknown, nowMs = Date.now()): Promise<{ taskId: string; until: string }> {
  if (typeof token !== 'string' || token.length > 100) throw new HttpError(400, 'Invalid token');
  if (!SNOOZE_OPTIONS.includes(option as SnoozeOption)) throw new HttpError(400, 'Invalid snooze option');
  const out = await withSystemScope('snooze', async (exec) => {
    const row = await repo.snoozeToken(exec, hash(token));
    if (!row || Date.parse(row.expires_at) < nowMs) throw new HttpError(404, 'This notification has expired');
    if (!(await repo.openTaskVisible(exec, row.task_id, row.user_id))) throw new HttpError(404, 'Task not found');
    const until = (await snoozeUntil(option as SnoozeOption, row.user_id, nowMs, exec)).toISOString();
    const id = snoozeReminderId(row.user_id, row.task_id);
    await repo.upsertSnoozeReminder(exec, { id, taskId: row.task_id, userId: row.user_id, until, ts: now() });
    return { taskId: row.task_id, until };
  });
  await syncReminders();
  return out;
}

export async function pruneActionTokens(nowMs = Date.now(), exec?: Db): Promise<void> {
  const before = new Date(nowMs).toISOString();
  if (exec) await repo.pruneActionTokens(exec, before);
  else await withSystemScope('housekeeping', (e) => repo.pruneActionTokens(e, before));
}
