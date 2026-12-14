// GET /api/admin/metrics: aggregate usage numbers for the Stavro admin app (admin.stavrolabs.com), pulled nightly
// server to server. Schema: docs/api/admin-metrics.md. Who may call it: server/identity/metricsAuth.ts (a core
// client_credentials token with scope notivelo:metrics.read; never a user, a session or a cookie).
//
// Mounted before requireAuth (server/routes/index.ts), so the instance-admin check on /admin/* (routes/admin.ts) and
// user sign-in play no part: this route answers for itself. Aggregates only, no PII.
import { Router } from 'express';
import { VERSION } from '../config.ts';
import { withSystemScope } from '../data/db.ts';
import * as repo from '../data/metrics/repo.ts';
import { verifyMetricsRequest } from '../identity/metricsAuth.ts';
import { log } from '../log.ts';
import { utcDay } from '../metrics/activity.ts';
import { refuse, takeMetrics } from '../ratelimit.ts';

export const SERIES_DAYS = 90;

const DESCRIPTIONS = {
  metrics_disabled: 'The metrics API is not enabled on this server.',
  invalid_token: 'A valid core service token is required.',
  insufficient_scope: 'The token lacks the notivelo:metrics.read scope.',
  client_not_allowed: 'This client may not read metrics.',
} as const;

/** The last `days` UTC days ending today, oldest first, as YYYY-MM-DD. */
export function lastDays(days: number, nowMs: number): string[] {
  const out: string[] = [];
  for (let i = days - 1; i >= 0; i--) out.push(utcDay(nowMs - i * 864e5));
  return out;
}

/** The response body (docs/api/admin-metrics.md). */
export async function buildMetrics(nowMs: number = Date.now()) {
  const days = lastDays(SERIES_DAYS, nowMs);
  const first = days[0]!;
  const today = days[days.length - 1]!;
  return withSystemScope('admin metrics', async (db) => {
    const signups = await repo.signupsByDay(db, first);
    const active = await repo.activeByDay(db, first);
    return {
      generated_at: new Date(nowMs).toISOString(),
      version: VERSION,
      signups_daily: days.map((date) => ({ date, count: signups.get(date) ?? 0 })),
      active_users: {
        dau: active.get(today) ?? 0,
        wau: await repo.activeSince(db, days[days.length - 7]!),
        mau: await repo.activeSince(db, days[days.length - 30]!),
        dau_daily: days.map((date) => ({ date, count: active.get(date) ?? 0 })),
        tracked_since: await repo.firstActivityDay(db),
      },
      content: await repo.contentTotals(db, nowMs),
    };
  });
}

export const metricsRoutes = Router();

metricsRoutes.get('/admin/metrics', async (req, res, next) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const wait = takeMetrics(req);
    if (wait) return refuse(res, wait);
    const auth = await verifyMetricsRequest(req.get('authorization'));
    if (!auth.ok) {
      if (auth.status === 401) res.setHeader('WWW-Authenticate', 'Bearer error="invalid_token"');
      else if (auth.error === 'insufficient_scope') res.setHeader('WWW-Authenticate', 'Bearer error="insufficient_scope", scope="notivelo:metrics.read"');
      return res.status(auth.status).json({ error: DESCRIPTIONS[auth.error], code: auth.error });
    }
    const body = await buildMetrics();
    log.info('admin metrics served', { clientId: auth.clientId });
    res.json(body);
  } catch (err) {
    next(err);
  }
});
