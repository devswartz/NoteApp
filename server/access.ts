// Access-control helpers. All authorisation decisions go through here.
import { db } from './db.ts';
import { runSync } from './platform/db/dual.ts';
import * as core from './data/access/core.ts';
import type { Role } from '../shared/types.ts';

const RANK: Record<Role, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };

// ── Access changes ──
// Call accessChanged() after anything that can take access away: role or
// membership changes, a workspace or notebook deleted, a notebook made
// private, a page moved. Live connections (collab sockets) subscribe and
// re-check themselves, so this is the one place routes need to call.
const accessListeners = new Set<() => void>();
export function onAccessChange(fn: () => void): () => void {
  accessListeners.add(fn);
  return () => accessListeners.delete(fn);
}
export function accessChanged() {
  for (const fn of accessListeners) fn();
}

export class HttpError extends Error {
  /** Optional machine-readable reason, sent as `code` next to `error`. */
  code?: string;
  /** Optional extra JSON fields (e.g. `url` of a core page) and response headers (e.g. Retry-After). */
  extra?: Record<string, unknown>;
  headers?: Record<string, string>;
  constructor(public status: number, message: string, code?: string, more?: { extra?: Record<string, unknown>; headers?: Record<string, string> }) {
    super(message);
    if (code) this.code = code;
    if (more?.extra) this.extra = more.extra;
    if (more?.headers) this.headers = more.headers;
  }
}

export function roleIn(workspaceId: string, userId: string): Role | null {
  return runSync(db, core.roleIn(workspaceId, userId));
}

export function atLeast(role: Role | null, min: Role): boolean {
  return role !== null && RANK[role] >= RANK[min];
}

/** Throws unless the user has at least `min` role in the workspace. Returns the role. */
export function requireRole(workspaceId: string, userId: string, min: Role): Role {
  return runSync(db, core.requireRole(workspaceId, userId, min));
}

// ── Notebook grants (migration 029, docs/design/unified-workspaces-server-notes.md) ──
// A notebook is open to whoever holds a grant on it: to them ('user'), to a team they are in ('team';
// a grant to a team also covers its subteams' members) or to the whole workspace ('workspace'). The effective role
// is the highest matching grant, capped by the workspace role (a viewer stays view-only). Workspace membership is
// still required on top (callers check it, as before); no workspace role opens a notebook by itself.

export type GrantRole = 'view' | 'edit' | 'manage';
export const GRANT_RANK: Record<GrantRole, number> = { view: 1, edit: 2, manage: 3 };

/**
 * SQL: ids of the teams in workspace `ws` that @userId is in, directly or through one of their subteams. `user`: the
 * SQL expression for the person, when it is not the @userId parameter (a column of an outer query).
 */
export const MY_GROUPS_SQL = (ws: string, user = '@userId') =>
  `(SELECT tg.id FROM teams tg WHERE tg.workspace_id = ${ws} AND EXISTS (SELECT 1 FROM team_members tgm JOIN teams tgs ON tgs.id = tgm.team_id
     WHERE tgm.user_id = ${user} AND (tgs.id = tg.id OR tgs.parent_id = tg.id)))`;

/** SQL: grant row `g` applies to the person `user` (@userId unless given), for a notebook in workspace `ws`. */
const GRANT_MATCHES = (g: string, ws: string, user = '@userId') =>
  `((${g}.principal_kind = 'user' AND ${g}.principal_id = ${user})
    OR (${g}.principal_kind = 'workspace' AND ${g}.principal_id = ${ws})
    OR (${g}.principal_kind = 'team' AND ${g}.principal_id IN ${MY_GROUPS_SQL(ws, user)}))`;

/**
 * SQL expression: @userId's best grant on notebook `n` as a rank (1 view, 2 edit, 3 manage), NULL for none. Not capped
 * by the workspace role. A grant to the whole workspace gives its owners and admins Manage: that is what a "shared"
 * notebook meant before migration 029 (admins could delete any of them), and old clients still make them.
 */
