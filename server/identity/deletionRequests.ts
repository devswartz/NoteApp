// Requests to delete an account, on record (docs/design/shared-account-delete.md "Deletion requests on record").
//
// The account service sends `account.deletion_requested` when a person asks for their account to be deleted, and
// `account.deletion_cancelled` when they take that back. The account itself goes later, with `account.deleted`
// (server/identity/accountErasure.ts). This module only remembers the request, in core_deletion_requests
// (migration 051). It deletes nothing, shows nothing and tells nobody: nothing reads the rows yet.
//
//   switch   SHARED_SPACE_WARNING=record   stores. Unset, `off` or anything else (the default): both events are
//                                          answered 202 and ignored, as before, and no account is read.
//
// Rules:
//   - One row per request, keyed by the service's deletion id. A new request after a cancel has a new id.
//   - A cancel always wins for its own id, also when it arrives before the request: it leaves a `cancelled` row, and
//     the late request changes nothing.
//   - The service only raises a person's account_version, and no two of their account events share a value. A request
//     whose version is at or below the highest one stored for the person is an old one: ignored. The value is never
//     compared with anything about orgs or memberships.
//   - Once the service has said the account is deleted (an erasure task exists for the person), both events are old.
//   - An event for a person with no account here stores nothing.
//   - The planned day (the service's final_at) can move without an event and without a new version, so an account read
//     (GET /v1/accounts/{sub}, scope core:accounts.read) sets it whatever the version says. It can lie in the past while
//     the account still exists: a past day never closes a row, and a pending row is never pruned.
//   - The row holds the person's id: the erasure removes it (purgeSub), and cancelled and ended rows go after 90 days.
import { now } from '../db.ts';
import { withSystemScope } from '../data/db.ts';
import * as repo from '../data/deletionRequests/repo.ts';
import { usersForSub } from '../data/accountDeletions/repo.ts';
import { inTx } from '../platform/db/index.ts';
import { log } from '../log.ts';
import { CoreError, fetchAccount, type CoreAccount } from './core.ts';

const SCOPE = 'core deletion requests';
const ID_RE = /^[\w.:-]{1,200}$/;
export const CLOSED_REQUEST_DAYS = 90;
/** How many people one pass of the account reads covers. */
const CHECK_BATCH = 50;

export type RequestRecording = 'off' | 'record';

/** SHARED_SPACE_WARNING: only `record` stores. Read on every use, so a restart with the variable removed is enough. */
export function requestRecording(env: NodeJS.ProcessEnv = process.env): RequestRecording {
  return (env.SHARED_SPACE_WARNING ?? '').trim().toLowerCase() === 'record' ? 'record' : 'off';
}

export const isRequestEvent = (type: unknown): type is 'account.deletion_requested' | 'account.deletion_cancelled' =>
  type === 'account.deletion_requested' || type === 'account.deletion_cancelled';

const iso = (v: unknown) => (typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v)) ? v : null);
const version = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);

/**
 * What happened to an event:
 *   stored     a new row, or a pending row became cancelled
 *   unchanged  a repeat, or a request for an id that is already cancelled or ended
 *   old        a request at or below the person's stored version, or any event after the account was deleted
 *   no_account nobody here has that id
 *   invalid    no usable deletion id or subject
 */
export type RequestOutcome = 'stored' | 'unchanged' | 'old' | 'no_account' | 'invalid';

