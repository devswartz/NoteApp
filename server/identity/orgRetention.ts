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
//      "closed" lets the deletion go on. Another status is applied (the clock is cleared with it); a later closed_at
//      moves the clock (never an earlier one); a 404 keeps the content (notVisible below); no answer, an error or an
//      answer without a status keeps it until the next run;
//   3. a personal org needs stored evidence that its owner's account was deleted
//      (data/accountDeletions/repo.ts personalOwnerDeleted); without it the content is kept and reported;
//   4. the deleting transaction first claims the row: still closed, same closed_at, still due (and, for a personal org,
//      the evidence again). An org reopened since step 2 is left alone.
// Off unless WORKSPACE_AUTHORITY=core. Runs hourly (and 1 minute after start).
import path from 'node:path';
import { FILES_DIR } from '../config.ts';
import { now } from '../db.ts';
import { inTx } from '../platform/db/index.ts';
import { withOrgScope, withSystemScope } from '../data/db.ts';
import * as repo from '../data/coreAuthority/repo.ts';
import { personalOwnerDeleted } from '../data/accountDeletions/repo.ts';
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
import { isHeld, retentionHold, type RetentionHold } from './retentionHold.ts';
import { alert } from './serviceToken.ts';
import { sweepSoon } from '../storage/files.ts';

export const CLOSED_RETENTION_DAYS = 30;
/** Most orgs looked at per run (each costs one read at the core), and most workspaces deleted per run. */
const CHECK_CAP = 200;
const DELETE_CAP = 50;
const SCOPE = 'core retention';

type Due = { org_id: string; workspace_id: string; closed_at: string; kind: string | null };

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
  /** Kept: a personal org without stored evidence that its owner's account was deleted. */
  keptPersonal: number;
  /** Kept until the next run: the core gave no usable answer. */
  keptCoreUnavailable: number;
  /** The core no longer reports the org closed: its status was applied and the clock cleared. */
  notClosedAtCore: number;
  /** The core reports a later closed_at: the clock was moved, the org is not due yet. */
  waiting: number;
  /** The row changed between the check and the deletion (reopened, or its clock moved): nothing deleted. */
  changedMeanwhile: number;
  /** Closed orgs that had no clock and got one in this run. */
  clocksStarted: number;
  failed: number;
}

let lastRun: RetentionRun | null = null;
const lookedAt = new Map<string, number>(); // org → when this process last looked at it (the oldest go first)
const warned = new Set<string>(); // one warning per org and reason per process

/** For the admin status page (GET /admin/workspace-authority): the last run's counts and the hold. No ids of people. */
export function closedOrgRetentionStatus() {
  const hold = retentionHold();
  return { retentionDays: CLOSED_RETENTION_DAYS, hold: { malformed: hold.malformed, orgIds: [...hold.orgs].sort() }, lastRun };
}

/** Test seams: `beforeDelete` runs after the core said "closed" and before the deleting transaction. */
export const retentionHooks: { beforeDelete?: (d: { orgId: string; workspaceId: string }) => void | Promise<void> } = {};
/** Tests: forget which orgs were warned about in this process. */
export const resetRetentionWarnings = () => warned.clear();

function warnOnce(code: string, d: { org_id: string; workspace_id: string }, message: string) {
  const key = `${code}:${d.org_id}`;
  if (warned.has(key)) return;
  warned.add(key);
  log.warn(message, { orgId: d.org_id, workspaceId: d.workspace_id });
  alert(code, { orgId: d.org_id, workspaceId: d.workspace_id });
}

/**
 * The core answered 404 for an org we hold as closed and due. Per the core's contract a 404 is an org that is alive
 * without this app (uninstalled, never installed) or an id it does not know; a closed org is answered 200 "closed".
 * So this is never a reason to delete: the content stays, read-only as it is. It is not kept unnoticed: an alert
 * (closed_org_not_visible, once per org and process) and the count on the admin status page say so on every run,
 * until the core answers otherwise or an operator decides.
 */
function notVisible(d: Due, run: RetentionRun): void {
  run.keptNotVisible++;
  warnOnce('closed_org_not_visible', d, 'closed org: the core answers 404, content kept');
}