export const NOTEBOOK_GRANT_RANK = `(SELECT MAX(CASE WHEN nbg.principal_kind = 'workspace' AND EXISTS (SELECT 1 FROM workspace_members nbw
      WHERE nbw.workspace_id = n.workspace_id AND nbw.user_id = @userId AND nbw.role IN ('owner','admin')) THEN 3
    WHEN nbg.role = 'manage' THEN 3 WHEN nbg.role = 'edit' THEN 2 ELSE 1 END)
  FROM notebook_grants nbg WHERE nbg.notebook_id = n.id AND ${GRANT_MATCHES('nbg', 'n.workspace_id')})`;

/**
 * SQL predicate: notebook `n` is open to user `@userId` through a grant (workspace membership is checked separately).
 */
export const NOTEBOOK_VISIBLE_ANY = notebookVisibleTo('@userId');
/**
 * The same predicate for the person the SQL expression `user` names (a column of an outer query), so "who else can
 * open notebook `n`" is asked with the one rule above (account deletion: server/data/accounts/repo.ts).
 */
export function notebookVisibleTo(user: string): string {
  return `EXISTS (SELECT 1 FROM notebook_grants nbv WHERE nbv.notebook_id = n.id AND ${GRANT_MATCHES('nbv', 'n.workspace_id', user)})`;
}
/** The same, for notebooks that are not in Trash (everything outside the Trash view itself). */
export const NOTEBOOK_VISIBLE = `(n.deleted_at IS NULL AND ${NOTEBOOK_VISIBLE_ANY})`;

/** @userId's grant on a notebook, before the workspace-role cap. Null: none. */
export function notebookGrant(notebookId: string, userId: string): GrantRole | null {
  return runSync(db, core.notebookGrant(notebookId, userId));
}

/** The grant role a workspace role allows at most (viewers: view). */
export function capGrant(grant: GrantRole, role: Role): GrantRole {
  return role === 'viewer' ? 'view' : grant;
}

/** True if `userId` holds a personal grant on the notebook (what old clients call "shared with"). */
export function isSharedWith(notebookId: string, userId: string): boolean {
  return runSync(db, core.isSharedWith(notebookId, userId));
}

export interface Access {
  workspaceId: string;
  notebookId: string;
  /** Workspace role; 'viewer' for someone outside the workspace who has a page share (whatever its canEdit). */
  role: Role;
  /** May change the page's content (or, for notebook/section access, add and change its pages). */
  canEdit: boolean;
  isNotebookOwner: boolean;
  /** Is a workspace member. False only for page-share-only access from outside the workspace. */
  member: boolean;
  /**
   * Access to the whole notebook with edit rights: may move, copy, delete and share the page.
   * False when the page is reachable only through a page share (page_shares, migration 013),
   * which never reveals or changes anything outside the page itself.
   */
  canManage: boolean;
  /** Access comes only from a page share, not from the page's notebook. */
  viaPageShare: boolean;
  /**
   * The effective notebook grant (migration 029): the best grant, capped by the workspace role. Null when access
   * comes only from a page share.
   */
  notebookRole: GrantRole | null;
  /** Holds Manage on the notebook: may share it and its pages, change its grants, delete it. */
  manage: boolean;
  /** The page is in Trash: readable by the people who could restore it, and nothing else (no editing, moving or sharing). */
  trashed?: boolean;
  /** The page is locked (by this user: nobody else gets an Access to it). See server/locks.ts. */
  locked?: boolean;
}

// ── Locked pages (server/locks.ts) ──

/** How long an unlock lasts without activity. The client relocks on its own after the same idle time. */
export const UNLOCK_IDLE_MS = 5 * 60_000;

/** Has this sign-in of `userId` unlocked their locked pages, and not relocked since? */
export function sessionUnlocked(userId: string, sid: string | null | undefined): boolean {
  return runSync(db, core.sessionUnlocked(userId, sid));
}

