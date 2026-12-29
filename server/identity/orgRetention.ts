// The org.closed retention clock (owner decision Q10; docs/design/core-org-authority.md "Closed orgs"). When the core
// closes an org, the workspace is read-only at once (orgSync.ts markOrgClosed caps every role at viewer; the core has
// ended the memberships anyway). 30 days after the org's closed_at (org_workspaces.closed_at, migration 040) this job
// deletes the workspace through the same code as DELETE /workspaces/:id did (rows cascade; uploads and template files
// removed from disk, except an upload that a page in another workspace still shows), and records a team org in
// core_ignored_orgs so it is never mapped or auto-created again.
//
// Nothing is deleted on the stored row alone. For each due org, in this order:
//   1. the operator's hold (retentionHold.ts): a held org is skipped;
//   2. the org is read again at the core (coreDirectory.ts recheckOrg), outside any transaction. Only the answer
//      "closed" lets the deletion go on. Another status is applied (the clock is cleared with it), unless its version
//      is below the stored one: then nothing is applied, the content is kept and an alert says so. A later closed_at
//      moves the clock (never an earlier one; one in the future counts as now). A 404 keeps the content (notVisible
//      below); no answer, an error, or an answer without a status the core has keeps it until the next run;
//   3. an org that is personal by the stored row OR by the core's answer needs stored evidence that its owner's
//      account was deleted (data/accountDeletions/repo.ts personalOwnerDeleted); without it the content is kept and
//      reported. The evidence that lets a deletion go on is a deletion task that still names the owner. A workspace
//      the erasure itself kept is never deleted here: not while its task holds a kept: entry, and not on the mark the
//      erasure left on the mapping either (the mark is only left on a workspace kept for other people, and says
//      nothing about whether they are still there). With a task on record, the workspace is deleted only when it is
//      the erased owner's alone: one that someone else is a member of, has a share in or has work in is kept and
//      reported (othersIn below);
//   4. the deleting transaction first claims the row: still closed, same closed_at, still due (and, for a personal org,
//      the task that names the owner and the question about other people again). An org reopened since step 2 is left
//      alone.
// A closed row without a clock gets one first (startMissingClocks): always the time of that run, so nothing is deleted
// less than 30 days after the job first saw it.
// Off unless WORKSPACE_AUTHORITY=core. Runs hourly (and 1 minute after start).
import path from 'node:path';
import { FILES_DIR } from '../config.ts';
import { now } from '../db.ts';
import { inTx } from '../platform/db/index.ts';
import { withOrgScope, withSystemScope, type Db } from '../data/db.ts';
import * as repo from '../data/coreAuthority/repo.ts';
import { orgKeptByTask, othersInWorkspace, personalOwnerDeleted, type OthersReason } from '../data/accountDeletions/repo.ts';
import * as wsRepo from '../data/workspaces/repo.ts';
import { templateFilePaths } from '../data/templates/repo.ts';
import { holdWorkspaceFiles, settleHeldFiles } from '../data/files/workspaceFiles.ts';
import { removeFiles } from '../templates.ts';
import { accessChanged } from '../access.ts';
import { publish } from '../events.ts';
import { log } from '../log.ts';
import { coreAuthority } from './authority.ts';
import { recheckOrg, type OrgRecheck } from './coreDirectory.ts';
import { applyOrgRead } from './orgSync.ts';
import { isHeld, readRetentionHold, resetHoldLog, settleRetentionHold, type RetentionHold } from './retentionHold.ts';
import { alert } from './serviceToken.ts';
import { sweepSoon } from '../storage/files.ts';

export const CLOSED_RETENTION_DAYS = 30;
/** Most orgs looked at per run (each costs one read at the core), and most workspaces deleted per run. */
const CHECK_CAP = 200;
const DELETE_CAP = 50;
/** Most closed rows without a clock looked at per run (one read at the core each). */
const CLOCK_CAP = 50;
const SCOPE = 'core retention';

type Due = { org_id: string; workspace_id: string; closed_at: string; kind: string | null; org_version: number | null };
type Seen = { org_id: string; workspace_id: string; org_version: number | null };

