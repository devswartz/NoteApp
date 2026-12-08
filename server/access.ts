// Access-control helpers. All authorisation decisions go through here.
import { db } from './db.ts';
import type { Role } from '../shared/types.ts';
import { currentViewer } from './viewer.ts';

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
  constructor(public status: number, message: string, code?: string) {
    super(message);
    if (code) this.code = code;
  }
}

export function roleIn(workspaceId: string, userId: string): Role | null {
  const row = db
    .prepare('SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?')
    .get(workspaceId, userId) as { role: Role } | undefined;
  return row?.role ?? null;
}

export function atLeast(role: Role | null, min: Role): boolean {
  return role !== null && RANK[role] >= RANK[min];
}

/** Throws unless the user has at least `min` role in the workspace. Returns the role. */
export function requireRole(workspaceId: string, userId: string, min: Role): Role {
  const role = roleIn(workspaceId, userId);
  if (!role) throw new HttpError(404, 'Workspace not found');
  if (!atLeast(role, min)) throw new HttpError(403, 'You do not have permission to do that');
  return role;
}

// ── Notebook grants (migration 029, docs/design/unified-workspaces-server-notes.md) ──
// A notebook is open to whoever holds a grant on it: to them ('user'), to a team they are in ('team';
// a grant to a team also covers its subteams' members) or to the whole workspace ('workspace'). The effective role
// is the highest matching grant, capped by the workspace role (a viewer stays view-only). Workspace membership is
// still required on top (callers check it, as before); no workspace role opens a notebook by itself.

export type GrantRole = 'view' | 'edit' | 'manage';
export const GRANT_RANK: Record<GrantRole, number> = { view: 1, edit: 2, manage: 3 };
const RANK_GRANT: GrantRole[] = ['view', 'view', 'edit', 'manage'];

/** SQL: ids of the teams in workspace `ws` that @userId is in, directly or through one of their subteams. */
export const MY_GROUPS_SQL = (ws: string) =>
  `(SELECT tg.id FROM teams tg WHERE tg.workspace_id = ${ws} AND EXISTS (SELECT 1 FROM team_members tgm JOIN teams tgs ON tgs.id = tgm.team_id
     WHERE tgm.user_id = @userId AND (tgs.id = tg.id OR tgs.parent_id = tg.id)))`;

/** SQL: grant row `g` applies to @userId, for a notebook in workspace `ws`. */
const GRANT_MATCHES = (g: string, ws: string) =>
  `((${g}.principal_kind = 'user' AND ${g}.principal_id = @userId)
    OR (${g}.principal_kind = 'workspace' AND ${g}.principal_id = ${ws})
    OR (${g}.principal_kind = 'team' AND ${g}.principal_id IN ${MY_GROUPS_SQL(ws)}))`;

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
export const NOTEBOOK_VISIBLE_ANY = `EXISTS (SELECT 1 FROM notebook_grants nbv WHERE nbv.notebook_id = n.id AND ${GRANT_MATCHES('nbv', 'n.workspace_id')})`;
/** The same, for notebooks that are not in Trash (everything outside the Trash view itself). */
export const NOTEBOOK_VISIBLE = `(n.deleted_at IS NULL AND ${NOTEBOOK_VISIBLE_ANY})`;

/** @userId's grant on a notebook, before the workspace-role cap. Null: none. */
export function notebookGrant(notebookId: string, userId: string): GrantRole | null {
  const r = db.prepare(`SELECT ${NOTEBOOK_GRANT_RANK} FROM notebooks n WHERE n.id = @notebookId`).pluck().get({ notebookId, userId }) as number | null | undefined;
  return r ? RANK_GRANT[r]! : null;
}

/** The grant role a workspace role allows at most (viewers: view). */
export function capGrant(grant: GrantRole, role: Role): GrantRole {
  return role === 'viewer' ? 'view' : grant;
}

/** True if `userId` holds a personal grant on the notebook (what old clients call "shared with"). */
export function isSharedWith(notebookId: string, userId: string): boolean {
  return !!db.prepare("SELECT 1 FROM notebook_grants WHERE notebook_id = ? AND principal_kind = 'user' AND principal_id = ?").get(notebookId, userId);
}

interface NotebookCtx {
  workspaceId: string;
  notebookId: string;
  visibility: string;
  createdBy: string;
}

function notebookCtx(notebookId: string, withTrashed = false): NotebookCtx | null {
  return (
    (db
      .prepare(
        `SELECT workspace_id AS workspaceId, id AS notebookId, visibility, created_by AS createdBy FROM notebooks WHERE id = ?${withTrashed ? '' : ' AND deleted_at IS NULL'}`,
      )
      .get(notebookId) as NotebookCtx) ?? null
  );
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
  if (!sid) return false;
  const r = db.prepare('SELECT expires_at FROM lock_unlocks WHERE family_id = ? AND user_id = ?').get(sid, userId) as { expires_at: string } | undefined;
  return !!r && r.expires_at > new Date().toISOString();
}

/**
 * May the current viewer (server/viewer.ts) read the content of a page locked by `lockedBy` (null = not locked),
 * acting as `userId`? Only its owner, on a sign-in that has unlocked. No viewer (timers, the AI connector,
 * upload links) means no.
 */
