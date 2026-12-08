// Access checks for repository code: async twins of the read helpers in server/access.ts, with the same rules and
// the same SQL. The predicates (NOTEBOOK_VISIBLE, PAGE_VISIBLE, TASK_VISIBLE, …) stay defined once, in access.ts,
// as SQL text with an `@userId` parameter: embed them in `sqlNamed`/`all`/`first` text (server/platform/db/raw.ts)
// and pass `userId`, with the aliases they expect (`n` notebooks, `pg` pages, `t` tasks).
//
// The synchronous versions in access.ts stay until every caller is ported; then they go and the predicates move here.
import type { Role } from '../../../shared/types.ts';
import { first, value, all } from '../../platform/db/index.ts';
import {
  GRANT_RANK,
  HttpError,
  NOTEBOOK_GRANT_RANK,
  TASK_VISIBLE,
  TASK_VISIBLE_NO_LOCKED,
  atLeast,
  capGrant,
  type Access,
  type GrantRole,
  type PagePerson,
} from '../../access.ts';
import { currentViewer } from '../../viewer.ts';
import type { Db } from '../db.ts';

export {
  MY_GROUPS_SQL,
  NOTEBOOK_GRANT_RANK,
  NOTEBOOK_VISIBLE,
  NOTEBOOK_VISIBLE_ANY,
  PAGE_VISIBLE,
  PAGE_VISIBLE_NO_LOCKED,
  TASK_ON_LOCKED_PAGE,
  TASK_VISIBLE,
  TASK_VISIBLE_ANY,
  TASK_VISIBLE_NO_LOCKED,
  pageSharedSql,
  atLeast,
  capGrant,
  canSharePage,
  mustAccess,
  mustManage,
  HttpError,
  type Access,
  type GrantRole,
} from '../../access.ts';

const RANK_GRANT: GrantRole[] = ['view', 'view', 'edit', 'manage'];

export async function roleIn(exec: Db, workspaceId: string, userId: string): Promise<Role | null> {
  return (await value<Role>(exec, 'SELECT role FROM workspace_members WHERE workspace_id = @workspaceId AND user_id = @userId', { workspaceId, userId })) ?? null;
}

/** Throws unless the user has at least `min` role in the workspace. Returns the role. */
export async function requireRole(exec: Db, workspaceId: string, userId: string, min: Role): Promise<Role> {
  const role = await roleIn(exec, workspaceId, userId);
  if (!role) throw new HttpError(404, 'Workspace not found');
  if (!atLeast(role, min)) throw new HttpError(403, 'You do not have permission to do that');
  return role;
}

/** @userId's grant on a notebook, before the workspace-role cap. Null: none. */
export async function notebookGrant(exec: Db, notebookId: string, userId: string): Promise<GrantRole | null> {
  const r = await value<number | null>(exec, `SELECT ${NOTEBOOK_GRANT_RANK} FROM notebooks n WHERE n.id = @notebookId`, { notebookId, userId });
  return r ? RANK_GRANT[r]! : null;
}

/** True if `userId` holds a personal grant on the notebook (what old clients call "shared with"). */
export async function isSharedWith(exec: Db, notebookId: string, userId: string): Promise<boolean> {
  return !!(await first(exec, "SELECT 1 AS x FROM notebook_grants WHERE notebook_id = @notebookId AND principal_kind = 'user' AND principal_id = @userId", {
    notebookId,
    userId,
  }));
}

interface NotebookCtx {
  workspaceId: string;
  notebookId: string;
  visibility: string;
  createdBy: string;
}

async function notebookCtx(exec: Db, notebookId: string, withTrashed = false): Promise<NotebookCtx | null> {
  return (
    (await first<NotebookCtx>(
      exec,
      `SELECT workspace_id AS workspaceId, id AS notebookId, visibility, created_by AS createdBy FROM notebooks WHERE id = @notebookId${withTrashed ? '' : ' AND deleted_at IS NULL'}`,
      { notebookId },
    )) ?? null
  );
}

/** Has this sign-in of `userId` unlocked their locked pages, and not relocked since? */
export async function sessionUnlocked(exec: Db, userId: string, sid: string | null | undefined): Promise<boolean> {
  if (!sid) return false;
  const exp = await value<string>(exec, 'SELECT expires_at FROM lock_unlocks WHERE family_id = @sid AND user_id = @userId', { sid, userId });
  return !!exp && exp > new Date().toISOString();
}

/** May the current viewer read the content of a page locked by `lockedBy` (see access.ts lockOpen)? */
export async function lockOpen(exec: Db, lockedBy: string | null, userId: string): Promise<boolean> {
  if (!lockedBy) return true;
  if (lockedBy !== userId) return false;
  const v = currentViewer();
  return !!v && v.userId === userId && (await sessionUnlocked(exec, userId, v.sid));
}

/** Who locked this page (null if it isn't locked or doesn't exist). */
export async function pageLockedBy(exec: Db, pageId: string | null | undefined): Promise<string | null> {
  if (!pageId) return null;
  return (await value<string | null>(exec, 'SELECT locked_by FROM pages WHERE id = @pageId', { pageId })) ?? null;
}

