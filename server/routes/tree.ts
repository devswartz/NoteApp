// Workspace tree: notebooks and sections (pages are in pages.ts). Owner: Editor & Notes.
import { Router } from 'express';
import { newId, now, pickColor } from '../db.ts';
import { accessChanged } from '../access.ts';
import { atLeast, mustAccess, notebookAccess, requireRole, roleIn, sectionAccess } from '../data/access/repo.ts';
import { inTx } from '../platform/db/index.ts';
import { withAccountScope, withOrgScope, type Db } from '../data/db.ts';
import * as tree from '../data/tree/repo.ts';
import { makePrivate, shareWithWorkspace } from '../data/grants/repo.ts';
import { publish } from '../events.ts';
import { dropForeignPageShares } from '../workspaces.ts';
import { trashNotebook, trashSection } from '../data/trash/repo.ts';
import { copyPage, validColor } from '../tree.ts';
import { assertLockedMayMoveTo, assertNoLockedPages, lockersInSections } from '../locks.ts';
import { HttpError, h, param, str } from '../http.ts';

export const treeRoutes = Router();

treeRoutes.get(
  '/workspaces/:id/tree',
  h((req) => {
    const workspaceId = param(req, 'id');
    return withOrgScope(workspaceId, async (db) => {
      await requireRole(db, workspaceId, req.user.id, 'viewer');
      // Pages in the Trash, for the tasks that stay on them ("<title> · in Trash"): only for people who could restore them.
      const role = await roleIn(db, workspaceId, req.user.id);
      return tree.workspaceTree(db, workspaceId, req.user.id, !!role && atLeast(role, 'member'));
    });
  }),
);

treeRoutes.post(
  '/workspaces/:id/notebooks',
  h((req) => {
    const wsId = param(req, 'id');
    return withOrgScope(wsId, async (db) => {
      await requireRole(db, wsId, req.user.id, 'member');
      const id = newId();
      // Access comes from grants (migration 029); the notebooks_initial_grants trigger gives the creator Manage, and a
      // 'shared' notebook a grant to the whole workspace. Clients from before unified workspaces send 'shared' (or
      // nothing, which meant shared to them); new clients send 'private' and then share with the people they pick.
      const visibility = req.body.visibility === 'private' ? 'private' : 'shared';
      const name = str(req.body.name, 'Name', 100);
      const color = validColor(req.body.color, pickColor);
      // Every notebook starts with one section so there is somewhere to write.
      const sectionId = newId();
      await inTx(db, async (tx) => {
        await tree.insertNotebook(tx, { id, workspaceId: wsId, name, color, visibility, createdBy: req.user.id, position: await tree.nextPos(tx, 'notebooks', 'workspace_id', wsId), createdAt: now() });
        await tree.insertSection(tx, { id: sectionId, notebookId: id, parentId: null, name: 'General', color: pickColor(), position: 1, createdAt: now() });
      });
      publish({ type: 'tree', workspaceId: wsId });
      return { id, sectionId };
    });
  }),
);

const badColour = () => {
  throw new HttpError(400, 'Colour must look like #4f46e5');
};