/** What one run did, as counts (no ids). `kept*` are orgs whose 30 days have passed and whose content stays. */
export interface RetentionRun {
  at: string;
  /** Due orgs found / looked at (the rest wait for the next run). */
  due: number;
  checked: number;
  deleted: number;
  /** Kept: the operator's hold. */
  keptHeld: number;
  /** Kept: the core answered 404 (the org is not visible to this app; never read as closed). */
  keptNotVisible: number;
  /** Kept: a personal org without a record that its owner's account was deleted. */
  keptPersonal: number;
  /** Kept: a personal org whose workspace someone other than its erased owner is in, has a share in or has work in. */
  keptShared: number;
  /** Kept: a personal org whose workspace an account.deleted task kept and has not been confirmed for (a kept: entry). */
  keptByErasure: number;
  /** Kept until the next run: the core gave no usable answer (unreachable, an error, no status or one it does not have). */
  keptCoreUnavailable: number;
  /** Kept, nothing applied: the core says "not closed" with a version below the stored one (also for rows without a clock). */
  keptStaleVersion: number;
  /** The core no longer reports the org closed: its status was applied and the clock cleared. */
  notClosedAtCore: number;
  /** The core reports a later closed_at: the clock was moved, the org is not due yet. */
  waiting: number;
  /** The row changed between the check and the deletion (reopened, or its clock moved): nothing deleted. */
  changedMeanwhile: number;
  /** Closed orgs that had no clock and got one in this run. */
  clocksStarted: number;
  /** Closed orgs without a clock that got none in this run (no usable answer from the core, or an error): tried again next run. */
  clockFailed: number;
  failed: number;
}

const DAY_MS = 86_400_000;
let lastRun: RetentionRun | null = null;
const lookedAt = new Map<string, number>(); // org → when this process last looked at it (the oldest go first)
const warned = new Map<string, number>(); // org and reason → when this process last alerted (at most once a day)

/** The hold in force now: the environment's value, its ids compared with the mapping rows. */
const currentHold = async (): Promise<RetentionHold> => {
  const parsed = readRetentionHold();
  return settleRetentionHold(parsed, parsed.malformed ? [] : await withSystemScope(SCOPE, (db) => repo.orgIdsMatching(db, [...parsed.orgs])));
};

/** For the admin status page (GET /admin/workspace-authority): the last run's counts and the hold. No ids of people. */
export async function closedOrgRetentionStatus() {
  const hold = await currentHold();
  return { retentionDays: CLOSED_RETENTION_DAYS, hold: { malformed: hold.malformed, orgIds: [...hold.orgs].sort(), unknownIds: hold.unknown }, lastRun };
}

/**
 * Test seams. `beforeDelete` runs after the core said "closed" and the evidence was found, before the deleting
 * transaction; `now` replaces the clock of the once-a-day alerts.
 */
export const retentionHooks: { beforeDelete?: (d: { orgId: string; workspaceId: string }) => void | Promise<void>; now?: () => number } = {};
/** Tests: forget which orgs were alerted about, when this process looked at which org, and what was logged about the hold. */
export const resetRetentionWarnings = () => {
  warned.clear();
  lookedAt.clear();
  resetHoldLog();
};

/** A warning line and an alert for one org and reason: at most once a day per server process (the counts say it every run). */
function warnDaily(code: string, d: { org_id: string; workspace_id: string }, message: string, more: Record<string, string> = {}) {
  const key = `${code}:${d.org_id}`;
  const at = (retentionHooks.now ?? Date.now)();
  const last = warned.get(key);
  if (last !== undefined && at - last < DAY_MS) return;
  warned.set(key, at);
  log.warn(message, { orgId: d.org_id, workspaceId: d.workspace_id, ...more });
  alert(code, { orgId: d.org_id, workspaceId: d.workspace_id, ...more });
}

/**
 * The core answered 404 for an org we hold as closed and due. Per the core's contract a 404 is an org that is alive
 * without this app (uninstalled, never installed) or an id it does not know; a closed org is answered 200 "closed".
 * So this is never a reason to delete: the content stays, read-only as it is. It is not kept unnoticed: an alert
 * (closed_org_not_visible, at most once a day per org) and the count on the admin status page say so, until the core
 * answers otherwise or an operator decides.
 */
function notVisible(d: Due, run: RetentionRun): void {
  run.keptNotVisible++;
  warnDaily('closed_org_not_visible', d, 'closed org: the core answers 404, content kept');
}

