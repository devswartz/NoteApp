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
// Rules (what the account service does is per core 1.18.1 code, not tested against it):
//   - One row per request, keyed by the service's deletion id. A new request after a cancel has a new id, and a
//     cancelled id is never used again. One person never has two pending rows (a unique index says so too).
//   - Three statuses. `pending`. `cancelled`: the person's own cancel event arrived; it always wins for its id, with
//     or without a version, also when it arrives before the request, and nothing makes the row pending again.
//     `ended`: this server's conclusion (a newer request, or an account read that names another request or says none
//     is open); an account read that names the row makes it pending again, and its cancel event makes it cancelled.
//   - The service only raises a person's account_version, and no two of their account events share a value. A request
//     whose version is at or below the highest one stored for the person is an old one: ignored. A higher one ends
//     the pending rows below it. The value is never compared with anything about orgs or memberships.
//   - A request that cannot be ordered (no usable version, or the person's pending row has none) is not trusted: the
//     account is read and only what the read says is stored. A read of the account that is refused (403, 404) stores
//     nothing. Any other failure (also a 401, or a refusal by the token endpoint), or a person whose requests changed
//     during two reads in a row, fails the webhook (503), so the service sends the event again.
//   - An account read (GET /v1/accounts/{sub}, scope core:accounts.read) is taken by its status, never by a missing
//     request alone: `deleting` with a request names the person's current one; `active` or `suspended` with none says
//     nothing is open; `deleting` or `deleted` with none (the final erasure has begun), no status, a 404 and a failed
//     read change no status. A read below a stored version is ignored. At the same version it still sets the planned
//     day (the service's final_at), which moves without an event and can lie in the past while the account exists: a
//     past day never closes a row, and a pending row is never pruned.
//   - Every transaction first locks the person's account rows, so two events, an event and a read, or an event and
//     the deletion of the account run one after the other (Postgres, several processes).
//   - Once the service has said the account is deleted (an erasure task exists for the person), events are old ones.
//   - An event for a person with no account here stores nothing.
//   - The row holds the person's id: the erasure (purgeSub) and the deletion of the account here (accounts.ts) remove
//     it, cancelled and ended rows go after 90 days, and so does any row whose person has no account here.
//   - Known gap: 90 days after a cancel nothing remembers it, so a replay of that request is stored as pending again;
//     the next account read (active, no request) ends it.
import { now } from '../db.ts';
import { withSystemScope, type Db } from '../data/db.ts';
import * as repo from '../data/deletionRequests/repo.ts';
import { inTx } from '../platform/db/index.ts';
import { log } from '../log.ts';
import { CoreAnswerError, CoreError, fetchAccount, type CoreAccount } from './core.ts';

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
 *   stored       a new row, a pending row became cancelled, or a row the account read confirmed took the event's fields
 *   unchanged    a repeat, or a request for an id that is already cancelled or ended
 *   old          a request at or below the person's stored version, or any event after the account was deleted
 *   unconfirmed  a request that could not be ordered, and the account read did not name it (or could not be made)
 *   no_account   nobody here has that id
 *   invalid      no usable deletion id or subject
 */
export type RequestOutcome = 'stored' | 'unchanged' | 'old' | 'unconfirmed' | 'no_account' | 'invalid';

type Request = { id: string; sub: string; v: number | null; requestedAt: string | null; plannedAt: string | null };

/**
 * Store one `account.deletion_requested` or `account.deletion_cancelled`. Throws when the database does, or when a
 * request needs an account read that cannot be made or applied just now (the webhook then answers 503 and the
 * service sends the event again).
 */
export async function recordRequestEvent(type: 'account.deletion_requested' | 'account.deletion_cancelled', subject: unknown, data: Record<string, unknown>): Promise<RequestOutcome> {
  const id = data.deletion_id;
  if (typeof id !== 'string' || !ID_RE.test(id) || typeof subject !== 'string' || !ID_RE.test(subject) || subject === 'deleted-user') return 'invalid';
  const r: Request = { id, sub: subject, v: version(data.account_version), requestedAt: iso(data.requested_at), plannedAt: iso(data.final_at) };
  let outcome: RequestOutcome | 'ask' = await withSystemScope(SCOPE, (db) => inTx(db, (tx) => (type === 'account.deletion_cancelled' ? cancelIn(tx, r) : requestIn(tx, r))));
  if (outcome === 'ask') outcome = await askAndStore(r);
  if (outcome === 'stored') log.info('core deletion request recorded', { deletionId: id, event: type });
  else if (outcome === 'invalid') log.warn('core deletion request not recorded: the id belongs to someone else', { deletionId: id, event: type });
  else if (outcome === 'unconfirmed') log.warn('core deletion request not recorded: it could not be ordered and the account read did not name it', { deletionId: id });
  return outcome;
}

