// Optional daily digest email: open tasks due today or overdue, sent at the
// user's chosen local time. Idempotent per user and local date.
// SQL: server/data/reminders/repo.ts, in the scheduler's system scope.
import { todayIn, zonedTimeToUtc } from '../../shared/recurrence.ts';
import { withSystemScope } from '../data/db.ts';
import * as repo from '../data/reminders/repo.ts';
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
      out.push(buildDigest(userId, today, tasks, key, home));
    }
    return out;
  });
}

function buildDigest(userId: string, today: string, tasks: DigestTask[], key: string, home = tasks[0].workspace_id): Notice {
  const label = (t: DigestTask) =>
    `${t.title || 'Untitled task'}${t.due_date < today ? ` (overdue, ${t.due_date})` : t.due_time ? ` (${t.due_time})` : ''}`;
  const overdue = tasks.filter((t) => t.due_date < today).length;
  const title = `Today: ${tasks.length} task${tasks.length === 1 ? '' : 's'}${overdue ? ` (${overdue} overdue)` : ''}`;
  const body = tasks.map((t) => `• ${label(t)}`).join('\n');
  const html = `<p>Your tasks for ${today}:</p><ul>${tasks.map((t) => `<li>${escapeHtml(label(t))}</li>`).join('')}</ul>`;
  return { key, userId, title, body, html, path: `/w/${home}/tasks/today`, channels: ['email'] };
}
