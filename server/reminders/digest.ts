// Optional daily digest email: open tasks due today or overdue, sent at the
// user's chosen local time. Idempotent per user and local date.
// SQL: server/data/reminders/repo.ts, in the scheduler's system scope.
import { todayIn, zonedTimeToUtc } from '../../shared/recurrence.ts';
import { withSystemScope } from '../data/db.ts';
import * as repo from '../data/reminders/repo.ts';
import * as usersRepo from '../data/users/repo.ts';
import { tFor } from '../i18n.ts';
import type { DigestTask } from '../data/reminders/repo.ts';
import { escapeHtml } from './email.ts';
import type { Notice } from './channels.ts';

/** Digests that are due at `nowMs` (within the catch-up window) and not yet sent. */
export function dueDigests(nowMs: number, catchUpMs: number): Promise<Notice[]> {
  return withSystemScope('reminders', async (exec) => {
    const users = await repo.digestUsers(exec);
    const out: Notice[] = [];
    for (const userId of users) {
      const s = await repo.getSettings(exec, userId);
      const today = todayIn(s.timeZone, nowMs);
      const at = zonedTimeToUtc(today, s.digestTime, s.timeZone).getTime();
      if (nowMs < at || nowMs - at > catchUpMs) continue;
      const key = `digest:${userId}:${today}`;
      if (await repo.deliveryLogged(exec, key)) continue;
      const tasks = await repo.digestTasks(exec, userId, today);
      if (!tasks.length) continue;
      // Link to a workspace they're in: tasks from pages shared with them (#98) may live in one they aren't.
      const mine = new Set(await repo.memberWorkspaceIds(exec, userId));
      const home = tasks.find((t) => mine.has(t.workspace_id))?.workspace_id ?? [...mine][0] ?? tasks[0].workspace_id;
      out.push(buildDigest(userId, today, tasks, key, home, await usersRepo.localeOf(exec, userId)));
    }
    return out;
  });
}

function buildDigest(userId: string, today: string, tasks: DigestTask[], key: string, home = tasks[0].workspace_id, locale: string | null = null): Notice {
  const tr = (k: string, vars?: Record<string, string | number>) => tFor(locale, `reminders.digest.${k}`, vars);
  const label = (t: DigestTask) => {
    const title = t.title || tr('untitled');
    return t.due_date < today ? tr('itemOverdue', { title, date: t.due_date }) : t.due_time ? tr('itemTime', { title, time: t.due_time }) : title;
  };
  const overdue = tasks.filter((t) => t.due_date < today).length;
  const title = tr('title', { count: tasks.length, overdue });
  const body = tasks.map((t) => `• ${label(t)}`).join('\n');
  const html = `<p>${escapeHtml(tr('intro', { date: today }))}</p><ul>${tasks.map((t) => `<li>${escapeHtml(label(t))}</li>`).join('')}</ul>`;
  return { key, userId, title, body, html, path: `/w/${home}/tasks/today`, channels: ['email'] };
}
