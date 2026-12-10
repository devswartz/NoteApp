// Per-user notification settings (notification_settings; a missing row = defaults).
// SQL: server/data/reminders/{core,repo}.ts.
import { db, now } from '../db.ts';
import { HttpError } from '../access.ts';
import { isHHmm, isValidTimeZone } from '../../shared/recurrence.ts';
import { runSync } from '../platform/db/dual.ts';
import { withAccountScope } from '../data/db.ts';
import * as core from '../data/reminders/core.ts';
import * as repo from '../data/reminders/repo.ts';
import type { NotificationSettings } from '../../shared/types.ts';

export const DEFAULT_SETTINGS = core.DEFAULT_SETTINGS;

/** Synchronous, for code not ported yet (server/routes/accessRequests.ts). Repositories: repo.getSettings. */
export function getSettings(userId: string): NotificationSettings {
  return runSync(db, core.getSettings(userId));
}

export function updateSettings(userId: string, patch: Partial<NotificationSettings>): Promise<NotificationSettings> {
  return withAccountScope(userId, async (exec) => {
    const s = { ...(await repo.getSettings(exec, userId)) };
    if (patch.timeZone !== undefined) {
      if (!isValidTimeZone(patch.timeZone)) throw new HttpError(400, 'Invalid time zone');
      s.timeZone = patch.timeZone;
    }
    for (const k of ['emailEnabled', 'digestEnabled', 'pushMentions', 'pushFollowed', 'catchUp', 'catchUpToast'] as const) {
      if (patch[k] === undefined) continue;
      if (typeof patch[k] !== 'boolean') throw new HttpError(400, `Invalid ${k}`);
      s[k] = patch[k];
    }
    for (const k of ['defaultReminderTime', 'digestTime'] as const) {
      if (patch[k] === undefined) continue;
      if (!isHHmm(patch[k])) throw new HttpError(400, `Invalid ${k}`);
      s[k] = patch[k];
    }
    // Reminder times depend on the time zone and default time: the user's are recomputed (same transaction).
    await repo.saveSettings(exec, userId, s, now());
    return s;
  });
}
