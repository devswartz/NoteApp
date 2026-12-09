// Access checks for repository code. The rules and SQL are written once, in server/data/access/core.ts (dual-mode);
// server/access.ts runs the same computations synchronously for code not ported yet. The predicates
// (NOTEBOOK_VISIBLE, PAGE_VISIBLE, TASK_VISIBLE, …) are SQL text with an `@userId` parameter: embed them in raw
// queries (server/platform/db/raw.ts) and pass `userId`, with the aliases they expect (`n`, `pg`, `t`).
import type { Role } from '../../../shared/types.ts';
import { runAsync } from '../../platform/db/dual.ts';
import * as core from './core.ts';
import type { Access, GrantRole, PagePerson } from '../../access.ts';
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

export const roleIn = (exec: Db, workspaceId: string, userId: string): Promise<Role | null> => runAsync(exec, core.roleIn(workspaceId, userId));
/** Throws unless the user has at least `min` role in the workspace. Returns the role. */
export const requireRole = (exec: Db, workspaceId: string, userId: string, min: Role): Promise<Role> => runAsync(exec, core.requireRole(workspaceId, userId, min));
/** @userId's grant on a notebook, before the workspace-role cap. Null: none. */
export const notebookGrant = (exec: Db, notebookId: string, userId: string): Promise<GrantRole | null> => runAsync(exec, core.notebookGrant(notebookId, userId));
export const isSharedWith = (exec: Db, notebookId: string, userId: string): Promise<boolean> => runAsync(exec, core.isSharedWith(notebookId, userId));
export const sessionUnlocked = (exec: Db, userId: string, sid: string | null | undefined): Promise<boolean> => runAsync(exec, core.sessionUnlocked(userId, sid));
export const lockOpen = (exec: Db, lockedBy: string | null, userId: string): Promise<boolean> => runAsync(exec, core.lockOpen(lockedBy, userId));
export const pageLockedBy = (exec: Db, pageId: string | null | undefined): Promise<string | null> => runAsync(exec, core.pageLockedBy(pageId));
/** Access to a notebook that is not in Trash. */
export const notebookAccess = (exec: Db, notebookId: string, userId: string): Promise<Access | null> => runAsync(exec, core.notebookAccess(notebookId, userId));
/** Access to a notebook whether or not it is in Trash. */
export const notebookAccessAny = (exec: Db, notebookId: string, userId: string): Promise<Access | null> => runAsync(exec, core.notebookAccessAny(notebookId, userId));
export const sectionAccess = (exec: Db, sectionId: string, userId: string): Promise<Access | null> => runAsync(exec, core.sectionAccess(sectionId, userId));
export const pageShare = (exec: Db, pageId: string, userId: string): Promise<{ canEdit: boolean } | null> => runAsync(exec, core.pageShare(pageId, userId));
/** Access to one page (see access.ts pageAccess for the rules). */
export const pageAccess = (exec: Db, pageId: string, userId: string, opts: { ignoreLock?: boolean } = {}): Promise<Access | null> =>
  runAsync(exec, core.pageAccess(pageId, userId, opts));
export const pagePeople = (exec: Db, pageId: string): Promise<PagePerson[]> => runAsync(exec, core.pagePeople(pageId));
export const taskVisible = (exec: Db, taskId: string, userId: string): Promise<boolean> => runAsync(exec, core.taskVisible(taskId, userId));
/** taskVisible, but never a task on a locked page (the AI connector). */
export const taskVisibleNoLocked = (exec: Db, taskId: string, userId: string): Promise<boolean> => runAsync(exec, core.taskVisibleNoLocked(taskId, userId));
