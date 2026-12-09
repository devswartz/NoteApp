// Instance admin (domain 13e): who the first account is, and the usage counts on /admin/stats. Same SQL as before.
import { value } from '../../platform/db/index.ts';
import type { Db } from '../db.ts';

/** The first account ever created (the admin when ADMIN_EMAILS is unset). */
export const firstUserId = (exec: Db) => value<string>(exec, 'SELECT id FROM users ORDER BY created_at, rowid LIMIT 1');

const count = async (exec: Db, text: string, params: unknown[] = []) => (await value<number>(exec, text, params))!;

export async function stats(exec: Db, nowIso: string) {
  return {
    users: await count(exec, "SELECT COUNT(*) AS n FROM users WHERE id <> 'deleted-user'"),
    workspaces: await count(exec, 'SELECT COUNT(*) AS n FROM workspaces'),
    notebooks: await count(exec, 'SELECT COUNT(*) AS n FROM notebooks'),
    pages: await count(exec, 'SELECT COUNT(*) AS n FROM pages'),
    tasksOpen: await count(exec, "SELECT COUNT(*) AS n FROM tasks WHERE status = 'open'"),
    tasksDone: await count(exec, "SELECT COUNT(*) AS n FROM tasks WHERE status = 'done'"),
    // Live refresh tokens = signed-in devices (dates are ISO strings, so compare with an ISO now).
    activeSessions: await count(exec, 'SELECT COUNT(*) AS n FROM refresh_tokens WHERE revoked_at IS NULL AND used_at IS NULL AND expires_at > ?', [nowIso]),
  };
}
