// Account deletion (domain 13d): the plan for owned workspaces, the preview, and the rows deleteAccount removes.
// Rules and after-commit work (files, sockets, events) stay in server/accounts.ts. Same SQL and order as before.
import { all, column, first, run } from '../../platform/db/index.ts';
import type { Db } from '../db.ts';
import { notebookVisibleTo } from '../../access.ts';
import { runAsync } from '../../platform/db/dual.ts';
import { filesStillUsed as searchFilesStillUsed } from '../files/purge.ts';
import type { Budget } from '../files/scan.ts';

const marks = (n: number) => Array(n).fill('?').join(',') || 'NULL';

export interface OwnedPlan {
  id: string;
  name: string;
  /**
   * keep: another owner exists (or, with `ownerless`, only viewers are left). promote: the longest-standing admin
   * becomes owner, else the longest-standing member. delete: nobody else is in it.
   */
  outcome: 'keep' | 'promote' | 'delete';
  /** Kept with nobody to own it: only viewers are left, and a viewer is never promoted. The operator assigns an owner. */
  ownerless?: boolean;
  newOwnerId?: string;
  newOwnerName?: string;
}

export async function planOwned(exec: Db, userId: string): Promise<OwnedPlan[]> {
  const owned = await all<{ id: string; name: string }>(
    exec,
    "SELECT w.id, w.name FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id WHERE m.user_id = ? AND m.role = 'owner' ORDER BY w.created_at, w.id",
    [userId],
  );
  const out: OwnedPlan[] = [];
  for (const w of owned) {
    if (await first(exec, "SELECT 1 FROM workspace_members WHERE workspace_id = ? AND role = 'owner' AND user_id <> ?", [w.id, userId])) {
      out.push({ ...w, outcome: 'keep' });
      continue;
    }
    const admin = await first<{ id: string; name: string }>(
      exec,
      `SELECT m.user_id AS id, u.name FROM workspace_members m JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = ? AND m.role = 'admin' AND m.user_id <> ? ORDER BY m.joined_at, m.user_id LIMIT 1`,
      [w.id, userId],
    );
    const heir = admin ?? (await longestStandingMember(exec, w.id, userId));
    if (heir) out.push({ ...w, outcome: 'promote', newOwnerId: heir.id, newOwnerName: heir.name });
    else if ((await otherMembersOf(exec, [w.id], userId)).length) out.push({ ...w, outcome: 'keep', ownerless: true });
    else out.push({ ...w, outcome: 'delete' });
  }
  return out;
}

/** The longest-standing person with the member role (never a viewer), other than `userId`. */
export const longestStandingMember = (exec: Db, workspaceId: string, userId: string) =>
  first<{ id: string; name: string }>(
    exec,
    `SELECT m.user_id AS id, u.name FROM workspace_members m JOIN users u ON u.id = m.user_id
     WHERE m.workspace_id = ? AND m.role = 'member' AND m.user_id <> ? ORDER BY m.joined_at, m.user_id LIMIT 1`,
    [workspaceId, userId],
  );

export const workspacesNotOwned = (exec: Db, userId: string) =>
  all<{ id: string; name: string }>(
    exec,
    "SELECT w.id, w.name FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id WHERE m.user_id = ? AND m.role <> 'owner' ORDER BY w.name, w.id",
    [userId],
  );

/** A private notebook the user created, and whether it stays when their account is deleted (privateNotebookPlan). */
export interface PrivateNotebookPlan {
  id: string;
  workspaceId: string;
  /** Someone else can open it: it stays for them. Otherwise it is deleted with the account. */
  kept: boolean;
}

/**
 * The private notebooks `userId` created, each with what an account deletion does to it: kept when another member of
 * its workspace can open it, deleted when nobody else can. "Can open" is the app's own rule (notebookVisibleTo in
 * server/access.ts: a personal grant, a grant to a group they are in, or to the whole workspace), asked for every
 * other member; an invitation nobody accepted, an access request, a single-page share and a public link open no
 * notebook, so they don't keep one. Read by the preview and by the deletion, so the two can't differ.
 */
