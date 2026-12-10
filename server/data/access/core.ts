// Access checks as dual-mode computations (server/platform/db/dual.ts): ONE copy of the rules and SQL of the access
// reads, run synchronously by server/access.ts (for code not ported yet) and asynchronously by
// server/data/access/repo.ts. The predicates (NOTEBOOK_VISIBLE, PAGE_VISIBLE, TASK_VISIBLE, …) are SQL text with an
// `@userId` parameter, defined in access.ts; the queries here bind it.
import type { Role } from '../../../shared/types.ts';
import { all, first, value, type Q } from '../../platform/db/dual.ts';
import { currentViewer } from '../../viewer.ts';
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

const RANK_GRANT: GrantRole[] = ['view', 'view', 'edit', 'manage'];

export function* roleIn(workspaceId: string, userId: string): Q<Role | null> {
  return (yield* value<Role>('SELECT role FROM workspace_members WHERE workspace_id = @workspaceId AND user_id = @userId', { workspaceId, userId })) ?? null;
}

/** Throws unless the user has at least `min` role in the workspace. Returns the role. */
export function* requireRole(workspaceId: string, userId: string, min: Role): Q<Role> {
  const role = yield* roleIn(workspaceId, userId);
  if (!role) throw new HttpError(404, 'Workspace not found');
  if (!atLeast(role, min)) throw new HttpError(403, 'You do not have permission to do that');
  return role;
}

/** @userId's grant on a notebook, before the workspace-role cap. Null: none. */
export function* notebookGrant(notebookId: string, userId: string): Q<GrantRole | null> {
  const r = yield* value<number | null>(`SELECT ${NOTEBOOK_GRANT_RANK} FROM notebooks n WHERE n.id = @notebookId`, { notebookId, userId });
  return r ? RANK_GRANT[r]! : null;
}

