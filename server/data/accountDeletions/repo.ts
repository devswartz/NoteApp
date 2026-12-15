// Core account erasure tasks (migration 044; server/identity/accountErasure.ts; docs/design/core-account-erasure.md)
// and the purge of what Notivelo keeps about a core `sub` outside the user row (mirrors, logs, sessions, feed rows).
import { all, column, first, run } from '../../platform/db/index.ts';
import type { Db } from '../db.ts';

export type DeletionStatus = 'open' | 'erased' | 'confirmed' | 'closed' | 'failed';

export interface DeletionRow {
  deletion_id: string;
  sub: string | null;
  status: DeletionStatus;
  result: 'erased' | 'no_data' | null;
  counts: string | null;
  deleted_at: string | null;
  erase_by: string | null;
  source: string;
  attempts: number;
  next_attempt_at: string | null;
  last_error: string | null;
  received_at: string;
  erased_at: string | null;
  confirmed_at: string | null;
}

/** Record a task (idempotent on the deletion id). True when it is new. */
export async function insertDeletion(
  exec: Db,
  t: { id: string; sub: string; deletedAt: string | null; eraseBy: string | null; source: 'webhook' | 'poll' },
  ts: string,
): Promise<boolean> {
  const n = await run(
    exec,
    `INSERT INTO core_account_deletions (deletion_id, sub, status, deleted_at, erase_by, source, attempts, received_at)
     VALUES (?, ?, 'open', ?, ?, ?, 0, ?) ON CONFLICT DO NOTHING`,
    [t.id, t.sub, t.deletedAt, t.eraseBy, t.source, ts],
  );
  return n > 0;
}

export const deletion = (exec: Db, id: string) => first<DeletionRow>(exec, 'SELECT * FROM core_account_deletions WHERE deletion_id = ?', [id]);

/**
 * The core still lists `id` as open although we hold it as confirmed or closed (our confirm's answer was lost, or a
 * task was re-opened): send the stored confirm again (a replay is answered the same way). `sub` comes back from the list.
 */
export async function reopenForConfirm(exec: Db, id: string, sub: string, ts: string): Promise<boolean> {
  const n = await run(
    exec,
    `UPDATE core_account_deletions SET status = CASE WHEN result IS NULL THEN 'open' ELSE 'erased' END, sub = ?, attempts = 0,
       next_attempt_at = NULL, last_error = ?
     WHERE deletion_id = ? AND status IN ('confirmed', 'closed')`,
    [sub, `listed open again at ${ts}`, id],
  );
  return n > 0;
}

/** Tasks to work on now: open (erase) and erased (confirm) whose retry time has come. Oldest first. */
export const dueDeletions = (exec: Db, nowIso: string, limit: number) =>
  all<DeletionRow>(
    exec,
    `SELECT * FROM core_account_deletions WHERE status IN ('open', 'erased') AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
     ORDER BY received_at, deletion_id LIMIT ?`,
    [nowIso, limit],
  );

/** The erasure committed: same transaction as the erasure itself, so a crash never leaves "erased but open". */
export const markErased = (exec: Db, id: string, result: 'erased' | 'no_data', counts: Record<string, number> | null, ts: string) =>
  run(
    exec,
    `UPDATE core_account_deletions SET status = 'erased', result = ?, counts = ?, erased_at = ?, attempts = 0, next_attempt_at = NULL, last_error = NULL
     WHERE deletion_id = ? AND status = 'open'`,
    [result, counts ? JSON.stringify(counts) : null, ts, id],
  );

/** Final counts of an erased task (before its confirm). */
export const setDeletionCounts = (exec: Db, id: string, counts: Record<string, number>) =>
  run(exec, "UPDATE core_account_deletions SET counts = ? WHERE deletion_id = ? AND status = 'erased' AND result = 'erased'", [JSON.stringify(counts), id]);

/** A terminal answer from the core. confirmed / closed forget the sub; failed keeps it for the operator. */
export const finishDeletion = (exec: Db, id: string, status: 'confirmed' | 'closed' | 'failed', ts: string, error: string | null) =>
  run(
    exec,
    `UPDATE core_account_deletions SET status = ?, confirmed_at = CASE WHEN ? = 'confirmed' THEN ? ELSE confirmed_at END,
       sub = CASE WHEN ? = 'failed' THEN sub ELSE NULL END, next_attempt_at = NULL, last_error = ?
     WHERE deletion_id = ?`,
    [status, status, ts, status, error, id],
  );

/** Try again at `next` (status unchanged). */
export const retryDeletion = (exec: Db, id: string, attempts: number, next: string, error: string) =>
  run(exec, 'UPDATE core_account_deletions SET attempts = ?, next_attempt_at = ?, last_error = ? WHERE deletion_id = ?', [attempts, next, error, id]);

export const deletionCounts = (exec: Db) => all<{ status: string; n: number }>(exec, 'SELECT status, COUNT(*) AS n FROM core_account_deletions GROUP BY status');