export async function privateNotebookPlan(exec: Db, userId: string): Promise<PrivateNotebookPlan[]> {
  const rows = await all<{ id: string; workspace_id: string; kept: number | boolean }>(
    exec,
    `SELECT n.id, n.workspace_id,
            EXISTS (SELECT 1 FROM workspace_members om WHERE om.workspace_id = n.workspace_id AND om.user_id != @userId
                      AND ${notebookVisibleTo('om.user_id')}) AS kept
     FROM notebooks n WHERE n.created_by = @userId AND n.visibility = 'private' ORDER BY n.id`,
    { userId },
  );
  return rows.map((r) => ({ id: r.id, workspaceId: r.workspace_id, kept: !!r.kept }));
}

/**
 * Notebooks someone else created on which `userId` holds a personal Manage grant. Read before the user's grants go:
 * with them gone, one of these may have nobody left who can manage it (the same case as leaving a workspace).
 */
export const notebooksManagedBy = async (exec: Db, userId: string) =>
  (
    await all<{ id: string; workspace_id: string }>(
      exec,
      `SELECT n.id, n.workspace_id FROM notebook_grants g JOIN notebooks n ON n.id = g.notebook_id
       WHERE g.principal_kind = 'user' AND g.principal_id = ? AND g.role = 'manage' AND n.created_by <> ? ORDER BY n.id`,
      [userId, userId],
    )
  ).map((r) => ({ id: r.id, workspaceId: r.workspace_id }));

/**
 * Postgres only: hold the user's private notebooks' rows until the deletion's transaction ends. Giving someone access
 * to a notebook inserts a notebook_grants row, whose foreign key needs the notebook's row; with it held here, such a
 * grant waits for the deletion instead of landing between "nobody else can open it" and the delete. (SQLite has one
 * writer at a time.) Not covered: someone joining a group or the workspace that already holds a grant.
 */
export const lockPrivateNotebooks = (exec: Db, userId: string) =>
  all<{ id: string }>(exec, "SELECT id FROM notebooks WHERE created_by = ? AND visibility = 'private' ORDER BY id FOR UPDATE", [userId]);

/** Pages in these notebooks that are shared singly with someone else (page_shares): they go with their notebook. */
export const sharedPagesIn = async (exec: Db, notebookIds: string[], userId: string): Promise<number> =>
  notebookIds.length
    ? Number(
        (await first<{ n: number }>(
          exec,
          `SELECT COUNT(DISTINCT p.id) AS n FROM pages p JOIN sections s ON s.id = p.section_id JOIN page_shares ps ON ps.page_id = p.id
           WHERE s.notebook_id IN (${marks(notebookIds.length)}) AND ps.user_id <> ?`,
          [...notebookIds, userId],
        ))!.n,
      )
    : 0;

export const userEmail = async (exec: Db, userId: string) => (await first<{ email: string }>(exec, 'SELECT email FROM users WHERE id = ?', [userId]))?.email;

/** Create the stand-in user if needed. It can't sign in (the hash isn't bcrypt), is never verified, and sorts last by created_at. */
export async function ensureTombstone(exec: Db, deletedUserId: string) {
  await run(
    exec,
    `INSERT INTO users (id, email, name, password_hash, color, created_at, email_verified_at)
     VALUES (?, 'deleted-user@invalid.invalid', 'Deleted user', '!', '#9ca3af', '9999-12-31T23:59:59.999Z', NULL) ON CONFLICT DO NOTHING`,
    [deletedUserId],
  );
}

export const memberWorkspaceIds = (exec: Db, userId: string) => column<string>(exec, 'SELECT workspace_id FROM workspace_members WHERE user_id = ?', [userId]);

export const otherMembersOf = (exec: Db, workspaceIds: string[], userId: string) =>
  column<string>(exec, `SELECT DISTINCT user_id FROM workspace_members WHERE workspace_id IN (${marks(workspaceIds.length)}) AND user_id <> ?`, [...workspaceIds, userId]);