treeRoutes.patch(
  '/notebooks/:id',
  h(async (req) => {
    const id = param(req, 'id');
    const a = mustAccess(await withAccountScope(req.user.id, (db) => notebookAccess(db, id, req.user.id)), true);
    return withOrgScope(a.workspaceId, async (db) => {
      const b = req.body;
      if (b.name !== undefined) await tree.setColumn(db, 'notebooks', 'name', id, str(b.name, 'Name', 100));
      if (b.color !== undefined) await tree.setColumn(db, 'notebooks', 'color', id, validColor(b.color, badColour));
      if (typeof b.position === 'number') await tree.setColumn(db, 'notebooks', 'position', id, b.position);
      let removedPageShares = 0;
      if (b.visibility !== undefined) {
        // Old clients' toggle, mapped onto grants (server/data/grants/repo.ts): 'shared' adds a grant to the whole
        // workspace, 'private' leaves the creator and the old "shared with" list.
        if (!a.isNotebookOwner || !a.manage) throw new HttpError(403, 'Only the notebook creator can change its visibility');
        if (!['shared', 'private'].includes(b.visibility)) throw new HttpError(400, 'Invalid visibility');
        if (b.visibility === 'shared') assertNoLockedPages(id); // locked pages stay in a space only their owner can see
        const was = await tree.notebookVisibility(db, id);
        if (b.visibility === 'shared') await shareWithWorkspace(db, id, req.user.id);
        else await makePrivate(db, id);
        // Made private: single-page shares someone else granted on its pages end (#98).
        if (was !== 'private' && b.visibility === 'private') removedPageShares = await dropForeignPageShares(db, id);
        accessChanged(); // collaborators may have lost access
        await tree.refreshTasksForNotebook(db, id);
      }
      publish({ type: 'tree', workspaceId: a.workspaceId });
      return { ok: true, removedPageShares };
    });
  }),
);

treeRoutes.delete(
  '/notebooks/:id',
  h(async (req) => {
    const id = param(req, 'id');
    const a = mustAccess(await withAccountScope(req.user.id, (db) => notebookAccess(db, id, req.user.id)), true);
    // Manage on the notebook (migration 029). Right after the migration that is its creator, and for a shared
    // notebook also the workspace's owners and admins: the people who could delete it before.
    if (!a.manage) throw new HttpError(403, 'Only people who can manage this notebook can delete it');
    // To the Trash, not gone: it can be restored for 60 days (server/data/trash/).
    const t = await withOrgScope(a.workspaceId, (db) => trashNotebook(db, id, a.workspaceId, req.user.id));
    return { ok: true, ...t };
  }),
);

treeRoutes.post(
  '/notebooks/:id/sections',
  h(async (req) => {
    const notebookId = param(req, 'id');
    const a = mustAccess(await withAccountScope(req.user.id, (db) => notebookAccess(db, notebookId, req.user.id)), true);
    // { parentId } makes it a subsection of that section (same notebook, at most MAX_SECTION_DEPTH levels).
    const parentId = typeof req.body.parentId === 'string' && req.body.parentId ? req.body.parentId : null;
    const id = newId();
    await withOrgScope(a.workspaceId, (db) =>
      inTx(db, async (tx) => {
        await tree.checkSectionParent(tx, null, notebookId, parentId);
        const name = str(req.body.name, 'Name', 100);
        const color = validColor(req.body.color, pickColor);
        await tree.insertSection(tx, { id, notebookId, parentId, name, color, position: await tree.nextSectionPos(tx, notebookId, parentId), createdAt: now() });
      }),
    );
    publish({ type: 'tree', workspaceId: a.workspaceId });
    return { id };
  }),
);

treeRoutes.patch(
  '/sections/:id',
  h(async (req) => {
    const id = param(req, 'id');
    const a = mustAccess(await withAccountScope(req.user.id, (db) => sectionAccess(db, id, req.user.id)), true);
    const b = req.body;
    const moved = await withOrgScope(a.workspaceId, async (db) => {
      // Name and colour are saved one by one, as before (a bad colour after a good name keeps the name).
      if (b.name !== undefined) await tree.setColumn(db, 'sections', 'name', id, str(b.name, 'Name', 100));
      if (b.color !== undefined) await tree.setColumn(db, 'sections', 'color', id, validColor(b.color, badColour));
      // The move and the positions ran as one uninterrupted run before: one transaction.
      return inTx(db, async (tx) => {
        let moved: string | null = null;
        if ((b.notebookId !== undefined && b.notebookId !== a.notebookId) || b.parentId !== undefined) {
          const notebookId = b.notebookId !== undefined ? String(b.notebookId) : a.notebookId;
          const parentId = b.parentId === undefined ? (notebookId === a.notebookId ? await tree.sectionParent(tx, id) : null) : b.parentId ? String(b.parentId) : null;
          moved = await moveSectionTo(tx, id, a, notebookId, parentId, req.user.id);
          if (typeof b.position !== 'number') await tree.setColumn(tx, 'sections', 'position', id, await tree.sectionPositionAt(tx, notebookId, parentId, Infinity, id));
        }
        if (typeof b.position === 'number') await tree.setColumn(tx, 'sections', 'position', id, b.position);
        return moved;
      });
    });
    if (moved) await afterSectionMoved(a.workspaceId, moved);
    publish({ type: 'tree', workspaceId: a.workspaceId });
    return { ok: true };
  }),
);

