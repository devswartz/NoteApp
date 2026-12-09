// Reminders, notification settings, push subscriptions, device tokens, quiet hours, calendar feeds, the delivery log
// and snooze tokens (server/reminders/*). The old SQL text, run through Kysely (server/platform/db/raw.ts).
import { inTx } from '../../platform/db/index.ts';
import { all, column, first, run, value } from '../../platform/db/raw.ts';
import { runAsync } from '../../platform/db/dual.ts';
import { TASK_ON_LOCKED_PAGE, TASK_VISIBLE } from '../access/repo.ts';
import { LOCKED_TASK_TITLE } from '../../../shared/config.ts';
import * as core from './core.ts';
import type { NotificationSettings, Recurrence } from '../../../shared/types.ts';
import type { Db } from '../db.ts';

// ── Settings ──

export const getSettings = (exec: Db, userId: string): Promise<NotificationSettings> => runAsync(exec, core.getSettings(userId));

export const nextDueDate = (exec: Db, rule: Recurrence, dueDate: string | null, taskId: string, userId: string, now?: number) =>
  runAsync(exec, core.nextDueDate(rule, dueDate, taskId, userId, now));

/** Saves the settings and marks the user's reminders for recomputation (one transaction). */
export async function saveSettings(exec: Db, userId: string, s: NotificationSettings, ts: string): Promise<void> {
  await inTx(exec, async (tx) => {
    await run(
      tx,
      `INSERT INTO notification_settings (user_id, time_zone, email_enabled, default_reminder_time, digest_enabled, digest_time,
       push_mentions, push_followed, catchup, catchup_toast, updated_at)
     VALUES (@userId, @timeZone, @emailEnabled, @defaultReminderTime, @digestEnabled, @digestTime, @pushMentions, @pushFollowed, @catchUp, @catchUpToast, @ts)
     ON CONFLICT (user_id) DO UPDATE SET time_zone = @timeZone, email_enabled = @emailEnabled,
       default_reminder_time = @defaultReminderTime, digest_enabled = @digestEnabled, digest_time = @digestTime,
       push_mentions = @pushMentions, push_followed = @pushFollowed, catchup = @catchUp, catchup_toast = @catchUpToast, updated_at = @ts`,
      {
        userId,
        ...s,
        emailEnabled: s.emailEnabled ? 1 : 0,
        digestEnabled: s.digestEnabled ? 1 : 0,
        pushMentions: s.pushMentions ? 1 : 0,
        pushFollowed: s.pushFollowed ? 1 : 0,
        catchUp: s.catchUp ? 1 : 0,
        catchUpToast: s.catchUpToast ? 1 : 0,
        ts,
      },
    );
    await run(tx, "UPDATE task_reminders SET synced_at = '' WHERE user_id = ?", [userId]);
  });
}

// ── Task reminders ──

export interface ReminderRow {
  id: string;
  task_id: string;
  user_id: string;
  kind: 'at' | 'before' | 'legacy';
  at: string | null;
  minutes: number | null;
  next_fire_at: string | null;
  last_fired_at: string | null;
  synced_at: string;
  created_at: string;
}

export interface TaskBits {
  status: 'open' | 'done';
  due_date: string | null;
  due_time: string | null;
  reminder_at: string | null;
}

export const taskVisible = async (exec: Db, taskId: string, userId: string): Promise<boolean> =>
  !!(await first(exec, `SELECT 1 FROM tasks t WHERE t.id = @taskId AND ${TASK_VISIBLE}`, { taskId, userId }));

export const openTaskVisible = async (exec: Db, taskId: string, userId: string): Promise<boolean> =>
  !!(await first(exec, `SELECT 1 FROM tasks t WHERE t.id = @taskId AND t.status = 'open' AND ${TASK_VISIBLE}`, { taskId, userId }));

export const ownTaskReminders = (exec: Db, taskId: string, userId: string) =>
  all<ReminderRow>(exec, "SELECT * FROM task_reminders WHERE task_id = ? AND user_id = ? AND kind != 'legacy' ORDER BY created_at, id", [taskId, userId]);

