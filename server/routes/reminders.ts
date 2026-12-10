// Reminder and notification-settings REST endpoints. Owner: Recurrence & Reminders.
//
//   GET    /notifications/settings                → NotificationSettings
//   PATCH  /notifications/settings                → NotificationSettings
//   GET    /notifications/push                    → { publicKey: string | null, emailAvailable, devices }
//   POST   /notifications/push-subscriptions      PushSubscriptionInput → { ok }
//   DELETE /notifications/push-subscriptions      { endpoint } → { ok }
//   GET    /notifications/quiet-hours             → QuietHours[] (yours, per workspace)
//   PUT    /workspaces/:id/quiet-hours            { start, end } (HH:mm) → QuietHours
//   DELETE /workspaces/:id/quiet-hours
//   GET    /calendar-feed                         → { enabled }
//   POST   /calendar-feed                         → { enabled, path } (new secret URL; resets the old one)
//   DELETE /calendar-feed
//   GET    /calendar/<token>.ics                  (no auth; text/calendar)
//   POST   /notifications/devices                 { platform: 'ios'|'android', token } (mobile app)
//   DELETE /notifications/devices                 { token }
//   POST   /notifications/test                    → sends a test notice to yourself
//   POST   /reminders/snooze                      { token, option: '10m'|'1h'|'tomorrow' } (no auth; token from the push)
//   GET    /workspaces/:id/reminders              → { taskId: nextFireAt } (yours, upcoming; for row indicators)
//   GET    /tasks/:id/reminders                   → Reminder[] (yours)
//   POST   /tasks/:id/reminders                   ReminderSpec → Reminder
//   PATCH  /reminders/:id                         ReminderSpec → Reminder
//   DELETE /reminders/:id                         → { ok }
import { Router } from 'express';
import { h, param } from '../http.ts';
import { HttpError } from '../access.ts';
import { requireRole } from '../data/access/repo.ts';
import { withAccountScope, withOrgScope } from '../data/db.ts';
import { getSettings as getSettingsIn } from '../data/reminders/repo.ts';
import { updateSettings } from '../reminders/settings.ts';
import { countSubscriptions, deleteSubscription, saveSubscription, vapidPublicKey } from '../reminders/push.ts';
import { createReminder, deleteReminder, listReminders, reminderIndex, updateReminder } from '../reminders/store.ts';
import { defaultChannels, pokeScheduler } from '../reminders/scheduler.ts';
import { deliver } from '../reminders/deliver.ts';
import { mailConfigured } from '../mail.ts';
import { snooze } from '../reminders/snooze.ts';
import { deleteDeviceToken, saveDeviceToken } from '../reminders/devices.ts';
import { clearQuietHours, listQuietHours, setQuietHours } from '../reminders/quiet.ts';
import { buildCalendar, calendarFeedEnabled, disableCalendarFeed, feedUser, resetCalendarFeed } from '../reminders/ics.ts';

export const reminderRoutes = Router();

/** No access token: called by the service worker from a push notification's action. */
export const publicReminderRoutes = Router();
publicReminderRoutes.post(
  '/reminders/snooze',
  h(async (req) => {
    const r = await snooze(req.body?.token, req.body?.option);
    pokeScheduler();
    return r;
  }),
);

/** The private calendar feed; the token in the URL is the credential. */
publicReminderRoutes.get('/calendar/:file', async (req, res) => {
  const m = /^([\w-]+)\.ics$/.exec(param(req, 'file'));
  const userId = m && (await feedUser(m[1]));
  if (!userId) return void res.status(404).type('text/plain').send('Not found');
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.setHeader('Content-Disposition', 'inline; filename="tasks.ics"');
  res.send(await buildCalendar(userId));
});

reminderRoutes.get('/notifications/settings', h((req) => withAccountScope(req.user.id, (db) => getSettingsIn(db, req.user.id))));
reminderRoutes.patch('/notifications/settings', h((req) => updateSettings(req.user.id, req.body ?? {})));

