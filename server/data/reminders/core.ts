// Reminders as dual-mode computations (server/platform/db/dual.ts): the pieces still called from synchronous code
// (server/routes/accessRequests.ts reads notification settings; tasks/core.ts rolls a recurring task forward inside
// its transaction) and from the async repository (server/data/reminders/repo.ts). One copy of the SQL and rules.
import { value, first, type Q } from '../../platform/db/dual.ts';
import { isValidTimeZone, nextOccurrence, todayIn } from '../../../shared/recurrence.ts';
import type { NotificationSettings, Recurrence } from '../../../shared/types.ts';

export const DEFAULT_SETTINGS: NotificationSettings = {
  timeZone: 'UTC',
  emailEnabled: true,
  defaultReminderTime: '09:00',
  digestEnabled: false,
  digestTime: '08:00',
  pushMentions: true,
  pushFollowed: true,
  catchUp: true,
  catchUpToast: true,
};

interface SettingsRow {
  time_zone: string;
  email_enabled: number;
  default_reminder_time: string;
  digest_enabled: number;
  digest_time: string;
  push_mentions: number;
  push_followed: number;
  catchup: number;
  catchup_toast: number;
}

/** Per-user notification settings (a missing row = defaults). */
export function* getSettings(userId: string): Q<NotificationSettings> {
  const r = yield* first<SettingsRow>('SELECT * FROM notification_settings WHERE user_id = ?', [userId]);
  if (!r) return { ...DEFAULT_SETTINGS };
  return {
    timeZone: isValidTimeZone(r.time_zone) ? r.time_zone : 'UTC',
    emailEnabled: !!r.email_enabled,
    defaultReminderTime: r.default_reminder_time,
    digestEnabled: !!r.digest_enabled,
    digestTime: r.digest_time,
    pushMentions: !!r.push_mentions,
    pushFollowed: !!r.push_followed,
    catchUp: !!r.catchup,
    catchUpToast: !!r.catchup_toast,
  };
}

/**
 * The next due date of a recurring task being completed, or null when the series has ended. "Today" is the
 * completing user's today in their time zone; the occurrence count comes from the copies already recorded.
 */
export function* nextDueDate(rule: Recurrence, dueDate: string | null, taskId: string, userId: string, now: number = Date.now()): Q<string | null> {
  const today = todayIn((yield* getSettings(userId)).timeZone, now);
  const done = (yield* value<number>('SELECT COUNT(*) AS n FROM tasks WHERE occurrence_of = ?', [taskId])) ?? 0;
  return nextOccurrence(rule, { dueDate, today, completedCount: done + 1 });
}
