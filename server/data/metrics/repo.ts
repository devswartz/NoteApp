// Aggregates for GET /api/admin/metrics (docs/api/admin-metrics.md) and the daily activity rows behind them
// (server/metrics/activity.ts, migration 041). Counts only: nothing here returns an id, a name or an email.
// Dates are ISO strings everywhere, so day buckets are substr(created_at, 1, 10) (UTC) on SQLite and Postgres alike.
import { all, run, value } from '../../platform/db/index.ts';
import type { Db } from '../db.ts';

/** Core subs (users.external_sub) kept out of user counts: METRICS_EXCLUDE_SUBS, comma-separated (demo/marketing accounts). */
export const excludedSubs = (): string[] => (process.env.METRICS_EXCLUDE_SUBS ?? '').split(',').map((x) => x.trim()).filter(Boolean);

/** SQL for "not an excluded account" on `users` (empty list = always true). */
export function notExcluded(col = 'external_sub'): { sql: string; params: string[] } {
  const subs = excludedSubs();
  if (!subs.length) return { sql: '1=1', params: [] };
  return { sql: `(${col} IS NULL OR ${col} NOT IN (${subs.map(() => '?').join(',')}))`, params: subs };
}

const count = async (exec: Db, text: string, params: unknown[] = []) => Number((await value<number>(exec, text, params)) ?? 0);

/** Record that someone (by hash) was active on `day` (YYYY-MM-DD). Idempotent. */
export const recordDay = (exec: Db, day: string, userHash: string) => run(exec, 'INSERT OR IGNORE INTO user_activity_days (day, user_hash) VALUES (?, ?)', [day, userHash]);

/** Drop activity rows for days before `beforeDay`. */
export const pruneDays = (exec: Db, beforeDay: string) => run(exec, 'DELETE FROM user_activity_days WHERE day < ?', [beforeDay]);

/** Sign-ups per UTC day since `sinceDay` (only days with any). */
export async function signupsByDay(exec: Db, sinceDay: string): Promise<Map<string, number>> {
  const ex = notExcluded();
  const rows = await all<{ day: string; n: number }>(
    exec,
    `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n FROM users WHERE created_at >= ? AND id <> 'deleted-user' AND ${ex.sql} GROUP BY substr(created_at, 1, 10)`,
    [sinceDay, ...ex.params],
  );
  return new Map(rows.map((r) => [r.day, Number(r.n)]));
}

/** Active users per UTC day since `sinceDay` (only days with any). */
export async function activeByDay(exec: Db, sinceDay: string): Promise<Map<string, number>> {
  const rows = await all<{ day: string; n: number }>(exec, 'SELECT day, COUNT(*) AS n FROM user_activity_days WHERE day >= ? GROUP BY day', [sinceDay]);
  return new Map(rows.map((r) => [r.day, Number(r.n)]));
}

/** Distinct active users on `sinceDay` .. today. */
export const activeSince = (exec: Db, sinceDay: string) => count(exec, 'SELECT COUNT(DISTINCT user_hash) AS n FROM user_activity_days WHERE day >= ?', [sinceDay]);

/** The first day with activity recorded (null before the first authenticated request after migration 041). */
export const firstActivityDay = async (exec: Db) => (await value<string>(exec, 'SELECT MIN(day) AS d FROM user_activity_days')) ?? null;

export interface ContentTotals {
  users: number;
  workspaces: { total: number; team: number; personal: number };
  notebooks: number;
  sections: number;
  pages: number;
  tasks: { open: number; done: number };
  created: { pages: { d1: number; d7: number; d30: number }; tasks: { d1: number; d7: number; d30: number } };
}

/**
 * Content totals. Notebooks, sections, pages and tasks exclude what is in the Trash. A workspace is personal when the
 * core says so (org_workspaces.kind) or, when it isn't mapped to a core org, when it has exactly one member.
 * Created counts are rolling windows ending at `nowMs` and include items since moved to the Trash.
 */
export async function contentTotals(exec: Db, nowMs: number): Promise<ContentTotals> {
  const since = (days: number) => new Date(nowMs - days * 864e5).toISOString();
  const created = async (table: 'pages' | 'tasks') => ({
    d1: await count(exec, `SELECT COUNT(*) AS n FROM ${table} WHERE created_at >= ?`, [since(1)]),
    d7: await count(exec, `SELECT COUNT(*) AS n FROM ${table} WHERE created_at >= ?`, [since(7)]),
    d30: await count(exec, `SELECT COUNT(*) AS n FROM ${table} WHERE created_at >= ?`, [since(30)]),
  });
  const totalWs = await count(exec, 'SELECT COUNT(*) AS n FROM workspaces');
  const personal = await count(
    exec,
    `SELECT COUNT(*) AS n FROM workspaces w
       LEFT JOIN org_workspaces o ON o.workspace_id = w.id
      WHERE o.kind = 'personal'
         OR (o.workspace_id IS NULL AND (SELECT COUNT(*) FROM workspace_members m WHERE m.workspace_id = w.id) = 1)`,
  );
  return {
    users: await count(exec, `SELECT COUNT(*) AS n FROM users WHERE id <> 'deleted-user' AND ${notExcluded().sql}`, notExcluded().params),
    workspaces: { total: totalWs, team: totalWs - personal, personal },
    notebooks: await count(exec, 'SELECT COUNT(*) AS n FROM notebooks WHERE deleted_at IS NULL'),
    sections: await count(exec, 'SELECT COUNT(*) AS n FROM sections WHERE deleted_at IS NULL'),
    pages: await count(exec, 'SELECT COUNT(*) AS n FROM pages WHERE deleted_at IS NULL'),
    tasks: {
      open: await count(exec, "SELECT COUNT(*) AS n FROM tasks WHERE status = 'open' AND deleted_at IS NULL"),
      done: await count(exec, "SELECT COUNT(*) AS n FROM tasks WHERE status = 'done' AND deleted_at IS NULL"),
    },
    created: { pages: await created('pages'), tasks: await created('tasks') },
  };
}