export const reminderIndexRows = (exec: Db, workspaceId: string, userId: string) =>
  all<{ task_id: string; next: string }>(
    exec,
    `SELECT r.task_id, MIN(r.next_fire_at) AS next FROM task_reminders r JOIN tasks t ON t.id = r.task_id
       WHERE t.workspace_id = @workspaceId AND r.user_id = @userId AND r.next_fire_at IS NOT NULL AND ${TASK_VISIBLE}
       GROUP BY r.task_id`,
    { workspaceId, userId },
  );

export const countOwnTaskReminders = async (exec: Db, taskId: string, userId: string): Promise<number> =>
  (await value<number>(exec, "SELECT COUNT(*) AS n FROM task_reminders WHERE task_id = ? AND user_id = ? AND kind != 'legacy'", [taskId, userId])) ?? 0;

export const insertReminder = (
  exec: Db,
  r: { id: string; taskId: string; userId: string; kind: string; at: string | null; minutes: number | null; ts: string },
) =>
  run(
    exec,
    `INSERT INTO task_reminders (id, task_id, user_id, kind, at, minutes, synced_at, created_at)
     VALUES (@id, @taskId, @userId, @kind, @at, @minutes, '', @ts)`,
    r,
  );

export const reminderRow = (exec: Db, id: string) => first<ReminderRow>(exec, 'SELECT * FROM task_reminders WHERE id = ?', [id]);

export const ownReminderRow = (exec: Db, id: string, userId: string) =>
  first<ReminderRow>(exec, "SELECT * FROM task_reminders WHERE id = ? AND user_id = ? AND kind != 'legacy'", [id, userId]);

export const updateReminderSpec = (exec: Db, r: { id: string; kind: string; at: string | null; minutes: number | null }) =>
  run(exec, `UPDATE task_reminders SET kind = @kind, at = @at, minutes = @minutes, last_fired_at = NULL, synced_at = '' WHERE id = @id`, r);

export const deleteReminderRow = (exec: Db, id: string) => run(exec, 'DELETE FROM task_reminders WHERE id = ?', [id]);

/**
 * One transaction: mirrors tasks.reminder_at into 'legacy' rows and recomputes next_fire_at (with `compute`) where
 * the task or the settings changed.
 */
export async function syncReminders(
  exec: Db,
  nowIso: string,
  compute: (r: ReminderRow, t: TaskBits, s: NotificationSettings) => string | null,
): Promise<void> {
  await inTx(exec, async (tx) => {
    await run(
      tx,
      `INSERT INTO task_reminders (id, task_id, user_id, kind, synced_at, created_at)
       SELECT t.id, t.id, COALESCE(t.assignee_id, t.created_by), 'legacy', '', @ts FROM tasks t
       WHERE t.reminder_at IS NOT NULL AND t.status = 'open'
         AND NOT EXISTS (SELECT 1 FROM task_reminders r WHERE r.id = t.id)`,
      { ts: nowIso },
    );
    await run(
      tx,
      `DELETE FROM task_reminders WHERE kind = 'legacy'
       AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = task_reminders.task_id AND t.reminder_at IS NOT NULL)`,
    );
    await run(
      tx,
      `UPDATE task_reminders SET user_id = (SELECT COALESCE(t.assignee_id, t.created_by) FROM tasks t WHERE t.id = task_reminders.task_id)
       WHERE kind = 'legacy' AND synced_at < (SELECT t.updated_at FROM tasks t WHERE t.id = task_reminders.task_id)`,
    );
    const stale = await all<ReminderRow & TaskBits & { task_updated_at: string }>(
      tx,
      `SELECT r.*, t.status, t.due_date, t.due_time, t.reminder_at, t.updated_at AS task_updated_at
         FROM task_reminders r JOIN tasks t ON t.id = r.task_id
         WHERE r.synced_at = '' OR r.synced_at < t.updated_at`,
    );
    const settings = new Map<string, NotificationSettings>();
    for (const r of stale) {
      let s = settings.get(r.user_id);
      if (!s) settings.set(r.user_id, (s = await getSettings(tx, r.user_id)));
      await run(tx, 'UPDATE task_reminders SET next_fire_at = ?, synced_at = ? WHERE id = ?', [compute(r, r, s), r.task_updated_at, r.id]);
    }
  });
}