export function lockOpen(lockedBy: string | null, userId: string): boolean {
  if (!lockedBy) return true;
  if (lockedBy !== userId) return false;
  const v = currentViewer();
  return !!v && v.userId === userId && sessionUnlocked(userId, v.sid);
}

/** Who locked this page (null if it isn't locked or doesn't exist). */
export function pageLockedBy(pageId: string | null | undefined): string | null {
  if (!pageId) return null;
  return (db.prepare('SELECT locked_by FROM pages WHERE id = ?').pluck().get(pageId) as string | null | undefined) ?? null;
}

function accessFor(ctx: NotebookCtx | null, userId: string): Access | null {
  if (!ctx) return null;
  const role = roleIn(ctx.workspaceId, userId);
  if (!role) return null;
  const grant = notebookGrant(ctx.notebookId, userId);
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

/** Access to a notebook that is not in Trash (a trashed notebook is gone as far as everything else is concerned). */
export function notebookAccess(notebookId: string, userId: string) {
  return accessFor(notebookCtx(notebookId), userId);
}

/** Access to a notebook whether or not it is in Trash: what the Trash view itself uses. */
export function notebookAccessAny(notebookId: string, userId: string) {
  return accessFor(notebookCtx(notebookId, true), userId);
}

export function sectionAccess(sectionId: string, userId: string) {
  const row = db.prepare('SELECT notebook_id FROM sections WHERE id = ? AND deleted_at IS NULL').get(sectionId) as
    | { notebook_id: string }
    | undefined;
  return row ? notebookAccess(row.notebook_id, userId) : null;
}

/** The page share `userId` holds on `pageId`, if any. */
export function pageShare(pageId: string, userId: string): { canEdit: boolean } | null {
  const r = db.prepare('SELECT can_edit FROM page_shares WHERE page_id = ? AND user_id = ?').get(pageId, userId) as { can_edit: number } | undefined;
  return r ? { canEdit: !!r.can_edit } : null;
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
  const row = db
    .prepare('SELECT s.notebook_id, n.workspace_id, p.deleted_at, p.locked_by FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE p.id = ?')
    .get(pageId) as { notebook_id: string; workspace_id: string; deleted_at: string | null; locked_by: string | null } | undefined;
  if (!row) return null;
  if (row.locked_by) {
    // A locked page (server/locks.ts) exists only for whoever locked it, and its content only while they have it
    // unlocked on this sign-in. `ignoreLock` is for the few title-level actions on one's own locked page (opening
    // the lock screen, moving it, removing the lock) and for internal checks that serve no content.
    if (row.locked_by !== userId) return null;
    if (!opts.ignoreLock && !lockOpen(row.locked_by, userId)) return null;
    const a = pageAccessUnlocked(pageId, userId, row);
    return a && { ...a, locked: true };
  }
  return pageAccessUnlocked(pageId, userId, row);
}

function pageAccessUnlocked(pageId: string, userId: string, row: { notebook_id: string; workspace_id: string; deleted_at: string | null }): Access | null {
  if (row.deleted_at) {
    // In Trash: only the people who could restore it (members who can see its notebook) may look, and only look.
    const a = notebookAccessAny(row.notebook_id, userId);
    return a && a.canEdit ? { ...a, canEdit: false, canManage: false, manage: false, trashed: true } : null;
  }
  const nb = notebookAccess(row.notebook_id, userId);
  const share = pageShare(pageId, userId);
  if (nb) return nb;
  if (!share) return null;
  const role = roleIn(row.workspace_id, userId);
  return {
    workspaceId: row.workspace_id,
    notebookId: row.notebook_id,
    role: role ?? 'viewer',
    // Members: min(share, role). Outside the workspace: the share (#98 follow-up).
    canEdit: share.canEdit && (role === null || atLeast(role, 'member')),
    isNotebookOwner: false,
    member: !!role,
    canManage: false,
    viaPageShare: true,
    notebookRole: null,
    manage: false,
  };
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
  const row = db
    .prepare('SELECT n.workspace_id AS ws FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE p.id = ?')
    .get(pageId) as { ws: string } | undefined;
  if (!row) return [];
  const candidates = db
    .prepare(
      `SELECT u.id, u.name, u.color FROM users u WHERE u.id IN (
         SELECT user_id FROM workspace_members WHERE workspace_id = ? UNION SELECT user_id FROM page_shares WHERE page_id = ?)
       ORDER BY u.name`,
    )
    .all(row.ws, pageId) as { id: string; name: string; color: string }[];
  const out: PagePerson[] = [];
  for (const c of candidates) {
    const a = pageAccess(pageId, c.id);
    if (a) out.push({ ...c, member: a.member, canEdit: a.canEdit });
  }
  return out;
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
  return !!db.prepare(`SELECT 1 FROM tasks t WHERE t.id = @taskId AND ${TASK_VISIBLE}`).get({ taskId, userId });
}

/** taskVisible, but never a task on a locked page (the AI connector). */
export function taskVisibleNoLocked(taskId: string, userId: string): boolean {
  return !!db.prepare(`SELECT 1 FROM tasks t WHERE t.id = @taskId AND ${TASK_VISIBLE_NO_LOCKED}`).get({ taskId, userId });
}