export const pagesInNotebooks = (exec: Db, notebookIds: string[]): Promise<string[]> =>
  notebookIds.length
    ? column<string>(exec, `SELECT p.id FROM pages p JOIN sections s ON s.id = p.section_id WHERE s.notebook_id IN (${marks(notebookIds.length)})`, notebookIds)
    : Promise.resolve([]);

export const notebooksInWorkspaces = (exec: Db, workspaceIds: string[]): Promise<string[]> =>
  workspaceIds.length ? column<string>(exec, `SELECT id FROM notebooks WHERE workspace_id IN (${marks(workspaceIds.length)})`, workspaceIds) : Promise.resolve([]);

export const pagesLockedBy = (exec: Db, userId: string) =>
  all<{ id: string; workspace_id: string }>(
    exec,
    'SELECT p.id, n.workspace_id FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE p.locked_by = ?',
    [userId],
  );

export const ownOnlyTasks = (exec: Db, userId: string) =>
  column<string>(exec, 'SELECT id FROM tasks WHERE private_owner_only = 1 AND created_by = ? AND (assignee_id IS NULL OR assignee_id = ?)', [userId, userId]);

export const tasksOnPages = (exec: Db, pageIds: string[]): Promise<string[]> =>
  pageIds.length ? column<string>(exec, `SELECT id FROM tasks WHERE page_id IN (${marks(pageIds.length)})`, pageIds) : Promise.resolve([]);

export const childTasks = (exec: Db, taskId: string) => column<string>(exec, 'SELECT id FROM tasks WHERE parent_id = ?', [taskId]);

export const taskWorkspace = async (exec: Db, taskId: string) => (await first<{ workspace_id: string }>(exec, 'SELECT workspace_id FROM tasks WHERE id = ?', [taskId]))!.workspace_id;

export const tasksAssignedTo = (exec: Db, userId: string) => column<string>(exec, 'SELECT id FROM tasks WHERE assignee_id = ?', [userId]);

export const deleteTask = (exec: Db, id: string) => run(exec, 'DELETE FROM tasks WHERE id = ?', [id]);

export const privateTemplatesOf = (exec: Db, userId: string) => column<string>(exec, "SELECT id FROM templates WHERE created_by = ? AND visibility = 'private'", [userId]);

type FileRef = { id: string; ext: string };
export const filesOnPages = (exec: Db, ids: string[]) => all<FileRef>(exec, `SELECT id, ext FROM files WHERE page_id IN (${marks(ids.length)})`, ids);
export const filesOfTemplates = (exec: Db, ids: string[]) => all<FileRef>(exec, `SELECT id, ext FROM files WHERE template_id IN (${marks(ids.length)})`, ids);
export const detachedFilesOf = (exec: Db, userId: string) => all<FileRef>(exec, 'SELECT id, ext FROM files WHERE created_by = ? AND workspace_id IS NULL', [userId]);
export const deleteFile = (exec: Db, id: string) => run(exec, 'DELETE FROM files WHERE id = ?', [id]);
/** Deletes a file that has no page (any more); returns 0, changing nothing, when a page holds it. */
export const deleteLooseFile = (exec: Db, id: string) => run(exec, 'DELETE FROM files WHERE id = ? AND page_id IS NULL', [id]);
/**
 * Which of these files anything that is left still names: the search of "Delete forever" (server/data/files/purge.ts),
 * over every workspace and the open pages except `gonePages`. Throws when it can't be completed.
 */
export const filesStillUsed = (exec: Db, ids: string[], gonePages: string[], budget?: Budget): Promise<Set<string>> => runAsync(exec, searchFilesStillUsed(ids, new Set(gonePages), budget));
export { keepFileDetached } from '../files/workspaceFiles.ts';