export interface DueRow {
  id: string;
  task_id: string;
  user_id: string;
  next_fire_at: string;
  title: string;
  workspace_id: string;
  page_id: string | null;
  due_date: string | null;
  due_time: string | null;
  /** 1 if the task is on a locked page. */
  locked?: number;
}

export const dueReminders = (exec: Db, nowIso: string) =>
  all<DueRow>(
    exec,
    `SELECT r.id, r.task_id, r.user_id, r.next_fire_at, t.title, t.workspace_id, t.page_id, t.due_date, t.due_time,
           ${TASK_ON_LOCKED_PAGE} AS locked
         FROM task_reminders r JOIN tasks t ON t.id = r.task_id
         WHERE r.next_fire_at IS NOT NULL AND r.next_fire_at <= ? ORDER BY r.next_fire_at LIMIT 500`,
    [nowIso],
  );

/** Marks a due reminder fired; 0 if another pass took it. */
export const claimReminder = (exec: Db, id: string, fireAt: string) =>
  run(exec, 'UPDATE task_reminders SET last_fired_at = next_fire_at, next_fire_at = NULL WHERE id = ? AND next_fire_at = ?', [id, fireAt]);

export const deferReminder = (exec: Db, id: string, fireAt: string, until: string) =>
  run(exec, 'UPDATE task_reminders SET next_fire_at = ? WHERE id = ? AND next_fire_at = ?', [until, id, fireAt]);

// ── Snooze (action tokens) ──

export const insertSnoozeToken = (exec: Db, tokenHash: string, userId: string, taskId: string, expiresAt: string, createdAt: string) =>
  run(
    exec,
    `INSERT INTO action_tokens (token_hash, purpose, user_id, task_id, expires_at, created_at) VALUES (?, 'snooze', ?, ?, ?, ?)`,
    [tokenHash, userId, taskId, expiresAt, createdAt],
  );

export const snoozeToken = (exec: Db, tokenHash: string) =>
  first<{ user_id: string; task_id: string; expires_at: string }>(
    exec,
    `SELECT user_id, task_id, expires_at FROM action_tokens WHERE token_hash = ? AND purpose = 'snooze'`,
    [tokenHash],
  );

export const upsertSnoozeReminder = (exec: Db, r: { id: string; taskId: string; userId: string; until: string; ts: string }) =>
  run(
    exec,
    `INSERT INTO task_reminders (id, task_id, user_id, kind, at, synced_at, created_at) VALUES (@id, @taskId, @userId, 'at', @until, '', @ts)
     ON CONFLICT (id) DO UPDATE SET at = @until, last_fired_at = NULL, next_fire_at = NULL, synced_at = ''`,
    r,
  );

export const pruneActionTokens = (exec: Db, beforeIso: string) => run(exec, 'DELETE FROM action_tokens WHERE expires_at < ?', [beforeIso]);

// ── Delivery log ──

/** Claims (notice, channel, target); 0 if it was already claimed. */
export const claimDelivery = (exec: Db, key: string, channel: string, target: string, nowIso: string) =>
  run(
    exec,
    `INSERT INTO notification_log (key, channel, target, status, created_at) VALUES (?, ?, ?, 'pending', ?)
   ON CONFLICT DO NOTHING`,
    [key, channel, target, nowIso],
  );

export const settleDelivery = (exec: Db, status: string, error: string | null, key: string, channel: string, target: string) =>
  run(exec, 'UPDATE notification_log SET status = ?, error = ? WHERE key = ? AND channel = ? AND target = ?', [status, error, key, channel, target]);

export const pruneNotificationLog = (exec: Db, beforeIso: string) => run(exec, 'DELETE FROM notification_log WHERE created_at < ?', [beforeIso]);

export const deliveryLogged = async (exec: Db, key: string): Promise<boolean> =>
  !!(await first(exec, 'SELECT 1 FROM notification_log WHERE key = ?', [key]));

// ── Web push subscriptions ──

