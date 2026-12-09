// The Trash view's API: list what was deleted, restore it, delete it for good, empty the Trash. See server/data/trash/.
import { Router } from 'express';
import { requireRole } from '../data/access/repo.ts';
import { withAccountScope, withOrgScope } from '../data/db.ts';
import * as trash from '../data/trash/repo.ts';
import { HttpError, h, param } from '../http.ts';
import type { TrashKind } from '../trash.ts';

export const trashRoutes = Router();

const kindOf = (v: string): TrashKind => {
  if (v !== 'page' && v !== 'section' && v !== 'notebook' && v !== 'task') throw new HttpError(404, 'Not found');
  return v;
};

// What the caller may see of the workspace's Trash (viewers and page-share holders: nothing).
trashRoutes.get(
  '/workspaces/:id/trash',
  h((req) => {
    const workspaceId = param(req, 'id');
    return withOrgScope(workspaceId, async (db) => {
      await requireRole(db, workspaceId, req.user.id, 'viewer');
      return trash.listTrash(db, workspaceId, req.user.id);
    });
  }),
);

trashRoutes.post(
  '/trash/:kind/:id/restore',
  // { placeLine: false } for a task: its line is already back (the editor's own undo put it there).
  h((req) => withAccountScope(req.user.id, (db) => trash.restoreItem(db, kindOf(param(req, 'kind')), param(req, 'id'), req.user.id, { placeLine: req.body?.placeLine !== false }))),
);

trashRoutes.delete(
  '/trash/:kind/:id',
  h((req) =>
    withAccountScope(req.user.id, async (db) => {
      await trash.purgeItem(db, kindOf(param(req, 'kind')), param(req, 'id'), req.user.id);
      return { ok: true };
    }),
  ),
);

// Owners and admins only.
trashRoutes.delete(
  '/workspaces/:id/trash',
  h((req) => {
    const workspaceId = param(req, 'id');
    return withOrgScope(workspaceId, async (db) => {
      await requireRole(db, workspaceId, req.user.id, 'viewer');
      return { removed: await trash.emptyTrash(db, workspaceId, req.user.id) };
    });
  }),
);