export const deletePageFts = (exec: Db, pageId: string) => run(exec, 'DELETE FROM pages_fts WHERE page_id = ?', [pageId]);
export const deleteNotebookActivity = (exec: Db, notebookId: string) => run(exec, 'DELETE FROM activity WHERE notebook_id = ?', [notebookId]);
export const deletePrivateActivity = (exec: Db, userId: string) => run(exec, 'DELETE FROM activity WHERE private = 1 AND actor_id = ?', [userId]);
export const deleteTemplate = (exec: Db, id: string) => run(exec, 'DELETE FROM templates WHERE id = ?', [id]);
export const deletePage = (exec: Db, id: string) => run(exec, 'DELETE FROM pages WHERE id = ?', [id]);
export const deleteNotebook = (exec: Db, id: string) => run(exec, 'DELETE FROM notebooks WHERE id = ?', [id]);
export const deleteWorkspace = (exec: Db, id: string) => run(exec, 'DELETE FROM workspaces WHERE id = ?', [id]);
export const makeOwner = (exec: Db, workspaceId: string, userId: string) =>
  run(exec, "UPDATE workspace_members SET role = 'owner' WHERE workspace_id = ? AND user_id = ?", [workspaceId, userId]);

export async function deleteInvitesOf(exec: Db, userId: string, email: string) {
  await run(exec, 'DELETE FROM workspace_invites WHERE invited_by = ? OR email = ?', [userId, email]);
  await deletePageInvitesTo(exec, email);
}

/** Single-page invites addressed to `email` (those they sent cascade). */
export const deletePageInvitesTo = (exec: Db, email: string) => run(exec, 'DELETE FROM page_invites WHERE email = ?', [email]);

/** Which of these workspaces are mapped to a core org of kind personal (the account's personal org). */
export const personalMappedWorkspaceIds = (exec: Db, workspaceIds: string[]): Promise<string[]> =>
  workspaceIds.length
    ? column<string>(exec, `SELECT workspace_id FROM org_workspaces WHERE kind = 'personal' AND workspace_id IN (${marks(workspaceIds.length)})`, workspaceIds)
    : Promise.resolve([]);

/** Every task in these workspaces (they go with the workspace; counted for the erasure confirm). */
export const tasksInWorkspaces = (exec: Db, workspaceIds: string[]): Promise<string[]> =>
  workspaceIds.length ? column<string>(exec, `SELECT id FROM tasks WHERE workspace_id IN (${marks(workspaceIds.length)})`, workspaceIds) : Promise.resolve([]);

/** Every account still in these workspaces. */
export const membersOfWorkspaces = (exec: Db, workspaceIds: string[]): Promise<string[]> =>
  workspaceIds.length ? column<string>(exec, `SELECT DISTINCT user_id FROM workspace_members WHERE workspace_id IN (${marks(workspaceIds.length)})`, workspaceIds) : Promise.resolve([]);

/** Which of these workspaces are mapped to a core org (org_workspaces, docs/design/core-org-authority.md). */
export const mappedWorkspaceIds = (exec: Db, workspaceIds: string[]): Promise<string[]> =>
  workspaceIds.length
    ? column<string>(exec, `SELECT workspace_id FROM org_workspaces WHERE workspace_id IN (${marks(workspaceIds.length)})`, workspaceIds)
    : Promise.resolve([]);

export const clearAssignedBy = (exec: Db, userId: string) => run(exec, 'UPDATE tasks SET assigned_by = NULL WHERE assignee_id = ?', [userId]);

/** Re-point one user column (from USER_FK_DECISIONS: fixed table and column names, never input). */
export const repointUser = (exec: Db, table: string, col: string, to: string, from: string) => run(exec, `UPDATE ${table} SET ${col} = ? WHERE ${col} = ?`, [to, from]);

export const deleteUser = (exec: Db, userId: string) => run(exec, 'DELETE FROM users WHERE id = ?', [userId]);

export const taskRow = (exec: Db, id: string) => first<Record<string, unknown>>(exec, 'SELECT * FROM tasks WHERE id = ?', [id]);
