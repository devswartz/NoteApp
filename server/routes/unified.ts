// Unified workspaces, phase 2 (docs/design/unified-workspaces.md, docs/design/unified-workspaces-server-notes.md):
// the account-wide calls and the notebook grants API. Owner: Collaboration & Access.
//
//   GET    /tree                                   everything the user can see, all workspaces, grouped by workspace
//   GET    /tasks?workspace=a,b                    one task list across workspaces (default: all of mine)
//   GET    /tasks/completed?workspace=&before=     the same, completed, newest first
//   GET    /search?q=&workspace=&limit=            search across workspaces
//   GET    /notebooks/:id/grants                   who has access (Manage)
//   PUT    /notebooks/:id/grants {grants}          replace them (Manage)
//   POST   /notebooks/:id/grants {principalKind, principalId, role}   add or change one (Manage)
//   DELETE /notebooks/:id/grants/:kind/:principalId                   remove one (Manage)
//   POST   /notebooks/:id/take-over                an admin takes a notebook nobody can manage any more
//
// Every read goes through the same predicates as the per-workspace calls (server/access.ts), limited to workspaces
// the caller is a member of. Page shares from workspaces the caller isn't in stay in GET /shared-pages, as before.
import { Router, type Request } from 'express';
import { db } from '../db.ts';
import {
  NOTEBOOK_VISIBLE_ANY,
  accessChanged,
  atLeast,
  mustAccess,
  notebookAccess,
  notebookAccessAny,
  requireRole,
  roleIn,
  type GrantRole,
} from '../access.ts';
import { publish } from '../events.ts';
import { assertPrincipalsIn, grantsOf, namedGrants, orphaned, parseGrant, putGrant, replaceGrants, syncVisibility, type GrantInput, type PrincipalKind } from '../grants.ts';
import { lockersIn, viewTasks } from '../locks.ts';
import { myWorkspaces, treeNotebooks, treePages, treeSections } from '../accountTree.ts';
import { refreshTasksForNotebook } from '../tree.ts';
import { listCompletedIn, listTasksIn } from '../tasks.ts';
import { searchIn } from './search.ts';
import { recordActivity } from './activity.ts';
import { HttpError, h, param } from '../http.ts';
import type { NotebookGrants, OtherNotebook, Role, UnifiedTree } from '../../shared/types.ts';

export const unifiedRoutes = Router();

// The user's own workspace order (migration 033; set by PUT /me/workspace-order, server/routes/accessRequests.ts).
/** The saved workspace order of a user (null when never set or unreadable). */
export function workspaceOrderOf(userId: string): string[] | null {
  const raw = db.prepare('SELECT workspace_order FROM users WHERE id = ?').pluck().get(userId) as string | null | undefined;
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : null;
  } catch {
    return null;
  }
}

/**
 * The `?workspace=a,b` filter: the ids asked for (each must be one of the caller's workspaces: 404 otherwise, as for
 * the per-workspace calls), or every workspace the caller is in.
 */