async function recheck(d: { org_id: string; workspace_id: string }, run: RetentionRun): Promise<OrgRecheck | null> {
  try {
    const r = await recheckOrg(d.org_id);
    if (r.found && r.status === null) throw new Error('answer without a status');
    return r;
  } catch (err) {
    run.keptCoreUnavailable++;
    log.warn('closed org: no usable answer from the core, content kept until the next run', { workspaceId: d.workspace_id, err: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/**
 * Closed orgs without a clock (rows written before every way of closing started one). The core is asked: closed →
 * the clock starts at its closed_at, or now when it gives none (never a guessed earlier time); another status is
 * applied; a 404 starts the clock now, so that the org reaches notVisible() when due instead of staying unseen.
 */
async function startMissingClocks(run: RetentionRun): Promise<void> {
  for (const d of await withSystemScope(SCOPE, (db) => repo.closedWithoutClock(db, DELETE_CAP))) {
    const r = await recheck(d, run);
    if (!r) continue;
    if (r.found && r.status !== 'closed') {
      run.notClosedAtCore++;
      await applyOrgRead(d.org_id, r.org);
      continue;
    }
    const fromCore = r.found && r.closedAt ? r.closedAt : null;
    const start = fromCore ?? now();
    if (await withSystemScope(SCOPE, (db) => repo.startClosedClock(db, d.org_id, start))) {
      run.clocksStarted++;
      log.info('closed org: retention clock started', { workspaceId: d.workspace_id, closedAt: start, from: fromCore ? 'core' : 'now' });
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
    keptCoreUnavailable: 0,
    notClosedAtCore: 0,
    waiting: 0,
    changedMeanwhile: 0,
    clocksStarted: 0,
    failed: 0,
  };
  const done: string[] = [];
  const hold = retentionHold();
  try {
    await startMissingClocks(run);
    const all = await withSystemScope(SCOPE, (db) => repo.closedDue(db, cutoff, 5000));
    run.due = all.length;
    // Orgs that are kept stay due: those this process looked at longest ago go first, so none is starved.
    const due = all
      .map((d, i) => ({ d, i }))
      .sort((a, b) => (lookedAt.get(a.d.org_id) ?? 0) - (lookedAt.get(b.d.org_id) ?? 0) || a.i - b.i)
      .slice(0, CHECK_CAP);
    for (const { d } of due) {
      if (done.length >= DELETE_CAP) break;
      run.checked++;
      lookedAt.set(d.org_id, Date.now());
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
  if (run.keptHeld + run.keptNotVisible + run.keptPersonal + run.keptCoreUnavailable > 0)
    log.info('closed org retention: content kept past its 30 days', { held: run.keptHeld, notVisible: run.keptNotVisible, personal: run.keptPersonal, coreUnavailable: run.keptCoreUnavailable });
  return done;
}

/** One due org. True when its workspace was deleted. */
async function retainOne(d: Due, cutoff: string, hold: RetentionHold, run: RetentionRun): Promise<boolean> {
  if (isHeld(hold, d.org_id)) {
    run.keptHeld++;
    return false;
  }
  const r = await recheck(d, run);
  if (!r) return false;
  if (!r.found) {
    notVisible(d, run);
    return false;
  }
  if (r.status !== 'closed') {
    run.notClosedAtCore++;
    await applyOrgRead(d.org_id, r.org);
    log.info('closed org: no longer closed at the core, content kept', { workspaceId: d.workspace_id, status: r.status });
    return false;
  }
  let closedAt = d.closed_at;
  const later = r.closedAt;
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
  const personal = d.kind === 'personal';
  if (personal && !(await withSystemScope(SCOPE, (db) => personalOwnerDeleted(db, d.org_id, d.workspace_id)))) {
    run.keptPersonal++;
    warnOnce('closed_personal_org_kept', d, 'closed personal org: no record that its owner was deleted, content kept');
    return false;
  }
  await retentionHooks.beforeDelete?.({ orgId: d.org_id, workspaceId: d.workspace_id });

  const out = await withOrgScope(d.workspace_id, (db) =>
    inTx(db, async (tx) => {
      // First statement: the row as decided on, or nothing happens (reopened or re-clocked since the check).
      if (!(await repo.claimClosedDue(tx, d.org_id, d.workspace_id, closedAt, cutoff))) return null;
      if (personal && !(await personalOwnerDeleted(tx, d.org_id, d.workspace_id))) return null;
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
  if (!out) {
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