/** Store one `account.deletion_requested` or `account.deletion_cancelled`. Throws only when the database does. */
export async function recordRequestEvent(type: 'account.deletion_requested' | 'account.deletion_cancelled', subject: unknown, data: Record<string, unknown>): Promise<RequestOutcome> {
  const id = data.deletion_id;
  if (typeof id !== 'string' || !ID_RE.test(id) || typeof subject !== 'string' || !ID_RE.test(subject) || subject === 'deleted-user') return 'invalid';
  const sub = subject;
  const v = version(data.account_version);
  const ts = now();
  const outcome = await withSystemScope(SCOPE, (db) =>
    inTx(db, async (tx): Promise<RequestOutcome> => {
      if (!(await usersForSub(tx, sub)).length) return 'no_account';
      if (await repo.deletedTaskExists(tx, sub)) return 'old';
      const row = await repo.request(tx, id);
      // An id is one person's. A row of someone else under the same id is left alone, and nothing is added.
      if (row && row.sub !== sub) return 'invalid';
      if (type === 'account.deletion_cancelled') {
        if (!row) return (await repo.insertRequest(tx, { id, sub, version: v, requestedAt: null, plannedAt: null, status: 'cancelled', source: 'webhook' }, ts)) ? 'stored' : 'unchanged';
        return (await repo.cancelRequest(tx, id, sub, v, ts)) ? 'stored' : 'unchanged';
      }
      if (row) {
        // The same request again. A row that an account read made first takes the event's fields it lacks.
        if (row.status === 'pending') await repo.fillFromEvent(tx, id, sub, v, iso(data.requested_at), iso(data.final_at));
        return 'unchanged';
      }
      const highest = await repo.highestVersion(tx, sub);
      if (v !== null && highest !== null && v <= highest) return 'old';
      const fresh = await repo.insertRequest(tx, { id, sub, version: v, requestedAt: iso(data.requested_at), plannedAt: iso(data.final_at), status: 'pending', source: 'webhook' }, ts);
      if (!fresh) return 'unchanged';
      // Known to be the newest of this person's requests: an earlier one that is still pending here has ended.
      if (v !== null) await repo.endOthers(tx, sub, id, ts);
      return 'stored';
    }),
  );
  if (outcome === 'stored') log.info('core deletion request recorded', { deletionId: id, event: type });
  else if (outcome === 'invalid') log.warn('core deletion request not recorded: the id belongs to someone else', { deletionId: id, event: type });
  return outcome;
}

/**
 * Take what a fresh account read says about the person's request. The read names at most one request, and only
 * while the account waits to be deleted (or is on hold):
 *   - that request is pending here: its planned day becomes the one read, whatever the version says, also when the
 *     day lies in the past;
 *   - it is not stored yet: stored as pending (source `poll`), and any other pending row of the person has ended;
 *   - it is cancelled here: stays cancelled.
 * A read that names no request changes no status: only the time of the check is written.
 */
export async function applyAccountRead(a: CoreAccount): Promise<'updated' | 'added' | 'nothing'> {
  if (requestRecording() !== 'record') return 'nothing';
  const sub = a.sub;
  const ts = now();
  const d = a.status === 'deleting' && a.deletion && ID_RE.test(a.deletion.id) ? a.deletion : null;
  return withSystemScope(SCOPE, (db) =>
    inTx(db, async (tx) => {
      if (!d) {
        await repo.markChecked(tx, sub, ts, null);
        return 'nothing';
      }
      if (!(await usersForSub(tx, sub)).length || (await repo.deletedTaskExists(tx, sub))) return 'nothing';
      const planned = iso(d.final_at);
      const row = await repo.request(tx, d.id);
      if (row) {
        if (row.sub !== sub || row.status !== 'pending') return 'nothing';
        await repo.setPlanned(tx, d.id, sub, planned, ts);
        return 'updated';
      }
      if (!(await repo.insertRequest(tx, { id: d.id, sub, version: null, requestedAt: null, plannedAt: planned, status: 'pending', source: 'poll', checkedAt: ts }, ts))) return 'nothing';
      await repo.endOthers(tx, sub, d.id, ts);
      return 'added';
    }),
  );
}

/**
 * Read the account of everyone with a pending request (the longest unchecked first, at most 50 a pass) and take the
 * planned day from it. A read that fails is written on the row (`check_error`) and changes nothing else. Needs
 * core:accounts.read in CORE_SERVICE_SCOPES. Returns how many reads were made. Does nothing while the switch is off.
 */
export async function checkPendingRequests(): Promise<number> {
  if (requestRecording() !== 'record') return 0;
  const subs = await withSystemScope(SCOPE, (db) => repo.subsToCheck(db, CHECK_BATCH));
  let failed = 0;
  for (const sub of subs) {
    try {
      const a = await fetchAccount(sub);
      if (a) await applyAccountRead(a);
      else await withSystemScope(SCOPE, (db) => repo.markChecked(db, sub, now(), 'not_found'));
    } catch (err) {
      failed++;
      const why = err instanceof CoreError && err.status ? `http_${err.status}` : 'unreachable';
      await withSystemScope(SCOPE, (db) => repo.markChecked(db, sub, now(), why)).catch(() => undefined);
    }
  }
  if (failed) log.warn('core deletion requests: account reads failed', { failed, of: subs.length });
  return subs.length;
}

/** Housekeeping: cancelled and ended rows older than 90 days. Runs whatever the switch says. Never a pending row. */
export function pruneDeletionRequests(nowMs = Date.now()): Promise<number> {
  return withSystemScope('housekeeping', (db) => repo.pruneClosed(db, new Date(nowMs - CLOSED_REQUEST_DAYS * 864e5).toISOString()));
}