function workspaceFilter(req: Request): string[] {
  const raw = req.query.workspace;
  const asked = (Array.isArray(raw) ? raw.join(',') : typeof raw === 'string' ? raw : '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!asked.length) return myWorkspaces(req.user.id).map((w) => w.id);
  if (asked.length > 100) throw new HttpError(400, 'Too many workspaces');
  for (const id of asked) requireRole(id, req.user.id, 'viewer');
  return [...new Set(asked)];
}

// ───────────── GET /tree ─────────────

unifiedRoutes.get(
  '/tree',
  h((req) => {
    const userId = req.user.id;
    const workspaces = myWorkspaces(userId);
    const p = { userId, ws: JSON.stringify(workspaces.map((w) => w.id)) };
    // The same reads the change feed (server/feed.ts) uses, so a client following it ends up with these records.
    const notebooks = treeNotebooks(userId, workspaces);
    const sections = treeSections(userId, workspaces);
    const pages = treePages(userId, workspaces);
    // Trashed pages (for the tasks that stay on them), in the workspaces where the caller is a member or above.
    const editable = JSON.stringify(workspaces.filter((w) => atLeast(w.role, 'member')).map((w) => w.id));
    const trashedPages = db
      .prepare(
        `SELECT pg.id, pg.title FROM pages pg JOIN sections s ON s.id = pg.section_id JOIN notebooks n ON n.id = s.notebook_id
         WHERE n.workspace_id IN (SELECT value FROM json_each(@editable)) AND pg.deleted_at IS NOT NULL AND ${NOTEBOOK_VISIBLE_ANY}
           AND (pg.locked_by IS NULL OR pg.locked_by = @userId)`,
      )
      .all({ ...p, editable }) as { id: string; title: string }[];
    // Owners and admins: the names and owners of the other notebooks in their workspaces, never their content (decision 3).
    const others = db.prepare(
      `SELECT n.id, n.name, n.color, n.created_by AS createdBy, u.name AS createdByName FROM notebooks n LEFT JOIN users u ON u.id = n.created_by
       WHERE n.workspace_id = @wsId AND n.deleted_at IS NULL AND NOT ${NOTEBOOK_VISIBLE_ANY} ORDER BY n.position`,
    );
    const def = workspaces.find((w) => w.isDefault)?.id ?? null;
    return {
      defaultWorkspaceId: def,
      workspaceOrder: workspaceOrderOf(userId),
      workspaces: workspaces.map((w) => ({
        ...w,
        notebooks: notebooks.filter((n) => n.workspaceId === w.id),
        ...(atLeast(w.role, 'admin') ? { otherNotebooks: others.all({ wsId: w.id, userId }) as OtherNotebook[] } : {}),
      })),
      sections,
      pages,
      trashedPages,
    } satisfies UnifiedTree;
  }),
);

// ───────────── Tasks and search across workspaces ─────────────

unifiedRoutes.get(
  '/tasks',
  h((req) => viewTasks(listTasksIn(workspaceFilter(req), req.user.id), req.user.id)),
);

unifiedRoutes.get(
  '/tasks/completed',
  h((req) => {
    const before = typeof req.query.before === 'string' && req.query.before ? req.query.before : null;
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
    return viewTasks(listCompletedIn(workspaceFilter(req), req.user.id, before, limit), req.user.id);
  }),
);

unifiedRoutes.get(
  '/search',
  h((req) => {
    const ws = workspaceFilter(req);
    const q = String(req.query.q ?? '').trim().slice(0, 200);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
    return searchIn(ws, req.user.id, q, limit);
  }),
);

// ───────────── Notebook grants ─────────────

/** The notebook, for someone holding Manage on it. 404 without access, 403 without Manage. */
function managed(req: Request) {
  const id = param(req, 'id');
  const a = mustAccess(notebookAccess(id, req.user.id));
  if (!a.manage) throw new HttpError(403, 'Only people who can manage this notebook can see or change who has access', 'not_manager');
  return a;
}

function grantsView(notebookId: string): NotebookGrants {
  const nb = db.prepare('SELECT workspace_id AS workspaceId, created_by AS createdBy, visibility FROM notebooks WHERE id = ?').get(notebookId) as Pick<
    NotebookGrants,
    'workspaceId' | 'createdBy' | 'visibility'
  >;
  return { notebookId, ...nb, grants: namedGrants(notebookId) };
}

/** Effective access of every member of the workspace to the notebook (who to tell after a change). */
function accessMap(workspaceId: string, notebookId: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const { user_id } of db.prepare('SELECT user_id FROM workspace_members WHERE workspace_id = ?').all(workspaceId) as { user_id: string }[]) {
    const a = notebookAccessAny(notebookId, user_id);
    m.set(user_id, a?.notebookRole ?? '');
  }
  return m;
}

const nbName = (id: string) => (db.prepare('SELECT name FROM notebooks WHERE id = ?').pluck().get(id) as string | undefined) ?? '';

/** Apply `next` as the notebook's grants, then tell everyone whose access changed. `req` only names who did it. */
export function applyGrants(req: Pick<Request, 'user'>, notebookId: string, workspaceId: string, next: GrantInput[], summary: string) {
  if (next.length > 500) throw new HttpError(400, 'Too many grants');
  assertPrincipalsIn(workspaceId, next);
  const current = grantsOf(notebookId);
  const same =
    current.length === next.length &&
    next.every((g) => current.some((c) => c.principalKind === g.principalKind && c.principalId === g.principalId && c.role === g.role));
  // A notebook holding a locked page is its locker's alone (server/locks.ts): its grants can't change.
  if (!same && lockersIn(notebookId).length)
    throw new HttpError(400, 'This notebook has a locked page. Remove its lock, or move it out, before sharing the notebook.', 'has_locked_page');
  const before = accessMap(workspaceId, notebookId);
  const { changed, narrowed } = replaceGrants(notebookId, workspaceId, next, req.user.id);
  if (!changed) return grantsView(notebookId);
  const after = accessMap(workspaceId, notebookId);
  const affected = [...new Set([...before.keys(), ...after.keys()])].filter((u) => before.get(u) !== after.get(u));
  if (narrowed) accessChanged(); // open editors and sockets re-check themselves
  publish({ type: 'tree', workspaceId });
  if (affected.length) publish({ type: 'grants', workspaceId, notebookId }, { userIds: affected });
  refreshTasksForNotebook(notebookId);
  recordActivity({ workspaceId, notebookId, private: true, actorId: req.user.id, verb: 'shared', targetType: 'notebook', targetId: notebookId, summary });
  return grantsView(notebookId);
}