/**
 * May the current viewer (server/viewer.ts) read the content of a page locked by `lockedBy` (null = not locked),
 * acting as `userId`? Only its owner, on a sign-in that has unlocked. No viewer (timers, the AI connector,
 * upload links) means no.
 */
export function lockOpen(lockedBy: string | null, userId: string): boolean {
  return runSync(db, core.lockOpen(lockedBy, userId));
}

/** Who locked this page (null if it isn't locked or doesn't exist). */
export function pageLockedBy(pageId: string | null | undefined): string | null {
  return runSync(db, core.pageLockedBy(pageId));
}

/** Access to a notebook that is not in Trash (a trashed notebook is gone as far as everything else is concerned). */
export function notebookAccess(notebookId: string, userId: string): Access | null {
  return runSync(db, core.notebookAccess(notebookId, userId));
}

/** Access to a notebook whether or not it is in Trash: what the Trash view itself uses. */
export function notebookAccessAny(notebookId: string, userId: string): Access | null {
  return runSync(db, core.notebookAccessAny(notebookId, userId));
}

export function sectionAccess(sectionId: string, userId: string): Access | null {
  return runSync(db, core.sectionAccess(sectionId, userId));
}

/** The page share `userId` holds on `pageId`, if any. */
export function pageShare(pageId: string, userId: string): { canEdit: boolean } | null {
  return runSync(db, core.pageShare(pageId, userId));
}

/**
 * Access to one page: through its notebook (notebookAccess), or through a page share
 * (page_shares). A page share reaches that page only — never its notebook, siblings or
 * sub-pages. Effective rights: for a workspace member, the lesser of the share and the
 * workspace role (an edit share lets a member or above edit; a viewer stays view-only). For
 * someone outside the workspace, the share itself: an edit share lets them edit that page's
 * content (text, title, icon, comments, uploads into it) and the tasks that live on it
 * (create, tick, edit, delete, assign to people with access to the page; see server/tasks.ts).
 * Workspace-level things stay member-only whatever the share says: tasks elsewhere, moving
 * tasks on or off a page (canMoveTask and the collab task guard), templates, the tree, search
 * and the member list. A share never adds to notebook-level access. Every route and socket
 * that serves page content goes through here.
 */
export function pageAccess(pageId: string, userId: string, opts: { ignoreLock?: boolean } = {}): Access | null {
  return runSync(db, core.pageAccess(pageId, userId, opts));
}

/** Someone who can open a page (GET /pages/:id/people): the assignee picker for its tasks. */
export interface PagePerson {
  id: string;
  name: string;
  color: string;
  /** A workspace member (else they have the page through a page share only). */
  member: boolean;
  /** May edit the page (and so its tasks). */
  canEdit: boolean;
}

/**
 * Everyone who can open `pageId`: workspace members who can see its notebook, and the people it
 * is shared with (page_shares). This is all a page share holder learns about who is in the
 * workspace (#98 follow-up), so it carries names and colours only, no emails or roles.
 */
export function pagePeople(pageId: string): PagePerson[] {
  return runSync(db, core.pagePeople(pageId));
}

/** Throws unless the caller may move, copy, delete or share the page (notebook-level edit access). */
export function mustManage(a: Access | null): Access {
  const ok = mustAccess(a);
  if (!ok.canManage) throw new HttpError(403, 'Only people with edit access to its notebook can do that');
  return ok;
}

/**
 * May share the page with others (page shares, share links): Manage on its notebook (migration 029; before it, any
 * member could in a shared notebook, only the creator in a private one).
 */
export function canSharePage(a: Access): boolean {
  if (!a.canManage || a.locked) return false; // a locked page is its owner's alone
  return a.manage;
}

/** SQL predicate: @userId holds a page share on the page whose id is `pageIdExpr`. */
export const pageSharedSql = (pageIdExpr: string) =>
  `EXISTS (SELECT 1 FROM page_shares psh WHERE psh.page_id = ${pageIdExpr} AND psh.user_id = @userId)`;

/**
 * SQL predicate: page `pg` (in notebook `n`) is visible to @userId — through its notebook
 * (workspace membership included) or through a page share.
 */