export interface SubRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export const pushOwner = (exec: Db, endpoint: string) =>
  first<{ user_id: string }>(exec, 'SELECT user_id FROM push_subscriptions WHERE endpoint = ?', [endpoint]);

export const deletePushEndpoint = (exec: Db, endpoint: string) => run(exec, 'DELETE FROM push_subscriptions WHERE endpoint = ?', [endpoint]);

export const upsertPushSubscription = (
  exec: Db,
  s: { id: string; userId: string; endpoint: string; p256dh: string; auth: string; ua: string | null; ts: string },
) =>
  run(
    exec,
    `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, user_agent, created_at)
     VALUES (@id, @userId, @endpoint, @p256dh, @auth, @ua, @ts)
     ON CONFLICT (endpoint) DO UPDATE SET user_id = @userId, p256dh = @p256dh, auth = @auth, user_agent = @ua`,
    s,
  );

export const deleteUserPushEndpoint = (exec: Db, userId: string, endpoint: string) =>
  run(exec, 'DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?', [userId, endpoint]);

export const countPushSubscriptions = async (exec: Db, userId: string): Promise<number> =>
  (await value<number>(exec, 'SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?', [userId])) ?? 0;

export const pushEndpoints = (exec: Db, userId: string) => column<string>(exec, 'SELECT endpoint FROM push_subscriptions WHERE user_id = ?', [userId]);

export const pushSubscription = (exec: Db, endpoint: string) => first<SubRow>(exec, 'SELECT * FROM push_subscriptions WHERE endpoint = ?', [endpoint]);

export const markPushSuccess = (exec: Db, endpoint: string, ts: string) =>
  run(exec, 'UPDATE push_subscriptions SET last_success_at = ? WHERE endpoint = ?', [ts, endpoint]);

// ── Native device tokens ──

export const upsertDeviceToken = (exec: Db, id: string, userId: string, platform: string, token: string, ts: string) =>
  run(
    exec,
    `INSERT INTO device_tokens (id, user_id, platform, token, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (token) DO UPDATE SET user_id = excluded.user_id, platform = excluded.platform`,
    [id, userId, platform, token, ts],
  );

export const deleteUserDeviceToken = (exec: Db, userId: string, token: string) =>
  run(exec, 'DELETE FROM device_tokens WHERE user_id = ? AND token = ?', [userId, token]);

export const deviceTokens = (exec: Db, userId: string, platform: string) =>
  column<string>(exec, 'SELECT token FROM device_tokens WHERE user_id = ? AND platform = ?', [userId, platform]);

export const markDeviceSuccess = (exec: Db, token: string, ts: string) =>
  run(exec, 'UPDATE device_tokens SET last_success_at = ? WHERE token = ?', [ts, token]);

export const forgetDeviceToken = (exec: Db, token: string) => run(exec, 'DELETE FROM device_tokens WHERE token = ?', [token]);

// ── Quiet hours ──

export const listQuietHours = (exec: Db, userId: string) =>
  all<{ workspace_id: string; start_time: string; end_time: string }>(
    exec,
    'SELECT workspace_id, start_time, end_time FROM quiet_hours WHERE user_id = ?',
    [userId],
  );

export const quietHours = (exec: Db, userId: string, workspaceId: string) =>
  first<{ start_time: string; end_time: string }>(exec, 'SELECT start_time, end_time FROM quiet_hours WHERE user_id = ? AND workspace_id = ?', [
    userId,
    workspaceId,
  ]);

export const upsertQuietHours = (exec: Db, userId: string, workspaceId: string, start: string, end: string, ts: string) =>
  run(
    exec,
    `INSERT INTO quiet_hours (user_id, workspace_id, start_time, end_time, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_id, workspace_id) DO UPDATE SET start_time = excluded.start_time, end_time = excluded.end_time, updated_at = excluded.updated_at`,
    [userId, workspaceId, start, end, ts],
  );

export const deleteQuietHours = (exec: Db, userId: string, workspaceId: string) =>
  run(exec, 'DELETE FROM quiet_hours WHERE user_id = ? AND workspace_id = ?', [userId, workspaceId]);

