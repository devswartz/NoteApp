// Requests to delete an account that the account service told us about (migration 051;
// server/identity/deletionRequests.ts; docs/design/shared-account-delete.md "Deletion requests on record").
// Statements on core_deletion_requests only: nothing here deletes anything else.
import { all, column, first, run, value } from '../../platform/db/index.ts';
import type { Db } from '../db.ts';
import { DB_DRIVER } from '../../config.ts';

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

export const request = async (exec: Db, id: string) => shape(await first<RequestRow>(exec, ...requestSql(id)));
/** request, insertRequest and cancelRequest as statement and parameters (also run as written by tests/core-deletion-requests-pg.test.ts). */
export const requestSql = (id: string): [string, unknown[]] => ['SELECT * FROM core_deletion_requests WHERE deletion_id = ?', [id]];

export const requestsOf = async (exec: Db, sub: string) =>
  (await all<RequestRow>(exec, 'SELECT * FROM core_deletion_requests WHERE sub = ? ORDER BY received_at, deletion_id', [sub])).map((r) => shape(r)!);

/** The highest account_version stored for the person, over every row (pending or not). Null when none is stored. */
export const highestVersion = async (exec: Db, sub: string) => num(await value<number | null>(exec, 'SELECT MAX(account_version) FROM core_deletion_requests WHERE sub = ?', [sub]));

/** Whether an erasure task exists for the person: the account service has said the account is deleted. */
export const deletedTaskExists = async (exec: Db, sub: string) => !!(await first(exec, 'SELECT 1 AS x FROM core_account_deletions WHERE sub = ? LIMIT 1', [sub]));

export interface NewRequest {
  id: string;
  sub: string;
  version: number | null;
  requestedAt: string | null;
  plannedAt: string | null;
  status: 'pending' | 'cancelled';
  source: 'webhook' | 'poll';
  checkedAt?: string | null;
}

/** A new row. False when a row with this id already exists (nothing is changed then). */
export const insertRequest = async (exec: Db, r: NewRequest, ts: string): Promise<boolean> => (await run(exec, ...insertRequestSql(r, ts))) > 0;
export const insertRequestSql = (r: NewRequest, ts: string): [string, unknown[]] => [
  `INSERT INTO core_deletion_requests (deletion_id, sub, account_version, requested_at, planned_at, status, source, received_at, closed_at, checked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (deletion_id) DO NOTHING`,
  [r.id, r.sub, r.version, r.requestedAt, r.plannedAt, r.status, r.source, ts, r.status === 'cancelled' ? ts : null, r.checkedAt ?? null],
];

/** What a request event adds to a pending row that an account read made: only fields that are still empty. */
export const fillFromEvent = (exec: Db, id: string, sub: string, version: number | null, requestedAt: string | null, plannedAt: string | null) =>
  run(
    exec,
    `UPDATE core_deletion_requests SET account_version = COALESCE(account_version, ?), requested_at = COALESCE(requested_at, ?), planned_at = COALESCE(planned_at, ?)
     WHERE deletion_id = ? AND sub = ? AND status = 'pending' AND (account_version IS NULL OR requested_at IS NULL OR planned_at IS NULL)`,
    [version, requestedAt, plannedAt, id, sub],
  );

/** A cancel: a pending or ended row of this person becomes cancelled. The version is raised to the cancel's when that is higher. */
export const cancelRequest = (exec: Db, id: string, sub: string, version: number | null, ts: string) => run(exec, ...cancelRequestSql(id, sub, version, ts));
export const cancelRequestSql = (id: string, sub: string, version: number | null, ts: string): [string, unknown[]] => [
  `UPDATE core_deletion_requests SET status = 'cancelled', closed_at = ?,
       account_version = CASE WHEN ? IS NOT NULL AND (account_version IS NULL OR account_version < ?) THEN ? ELSE account_version END
     WHERE deletion_id = ? AND sub = ? AND status IN ('pending', 'ended')`,
  [ts, version, version, version, id, sub],
];

/**
 * The person's accounts here, held until the transaction ends (Postgres: row locks; SQLite has one writer at a time).
 * Called first in every transaction that changes the person's requests: two events for one person, an event and an
 * account read, or an event and the deletion of the account then run one after the other, and the second one sees
 * what the first one wrote. Empty when nobody here has that id (also when the account was deleted while this waited).
 */
export const lockPerson = (exec: Db, sub: string) => column<string>(exec, ...lockPersonSql(sub));
/** lockPerson as statement and parameters (also run as written by tests/core-deletion-requests-pg.test.ts). */
export const lockPersonSql = (sub: string, driver: string = DB_DRIVER): [string, unknown[]] => [
  `SELECT id FROM users WHERE (external_sub = ? OR id = ?) AND id <> 'deleted-user' ORDER BY id${driver === 'postgres' ? ' FOR UPDATE' : ''}`,
  [sub, sub],
];