/** The checks every event starts with, under the person's lock. Returns the row under this id when the event may go on. */
async function opening(tx: Db, r: Request): Promise<RequestOutcome | { row: repo.RequestRow | undefined }> {
  if (!(await repo.lockPerson(tx, r.sub)).length) return 'no_account';
  if (await repo.deletedTaskExists(tx, r.sub)) return 'old';
  const row = await repo.request(tx, r.id);
  // An id is one person's. A row of someone else under the same id is left alone, and nothing is added.
  if (row && row.sub !== r.sub) return 'invalid';
  return { row };
}

/** A cancel: its own id becomes cancelled, with or without a version, also when no request is on record yet. */
async function cancelIn(tx: Db, r: Request): Promise<RequestOutcome> {
  const o = await opening(tx, r);
  if (typeof o === 'string') return o;
  const ts = now();
  if (!o.row) return (await repo.insertRequest(tx, { id: r.id, sub: r.sub, version: r.v, requestedAt: null, plannedAt: null, status: 'cancelled', source: 'webhook' }, ts)) ? 'stored' : 'unchanged';
  // An ended row too: the person took this request back, which a later account read must not undo.
  return (await repo.cancelRequest(tx, r.id, r.sub, r.v, ts)) ? 'stored' : 'unchanged';
}

/**
 * A request. It is stored from the event alone only when it can be ordered: it has a usable version, and no pending
 * row of the person lacks one. Then a version at or below the highest stored one is an old event, and a higher one
 * stands and ends the pending rows below it. Anything else is `ask`: the account service is read and only what it
 * says is stored (askAndStore).
 */
async function requestIn(tx: Db, r: Request): Promise<RequestOutcome | 'ask'> {
  const o = await opening(tx, r);
  if (typeof o === 'string') return o;
  if (o.row) {
    // The same request again. A row that an account read made first takes the event's fields it lacks.
    if (o.row.status === 'pending') await repo.fillFromEvent(tx, r.id, r.sub, r.v, r.requestedAt, r.plannedAt);
    return 'unchanged';
  }
  if (r.v === null || (await repo.pendingWithoutVersion(tx, r.sub))) return 'ask';
  const highest = await repo.highestVersion(tx, r.sub);
  if (highest !== null && r.v <= highest) return 'old';
  const ts = now();
  await repo.endOlder(tx, r.sub, r.id, r.v, ts);
  return (await repo.insertRequest(tx, { id: r.id, sub: r.sub, version: r.v, requestedAt: r.requestedAt, plannedAt: r.plannedAt, status: 'pending', source: 'webhook' }, ts)) ? 'stored' : 'unchanged';
}

/**
 * A request that cannot be ordered by its version: read the account and store what the read says. When the read
 * names this request, the row (made or confirmed by the read) takes the event's fields. When it names another one
 * or none, nothing is stored from the event; so too when the read of this account is refused (403, 404). When
 * something of the person was stored or closed during the read, it is made once more. Throws when it cannot be made
 * or applied just now, so the webhook answers 503.
 */
async function askAndStore(r: Request): Promise<RequestOutcome> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const readAt = now();
    let account: CoreAccount | null;
    try {
      account = await fetchAccount(r.sub);
    } catch (err) {
      // Only /v1's answer about this account drops the event. A 401, or a refusal by the token endpoint (also
      // invalid_scope), is our login's problem and may pass: send it again.
      if (err instanceof CoreAnswerError && err.status === 403) return 'unconfirmed';
      throw err;
    }
    if (!account) return 'unconfirmed';
    if ((await applyAccountRead(account, readAt)) === 'changed') continue;
    return withSystemScope(SCOPE, (db) =>
      inTx(db, async (tx): Promise<RequestOutcome> => {
        const o = await opening(tx, r);
        if (typeof o === 'string') return o;
        if (o.row?.status !== 'pending') return 'unconfirmed';
        await repo.fillFromEvent(tx, r.id, r.sub, r.v, r.requestedAt, r.plannedAt);
        return 'stored';
      }),
    );
  }
  throw new Error("the person's requests changed during both account reads");
}

