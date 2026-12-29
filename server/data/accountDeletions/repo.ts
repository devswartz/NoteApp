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
  /**
   * Migration 045: JSON array of org ids to look at (former_member_ids keys, personal orgs found before erasing).
   * Entries that start with "owned:" are not org ids to look at: they name the personal orgs found to be the sub's own
   * before anything was erased (ownedOrgIdsOf).
   */
  org_ids: string | null;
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

const OWNED = 'owned:';

/** Every string stored on the task (JSON array text; anything else reads as none). */
function storedIds(row: Pick<DeletionRow, 'org_ids'> | undefined): string[] {
  if (!row?.org_ids) return [];
  try {
    const v = JSON.parse(row.org_ids) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** The task's stored org ids to look at (without the "owned:" entries). */
export const orgIdsOf = (row: Pick<DeletionRow, 'org_ids'> | undefined): string[] => storedIds(row).filter((x) => !x.startsWith(OWNED));

/**
 * The personal orgs recorded on the task as the sub's own. Stored in the same JSON array as "owned:<org id>", so no
 * new column is needed, and a server from before this (a rollback) reads such an entry as an org id that matches
 * nothing and keeps it when it adds ids.
 */
export const ownedOrgIdsOf = (row: Pick<DeletionRow, 'org_ids'> | undefined): string[] =>
  storedIds(row)
    .filter((x) => x.startsWith(OWNED))
    .map((x) => x.slice(OWNED.length));

/**
 * Add org ids to an open task (the event's former_member_ids keys, or the personal orgs found before erasing). Only
 * while the task is open: once erased, nothing more is erased. Returns the stored list.
 */
export async function addOrgIds(exec: Db, id: string, orgIds: string[]): Promise<string[]> {
  return (await addStored(exec, id, orgIds.filter((x) => !x.startsWith(OWNED)))).filter((x) => !x.startsWith(OWNED));
}

/**
 * Record personal orgs as the sub's own on an open task, before its accounts are deleted. personalOrgsOwnedBy reads
 * who created the workspace, and a deleted account no longer shows as the creator: a sub with two accounts whose
 * erasure stops after the first one would, on the next attempt, no longer be found to own the org, and a workspace
 * kept for someone else would get no mark. Returns every org recorded as owned.
 */
export async function addOwnedOrgIds(exec: Db, id: string, orgIds: string[]): Promise<string[]> {
  const all = await addStored(exec, id, orgIds.map((x) => OWNED + x));
  return all.filter((x) => x.startsWith(OWNED)).map((x) => x.slice(OWNED.length));
}

async function addStored(exec: Db, id: string, entries: string[]): Promise<string[]> {
  const row = await first<Pick<DeletionRow, 'org_ids' | 'status'>>(exec, 'SELECT org_ids, status FROM core_account_deletions WHERE deletion_id = ?', [id]);
  if (!row) return [];
  const have = storedIds(row);
  if (row.status !== 'open') return have;
  const next = [...new Set([...have, ...entries])].sort();
  if (next.length !== have.length) await run(exec, "UPDATE core_account_deletions SET org_ids = ? WHERE deletion_id = ? AND status = 'open'", [JSON.stringify(next), id]);
  return next;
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
       sub = CASE WHEN ? = 'failed' THEN sub ELSE NULL END, org_ids = CASE WHEN ? = 'failed' THEN org_ids ELSE NULL END,
       next_attempt_at = NULL, last_error = ?
     WHERE deletion_id = ?`,
    [status, status, ts, status, status, error, id],
  );

/** Try again at `next` (status unchanged). */
export const retryDeletion = (exec: Db, id: string, attempts: number, next: string, error: string) =>
  run(exec, 'UPDATE core_account_deletions SET attempts = ?, next_attempt_at = ?, last_error = ? WHERE deletion_id = ?', [attempts, next, error, id]);

export const deletionCounts = (exec: Db) => all<{ status: string; n: number }>(exec, 'SELECT status, COUNT(*) AS n FROM core_account_deletions GROUP BY status');

// ── What Notivelo holds for a sub ──

/** Every local account tied to the sub: linked by external_sub, or imported with id = sub (v1.1 import). */
export const usersForSub = (exec: Db, sub: string) =>
  column<string>(exec, "SELECT id FROM users WHERE (external_sub = ? OR id = ?) AND id <> 'deleted-user'", [sub, sub]);

/**
 * The closed-org retention job's question for a personal org (server/identity/orgRetention.ts): do stored rows show
 * that the owner's account was deleted? Read only; the erasure itself never asks this.
 *
 * `task`: an account.deleted is on record (core_account_deletions still holds its sub) for the org's owner: the sub is
 * an owner in the membership mirror, or it belongs to the local account that created the workspace Notivelo made for
 * this personal org (mapped_by personal_new: created by its owner). Not for a sub the erasure would leave this org
 * alone for (personalOrgsOfOthers below: the mirror names another sub as owner, or another living account created the
 * workspace): a task still waiting, for an account that was only let in, is not the owner's.
 *
 * `erased`: no such row (a confirmed or closed task forgets its sub and org ids, and the erasure purges the mirror),
 * but the mapping carries the mark the erasure itself left (mapped_by personal_erased, markErasedOwner below): an
 * account.deleted for the org's owner was carried out here and kept the workspace because someone else was in it.
 * Not when a live account is still tied to an owner of the org (owner by role in the mirror, any letter case).
 *
 * null: neither, also when nothing says who the owner is. A deleted creator (the "Deleted user" stand-in) is not
 * proof: an account deleted only here, with no account.deleted from the core, leaves the same trace, and its owner may
 * sign in again. Workspaces an erasure kept before the mark existed have none and are kept too.
 *
 * Only for a row of kind personal: a personal org whose row says team (the core's read says personal) has no evidence.
 */
export const ERASED_MARK = 'personal_erased';
export async function personalOwnerDeleted(exec: Db, orgId: string, workspaceId: string): Promise<'task' | 'erased' | null> {
  const ws = await first<{ created_by: string | null; mapped_by: string | null }>(
    exec,
    "SELECT w.created_by, o.mapped_by FROM org_workspaces o JOIN workspaces w ON w.id = o.workspace_id WHERE o.org_id = ? AND o.workspace_id = ? AND o.kind = 'personal'",
    [orgId, workspaceId],
  );
  if (!ws) return null;
  const made = ws.mapped_by === 'personal_new';
  const owners = await column<string>(exec, "SELECT sub FROM core_memberships WHERE org_id = ? AND lower(org_role) = 'owner'", [orgId]);
  for (const sub of await column<string>(exec, 'SELECT sub FROM core_account_deletions WHERE sub IS NOT NULL ORDER BY deletion_id', [])) {
    // The erasure's own rule first: an org it would leave alone for this sub as someone else's is no evidence either.
    if ((await personalOrgsOfOthers(exec, sub, [orgId])).length) continue;
    if (owners.includes(sub)) return 'task';
    if (made && ws.created_by && ws.created_by !== 'deleted-user' && (await usersForSub(exec, sub)).includes(ws.created_by)) return 'task';
  }
  if (ws.mapped_by !== ERASED_MARK) return null;
  if (owners.length) {
    const ph = owners.map(() => '?').join(',');
    if (await first(exec, `SELECT 1 AS x FROM users WHERE (external_sub IN (${ph}) OR id IN (${ph})) AND id <> 'deleted-user' LIMIT 1`, [...owners, ...owners])) return null;
  }
  return 'erased';
}

/**
 * The personal orgs among `orgIds` that the sub OWNS (personalOrgsOf also returns personal orgs it is only a member
 * of): the mirror names the sub as owner, or the workspace is one Notivelo made for the org (or already carries the
 * mark) and one of the sub's accounts created it. Read before the accounts are deleted.
 */
export const personalOrgsOwnedBy = async (exec: Db, sub: string, userIds: string[], orgIds: string[]) => {
  if (!orgIds.length) return [];
  const u = userIds.map(() => '?').join(',');
  return column<string>(
    exec,
    `SELECT o.org_id FROM org_workspaces o
     WHERE o.kind = 'personal' AND o.org_id IN (${orgIds.map(() => '?').join(',')}) AND (
       o.org_id IN (SELECT org_id FROM core_memberships WHERE sub = ? AND lower(org_role) = 'owner')
       ${userIds.length ? `OR (o.mapped_by IN ('personal_new', '${ERASED_MARK}') AND o.workspace_id IN (SELECT id FROM workspaces WHERE created_by IN (${u})))` : ''}
     ) ORDER BY o.org_id`,
    [...orgIds, sub, ...userIds],
  );
};

/**
 * The personal orgs among `orgIds` that stored rows show to be SOMEONE ELSE'S. personalOrgsOf finds every personal org
 * the sub had to do with, also one it was a member or guest of; these are taken out of the erasure, so that an org the
 * core closed although its owner still exists does not lose the owner's workspace when its last guest is erased.
 *   1. The mirror names another sub as owner. An ended membership keeps its role, so this holds after the core's
 *      membership.removed for the owner too; the role is compared in any letter case.
 *   2. The mirror does not name the sub as owner, and the workspace was created by an account that still exists and
 *      is not one of the sub's. (Where the mirror does name the sub as the owner, the core's statement wins over who
 *      created the workspace.)
 * Everything else stays in the erasure, also an org nothing names an owner for: it may be the sub's own, and an
 * erasure must not answer "erased" while the person's workspace stays. The sub's accounts are read from the users
 * table, not passed in: a resumed run, after some of them are gone, gives the same answer (their workspaces then name
 * the "Deleted user" stand-in as creator, which is nobody else's account either).
 */
export const personalOrgsOfOthers = async (exec: Db, sub: string, orgIds: string[]) => {
  if (!orgIds.length) return [];
  return column<string>(
    exec,
    `SELECT o.org_id FROM org_workspaces o JOIN workspaces w ON w.id = o.workspace_id
     WHERE o.kind = 'personal' AND o.org_id IN (${orgIds.map(() => '?').join(',')}) AND (
       EXISTS (SELECT 1 FROM core_memberships m WHERE m.org_id = o.org_id AND m.sub <> ? AND lower(m.org_role) = 'owner')
       OR (NOT EXISTS (SELECT 1 FROM core_memberships m WHERE m.org_id = o.org_id AND m.sub = ? AND lower(m.org_role) = 'owner')
         AND EXISTS (SELECT 1 FROM users x WHERE x.id = w.created_by AND x.id <> 'deleted-user' AND x.id <> ?
                       AND (x.external_sub IS NULL OR x.external_sub <> ?)))
     ) ORDER BY o.org_id`,
    [...orgIds, sub, sub, sub, sub],
  );
};

/**
 * The local accounts of every sub with an account.deleted task that still names it (open, erased or failed; a
 * confirmed or closed task has forgotten its sub). To the closed-org job these are the accounts on their way out:
 * what they left in a personal workspace is not "someone else's" (othersInWorkspace below).
 */
export const accountsWithDeletionTask = (exec: Db) => column<string>(exec, `${WITH_DELETION_TASK} ORDER BY id`, []);
const WITH_DELETION_TASK = `SELECT id FROM users WHERE id <> 'deleted-user' AND (
       external_sub IN (SELECT sub FROM core_account_deletions WHERE sub IS NOT NULL)
       OR id IN (SELECT sub FROM core_account_deletions WHERE sub IS NOT NULL))`;

export type OthersReason = 'member' | 'share' | 'work';
/** Whose accounts are "mine" to othersInWorkspace: a list of account ids, or every account with a deletion task. */
export type Mine = string[] | 'withDeletionTask';

/**
 * Is anyone but `mine` in the workspace, or has a live share in it, or has work in it? Asked before a personal
 * workspace is deleted for its erased owner: what other people have there is not the owner's to take with them, so
 * the workspace is kept (docs/design/core-org-authority.md, "Closed orgs"). Returns the first reason found, null when
 * nothing shows anyone else. Read only; one existence query per source, each for this one workspace.
 *
 *   member  workspace_members
 *   share   page_shares, notebook_shares, notebook_grants to a user
 *   work    tasks made or completed; files (also those a page elsewhere still shows, from_workspace_id); templates
 *           made; notebooks made; comment threads and comments; pages made or last edited; page versions; whose
 *           editor wrote into a page (page_clients: partial, only written while that person's catch-up is on, and
 *           pruned); Flow graphs, their nodes, edges and revisions (not the authorless "base" revision written when
 *           a graph's history began). The sources that find the workspace by an index are asked first.
 *
 * Not read: being assigned a task, the activity log, tags, a saved task view shared with the workspace, who resolved
 * a thread, locked a page or put something in the Trash, reminders, public links, webhook subscriptions, invitations
 * not yet accepted, and what the suite apps (Docs, Sheets, Slides, Files) keep in their own databases.
 *
 * `mine` is a list of account ids or 'withDeletionTask' (accountsWithDeletionTask, asked as a sub-query so that the
 * number of such accounts is not bound by the number of parameters a statement may have).
 *
 * `gone` says what work left by an account that no longer exists counts as. Such work names the "Deleted user"
 * stand-in, or nobody (page versions and Flow rows lose their author):
 *   'ignored'  only accounts that still exist count. The closed-org job: once the erased owner's accounts are gone
 *              their own work looks the same, and counting it would keep every such workspace for good.
 *   'counts'   it is someone else's. For a caller that asks while the owner's accounts still exist.
 * Trashed pages, notebooks and tasks count like any other: they are still stored.
 */
export async function othersInWorkspace(exec: Db, workspaceId: string, mine: Mine, gone: 'ignored' | 'counts'): Promise<OthersReason | null> {
  const ask = async (build: (w: () => string, other: (col: string, nullIsGone?: boolean) => string) => string) => {
    const params: unknown[] = [];
    const w = () => {
      params.push(workspaceId);
      return '?';
    };
    // `nullIsGone`: a column the deletion of its account empties (ON DELETE SET NULL), so NULL is a former author.
    const other = (col: string, nullIsGone = false) => {
      // "IS NOT NULL" first: NOT IN over an empty sub-query is true for NULL too, and NULL is never "someone".
      let notMine = `${col} IS NOT NULL`;
      if (mine === 'withDeletionTask') notMine += ` AND ${col} NOT IN (${WITH_DELETION_TASK})`;
      else if (mine.length) notMine += ` AND ${col} NOT IN (${mine.map(() => '?').join(',')})`;
      if (mine !== 'withDeletionTask') params.push(...mine);
      if (gone === 'ignored') return `(${col} <> 'deleted-user' AND ${notMine})`;
      return nullIsGone ? `(${col} IS NULL OR ${notMine})` : `(${notMine})`;
    };
    return !!(await first(exec, `SELECT 1 AS x FROM ${build(w, other)} LIMIT 1`, params));
  };
  const toWorkspace = 'JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id';

  if (await ask((w, o) => `workspace_members WHERE workspace_id = ${w()} AND ${o('user_id')}`)) return 'member';

  if (await ask((w, o) => `page_shares ps JOIN pages p ON p.id = ps.page_id ${toWorkspace} WHERE n.workspace_id = ${w()} AND ${o('ps.user_id')}`)) return 'share';
  if (await ask((w, o) => `notebook_shares ns JOIN notebooks n ON n.id = ns.notebook_id WHERE n.workspace_id = ${w()} AND ${o('ns.user_id')}`)) return 'share';
  if (await ask((w, o) => `notebook_grants g JOIN notebooks n ON n.id = g.notebook_id WHERE n.workspace_id = ${w()} AND g.principal_kind = 'user' AND ${o('g.principal_id')}`))
    return 'share';

  const work: Parameters<typeof ask>[0][] = [
    (w, o) => `tasks WHERE workspace_id = ${w()} AND (${o('created_by')} OR ${o('completed_by')})`,
    (w, o) => `files WHERE (workspace_id = ${w()} OR from_workspace_id = ${w()}) AND ${o('created_by')}`,
    // A template holds written content (its page and tasks), private or workspace-wide.
    (w, o) => `templates WHERE workspace_id = ${w()} AND ${o('created_by')}`,
    (w, o) => `flow_graphs WHERE workspace_id = ${w()} AND ${o('created_by', true)}`,
    (w, o) => `notebooks WHERE workspace_id = ${w()} AND ${o('created_by')}`,
    (w, o) => `comment_threads WHERE workspace_id = ${w()} AND ${o('created_by')}`,
    (w, o) => `comments c JOIN comment_threads t ON t.id = c.thread_id WHERE t.workspace_id = ${w()} AND ${o('c.author_id')}`,
    (w, o) => `pages p ${toWorkspace} WHERE n.workspace_id = ${w()} AND (${o('p.created_by')} OR ${o('p.updated_by')})`,
    (w, o) => `page_versions v JOIN pages p ON p.id = v.page_id ${toWorkspace} WHERE n.workspace_id = ${w()} AND ${o('v.author_id', true)}`,
    // Whose editor wrote into a page: names a former member who is neither the page's maker nor its last editor.
    (w, o) => `page_clients WHERE workspace_id = ${w()} AND ${o('user_id')}`,
    (w, o) => `flow_nodes x JOIN flow_graphs fg ON fg.id = x.graph_id WHERE fg.workspace_id = ${w()} AND ${o('x.updated_by', true)}`,
    (w, o) => `flow_edges x JOIN flow_graphs fg ON fg.id = x.graph_id WHERE fg.workspace_id = ${w()} AND ${o('x.updated_by', true)}`,
    (w, o) => `flow_revisions x JOIN flow_graphs fg ON fg.id = x.graph_id WHERE fg.workspace_id = ${w()} AND x.kind <> 'base' AND ${o('x.user_id', true)}`,
  ];
  for (const q of work) if (await ask(q)) return 'work';
  return null;
}

/**
 * The account.deleted erasure, in its transaction, after the owner's own workspaces are gone: a personal org of the
 * erased owner whose workspace stays (someone else is in it) is marked. The mark names nobody, is on the mapping row
 * (which no later step of the task touches) and is what personalOwnerDeleted reads once the task has forgotten its sub.
 * Never written by a deletion made only here (server/accounts.ts deleteAccount without a task).
 */
export async function markErasedOwner(exec: Db, orgIds: string[]): Promise<number> {
  if (!orgIds.length) return 0;
  return run(exec, `UPDATE org_workspaces SET mapped_by = '${ERASED_MARK}' WHERE kind = 'personal' AND org_id IN (${orgIds.map(() => '?').join(',')})`, orgIds);
}

/**
 * Personal-org workspaces of the sub (contract §5.3: the only workspaces erased on account.deleted), whatever the
 * org's status: from the membership mirror, the account's memberships, the workspaces the account created, and
 * `orgIds` (the event's former_member_ids keys and the orgs recorded on the task). The core closes the personal org and
 * ends the membership before account.deleted arrives, so a closed, member-less personal workspace is found through the
 * last two. Team orgs (kind team) are never returned.
 */
export const personalOrgsOf = (exec: Db, sub: string, userIds: string[], orgIds: string[] = []) => {
  const u = userIds.map(() => '?').join(',');
  const o = orgIds.map(() => '?').join(',');
  return all<{ org_id: string; workspace_id: string }>(
    exec,
    `SELECT DISTINCT o.org_id, o.workspace_id FROM org_workspaces o
     WHERE o.kind = 'personal' AND (
       o.org_id IN (SELECT org_id FROM core_memberships WHERE sub = ?)
       ${userIds.length ? `OR o.workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id IN (${u}))` : ''}
       ${userIds.length ? `OR o.workspace_id IN (SELECT id FROM workspaces WHERE created_by IN (${u}))` : ''}
       ${orgIds.length ? `OR o.org_id IN (${o})` : ''}
     ) ORDER BY o.org_id`,
    [sub, ...userIds, ...userIds, ...orgIds],
  );
};

/** The org map row of a personal org (still there: its workspace was not deleted yet). */
export const personalWorkspaceOf = (exec: Db, orgId: string) =>
  first<{ org_id: string; workspace_id: string }>(exec, "SELECT org_id, workspace_id FROM org_workspaces WHERE org_id = ? AND kind = 'personal'", [orgId]);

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
  // The MCP gateway's sealed core refresh token (migration 046; the user row's cascade also removes it).
  out.mcp_gateway_grants = await run(exec, 'DELETE FROM mcp_gateway_grants WHERE sub = ?', [sub]);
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