export const asInput = (g: { principalKind: PrincipalKind; principalId: string; role: GrantRole }): GrantInput => ({
  principalKind: g.principalKind,
  principalId: g.principalId,
  role: g.role,
});

unifiedRoutes.get(
  '/notebooks/:id/grants',
  h((req) => grantsView(managed(req).notebookId)),
);

unifiedRoutes.put(
  '/notebooks/:id/grants',
  h((req) => {
    const a = managed(req);
    if (!Array.isArray(req.body.grants)) throw new HttpError(400, 'grants must be a list');
    const next = (req.body.grants as unknown[]).map(parseGrant);
    return applyGrants(req, a.notebookId, a.workspaceId, next, `changed who can open notebook “${nbName(a.notebookId)}”`);
  }),
);

unifiedRoutes.post(
  '/notebooks/:id/grants',
  h((req) => {
    const a = managed(req);
    const g = parseGrant(req.body);
    const next = [...grantsOf(a.notebookId).filter((c) => !(c.principalKind === g.principalKind && c.principalId === g.principalId)).map(asInput), g];
    return applyGrants(req, a.notebookId, a.workspaceId, next, `shared notebook “${nbName(a.notebookId)}”`);
  }),
);

unifiedRoutes.delete(
  '/notebooks/:id/grants/:kind/:principalId',
  h((req) => {
    const a = managed(req);
    const kind = param(req, 'kind');
    const pid = param(req, 'principalId');
    const cur = grantsOf(a.notebookId);
    if (!cur.some((c) => c.principalKind === kind && c.principalId === pid)) throw new HttpError(404, 'No such grant');
    const next = cur.filter((c) => !(c.principalKind === kind && c.principalId === pid)).map(asInput);
    return applyGrants(req, a.notebookId, a.workspaceId, next, `changed who can open notebook “${nbName(a.notebookId)}”`);
  }),
);

// An owner or admin takes over a notebook nobody in the workspace can manage any more (its last manager left, or
// was demoted to viewer). Refused while anyone can still manage it: admins see names, not content (decision 3).
unifiedRoutes.post(
  '/notebooks/:id/take-over',
  h((req) => {
    const id = param(req, 'id');
    const nb = db.prepare('SELECT workspace_id AS workspaceId, name FROM notebooks WHERE id = ?').get(id) as { workspaceId: string; name: string } | undefined;
    const role: Role | null = nb ? roleIn(nb.workspaceId, req.user.id) : null;
    if (!nb || !role) throw new HttpError(404, 'Not found');
    if (!atLeast(role, 'admin')) throw new HttpError(403, 'Only workspace owners and admins can take over a notebook');
    if (!orphaned(id, nb.workspaceId)) throw new HttpError(409, 'Someone can still manage this notebook. Ask them to share it with you.', 'has_manager');
    if (lockersIn(id).length) throw new HttpError(400, 'This notebook has a locked page.', 'has_locked_page');
    db.transaction(() => {
      putGrant(id, 'user', req.user.id, 'manage', req.user.id);
      syncVisibility(id);
    })();
    publish({ type: 'tree', workspaceId: nb.workspaceId });
    publish({ type: 'grants', workspaceId: nb.workspaceId, notebookId: id }, { userIds: [req.user.id] });
    refreshTasksForNotebook(id);
    recordActivity({
      workspaceId: nb.workspaceId,
      notebookId: id, // listed for the people who can open it: names of notebooks stay with their holders
      actorId: req.user.id,
      verb: 'took-over',
      targetType: 'notebook',
      targetId: id,
      summary: `took over notebook “${nb.name}”, which nobody could manage any more`,
    });
    return grantsView(id);
  }),
);