treeRoutes.delete(
  '/sections/:id',
  h(async (req) => {
    const id = param(req, 'id');
    const a = mustAccess(await withAccountScope(req.user.id, (db) => sectionAccess(db, id, req.user.id)), true);
    // Its subsections and pages go with it, to the Trash (server/data/trash/).
    const t = await withOrgScope(a.workspaceId, (db) => trashSection(db, id, a.workspaceId, req.user.id));
    return { ok: true, ...t };
  }),
);

/**
 * Move a section (with its subsections and pages) under `parentId`, or to the top level of
 * `notebookId` when it's null; the notebook may be another one in the same workspace.
 * Checks access to the target, cycles and the depth limit. Position is set by the caller.
 * Call inside a transaction. Returns the target notebook when it changed (then call afterSectionMoved after the commit).
 */
async function moveSectionTo(tx: Db, id: string, a: { workspaceId: string; notebookId: string }, notebookId: string, parentId: string | null, userId: string) {
  const t = notebookId === a.notebookId ? a : mustAccess(await notebookAccess(tx, notebookId, userId), true);
  if (t.workspaceId !== a.workspaceId) throw new HttpError(400, 'Cannot move between workspaces');
  await tree.checkSectionParent(tx, id, notebookId, parentId);
  const subtree = await tree.sectionSubtree(tx, id);
  // A section holding locked pages only goes where nobody but their owner can see them (server/locks.ts).
  // sync-in-tx: locks.ts is not ported yet.
  if (notebookId !== a.notebookId) assertLockedMayMoveTo(lockersInSections(subtree), notebookId);
  await tree.setColumn(tx, 'sections', 'parent_id', id, parentId);
  if (notebookId !== a.notebookId) {
    for (const s of subtree) await tree.setColumn(tx, 'sections', 'notebook_id', s, notebookId);
    return notebookId;
  }
  return null;
}

/** A section moved to another notebook: visibility may differ between the two. */
async function afterSectionMoved(workspaceId: string, notebookId: string) {
  accessChanged(); // collaborators may have lost access to its pages
  await withOrgScope(workspaceId, (db) => tree.refreshTasksForNotebook(db, notebookId));
}

/** POST /notebooks/:id/move { index } — reorder notebooks in the sidebar. */
treeRoutes.post(
  '/notebooks/:id/move',
  h(async (req) => {
    const id = param(req, 'id');
    const a = mustAccess(await withAccountScope(req.user.id, (db) => notebookAccess(db, id, req.user.id)), true);
    const index = typeof req.body.index === 'number' ? req.body.index : Infinity;
    const position = await withOrgScope(a.workspaceId, (db) =>
      inTx(db, async (tx) => {
        const position = await tree.positionAt(tx, 'notebooks', 'workspace_id', a.workspaceId, index, id);
        await tree.setColumn(tx, 'notebooks', 'position', id, position);
        return position;
      }),
    );
    publish({ type: 'tree', workspaceId: a.workspaceId });
    return { ok: true, position };
  }),
);

/**
 * POST /sections/:id/move { notebookId?, parentId?, index? } — reorder, nest, un-nest, or move into
 * another notebook. parentId: a section id (nest under it; its notebook wins), null (top level), or
 * omitted (keep the parent when staying in the same notebook, else top level).
 */
