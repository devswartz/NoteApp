// Requests to delete an account that the account service told us about (migration 051;
// server/identity/deletionRequests.ts; docs/design/shared-account-delete.md "Deletion requests on record").
// Statements on core_deletion_requests only: nothing here deletes anything else.
import { all, first, run, value } from '../../platform/db/index.ts';
import type { Db } from '../db.ts';

export type RequestStatus = 'pending' | 'cancelled' | 'ended';

export interface RequestRow {
  deletion_id: string;
  sub: string;
  account_version: number | null;
  requested_at: string | null;
  planned_at: string | null;
  status: RequestStatus;
  source: string;
  received_at: string;
  closed_at: string | null;
  checked_at: string | null;
  check_error: string | null;
}

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const shape = (r: RequestRow | undefined): RequestRow | undefined => (r ? { ...r, account_version: num(r.account_version) } : undefined);

export const request = async (exec: Db, id: string) => shape(await first<RequestRow>(exec, 'SELECT * FROM core_deletion_requests WHERE deletion_id = ?', [id]));

export const requestsOf = async (exec: Db, sub: string) =>
  (await all<RequestRow>(exec, 'SELECT * FROM core_deletion_requests WHERE sub = ? ORDER BY received_at, deletion_id', [sub])).map((r) => shape(r)!);

/** The highest account_version stored for the person, over every row (pending or not). Null when none is stored. */
export const highestVersion = async (exec: Db, sub: string) => num(await value<number | null>(exec, 'SELECT MAX(account_version) FROM core_deletion_requests WHERE sub = ?', [sub]));

/** Whether an erasure task exists for the person: the account service has said the account is deleted. */
export const deletedTaskExists = async (exec: Db, sub: string) => !!(await first(exec, 'SELECT 1 AS x FROM core_account_deletions WHERE sub = ? LIMIT 1', [sub]));

/** A new row. False when a row with this id already exists (nothing is changed then). */
export async function insertRequest(
  exec: Db,
  r: { id: string; sub: string; version: number | null; requestedAt: string | null; plannedAt: string | null; status: 'pending' | 'cancelled'; source: 'webhook' | 'poll'; checkedAt?: string | null },
  ts: string,
): Promise<boolean> {
  const n = await run(
    exec,
    `INSERT INTO core_deletion_requests (deletion_id, sub, account_version, requested_at, planned_at, status, source, received_at, closed_at, checked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    [r.id, r.sub, r.version, r.requestedAt, r.plannedAt, r.status, r.source, ts, r.status === 'cancelled' ? ts : null, r.checkedAt ?? null],
  );
  return n > 0;
}

/** What a request event adds to a pending row that an account read made: only fields that are still empty. */
export const fillFromEvent = (exec: Db, id: string, sub: string, version: number | null, requestedAt: string | null, plannedAt: string | null) =>
  run(
    exec,
    `UPDATE core_deletion_requests SET account_version = COALESCE(account_version, ?), requested_at = COALESCE(requested_at, ?), planned_at = COALESCE(planned_at, ?)
     WHERE deletion_id = ? AND sub = ? AND status = 'pending' AND (account_version IS NULL OR requested_at IS NULL OR planned_at IS NULL)`,
    [version, requestedAt, plannedAt, id, sub],
  );

/** A cancel: only a pending row of this person changes. The version is raised to the cancel's when that is higher. */
export const cancelRequest = (exec: Db, id: string, sub: string, version: number | null, ts: string) =>
  run(
    exec,
    `UPDATE core_deletion_requests SET status = 'cancelled', closed_at = ?,
       account_version = CASE WHEN ? IS NOT NULL AND (account_version IS NULL OR account_version < ?) THEN ? ELSE account_version END
     WHERE deletion_id = ? AND sub = ? AND status = 'pending'`,
    [ts, version, version, version, id, sub],
  );

/** A later request of the same person stands: every other row of theirs that is still pending has ended. */
export const endOthers = (exec: Db, sub: string, keepId: string, ts: string) =>
  run(exec, "UPDATE core_deletion_requests SET status = 'ended', closed_at = ? WHERE sub = ? AND deletion_id <> ? AND status = 'pending'", [ts, sub, keepId]);

/** An account read named this request: the planned day is the one just read, whatever the version. Pending rows only. */
export const setPlanned = (exec: Db, id: string, sub: string, plannedAt: string | null, ts: string) =>
  run(
    exec,
    "UPDATE core_deletion_requests SET planned_at = COALESCE(?, planned_at), checked_at = ?, check_error = NULL WHERE deletion_id = ? AND sub = ? AND status = 'pending'",
    [plannedAt, ts, id, sub],
  );

/** An account read was made for the person and changed nothing, or failed (`error`). Pending rows only. */
export const markChecked = (exec: Db, sub: string, ts: string, error: string | null) =>
  run(exec, "UPDATE core_deletion_requests SET checked_at = ?, check_error = ? WHERE sub = ? AND status = 'pending'", [ts, error, sub]);

/** The people with a pending request, the longest unchecked first. */
export const subsToCheck = async (exec: Db, limit: number) =>
  (
    await all<{ sub: string }>(
      exec,
      `SELECT sub, MIN(COALESCE(checked_at, '')) AS c FROM core_deletion_requests WHERE status = 'pending' GROUP BY sub ORDER BY c, sub LIMIT ${Math.max(1, Math.floor(limit))}`,
    )
  ).map((r) => r.sub);

/**
 * Housekeeping: rows that are no longer pending, 90 days after they closed. A pending row is never removed here,
 * whatever its planned day says: a day in the past does not mean the account is gone.
 */
export const pruneClosed = (exec: Db, cutoff: string) =>
  run(exec, "DELETE FROM core_deletion_requests WHERE status IN ('cancelled', 'ended') AND closed_at IS NOT NULL AND closed_at < ?", [cutoff]);

/** The erasure of a person: every request row of theirs (accountDeletions/repo.ts purgeSub). */
export const deleteForSub = (exec: Db, sub: string) => run(exec, 'DELETE FROM core_deletion_requests WHERE sub = ?', [sub]);