export const PAGE_VISIBLE = `(pg.deleted_at IS NULL AND (pg.locked_by IS NULL OR pg.locked_by = @userId) AND ((${NOTEBOOK_VISIBLE}
    AND EXISTS (SELECT 1 FROM workspace_members pvm WHERE pvm.workspace_id = n.workspace_id AND pvm.user_id = @userId))
  OR ${pageSharedSql('pg.id')}))`;
/**
 * PAGE_VISIBLE without any locked page, the caller's own included. For listings that carry content, and for the
 * AI connector (server/mcp/), which never sees locked pages at all, not even their titles.
 */
export const PAGE_VISIBLE_NO_LOCKED = `(${PAGE_VISIBLE} AND pg.locked_by IS NULL)`;

export function mustAccess<T extends Access | null>(a: T, edit = false): NonNullable<T> {
  if (!a) throw new HttpError(404, 'Not found');
  if (edit && !a.canEdit) throw new HttpError(403, 'You have view-only access');
  return a as NonNullable<T>;
}

/**
 * SQL predicate for tasks visible to @userId, given alias `t`.
 * A task on a page is visible to the members who can open its notebook (grants, migration 029). A standalone task
 * is visible to its audience (tasks.audience, migration 029): the workspace, its team ('team', subteams included),
 * or nobody else ('private', which is what private_owner_only, migration 010, became). The assignee and creator can
 * always see it. Someone with a page share (migration
 * 013) also sees the tasks that live on that page, member or not, except
 * private_owner_only ones. Tasks on a page someone else locked (server/locks.ts) don't exist for anyone else,
 * assignee and creator included. This one also matches tasks in Trash (who may restore them); reads use TASK_VISIBLE.
 */
export const TASK_VISIBLE_ANY = `((
  (EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = t.workspace_id AND wm.user_id = @userId)
  AND (
    (t.page_id IS NULL AND (t.audience = 'workspace' OR (t.audience = 'team' AND t.team_id IN ${MY_GROUPS_SQL('t.workspace_id')})))
    OR t.assignee_id = @userId
    OR t.created_by = @userId
    OR EXISTS (
      SELECT 1 FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id
      WHERE p.id = t.page_id AND ${NOTEBOOK_VISIBLE_ANY}
    )
  ))
  OR (t.page_id IS NOT NULL AND t.private_owner_only = 0 AND ${pageSharedSql('t.page_id')}
      AND EXISTS (SELECT 1 FROM pages tp WHERE tp.id = t.page_id AND tp.deleted_at IS NULL))
)
  AND NOT EXISTS (SELECT 1 FROM pages lkp WHERE lkp.id = t.page_id AND lkp.locked_by IS NOT NULL AND lkp.locked_by != @userId))`;

/** TASK_VISIBLE_ANY for live tasks only: a task in Trash (tasks.deleted_at, migration 031) is hidden from every read. */
export const TASK_VISIBLE = `(t.deleted_at IS NULL AND ${TASK_VISIBLE_ANY})`;

/** SQL predicate: task `t` lives on a locked page (anyone's). Content of such tasks goes out redacted, if at all. */
export const TASK_ON_LOCKED_PAGE = `EXISTS (SELECT 1 FROM pages lkq WHERE lkq.id = t.page_id AND lkq.locked_by IS NOT NULL)`;
/** TASK_VISIBLE without tasks on locked pages, the caller's own included (the AI connector). */
export const TASK_VISIBLE_NO_LOCKED = `(${TASK_VISIBLE} AND NOT ${TASK_ON_LOCKED_PAGE})`;

export function taskVisible(taskId: string, userId: string): boolean {
  return runSync(db, core.taskVisible(taskId, userId));
}

/** taskVisible, but never a task on a locked page (the AI connector). */
export function taskVisibleNoLocked(taskId: string, userId: string): boolean {
  return runSync(db, core.taskVisibleNoLocked(taskId, userId));
}