/** Whether the person has a pending row without a version (stored from an account read): events cannot be ordered against it. */
export const pendingWithoutVersion = async (exec: Db, sub: string) =>
  !!(await first(exec, "SELECT 1 AS x FROM core_deletion_requests WHERE sub = ? AND status = 'pending' AND account_version IS NULL LIMIT 1", [sub]));

/**
 * A request event with a higher version than anything stored for the person stands: their pending rows with a lower
 * version have ended. (The caller has made sure no pending row lacks a version.) Run before the new row is inserted:
 * one person never has two pending rows (the unique index of migration 051).
 */
export const endOlder = (exec: Db, sub: string, keepId: string, version: number, ts: string) =>
  run(
    exec,
    "UPDATE core_deletion_requests SET status = 'ended', closed_at = ? WHERE sub = ? AND deletion_id <> ? AND status = 'pending' AND account_version IS NOT NULL AND account_version < ?",
    [ts, sub, keepId, version],
  );

/**
 * An account read named `keepId` as the person's request (or, with `keepId` null, said the account is active): every
 * other pending row of theirs has ended. `ended` is what we worked out, not what the person did: a later read that
 * names such a row opens it again (reopen). A cancel event sets `cancelled`, which nothing reopens. `version`: the
 * read's, kept on a row it closes when higher, so that an older request arriving later is still known as old.
 */
export const endOthers = (exec: Db, sub: string, keepId: string | null, ts: string, version: number | null = null) =>
  run(
    exec,
    `UPDATE core_deletion_requests SET status = 'ended', closed_at = ?,
       account_version = CASE WHEN ? IS NOT NULL AND (account_version IS NULL OR account_version < ?) THEN ? ELSE account_version END
     WHERE sub = ? AND deletion_id <> ? AND status = 'pending'`,
    [ts, version, version, version, sub, keepId ?? ''],
  );

/** An account read named a row that had ended here: it is pending again. Never a cancelled row. */
export const reopen = (exec: Db, id: string, sub: string, plannedAt: string | null, version: number | null, ts: string) =>
  run(
    exec,
    "UPDATE core_deletion_requests SET status = 'pending', closed_at = NULL, planned_at = COALESCE(?, planned_at), account_version = COALESCE(account_version, ?), checked_at = ?, check_error = NULL WHERE deletion_id = ? AND sub = ? AND status = 'ended'",
    [plannedAt, version, ts, id, sub],
  );

/** Whether a row of the person was stored or closed after `since`: an account read begun at `since` may be out of date. */
export const changedSince = async (exec: Db, sub: string, since: string) =>
  !!(await first(exec, 'SELECT 1 AS x FROM core_deletion_requests WHERE sub = ? AND (received_at > ? OR closed_at > ?) LIMIT 1', [sub, since, since]));

/**
 * An account read named this request: the planned day is the one just read, also at the version already stored. A
 * row without a version takes the read's. Pending rows only.
 */
export const setPlanned = (exec: Db, id: string, sub: string, plannedAt: string | null, version: number | null, ts: string) =>
  run(
    exec,
    "UPDATE core_deletion_requests SET planned_at = COALESCE(?, planned_at), account_version = COALESCE(account_version, ?), checked_at = ?, check_error = NULL WHERE deletion_id = ? AND sub = ? AND status = 'pending'",
    [plannedAt, version, ts, id, sub],
  );

/** An account read was made for the person and changed no status, or failed (`error`). Pending rows only. */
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

/** The ids a request row of this account can be stored under: its id at the account service, and its own. */
export const idsOfUser = async (exec: Db, userId: string) => {
  const u = await first<{ external_sub: string | null }>(exec, 'SELECT external_sub FROM users WHERE id = ?', [userId]);
  return u ? [...new Set([u.external_sub, userId].filter((v): v is string => !!v))] : [];
};

/**
 * An account was deleted here (accounts.ts): the request rows under these ids go with it, unless another account
 * here still has the id. Pending rows too: nobody is left that a cancel could reach.
 */
export const deleteWithoutPerson = (exec: Db, subs: string[]) =>
  subs.length
    ? run(
        exec,
        `DELETE FROM core_deletion_requests WHERE sub IN (${subs.map(() => '?').join(', ')})
           AND NOT EXISTS (SELECT 1 FROM users u WHERE (u.external_sub = core_deletion_requests.sub OR u.id = core_deletion_requests.sub) AND u.id <> 'deleted-user')`,
        subs,
      )
    : Promise.resolve(0);

/** Housekeeping: rows of any status whose person has no account here any more (a net under deleteWithoutPerson). */
export const pruneWithoutPerson = (exec: Db) =>
  run(
    exec,
    "DELETE FROM core_deletion_requests WHERE NOT EXISTS (SELECT 1 FROM users u WHERE (u.external_sub = core_deletion_requests.sub OR u.id = core_deletion_requests.sub) AND u.id <> 'deleted-user')",
  );
