// Quiet hours per user and workspace. A reminder for a task in that
// workspace that comes due inside the window is held until the window ends
// (it is not dropped). Times are HH:mm in the user's time zone; start > end
// wraps past midnight (22:00–07:00). The daily digest ignores quiet hours
// (its time is chosen explicitly).
//
// SQL: server/data/reminders/repo.ts.
import { now } from '../db.ts';
import { HttpError } from '../access.ts';
import { requireRole } from '../data/access/repo.ts';
import { withAccountScope, withOrgScope, type Db } from '../data/db.ts';
import * as repo from '../data/reminders/repo.ts';
import { addDays, isHHmm, timeIn, todayIn, zonedTimeToUtc } from '../../shared/recurrence.ts';
import type { QuietHours } from '../../shared/types.ts';

/** If nowMs is inside the window, the instant it ends; otherwise null. Pure. */
export function quietUntil(nowMs: number, tz: string, start: string, end: string): number | null {
  if (start === end) return null;
  const t = timeIn(tz, nowMs);
  const today = todayIn(tz, nowMs);
  if (start < end) return t >= start && t < end ? zonedTimeToUtc(today, end, tz).getTime() : null;
  if (t >= start) return zonedTimeToUtc(addDays(today, 1), end, tz).getTime();
  if (t < end) return zonedTimeToUtc(today, end, tz).getTime();
  return null;
}

export async function listQuietHours(userId: string): Promise<QuietHours[]> {
  const rows = await withAccountScope(userId, (exec) => repo.listQuietHours(exec, userId));
  return rows.map((r) => ({ workspaceId: r.workspace_id, start: r.start_time, end: r.end_time }));
}

/** `exec`: the caller's scope or transaction (the scheduler's pass). */
export async function getQuietHours(userId: string, workspaceId: string, exec?: Db): Promise<{ start: string; end: string } | null> {
  const r = exec ? await repo.quietHours(exec, userId, workspaceId) : await withAccountScope(userId, (e) => repo.quietHours(e, userId, workspaceId));
  return r ? { start: r.start_time, end: r.end_time } : null;
}

export function setQuietHours(userId: string, workspaceId: string, start: unknown, end: unknown): Promise<QuietHours> {
  return withOrgScope(workspaceId, async (exec) => {
    await requireRole(exec, workspaceId, userId, 'viewer');
    if (!isHHmm(start) || !isHHmm(end)) throw new HttpError(400, 'start and end must be HH:mm');
    await repo.upsertQuietHours(exec, userId, workspaceId, start, end, now());
    return { workspaceId, start, end };
  });
}

export function clearQuietHours(userId: string, workspaceId: string): Promise<void> {
  return withOrgScope(workspaceId, async (exec) => {
    await requireRole(exec, workspaceId, userId, 'viewer');
    await repo.deleteQuietHours(exec, userId, workspaceId);
  });
}
