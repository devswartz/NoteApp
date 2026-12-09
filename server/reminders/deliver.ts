// Idempotent delivery: each (notice key, channel, target) is claimed in
// notification_log before sending. A claim that already exists — sent, failed
// or interrupted by a crash — is never sent again, so restarts, catch-up and
// overlapping ticks can't produce duplicates (at-most-once per target).
//
// SQL: server/data/reminders/repo.ts, in a system scope (the log is not any one user's).
import { now } from '../db.ts';
import { withSystemScope, type Db } from '../data/db.ts';
import * as repo from '../data/reminders/repo.ts';
import { TargetGoneError, type DeliveryChannel, type Notice } from './channels.ts';

export interface DeliveryReport {
  sent: number;
  failed: number;
  skipped: number;
}

const settle = (status: string, error: string | null, key: string, channel: string, target: string) =>
  withSystemScope('reminder delivery', (exec) => repo.settleDelivery(exec, status, error, key, channel, target));

export async function deliver(notice: Notice, channels: DeliveryChannel[], nowIso = now()): Promise<DeliveryReport> {
  const report: DeliveryReport = { sent: 0, failed: 0, skipped: 0 };
  const jobs: Promise<void>[] = [];
  for (const ch of channels) {
    if (notice.channels && !notice.channels.includes(ch.name)) continue;
    if (!ch.available()) {
      report.skipped++;
      continue;
    }
    for (const target of await ch.targets(notice.userId)) {
      if (!(await withSystemScope('reminder delivery', (exec) => repo.claimDelivery(exec, notice.key, ch.name, target, nowIso)))) {
        report.skipped++; // already delivered (or attempted)
        continue;
      }
      jobs.push(
        ch.send(target, notice).then(
          async () => {
            await settle('sent', null, notice.key, ch.name, target);
            report.sent++;
          },
          async (e: unknown) => {
            const msg = e instanceof Error ? e.message : String(e);
            await settle('failed', msg.slice(0, 500), notice.key, ch.name, target);
            report.failed++;
            if (e instanceof TargetGoneError) await ch.forget?.(target);
            else console.warn(`Reminder delivery via ${ch.name} failed: ${msg}`);
          },
        ),
      );
    }
  }
  await Promise.all(jobs);
  return report;
}

/** Old log rows only matter for de-duplication within the catch-up window. */
export async function pruneNotificationLog(olderThanMs = 30 * 864e5, nowMs = Date.now(), exec?: Db): Promise<void> {
  const before = new Date(nowMs - olderThanMs).toISOString();
  if (exec) await repo.pruneNotificationLog(exec, before);
  else await withSystemScope('housekeeping', (e) => repo.pruneNotificationLog(e, before));
}