treeRoutes.post(
  '/sections/:id/move',
  h(async (req) => {
    const id = param(req, 'id');
    const a = mustAccess(await withAccountScope(req.user.id, (db) => sectionAccess(db, id, req.user.id)), true);
    const b = req.body ?? {};
    const r = await withOrgScope(a.workspaceId, (db) =>
      inTx(db, async (tx) => {
        let parentId: string | null;
        let notebookId = typeof b.notebookId === 'string' ? b.notebookId : a.notebookId;
        if (typeof b.parentId === 'string' && b.parentId) {
          parentId = b.parentId;
          const p = await tree.liveSectionNotebook(tx, b.parentId);
          if (!p) throw new HttpError(404, 'That section no longer exists');
          notebookId = p;
        } else if (b.parentId === null) parentId = null;
        else parentId = notebookId === a.notebookId ? await tree.sectionParent(tx, id) : null;
        let moved: string | null = null;
        if (notebookId !== a.notebookId || parentId !== (await tree.sectionParent(tx, id))) moved = await moveSectionTo(tx, id, a, notebookId, parentId, req.user.id);
        const index = typeof b.index === 'number' ? b.index : Infinity;
        const position = await tree.sectionPositionAt(tx, notebookId, parentId, index, id);
        await tree.setColumn(tx, 'sections', 'position', id, position);
        return { notebookId, parentId, position, moved };
      }),
    );
    if (r.moved) await afterSectionMoved(a.workspaceId, r.moved);
    publish({ type: 'tree', workspaceId: a.workspaceId });
    return { ok: true, notebookId: r.notebookId, parentId: r.parentId, position: r.position };
  }),
);

/** POST /sections/:id/copy { notebookId?, name? } → { id } — duplicate a section and all its pages (and their tasks). */
treeRoutes.post(
  '/sections/:id/copy',
  h(async (req) => {
    const id = param(req, 'id');
    const notebookId0 = typeof req.body.notebookId === 'string' ? req.body.notebookId : null;
    const { a } = await withAccountScope(req.user.id, async (db) => {
      const a = mustAccess(await sectionAccess(db, id, req.user.id));
      const t = mustAccess(await notebookAccess(db, notebookId0 ?? a.notebookId, req.user.id), true);
      if (t.workspaceId !== a.workspaceId) throw new HttpError(400, 'Cannot copy between workspaces');
      return { a };
    });
    const notebookId = notebookId0 ?? a.notebookId;
    // Not one transaction, as before: each page copy is its own (copyPage), and a failure keeps what was copied.
    const newSection = await withOrgScope(a.workspaceId, (db) =>
      (async (tx: Db) => {
        const src = await tree.sectionCopySource(tx, id);
        const name = typeof req.body.name === 'string' && req.body.name.trim() ? str(req.body.name, 'Name', 100) : notebookId === a.notebookId ? `${src.name} (copy)` : src.name;
        // A copy in the same notebook sits next to the original; in another notebook, at its top level.
        const parentId = notebookId === a.notebookId ? src.parent_id : null;
        // Subsections are copied too, keeping their nesting.
        const copySection = async (from: string, parent: string | null, sectionName: string, color: string, position: number): Promise<string> => {
          const created = newId();
          await tree.insertSection(tx, { id: created, notebookId, parentId: parent, name: sectionName, color, position, createdAt: now() });
          // Locked pages are not copied (anyone's: a copy would be an unlocked page, server/locks.ts).
          // tree.ts copyPage (pages and collab, domain 5) is not ported yet: synchronous.
          for (const p of await tree.copyablePages(tx, from)) copyPage(p.id, created, req.user.id, { position: p.position });
          for (const s of await tree.liveSubsections(tx, from)) await copySection(s.id, created, s.name, s.color, s.position);
          return created;
        };
        return copySection(id, parentId, name, src.color, await tree.nextSectionPos(tx, notebookId, parentId));
      })(db),
    );
    publish({ type: 'tree', workspaceId: a.workspaceId });
    return { id: newSection };
  }),
);