/** True if `userId` holds a personal grant on the notebook (what old clients call "shared with"). */
export function* isSharedWith(notebookId: string, userId: string): Q<boolean> {
  return !!(yield* first("SELECT 1 AS x FROM notebook_grants WHERE notebook_id = @notebookId AND principal_kind = 'user' AND principal_id = @userId", {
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

function* notebookCtx(notebookId: string, withTrashed = false): Q<NotebookCtx | null> {
  return (
    (yield* first<NotebookCtx>(`SELECT workspace_id AS workspaceId, id AS notebookId, visibility, created_by AS createdBy FROM notebooks WHERE id = @notebookId${withTrashed ? '' : ' AND deleted_at IS NULL'}`,
      { notebookId },
    )) ?? null
  );
}

/** Has this sign-in of `userId` unlocked their locked pages, and not relocked since? */
export function* sessionUnlocked(userId: string, sid: string | null | undefined): Q<boolean> {
  if (!sid) return false;
  const exp = yield* value<string>('SELECT expires_at FROM lock_unlocks WHERE family_id = @sid AND user_id = @userId', { sid, userId });
  return !!exp && exp > new Date().toISOString();
}

/** May the current viewer read the content of a page locked by `lockedBy` (see access.ts lockOpen)? */
export function* lockOpen(lockedBy: string | null, userId: string): Q<boolean> {
  if (!lockedBy) return true;
  if (lockedBy !== userId) return false;
  const v = currentViewer();
  return !!v && v.userId === userId && (yield* sessionUnlocked(userId, v.sid));
}

/** Who locked this page (null if it isn't locked or doesn't exist). */
export function* pageLockedBy(pageId: string | null | undefined): Q<string | null> {
  if (!pageId) return null;
  return (yield* value<string | null>('SELECT locked_by FROM pages WHERE id = @pageId', { pageId })) ?? null;
}

function* accessFor(ctx: NotebookCtx | null, userId: string): Q<Access | null> {
  if (!ctx) return null;
  const role = yield* roleIn(ctx.workspaceId, userId);
  if (!role) return null;
  const grant = yield* notebookGrant(ctx.notebookId, userId);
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
export function* notebookAccess(notebookId: string, userId: string): Q<Access | null> {
  return yield* accessFor(yield* notebookCtx(notebookId), userId);
}

/** Access to a notebook whether or not it is in Trash. */
export function* notebookAccessAny(notebookId: string, userId: string): Q<Access | null> {
  return yield* accessFor(yield* notebookCtx(notebookId, true), userId);
}

export function* sectionAccess(sectionId: string, userId: string): Q<Access | null> {
  const nb = yield* value<string>('SELECT notebook_id FROM sections WHERE id = @sectionId AND deleted_at IS NULL', { sectionId });
  return nb ? yield* notebookAccess(nb, userId) : null;
}

/** The page share `userId` holds on `pageId`, if any. */
export function* pageShare(pageId: string, userId: string): Q<{ canEdit: boolean } | null> {
  const r = yield* first<{ can_edit: number }>('SELECT can_edit FROM page_shares WHERE page_id = @pageId AND user_id = @userId', { pageId, userId });
  return r ? { canEdit: !!r.can_edit } : null;
}

/** Access to one page (see access.ts pageAccess for the rules). */
export function* pageAccess(pageId: string, userId: string, opts: { ignoreLock?: boolean } = {}): Q<Access | null> {
  const row = yield* first<{ notebook_id: string; workspace_id: string; deleted_at: string | null; locked_by: string | null }>('SELECT s.notebook_id, n.workspace_id, p.deleted_at, p.locked_by FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE p.id = @pageId',
    { pageId },
  );
  if (!row) return null;
  if (row.locked_by) {
    if (row.locked_by !== userId) return null;
    if (!opts.ignoreLock && !(yield* lockOpen(row.locked_by, userId))) return null;
    const a = yield* pageAccessUnlocked(pageId, userId, row);
    return a && { ...a, locked: true };
  }
  return yield* pageAccessUnlocked(pageId, userId, row);
}

function* pageAccessUnlocked(
  pageId: string,
  userId: string,
  row: { notebook_id: string; workspace_id: string; deleted_at: string | null },
): Q<Access | null> {
  if (row.deleted_at) {
    const a = yield* notebookAccessAny(row.notebook_id, userId);
    return a && a.canEdit ? { ...a, canEdit: false, canManage: false, manage: false, trashed: true } : null;
  }
  const nb = yield* notebookAccess(row.notebook_id, userId);
  const share = yield* pageShare(pageId, userId);
  if (nb) return nb;
  if (!share) return null;
  const role = yield* roleIn(row.workspace_id, userId);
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
export function* pagePeople(pageId: string): Q<PagePerson[]> {
  const ws = yield* value<string>('SELECT n.workspace_id AS ws FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE p.id = @pageId',
    { pageId },
  );
  if (ws === undefined) return [];
  const candidates = yield* all<{ id: string; name: string; color: string }>(`SELECT u.id, u.name, u.color FROM users u WHERE u.id IN (
       SELECT user_id FROM workspace_members WHERE workspace_id = @ws UNION SELECT user_id FROM page_shares WHERE page_id = @pageId)
     ORDER BY u.name, u.id`,
    { ws, pageId },
  );
  const out: PagePerson[] = [];
  for (const c of candidates) {
    const a = yield* pageAccess(pageId, c.id);
    if (a) out.push({ ...c, member: a.member, canEdit: a.canEdit });
  }
  return out;
}

export function* taskVisible(taskId: string, userId: string): Q<boolean> {
  return !!(yield* first(`SELECT 1 AS x FROM tasks t WHERE t.id = @taskId AND ${TASK_VISIBLE}`, { taskId, userId }));
}

/** taskVisible, but never a task on a locked page (the AI connector). */
export function* taskVisibleNoLocked(taskId: string, userId: string): Q<boolean> {
  return !!(yield* first(`SELECT 1 AS x FROM tasks t WHERE t.id = @taskId AND ${TASK_VISIBLE_NO_LOCKED}`, { taskId, userId }));
}
