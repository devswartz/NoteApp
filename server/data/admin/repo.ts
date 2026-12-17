// Instance admin (domain 13e): who the first account is, and the usage counts on /admin/stats. Same SQL as before.
import { value } from '../../platform/db/index.ts';
import type { Db } from '../db.ts';
import { notExcluded } from '../metrics/repo.ts';
import { CLIENT_KINDS, clientKindPattern, type ClientKind } from '../../clientKind.ts';

/** The first account ever created (the admin when ADMIN_EMAILS is unset). */
export const firstUserId = (exec: Db) => value<string>(exec, 'SELECT id FROM users ORDER BY created_at, id LIMIT 1');

const count = async (exec: Db, text: string, params: unknown[] = []) => (await value<number>(exec, text, params))!;

export async function stats(exec: Db, nowIso: string) {
  return {
    users: await count(exec, `SELECT COUNT(*) AS n FROM users WHERE id <> 'deleted-user' AND ${notExcluded().sql}`, notExcluded().params),
    workspaces: await count(exec, 'SELECT COUNT(*) AS n FROM workspaces'),
    notebooks: await count(exec, 'SELECT COUNT(*) AS n FROM notebooks'),
    pages: await count(exec, 'SELECT COUNT(*) AS n FROM pages'),
    tasksOpen: await count(exec, "SELECT COUNT(*) AS n FROM tasks WHERE status = 'open'"),
    tasksDone: await count(exec, "SELECT COUNT(*) AS n FROM tasks WHERE status = 'done'"),
    // Live refresh tokens = signed-in devices (dates are ISO strings, so compare with an ISO now).
    activeSessions: await count(exec, 'SELECT COUNT(*) AS n FROM refresh_tokens WHERE revoked_at IS NULL AND used_at IS NULL AND expires_at > ?', [nowIso]),
  };
}

/**
 * Sign-ins and token refreshes per app kind since `sinceIso` (server/clientKind.ts tags refresh_tokens.user_agent),
 * and how many accounts made them. Rows written before the tagging have no kind and aren't counted.
 */
export async function clientUse(exec: Db, sinceIso: string) {
  const out = {} as Record<ClientKind, { refreshes: number; users: number; lastSeen: string | null }>;
  for (const kind of CLIENT_KINDS) {
    const where = 'FROM refresh_tokens WHERE created_at >= ? AND user_agent LIKE ?';
    const params = [sinceIso, clientKindPattern(kind)];
    out[kind] = {
      refreshes: await count(exec, `SELECT COUNT(*) AS n ${where}`, params),
      users: await count(exec, `SELECT COUNT(DISTINCT user_id) AS n ${where}`, params),
      lastSeen: (await value<string>(exec, `SELECT MAX(created_at) AS n ${where}`, params)) ?? null,
    };
  }
  return out;
}