// ── Calendar feed ──

export const upsertCalendarFeed = (exec: Db, userId: string, tokenHash: string, ts: string) =>
  run(
    exec,
    `INSERT INTO calendar_feeds (user_id, token_hash, created_at) VALUES (?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET token_hash = excluded.token_hash, created_at = excluded.created_at`,
    [userId, tokenHash, ts],
  );

export const calendarFeedExists = async (exec: Db, userId: string): Promise<boolean> =>
  !!(await first(exec, 'SELECT 1 FROM calendar_feeds WHERE user_id = ?', [userId]));

export const deleteCalendarFeed = (exec: Db, userId: string) => run(exec, 'DELETE FROM calendar_feeds WHERE user_id = ?', [userId]);

export const calendarFeedUser = async (exec: Db, tokenHash: string): Promise<string | null> =>
  (await first<{ user_id: string }>(exec, 'SELECT user_id FROM calendar_feeds WHERE token_hash = ?', [tokenHash]))?.user_id ?? null;

export interface FeedTask {
  id: string;
  title: string;
  description: string;
  due_date: string;
  due_time: string | null;
  recurrence: string | null;
  workspace_id: string;
  page_id: string | null;
  workspace_name: string;
  updated_at: string;
  done_count: number;
}

export const calendarTasks = (exec: Db, userId: string) =>
  all<FeedTask>(
    exec,
    // A task on a locked page goes into the calendar as "Locked task", without its text (server/locks.ts).
    `SELECT t.id, CASE WHEN ${TASK_ON_LOCKED_PAGE} THEN '${LOCKED_TASK_TITLE}' ELSE t.title END AS title,
         CASE WHEN ${TASK_ON_LOCKED_PAGE} THEN '' ELSE t.description END AS description, t.due_date, t.due_time, t.recurrence, t.workspace_id, t.page_id, t.updated_at,
         w.name AS workspace_name, (SELECT COUNT(*) FROM tasks o WHERE o.occurrence_of = t.id) AS done_count
       FROM tasks t JOIN workspaces w ON w.id = t.workspace_id
       WHERE t.status = 'open' AND t.due_date IS NOT NULL
         AND (t.assignee_id = @userId OR (t.assignee_id IS NULL AND t.created_by = @userId))
         AND ${TASK_VISIBLE}
       ORDER BY t.due_date LIMIT 2000`,
    { userId },
  );

// ── Daily digest ──

export interface DigestTask {
  id: string;
  title: string;
  due_date: string;
  due_time: string | null;
  workspace_id: string;
  workspace_name: string;
}

export const digestUsers = (exec: Db) =>
  column<string>(exec, `SELECT s.user_id FROM notification_settings s WHERE s.digest_enabled = 1 AND s.email_enabled = 1`);

export const digestTasks = (exec: Db, userId: string, today: string) =>
  all<DigestTask>(
    exec,
    // A task on a locked page is listed as "Locked task" (server/locks.ts): email is never unlocked.
    `SELECT t.id, CASE WHEN ${TASK_ON_LOCKED_PAGE} THEN '${LOCKED_TASK_TITLE}' ELSE t.title END AS title, t.due_date, t.due_time, t.workspace_id, w.name AS workspace_name
         FROM tasks t JOIN workspaces w ON w.id = t.workspace_id
         WHERE t.status = 'open' AND t.due_date IS NOT NULL AND t.due_date <= @today
           AND (t.assignee_id = @userId OR (t.assignee_id IS NULL AND t.created_by = @userId))
           AND ${TASK_VISIBLE}
         ORDER BY t.due_date, COALESCE(t.due_time, '99:99'), t.priority, t.id`,
    { userId, today },
  );

export const memberWorkspaceIds = (exec: Db, userId: string) =>
  column<string>(exec, 'SELECT workspace_id FROM workspace_members WHERE user_id = ? ORDER BY joined_at, workspace_id', [userId]);

// ── Email ──

export const userEmail = async (exec: Db, userId: string): Promise<string | undefined> =>
  (await first<{ email: string }>(exec, 'SELECT email FROM users WHERE id = ?', [userId]))?.email;
