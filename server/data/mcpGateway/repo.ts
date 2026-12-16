// MCP gateway D′ grants (migration 046; server/mcpGateway/; docs/design/mcp-gateway.md). The refresh token is stored
// sealed: this repository never sees it in the clear.
import { all, first, run } from '../../platform/db/index.ts';
import type { Db } from '../db.ts';

export interface GrantRow {
  user_id: string;
  sub: string;
  refresh_enc: string;
  apps: string;
  created_at: string;
  updated_at: string;
  refreshed_at: string | null;
  refresh_lock_id: string | null;
  refresh_lock_until: string | null;
}

export const grantFor = (exec: Db, userId: string) => first<GrantRow>(exec, 'SELECT * FROM mcp_gateway_grants WHERE user_id = ?', [userId]);

/** Insert or replace the user's grant (a new connect replaces an older one). */
export async function putGrant(exec: Db, g: { userId: string; sub: string; refreshEnc: string; apps: string }, ts: string): Promise<void> {
  await run(
    exec,
    `INSERT INTO mcp_gateway_grants (user_id, sub, refresh_enc, apps, created_at, updated_at, refreshed_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET sub = excluded.sub, refresh_enc = excluded.refresh_enc, apps = excluded.apps,
       created_at = excluded.created_at, updated_at = excluded.updated_at, refreshed_at = excluded.refreshed_at,
       refresh_lock_id = NULL, refresh_lock_until = NULL`,
    [g.userId, g.sub, g.refreshEnc, g.apps, ts, ts, ts],
  );
}

/**
 * Take the refresh lease (refresh_lock_*): true when this caller holds it now. Free when unset or expired (`ts` is
 * now, ISO strings compare in time order).
 */
export async function takeRefreshLease(exec: Db, userId: string, lockId: string, until: string, ts: string): Promise<boolean> {
  const n = await run(
    exec,
    `UPDATE mcp_gateway_grants SET refresh_lock_id = ?, refresh_lock_until = ?
     WHERE user_id = ? AND (refresh_lock_id IS NULL OR refresh_lock_until IS NULL OR refresh_lock_until < ?)`,
    [lockId, until, userId, ts],
  );
  return n > 0;
}

/** Give the lease back (only the holder's). */
export async function releaseRefreshLease(exec: Db, userId: string, lockId: string): Promise<void> {
  await run(exec, 'UPDATE mcp_gateway_grants SET refresh_lock_id = NULL, refresh_lock_until = NULL WHERE user_id = ? AND refresh_lock_id = ?', [userId, lockId]);
}

/**
 * Store a rotated refresh token and give the lease back, only if this caller still holds the lease on the row that
 * held the token that was used (`prevEnc`): a disconnect or a new connect in the meantime wins. True when stored.
 */
export async function rotateGrant(exec: Db, userId: string, lockId: string, prevEnc: string, nextEnc: string, apps: string, ts: string): Promise<boolean> {
  const n = await run(
    exec,
    `UPDATE mcp_gateway_grants SET refresh_enc = ?, apps = ?, updated_at = ?, refreshed_at = ?, refresh_lock_id = NULL, refresh_lock_until = NULL
     WHERE user_id = ? AND refresh_enc = ? AND refresh_lock_id = ?`,
    [nextEnc, apps, ts, ts, userId, prevEnc, lockId],
  );
  return n > 0;
}

/** Update the learned per-app grants (no token change). */
export async function setApps(exec: Db, userId: string, apps: string, ts: string): Promise<void> {
  await run(exec, 'UPDATE mcp_gateway_grants SET apps = ?, updated_at = ? WHERE user_id = ?', [apps, ts, userId]);
}

/** Delete the user's grant (only the one holding `refreshEnc` when given). Rows deleted. */
export function deleteGrant(exec: Db, userId: string, refreshEnc?: string): Promise<number> {
  return refreshEnc === undefined
    ? run(exec, 'DELETE FROM mcp_gateway_grants WHERE user_id = ?', [userId])
    : run(exec, 'DELETE FROM mcp_gateway_grants WHERE user_id = ? AND refresh_enc = ?', [userId, refreshEnc]);
}

/** Every grant of a core account (rows, to revoke their tokens before deleting). */
export const grantsForSub = (exec: Db, sub: string) => all<GrantRow>(exec, 'SELECT * FROM mcp_gateway_grants WHERE sub = ?', [sub]);

/** Every grant of a core account (account-wide revocation). Returns the user ids. */
export async function deleteGrantsForSub(exec: Db, sub: string): Promise<string[]> {
  const rows = await all<{ user_id: string }>(exec, 'SELECT user_id FROM mcp_gateway_grants WHERE sub = ?', [sub]);
  await run(exec, 'DELETE FROM mcp_gateway_grants WHERE sub = ?', [sub]);
  return rows.map((r) => r.user_id);
}