/** The strict read. Null (after `noAnswer`) when the core gave no usable answer. */
async function recheck(d: Seen, noAnswer: () => void): Promise<OrgRecheck | null> {
  try {
    const r = await recheckOrg(d.org_id);
    if (r.found && r.status === null) throw new Error('answer without a status the core has');
    // "Closed" with no kind we know says nothing about team or personal: never taken as a team org's answer.
    if (r.found && r.status === 'closed' && r.kind === null) throw new Error('answer without a kind the core has');
    return r;
  } catch (err) {
    noAnswer();
    log.warn('closed org: no usable answer from the core, content kept until the next run', { workspaceId: d.workspace_id, err: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/**
 * The core says "not closed" (r.status is a status it has, other than closed). True when that answer is older than the
 * row (its version is below the stored one; orgSync.ts would not apply it either): nothing is applied, the content is
 * kept, and an alert says that the core's version went backwards. Otherwise the status is applied (clock cleared).
 */
async function notClosed(d: Seen, r: OrgRecheck & { found: true }, run: RetentionRun): Promise<void> {
  if (r.org.version > 0 && d.org_version !== null && Number(d.org_version) > r.org.version) {
    run.keptStaleVersion++;
    warnDaily('closed_org_stale_version', d, 'closed org: the core says not closed with a version below the stored one, nothing applied, content kept');
    return;
  }
  run.notClosedAtCore++;
  await applyOrgRead(d.org_id, r.org);
  log.info('closed org: no longer closed at the core, content kept', { workspaceId: d.workspace_id, status: r.status });
}

/** Oldest-looked-at first, then the query's order; the first `cap`. Marks them as looked at now. */
function nextOf<T extends { org_id: string }>(rows: T[], cap: number, prefix = ''): T[] {
  const key = (r: T) => prefix + r.org_id;
  const out = rows
    .map((d, i) => ({ d, i }))
    .sort((a, b) => (lookedAt.get(key(a.d)) ?? 0) - (lookedAt.get(key(b.d)) ?? 0) || a.i - b.i)
    .slice(0, cap)
    .map((x) => x.d);
  let t = Date.now();
  for (const d of out) lookedAt.set(key(d), t++); // distinct times: the order within one run is kept for the next
  return out;
}

/**
 * Closed orgs without a clock (rows written before every way of closing started one). The core is asked first: a
 * status other than closed is applied (notClosed); closed or a 404 starts the clock. The clock ALWAYS starts at the
 * time of this run, never at an older closed_at of the core: such a row was never due before, so its content gets 30
 * days from the moment the job first sees it (time to set the hold). No usable answer: no clock in this run. Rows this
 * process tried longest ago go first, so rows that keep failing do not starve the others.
 */
async function startMissingClocks(run: RetentionRun): Promise<void> {
  const rows = await withSystemScope(SCOPE, (db) => repo.closedWithoutClock(db, 5000));
  for (const d of nextOf(rows, CLOCK_CAP, 'clock:')) {
    try {
      const r = await recheck(d, () => run.clockFailed++);
      if (!r) continue;
      if (r.found && r.status !== 'closed') {
        await notClosed(d, r, run);
        continue;
      }
      const start = now();
      if (await withSystemScope(SCOPE, (db) => repo.startClosedClock(db, d.org_id, start))) {
        run.clocksStarted++;
        log.info('closed org: retention clock started', { workspaceId: d.workspace_id, closedAt: start });
      }
    } catch (err) {
      run.clockFailed++;
      log.warn('closed org: starting the retention clock failed', { workspaceId: d.workspace_id, err: err instanceof Error ? err.message : String(err) });
    }
  }
}

/** Delete the content of workspaces whose org closed more than 30 days ago. Returns the workspace ids deleted. */
export async function runClosedOrgRetention(at = Date.now()): Promise<string[]> {
  if (!coreAuthority()) return [];
  const cutoff = new Date(at - CLOSED_RETENTION_DAYS * 86_400_000).toISOString();
  const run: RetentionRun = {
    at: new Date().toISOString(),
    due: 0,
    checked: 0,
    deleted: 0,
    keptHeld: 0,
    keptNotVisible: 0,
    keptPersonal: 0,
    keptShared: 0,
    keptByErasure: 0,
    keptCoreUnavailable: 0,
    keptStaleVersion: 0,
    notClosedAtCore: 0,
    waiting: 0,
    changedMeanwhile: 0,
    clocksStarted: 0,
    clockFailed: 0,
    failed: 0,
  };
  const done: string[] = [];
  try {
    const hold = await currentHold();
    await startMissingClocks(run);
    const all = await withSystemScope(SCOPE, (db) => repo.closedDue(db, cutoff, 5000));
    run.due = all.length;
    // Orgs that are kept stay due: those this process looked at longest ago go first, so none is starved.
    for (const d of nextOf(all, CHECK_CAP)) {
      if (done.length >= DELETE_CAP) break;
      run.checked++;
      try {
        if (await retainOne(d, cutoff, hold, run)) done.push(d.workspace_id);
      } catch (err) {
        run.failed++;
        log.warn('closed org retention failed', { workspaceId: d.workspace_id, err: err instanceof Error ? err.message : String(err) });
      }
    }
  } finally {
    run.deleted = done.length;
    lastRun = run;
  }
  // One line per run while anything is kept. A warning when somebody has to look: a 404, a personal org without
  // evidence or with other people's work in it, or a version that went backwards do not end by themselves.
  if (run.keptHeld + run.keptNotVisible + run.keptPersonal + run.keptShared + run.keptByErasure + run.keptCoreUnavailable + run.keptStaleVersion + run.clockFailed > 0) {
    const counts = { held: run.keptHeld, notVisible: run.keptNotVisible, personal: run.keptPersonal, shared: run.keptShared, byErasure: run.keptByErasure, staleVersion: run.keptStaleVersion, coreUnavailable: run.keptCoreUnavailable, clockFailed: run.clockFailed };
    if (run.keptNotVisible + run.keptPersonal + run.keptShared + run.keptByErasure + run.keptStaleVersion > 0) log.warn('closed org retention: content kept past its 30 days, needs a look', counts);
    else log.info('closed org retention: content kept past its 30 days', counts);
  }
  return done;
}

/**
 * A personal org's workspace is deleted only when it is its erased owner's alone. Someone else who is a member, has
 * a page or notebook shared with them, or has work in it (othersInWorkspace) keeps it: what happens to other
 * people's work in an erased person's workspace is not decided, so until it is, nothing deletes it. "Someone else"
 * is an account that still exists and is not on its way out through an account.deleted task of its own. Work left by
 * accounts already deleted cannot count here: the erased owner's own work looks the same.
 */
const othersIn = (db: Db, workspaceId: string) => othersInWorkspace(db, workspaceId, 'withDeletionTask', 'ignored');

/**
 * Kept and said so: counted on every run, alerted at most once a day (closed_personal_org_shared) with the first
 * reason found (member, share or work). No ids of people.
 */
function keptShared(d: Due, run: RetentionRun, reason: OthersReason) {
  run.keptShared++;
  warnDaily('closed_personal_org_shared', d, 'closed personal org: other people are in its workspace or have work in it, content kept', { reason });
}

/**
 * The mapping carries the mark the erasure left (personalOwnerDeleted 'erased'), and the erasure leaves it only on a
 * workspace it kept because someone else was in it, had a share in it or had work in it. The task's kept: entry may be
 * gone (the task was confirmed or closed, which forgets its entries), but what it stood for is not: those people's
 * work is still there, also once their accounts are deleted and it names the "Deleted user" stand-in. Never deleted
 * here, whoever is left. Counted with the workspaces an erasure keeps.
 */
function keptMarked(d: Due, run: RetentionRun) {
  run.keptByErasure++;
  warnDaily('closed_personal_org_kept_at_erasure', d, 'closed personal org: its erasure kept it for other people and left the mark, content kept');
}

function keptByErasure(d: Due, run: RetentionRun) {
  run.keptByErasure++;
  warnDaily('closed_personal_org_kept_by_erasure', d, 'closed personal org: kept by an account erasure that is not confirmed, content kept');
}

/** One due org. True when its workspace was deleted. */
async function retainOne(d: Due, cutoff: string, hold: RetentionHold, run: RetentionRun): Promise<boolean> {
  if (isHeld(hold, d.org_id)) {
    run.keptHeld++;
    return false;
  }
  const r = await recheck(d, () => run.keptCoreUnavailable++);
  if (!r) return false;
  if (!r.found) {
    notVisible(d, run);
    return false;
  }
  if (r.status !== 'closed') {
    await notClosed(d, r, run);
    return false;
  }
  let closedAt = d.closed_at;
  // A closed_at in the future (a fault at the core) counts as now: the clock never leaves the present, and the alert
  // says so, since each time the org comes due again the same answer would move it once more.
  const present = now();
  const future = !!r.closedAt && r.closedAt > present;
  if (future) warnDaily('closed_org_future_closed_at', d, 'closed org: the core reports a closed_at in the future, counted as now');
  const later = future ? present : r.closedAt;
  if (later && later > closedAt) {
    // Only ever later: an earlier time from the core does not shorten the 30 days already counted from ours.
    if (!(await withSystemScope(SCOPE, (db) => repo.moveClosedAtLater(db, d.org_id, closedAt, later)))) {
      run.changedMeanwhile++;
      return false;
    }
    closedAt = later;
    if (closedAt > cutoff) {
      run.waiting++;
      log.info('closed org: the core reports a later closing time, clock moved', { workspaceId: d.workspace_id, closedAt });
      return false;
    }
  }
  // Personal when either side says so: a mapping row written without a kind says "team" (the column's default).
  const personal = d.kind === 'personal' || r.org.kind === 'personal';
  const evidence = personal ? await withSystemScope(SCOPE, (db) => personalOwnerDeleted(db, d.org_id, d.workspace_id)) : null;
  if (personal && !evidence) {
    run.keptPersonal++;
    warnDaily('closed_personal_org_kept', d, 'closed personal org: no record that its owner was deleted, content kept');
    return false;
  }
  // The erasure itself kept this workspace and its task is not confirmed (a kept: entry): it stays until that entry
  // goes. What the erasure saw (work that names the "Deleted user" stand-in, an owner nothing names) is not visible here.
  if (personal && (await withSystemScope(SCOPE, (db) => orgKeptByTask(db, d.org_id)))) {
    keptByErasure(d, run);
    return false;
  }
  // Only the erasure's mark is left as evidence. The erasure leaves it on a workspace it kept for other people, and
  // whose work that was cannot be told any more once they have deleted their accounts too: the mark never deletes.
  if (evidence === 'erased') {
    keptMarked(d, run);
    return false;
  }
  // The owner's erasure is on record, but the workspace is not theirs alone: nothing here deletes other people's work.
  const others = personal ? await withSystemScope(SCOPE, (db) => othersIn(db, d.workspace_id)) : null;
  if (others) {
    keptShared(d, run, others);
    return false;
  }
  await retentionHooks.beforeDelete?.({ orgId: d.org_id, workspaceId: d.workspace_id });

  const out = await withOrgScope(d.workspace_id, (db) =>
    inTx(db, async (tx) => {
      // First statement: the row as decided on, or nothing happens (reopened or re-clocked since the check).
      if (!(await repo.claimClosedDue(tx, d.org_id, d.workspace_id, closedAt, cutoff))) return null;
      // Still a task on record that names the owner, and no mark: an erasure that ran since the check and kept the
      // workspace for other people has marked it, and a marked workspace is never deleted here.
      if (personal && (await personalOwnerDeleted(tx, d.org_id, d.workspace_id)) !== 'task') return null;
      // Asked again where the deletion happens: someone let in, or work saved, since the check above.
      if (personal && (await orgKeptByTask(tx, d.org_id))) return { byErasure: true };
      const since = personal ? await othersIn(tx, d.workspace_id) : null;
      if (since) return { shared: since };
      const members = await wsRepo.memberIds(tx, d.workspace_id);
      const templateFiles = await templateFilePaths(tx, await wsRepo.templateIdsIn(tx, d.workspace_id));
      // A file that a page outside this workspace still shows stays; all stay when that can't be found out
      // (server/data/files/workspaceFiles.ts).
      const held = await holdWorkspaceFiles(tx, [d.workspace_id]);
      await wsRepo.deleteWorkspace(tx, d.workspace_id);
      const gone = [...held.templateFiles, ...(await settleHeldFiles(tx, held.files, held.pageIds, 'closed org', held.budget)).removed];
      return { members, files: [...templateFiles, ...gone.map((f) => path.join(FILES_DIR, f.id + f.ext))] };
    }),
  );
  if (out?.byErasure) {
    keptByErasure(d, run);
    return false;
  }
  if (out?.shared) {
    keptShared(d, run, out.shared);
    return false;
  }
  if (!out?.files || !out.members) {
    run.changedMeanwhile++;
    log.info('closed org: changed since the check, nothing deleted', { workspaceId: d.workspace_id });
    return false;
  }
  // A personal org gets no marker: the account erasure leaves none either, and it would keep the org id for good.
  if (!personal) await withSystemScope(SCOPE, (db) => repo.ignoreOrg(db, d.org_id, 'closed_content_deleted', now()));
  removeFiles(out.files);
  void sweepSoon();
  accessChanged();
  if (out.members.length) publish({ type: 'workspaces' }, { userIds: out.members });
  lookedAt.delete(d.org_id);
  log.info('closed org: workspace content deleted', { workspaceId: d.workspace_id, closedAt, kind: personal ? 'personal' : 'team' });
  return true;
}

/** Hourly; each tick checks the flag. Returns a stop function. */
export function startClosedOrgRetention(everyMs = 3600_000): () => void {
  const tick = () => void runClosedOrgRetention().catch(() => undefined);
  const first = setTimeout(tick, 60_000);
  first.unref();
  const t = setInterval(tick, everyMs);
  t.unref();
  return () => {
    clearTimeout(first);
    clearInterval(t);
  };
}