/**
 * Take what a fresh account read says about the person's request. `readAt`: when the read was begun; when a row of
 * the person was stored or closed after that, the read may describe the time before it and is not applied: the
 * answer is `changed` (askAndStore reads again; housekeeping does at its next pass). A read whose version is below
 * one already stored is not applied either. Otherwise, by the status:
 *   - `deleting` and a request: that request is the person's current one. Pending here: its planned day becomes the
 *     one read, also at the same version and also when the day lies in the past. Ended here: pending again. Not
 *     stored: stored as pending (source `poll`, with the read's version). Every other pending row of the person has
 *     ended. Cancelled here: stays cancelled, and nothing else changes; a cancel is what the person did, and a new
 *     request has a new id.
 *   - a stated `active` or `suspended` and no request: nothing is open; the person's pending row has ended, and takes
 *     the read's version when that is higher.
 *   - anything else (`deleting` without a request; `deleted`, which is what the service says once the final erasure
 *     has begun; no status; an unknown one): no status changes. A missing request alone is never a cancel.
 * Every branch writes the time of the check on the pending row.
 */
export async function applyAccountRead(a: CoreAccount, readAt: string = now()): Promise<'updated' | 'added' | 'reopened' | 'closed' | 'changed' | 'nothing'> {
  if (requestRecording() !== 'record') return 'nothing';
  const sub = a.sub;
  const d = a.status === 'deleting' && a.deletion && ID_RE.test(a.deletion.id) ? a.deletion : null;
  // "No request is open" only when the service says so by the status: null alone is also what an erasure that has
  // begun looks like.
  const nothingOpen = a.status_stated === true && (a.status === 'active' || a.status === 'suspended') && !a.deletion;
  const v = version(a.account_version);
  return withSystemScope(SCOPE, (db) =>
    inTx(db, async (tx) => {
      const ts = now();
      const idle = async () => {
        await repo.markChecked(tx, sub, ts, null);
        return 'nothing' as const;
      };
      if (!(await repo.lockPerson(tx, sub)).length || (await repo.deletedTaskExists(tx, sub))) return idle();
      if (await repo.changedSince(tx, sub, readAt)) {
        await repo.markChecked(tx, sub, ts, null);
        return 'changed' as const;
      }
      // A read below a version already stored describes an earlier time. At the same version it is taken: the planned
      // day moves without a new version.
      const highest = v === null ? null : await repo.highestVersion(tx, sub);
      if (v !== null && highest !== null && v < highest) return idle();
      if (nothingOpen) {
        const closed = await repo.endOthers(tx, sub, null, ts, v);
        return closed ? ('closed' as const) : idle();
      }
      if (!d) return idle();
      const planned = iso(d.final_at);
      const row = await repo.request(tx, d.id);
      if (row && (row.sub !== sub || row.status === 'cancelled')) return idle();
      await repo.endOthers(tx, sub, d.id, ts);
      if (!row) return (await repo.insertRequest(tx, { id: d.id, sub, version: v, requestedAt: null, plannedAt: planned, status: 'pending', source: 'poll', checkedAt: ts }, ts)) ? ('added' as const) : idle();
      if (row.status === 'ended') {
        await repo.reopen(tx, d.id, sub, planned, v, ts);
        return 'reopened' as const;
      }
      await repo.setPlanned(tx, d.id, sub, planned, v, ts);
      return 'updated' as const;
    }),
  );
}

/**
 * Read the account of everyone with a pending request (the longest unchecked first, at most 50 a pass) and take what
 * it says (applyAccountRead). A read that fails, or an account the service does not show (404), is written on the
 * row (`check_error`) and changes nothing else: neither ever closes a row. Needs core:accounts.read in
 * CORE_SERVICE_SCOPES. Returns how many reads were made. Does nothing while the switch is off.
 */
export async function checkPendingRequests(): Promise<number> {
  if (requestRecording() !== 'record') return 0;
  const subs = await withSystemScope(SCOPE, (db) => repo.subsToCheck(db, CHECK_BATCH));
  let failed = 0;
  for (const sub of subs) {
    try {
      const readAt = now();
      const a = await fetchAccount(sub);
      if (a) await applyAccountRead(a, readAt);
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

/**
 * Housekeeping, whatever the switch says: cancelled and ended rows 90 days after they closed, and rows of any status
 * whose person has no account here any more. Never a pending row of a person who is still here.
 */
export function pruneDeletionRequests(nowMs = Date.now()): Promise<number> {
  return withSystemScope('housekeeping', async (db) => (await repo.pruneClosed(db, new Date(nowMs - CLOSED_REQUEST_DAYS * 864e5).toISOString())) + (await repo.pruneWithoutPerson(db)));
}