reminderRoutes.get(
  '/notifications/push',
  h(async (req) => ({ publicKey: vapidPublicKey(), emailAvailable: mailConfigured(), devices: await countSubscriptions(req.user.id) })),
);

reminderRoutes.post(
  '/notifications/push-subscriptions',
  h(async (req) => {
    await saveSubscription(req.user.id, req.body, req.get('user-agent'));
    return { ok: true };
  }),
);

reminderRoutes.delete(
  '/notifications/push-subscriptions',
  h(async (req) => {
    if (typeof req.body?.endpoint !== 'string') throw new HttpError(400, 'endpoint is required');
    await deleteSubscription(req.user.id, req.body.endpoint);
    return { ok: true };
  }),
);

const lastTest = new Map<string, number>();

reminderRoutes.get('/calendar-feed', h(async (req) => ({ enabled: await calendarFeedEnabled(req.user.id) })));
/** Creates or resets the feed; the URL (path under /api) is only returned here. */
reminderRoutes.post('/calendar-feed', h(async (req) => ({ enabled: true, path: await resetCalendarFeed(req.user.id) })));
reminderRoutes.delete(
  '/calendar-feed',
  h(async (req) => {
    await disableCalendarFeed(req.user.id);
    return { enabled: false };
  }),
);

reminderRoutes.get('/notifications/quiet-hours', h((req) => listQuietHours(req.user.id)));
reminderRoutes.put(
  '/workspaces/:id/quiet-hours',
  h((req) => setQuietHours(req.user.id, param(req, 'id'), req.body?.start, req.body?.end)),
);
reminderRoutes.delete(
  '/workspaces/:id/quiet-hours',
  h(async (req) => {
    await clearQuietHours(req.user.id, param(req, 'id'));
    return { ok: true };
  }),
);

// Native app push tokens (Phase 3): { platform: 'ios' | 'android' | 'windows', token } (windows: token = the WNS channel URI; re-posting is an upsert).
reminderRoutes.post(
  '/notifications/devices',
  h(async (req) => {
    await saveDeviceToken(req.user.id, req.body?.platform, req.body?.token);
    return { ok: true };
  }),
);
reminderRoutes.delete(
  '/notifications/devices',
  h(async (req) => {
    if (typeof req.body?.token !== 'string') throw new HttpError(400, 'token is required');
    await deleteDeviceToken(req.user.id, req.body.token);
    return { ok: true };
  }),
);

reminderRoutes.post(
  '/notifications/test',
  h(async (req) => {
    const prev = lastTest.get(req.user.id) ?? 0;
    if (Date.now() - prev < 10_000) throw new HttpError(429, 'Please wait a few seconds before sending another test');
    lastTest.set(req.user.id, Date.now());
    const report = await deliver(
      {
        key: `test:${req.user.id}:${Date.now()}`,
        userId: req.user.id,
        title: 'Test notification',
        body: 'Reminders will arrive like this.',
        path: '/',
        tag: 'test',
      },
      defaultChannels(),
    );
    return report;
  }),
);

reminderRoutes.get(
  '/workspaces/:id/reminders',
  h(async (req) => {
    await withOrgScope(param(req, 'id'), (db) => requireRole(db, param(req, 'id'), req.user.id, 'viewer'));
    return reminderIndex(param(req, 'id'), req.user.id);
  }),
);

reminderRoutes.get('/tasks/:id/reminders', h((req) => listReminders(param(req, 'id'), req.user.id)));

reminderRoutes.post(
  '/tasks/:id/reminders',
  h(async (req) => {
    const r = await createReminder(param(req, 'id'), req.user.id, req.body);
    pokeScheduler();
    return r;
  }),
);

reminderRoutes.patch(
  '/reminders/:id',
  h(async (req) => {
    const r = await updateReminder(param(req, 'id'), req.user.id, req.body);
    pokeScheduler();
    return r;
  }),
);

reminderRoutes.delete(
  '/reminders/:id',
  h(async (req) => {
    await deleteReminder(param(req, 'id'), req.user.id);
    return { ok: true };
  }),
);
