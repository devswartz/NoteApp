// Daily activity for GET /api/admin/metrics (DAU / WAU / MAU, docs/api/admin-metrics.md). No existing source is
// reliable for "who used Notivelo today": refresh-token rotations only exist for our own sessions (not core sign-ins),
// access tokens outlive a day's use, and the activity feed only sees edits. So: one row per (UTC day, user) in
// user_activity_days (migration 041), written on the first authenticated API request a user makes each UTC day.
//
// Cheap: an in-memory set of the users already recorded today means one INSERT OR IGNORE per user per day per process
// (a restart costs at most one more, absorbed by the primary key). The write never blocks or fails the request. Rows
// hold a SHA-256 of the user id, never the id; they are pruned after RETENTION_DAYS.
import crypto from 'node:crypto';
import { withSystemScope } from '../data/db.ts';
import { log } from '../log.ts';
import * as repo from '../data/metrics/repo.ts';

export const ACTIVITY_RETENTION_DAYS = 400;

/** The UTC day of `ms` as YYYY-MM-DD. */
export const utcDay = (ms: number = Date.now()) => new Date(ms).toISOString().slice(0, 10);

/** The stored form of a user id: hex SHA-256 (32 chars are plenty to keep users apart). */
export const userHash = (userId: string) => crypto.createHash('sha256').update(`notivelo-activity:${userId}`).digest('hex').slice(0, 32);

let today = '';
let seen = new Set<string>();

/** Tests: forget who was recorded today. */
export function resetActivityCache() {
  today = '';
  seen = new Set();
}

/** Note that `userId` used the API now. Fire and forget: never throws, at most one write per user per UTC day. */
export function recordActivity(userId: string, nowMs: number = Date.now()): void {
  if (!userId) return;
  const day = utcDay(nowMs);
  if (day !== today) {
    today = day;
    seen = new Set();
  }
  if (seen.has(userId)) return;
  seen.add(userId);
  withSystemScope('activity day', (db) => repo.recordDay(db, day, userHash(userId))).catch((err) => {
    seen.delete(userId); // try again on the next request
    log.warn('activity day write failed', { err: err instanceof Error ? err.message : String(err) });
  });
}

/** Housekeeping: drop days older than the retention window. */
export function pruneActivity(nowMs: number = Date.now()) {
  return withSystemScope('housekeeping', (db) => repo.pruneDays(db, utcDay(nowMs - ACTIVITY_RETENTION_DAYS * 864e5)));
}