// ── What Notivelo holds for a sub ──

/** Every local account tied to the sub: linked by external_sub, or imported with id = sub (v1.1 import). */
export const usersForSub = (exec: Db, sub: string) =>
  column<string>(exec, "SELECT id FROM users WHERE (external_sub = ? OR id = ?) AND id <> 'deleted-user'", [sub, sub]);

/** Personal-org workspaces the sub is (or was) the member of, from the org map and the membership mirror. */
export const personalOrgsOf = (exec: Db, sub: string, userIds: string[]) =>
  all<{ org_id: string; workspace_id: string }>(
    exec,
    `SELECT DISTINCT o.org_id, o.workspace_id FROM org_workspaces o
     WHERE o.kind = 'personal' AND (
       o.org_id IN (SELECT org_id FROM core_memberships WHERE sub = ?)
       ${userIds.length ? `OR o.workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id IN (${userIds.map(() => '?').join(',')}))` : ''}
     )`,
    [sub, ...userIds],
  );

/** Another account still uses the workspace (then it is not the erased user's alone and is never deleted here). */
export const otherMemberIn = async (exec: Db, workspaceId: string, userIds: string[]) =>
  !!(await first(
    exec,
    `SELECT 1 AS x FROM workspace_members WHERE workspace_id = ? ${userIds.length ? `AND user_id NOT IN (${userIds.map(() => '?').join(',')})` : ''} LIMIT 1`,
    [workspaceId, ...userIds],
  ));

/**
 * The sub's rows outside the user row (which deleteAccount removes, with its cascades): the membership mirror and its
 * sweep bookkeeping, revocations, sessions, the core write log, shadow mismatches, the frozen pre-core members, the
 * webhook inbox rows about the sub, and (for the erased personal orgs) the org's cached entitlements, ignored marker
 * and processed inbox rows. Returns how many rows went, per class. Idempotent.
 */
export async function purgeSub(exec: Db, sub: string, userIds: string[], orgs: string[]): Promise<Record<string, number>> {
  // No placeholder value for "no user": Postgres rejects a NUL byte in text, so the user-id clauses are left out.
  const ph = userIds.length ? userIds.map(() => '?').join(',') : null;
  const oph = orgs.length ? orgs.map(() => '?').join(',') : null;
  const out: Record<string, number> = {};
  out.core_memberships = await run(exec, 'DELETE FROM core_memberships WHERE sub = ?', [sub]);
  if (oph) out.core_memberships += await run(exec, `DELETE FROM core_memberships WHERE org_id IN (${oph})`, orgs);
  out.core_membership_syncs = await run(exec, 'DELETE FROM core_membership_syncs WHERE sub = ?', [sub]);
  out.core_revocations = await run(exec, 'DELETE FROM core_revocations WHERE sub = ?', [sub]);
  out.bff_sessions = await run(exec, 'DELETE FROM bff_sessions WHERE core_sub = ?', [sub]);
  // The write log is evidence that writes went through the core: the row stays, the sub goes.
  out.core_write_log = await run(exec, 'UPDATE core_write_log SET target_sub = NULL WHERE target_sub = ?', [sub]);
  out.authority_mismatches = ph
    ? await run(exec, `DELETE FROM workspace_authority_mismatches WHERE sub = ? OR user_id IN (${ph})`, [sub, ...userIds])
    : await run(exec, 'DELETE FROM workspace_authority_mismatches WHERE sub = ?', [sub]);
  out.pre_core_members = ph ? await run(exec, `DELETE FROM workspace_members_pre_core WHERE user_id IN (${ph})`, userIds) : 0;
  out.webhook_events = await run(exec, 'DELETE FROM core_webhook_events WHERE subject = ?', [sub]);
  if (oph) {
    out.webhook_events += await run(exec, `DELETE FROM core_webhook_events WHERE (org_id IN (${oph}) OR subject IN (${oph})) AND (status IS NULL OR status <> 'received')`, [...orgs, ...orgs]);
    out.org_entitlements = await run(exec, `DELETE FROM core_entitlements WHERE org_id IN (${oph})`, orgs);
    await run(exec, `DELETE FROM core_ignored_orgs WHERE org_id IN (${oph})`, orgs);
    // The map row cascades with the workspace; a map whose workspace stayed (someone else still in it) stays too.
  }
  return out;
}

/** Feed and metrics rows keyed by the user id with no foreign key (written by triggers during the deletion itself). */
export async function purgeUserLeftovers(exec: Db, userIds: string[], userHashes: string[]): Promise<void> {
  if (userIds.length) await run(exec, `DELETE FROM feed_access WHERE user_id IN (${userIds.map(() => '?').join(',')})`, userIds);
  if (userHashes.length) await run(exec, `DELETE FROM user_activity_days WHERE user_hash IN (${userHashes.map(() => '?').join(',')})`, userHashes);
}