async function accessFor(exec: Db, ctx: NotebookCtx | null, userId: string): Promise<Access | null> {
  if (!ctx) return null;
  const role = await roleIn(exec, ctx.workspaceId, userId);
  if (!role) return null;
  const grant = await notebookGrant(exec, ctx.notebookId, userId);
  if (!grant) return null;
  const effective = capGrant(grant, role);
  const canEdit = GRANT_RANK[effective] >= GRANT_RANK.edit;
  return {
    workspaceId: ctx.workspaceId,
    notebookId: ctx.notebookId,
    role,
    canEdit,
    isNotebookOwner: ctx.createdBy === userId,
    member: true,
    canManage: canEdit,
    viaPageShare: false,
    notebookRole: effective,
    manage: effective === 'manage',
  };
}

/** Access to a notebook that is not in Trash. */
export async function notebookAccess(exec: Db, notebookId: string, userId: string): Promise<Access | null> {
  return accessFor(exec, await notebookCtx(exec, notebookId), userId);
}

/** Access to a notebook whether or not it is in Trash. */
export async function notebookAccessAny(exec: Db, notebookId: string, userId: string): Promise<Access | null> {
  return accessFor(exec, await notebookCtx(exec, notebookId, true), userId);
}

export async function sectionAccess(exec: Db, sectionId: string, userId: string): Promise<Access | null> {
  const nb = await value<string>(exec, 'SELECT notebook_id FROM sections WHERE id = @sectionId AND deleted_at IS NULL', { sectionId });
  return nb ? notebookAccess(exec, nb, userId) : null;
}

/** The page share `userId` holds on `pageId`, if any. */
export async function pageShare(exec: Db, pageId: string, userId: string): Promise<{ canEdit: boolean } | null> {
  const r = await first<{ can_edit: number }>(exec, 'SELECT can_edit FROM page_shares WHERE page_id = @pageId AND user_id = @userId', { pageId, userId });
  return r ? { canEdit: !!r.can_edit } : null;
}

/** Access to one page (see access.ts pageAccess for the rules). */
export async function pageAccess(exec: Db, pageId: string, userId: string, opts: { ignoreLock?: boolean } = {}): Promise<Access | null> {
  const row = await first<{ notebook_id: string; workspace_id: string; deleted_at: string | null; locked_by: string | null }>(
    exec,
    'SELECT s.notebook_id, n.workspace_id, p.deleted_at, p.locked_by FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE p.id = @pageId',
    { pageId },
  );
  if (!row) return null;
  if (row.locked_by) {
    if (row.locked_by !== userId) return null;
    if (!opts.ignoreLock && !(await lockOpen(exec, row.locked_by, userId))) return null;
    const a = await pageAccessUnlocked(exec, pageId, userId, row);
    return a && { ...a, locked: true };
  }
  return pageAccessUnlocked(exec, pageId, userId, row);
}

async function pageAccessUnlocked(
  exec: Db,
  pageId: string,
  userId: string,
  row: { notebook_id: string; workspace_id: string; deleted_at: string | null },
): Promise<Access | null> {
  if (row.deleted_at) {
    const a = await notebookAccessAny(exec, row.notebook_id, userId);
    return a && a.canEdit ? { ...a, canEdit: false, canManage: false, manage: false, trashed: true } : null;
  }
  const nb = await notebookAccess(exec, row.notebook_id, userId);
  const share = await pageShare(exec, pageId, userId);
  if (nb) return nb;
  if (!share) return null;
  const role = await roleIn(exec, row.workspace_id, userId);
  return {
    workspaceId: row.workspace_id,
    notebookId: row.notebook_id,
    role: role ?? 'viewer',
    canEdit: share.canEdit && (role === null || atLeast(role, 'member')),
    isNotebookOwner: false,
    member: !!role,
    canManage: false,
    viaPageShare: true,
    notebookRole: null,
    manage: false,
  };
}

/** Everyone who can open `pageId` (see access.ts pagePeople). */
export async function pagePeople(exec: Db, pageId: string): Promise<PagePerson[]> {
  const ws = await value<string>(
    exec,
    'SELECT n.workspace_id AS ws FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE p.id = @pageId',
    { pageId },
  );
  if (ws === undefined) return [];
  const candidates = await all<{ id: string; name: string; color: string }>(
    exec,
    `SELECT u.id, u.name, u.color FROM users u WHERE u.id IN (
       SELECT user_id FROM workspace_members WHERE workspace_id = @ws UNION SELECT user_id FROM page_shares WHERE page_id = @pageId)
     ORDER BY u.name`,
    { ws, pageId },
  );
  const out: PagePerson[] = [];
  for (const c of candidates) {
    const a = await pageAccess(exec, pageId, c.id);
    if (a) out.push({ ...c, member: a.member, canEdit: a.canEdit });
  }
  return out;
}

export async function taskVisible(exec: Db, taskId: string, userId: string): Promise<boolean> {
  return !!(await first(exec, `SELECT 1 AS x FROM tasks t WHERE t.id = @taskId AND ${TASK_VISIBLE}`, { taskId, userId }));
}

/** taskVisible, but never a task on a locked page (the AI connector). */
export async function taskVisibleNoLocked(exec: Db, taskId: string, userId: string): Promise<boolean> {
  return !!(await first(exec, `SELECT 1 AS x FROM tasks t WHERE t.id = @taskId AND ${TASK_VISIBLE_NO_LOCKED}`, { taskId, userId }));
}
