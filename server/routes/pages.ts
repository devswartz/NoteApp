// Page metadata (content is edited over the collab WebSocket). Owner: Editor & Notes.
// On the repository layer (Postgres migration domain 5): page rows in server/data/pages/repo.ts, versions in
// server/data/versions/repo.ts, backlinks in server/data/pages/links.ts. Collab rooms (flushAll, editPageDoc) and the
// page copy (tree.ts copyPage) still run synchronously, outside any repository transaction.
import { log } from '../log.ts';
import { Router } from 'express';
import { newId, now } from '../db.ts';
import { accessChanged } from '../access.ts';
import { atLeast, canSharePage, mustAccess, mustManage, pageAccess, sectionAccess } from '../data/access/repo.ts';
import { withAccountScope, withOrgScope, type Db } from '../data/db.ts';
import { inTx } from '../platform/db/index.ts';
import { runAsync } from '../platform/db/dual.ts';
import * as pages from '../data/pages/repo.ts';
import * as versions from '../data/versions/repo.ts';
import { backlinks } from '../data/pages/links.ts';
import { nextPos, notebookVisibility, pagePositionsAt, positionAt } from '../data/tree/repo.ts';
import { alreadyMade, clientId, createOnce } from '../data/tree/clientIds.ts';
import { tasksOnPage } from '../data/workspaces/repo.ts';
import { trashPage, trashPages } from '../data/trash/repo.ts';
import { sectionDefaultTemplate, templateOfferedIn, visibleTemplate } from '../data/templates/repo.ts';
import type { TemplateRow } from '../templates.ts';
import { publish } from '../events.ts';
import { editPageDoc, flushAll, newBoxId } from '../collab.ts';
import { convertPageDoc } from '../../shared/pageDoc.ts';
import { rowToTask } from '../tasks.ts';
import { copyPage } from '../tree.ts';
import type { Access } from '../access.ts';
import { HttpError, clip, h, param } from '../http.ts';
import { dropForeignSharesOnPage } from '../workspaces.ts';
import { startVersionSweep } from '../versions.ts';
import { assertLockedMayMoveTo, NOT_PRIVATE, pagePrivateTo } from '../data/locks/repo.ts';

export const pageRoutes = Router();

async function pendingTemplateFor(db: Db, v: unknown, sectionId: string, workspaceId: string, userId: string, member: boolean): Promise<TemplateRow | null> {
  if (!member || typeof v !== 'string' || !v) return null;
  if (v === 'default') return sectionDefaultTemplate(db, sectionId, workspaceId);
  const t = await visibleTemplate(db, v, userId);
  if (!t || t.workspace_id !== workspaceId || !(await templateOfferedIn(db, t.id, sectionId))) throw new HttpError(400, 'That template isn’t offered in this section');
  return t;
}
startVersionSweep();

/** The caller's access to a page (an entity route: the workspace isn't known yet). */
const accessTo = (pageId: string, userId: string, opts: { ignoreLock?: boolean } = {}) =>
  withAccountScope(userId, (db) => pageAccess(db, pageId, userId, opts));

pageRoutes.post(
  '/sections/:id/pages',
  h(async (req) => {
    const sectionId = param(req, 'id');
    // { id } (a UUID the client chose): a repeat answers the page the first try made (data/tree/clientIds.ts).
    const given = clientId(req.body.id);
    const made = async (id: string) => ({ id, pendingTemplate: await withAccountScope(req.user.id, (db) => pages.pendingTemplate(db, id, req.user.id)) });
    if (given && (await alreadyMade('pages', given, req.user.id))) return made(given);
    const a = mustAccess(await withAccountScope(req.user.id, (db) => sectionAccess(db, sectionId, req.user.id)), true);
    const id = given ?? newId();
    const ts = now();
    const title = typeof req.body.title === 'string' ? clip(req.body.title, 300) : '';
    // Every page is a canvas of text boxes (docs/PLAN_CANVAS.md); a `kind` in the body is ignored.
    const kind = 'canvas';
    // template: 'default' (the app's New page) starts from the section's default template, a
    // template id ("New page from template") from that one. Anything else (imports, quick add,
    // the share extension, the API) makes a blank page. The page only remembers the template;
    // its creator's client fills it once (POST /pages/:id/pending-template).
    const pending = await withAccountScope(req.user.id, (db) =>
      pendingTemplateFor(db, req.body?.template, sectionId, a.workspaceId, req.user.id, a.member && atLeast(a.role, 'member')),
    );
    // The position and the insert were one synchronous run: one transaction.
    const fresh = await createOnce('pages', given, req.user.id, () =>
      withOrgScope(a.workspaceId, (db) =>
        inTx(db, async (tx) =>
          pages.insertPage(tx, { id, sectionId, title, kind, position: await nextPos(tx, 'pages', 'section_id', sectionId), userId: req.user.id, ts, pendingTemplateId: pending?.id ?? null }),
        ),
      ),
    );
    if (!fresh) return made(id);
    publish({ type: 'tree', workspaceId: a.workspaceId });
    return { id, pendingTemplate: pending ? { id: pending.id, name: pending.name } : null };
  }),
);

pageRoutes.get(
  '/pages/:id',
  h(async (req) => {
    const id = param(req, 'id');
    // A locked page (server/locks.ts) answers its owner with its title only until this sign-in unlocks: the client
    // shows the lock screen. Everyone else gets 404, as for a page that doesn't exist.
    const a = mustAccess(await accessTo(id, req.user.id, { ignoreLock: true }));
    const open = !a.locked || !!(await accessTo(id, req.user.id));
    const { page, pending, privateTo } = await withOrgScope(a.workspaceId, async (db) => ({
      page: await pages.pageMeta(db, id),
      // pendingTemplate: this page was just made from a template that its creator's client still has to fill in.
      pending: await pages.hasPendingTemplate(db, id, req.user.id),
      // Only asked when it matters (canLock / lockHint below), as before.
      privateTo: a.canEdit && !a.viaPageShare ? await pagePrivateTo(db, id, req.user.id) : false,
    }));
    // viaPageShare: opened through a page share (#98), so the client shows it under "Shared with me";
    // canManage: may move, copy or delete it; canShare: may share it (#98).
    return {
      page,
      workspaceId: a.workspaceId,
      canEdit: a.canEdit,
      canManage: a.canManage,
      canShare: canSharePage(a),
      viaPageShare: a.viaPageShare,
      // In the Trash: opened read-only by someone who could restore it (the client offers Restore).
      trashed: !!a.trashed,
      member: a.member,
      pendingTemplate: !!pending && a.canEdit && a.member && !a.viaPageShare && open,
      // Locked by the caller; `open`: this sign-in has it unlocked (else only the title above is served).
      locked: !!a.locked,
      open,
      // May lock it: only a page nobody else can see (server/locks.ts); else why not.
      canLock: !a.locked && a.canEdit && !a.viaPageShare && !a.trashed && privateTo,
      lockHint: !a.locked && !(a.canEdit && !a.viaPageShare && privateTo) ? NOT_PRIVATE : null,
    };
  }),
);

/** GET /pages/:id/backlinks → Backlink[]: visible pages that link here with [[…]], most recently edited first. */
pageRoutes.get(
  '/pages/:id/backlinks',
  h(async (req) => {
    const id = param(req, 'id');
    const a = mustAccess(await accessTo(id, req.user.id));
    return withOrgScope(a.workspaceId, (db) => runAsync(db, backlinks(id, a.workspaceId, req.user.id)));
  }),
);

/**
 * GET /pages/:id/doc → { ydoc: base64 Yjs state }: the page's current content, read-only.
 * Printing a section renders each page from this instead of opening a collab session.
 */
pageRoutes.get(
  '/pages/:id/doc',
  h(async (req) => {
    const id = param(req, 'id');
    const a = mustAccess(await accessTo(id, req.user.id));
    const state = await withOrgScope(a.workspaceId, (db) => pages.pageDocState(db, id));
    if (!state) throw new HttpError(404, 'Page not found');
    return { ydoc: Buffer.from(state).toString('base64') };
  }),
);

// ───────── Version history ─────────
// GET  /pages/:id/versions          → VersionMeta[] (newest first); takes an auto snapshot first if due
// GET  /pages/:id/versions/:vid     → VersionMeta & { ydoc: base64 Yjs state }
// POST /pages/:id/versions {reason?} → { id } snapshot now ('manual' | 'restore'; the client calls this before restoring)
pageRoutes.get(
  '/pages/:id/versions',
  h(async (req) => {
    const id = param(req, 'id');
    const a = mustAccess(await accessTo(id, req.user.id));
    return withOrgScope(a.workspaceId, async (db) => {
      await versions.snapshot(db, id, 'auto');
      return versions.listVersions(db, id);
    });
  }),
);

pageRoutes.get(
  '/pages/:id/versions/:vid',
  h(async (req) => {
    const id = param(req, 'id');
    const a = mustAccess(await accessTo(id, req.user.id));
    const v = await withOrgScope(a.workspaceId, (db) => versions.getVersion(db, id, param(req, 'vid')));
    if (!v) throw new HttpError(404, 'Version not found');
    return { ...v, ydoc: v.ydoc.toString('base64') };
  }),
);

pageRoutes.post(
  '/pages/:id/versions',
  h(async (req) => {
    const id = param(req, 'id');
    const a = mustAccess(await accessTo(id, req.user.id), true);
    flushAll(); // capture edits still pending in the open collab room
    const reason = req.body?.reason === 'restore' ? 'restore' : 'manual';
    return withOrgScope(a.workspaceId, async (db) => ({ id: (await versions.snapshot(db, id, reason)) ?? (await versions.listVersions(db, id))[0]?.id ?? null }));
  }),
);

/**
 * POST /pages/:id/convert { kind: 'canvas' } → { kind }
 * Turns a (legacy) document page into a canvas: the whole content becomes one wide box at the
 * top left. Pages are all canvases now (the startup data migration converts the rest), so
 * 'document' is refused. One Yjs transaction on the live room if the page is open, else on the
 * stored doc. The state before is kept as a version, so it can be undone from Version history.
 */
pageRoutes.post(
  '/pages/:id/convert',
  h(async (req) => {
    const id = param(req, 'id');
    const a = mustAccess(await accessTo(id, req.user.id), true);
    const kind = req.body?.kind;
    if (kind !== 'canvas') throw new HttpError(400, "Every page is a canvas: kind must be 'canvas'");
    const done = await withOrgScope(a.workspaceId, async (db) => {
      const cur = await pages.pageKind(db, id);
      if (cur === kind) return true;
      flushAll();
      // On SQLite these resolve before any other request runs, so nothing reaches the room between the flush and the edit.
      await versions.snapshot(db, id, 'manual');
      await pages.setKind(db, id, kind, now(), req.user.id);
      return false;
    });
    if (done) return { kind };
    editPageDoc(id, (doc) => convertPageDoc(doc, kind, newBoxId));
    publish({ type: 'tree', workspaceId: a.workspaceId });
    return { kind };
  }),
);

pageRoutes.patch(
  '/pages/:id',
  h(async (req) => {
    const id = param(req, 'id');
    // Title, icon and place only: allowed on one's own locked page while it is locked (nothing of its content).
    const a = mustAccess(await accessTo(id, req.user.id, { ignoreLock: true }), true);
    const b = req.body;
    // Moving and reordering change its notebook: not for page-share-only access (#98).
    if (b.sectionId !== undefined || b.position !== undefined) mustManage(a);
    await withOrgScope(a.workspaceId, async (db) => {
      // The check and the title and icon writes were one synchronous run: one transaction. A failed move below keeps
      // them, as before.
      await inTx(db, async (tx) => {
        // Optimistic check: a client says what it believes the title / icon is now (`titleWas`, `iconWas`). If that isn't what is
        // stored, the write is refused, so a stale or crossed-over client (the wrong page's title in the wrong page's field) can
        // never overwrite someone else's page blindly. Clients that send nothing are unaffected.
        if (b.titleWas !== undefined || b.iconWas !== undefined) {
          const cur = await pages.titleAndIcon(tx, id);
          // Refusals are logged by ids only (never the title or icon text: it is user content).
          if (b.title !== undefined && b.titleWas !== undefined && String(b.titleWas) !== cur.title) {
            log.warn('Refused a page title write: it did not match the stored title', { event: 'page_write_refused', userId: req.user.id, pageId: id, field: 'title', hadWas: true });
            throw new HttpError(409, 'The page’s title changed since you opened it. Reload to see the current one.');
          }
          if (b.icon !== undefined && b.iconWas !== undefined && (b.iconWas ?? null) !== (cur.icon ?? null)) {
            log.warn('Refused a page icon write: it did not match the stored icon', { event: 'page_write_refused', userId: req.user.id, pageId: id, field: 'icon', hadWas: true });
            throw new HttpError(409, 'The page’s icon changed since you opened it. Reload to see the current one.');
          }
        }
        if (b.title !== undefined) await pages.setTitle(tx, id, clip(String(b.title), 300), now(), req.user.id);
        if (b.icon !== undefined) await pages.setIcon(tx, id, b.icon ? String(b.icon).slice(0, 16) : null);
      });
      if (b.sectionId !== undefined) (await inTx(db, (tx) => movePageTo(tx, id, a, String(b.sectionId), req.user.id)))();
      if (typeof b.position === 'number') await pages.setPosition(db, id, b.position);
    });
    publish({ type: 'tree', workspaceId: a.workspaceId });
    return { ok: true };
  }),
);

/**
 * Move a page into a section (any notebook in the same workspace), in the caller's transaction. Kicks collaborators
 * if the notebook changed: that (and the task events) is returned, to run after the transaction commits.
 */
async function movePageTo(tx: Db, id: string, a: Access, sectionId: string, userId: string): Promise<() => void> {
  const t = mustAccess(await sectionAccess(tx, sectionId, userId), true);
  if (t.workspaceId !== a.workspaceId) throw new HttpError(400, 'Cannot move between workspaces');
  // A locked page stays where only its owner can see it.
  if (a.locked) await assertLockedMayMoveTo(tx, [userId], t.notebookId);
  await pages.setSection(tx, id, sectionId);
  if (t.notebookId === a.notebookId) return () => {};
  // Into a private notebook: page shares its creator didn't grant end (#98).
  const vis = await notebookVisibility(tx, t.notebookId);
  if (vis === 'private') await dropForeignSharesOnPage(tx, id, t.notebookId);
  const tasks = await tasksOnPage<Parameters<typeof rowToTask>[0]>(tx, id);
  return () => {
    accessChanged(); // collaborators may have lost access (e.g. moved into a private notebook)
    for (const r of tasks) publish({ type: 'task', task: rowToTask(r) });
  };
}

/**
 * POST /pages/:id/move { sectionId?, index? }
 * Move to another section (default: stay) at `index` among its pages (default: end).
 * Used by sidebar drag-and-drop and the page menu.
 */
pageRoutes.post(
  '/pages/:id/move',
  h(async (req) => {
    const id = param(req, 'id');
    const a = mustManage(await accessTo(id, req.user.id, { ignoreLock: true })); // moving one's own locked page reveals nothing
    // The move and the position were one synchronous run: one transaction.
    const { sectionId, position, after } = await withOrgScope(a.workspaceId, (db) =>
      inTx(db, async (tx) => {
        const current = await pages.sectionOf(tx, id);
        const sectionId: string = typeof req.body.sectionId === 'string' ? req.body.sectionId : current;
        const index = typeof req.body.index === 'number' ? req.body.index : Infinity;
        const after = sectionId !== current ? await movePageTo(tx, id, a, sectionId, req.user.id) : () => {};
        const position = await positionAt(tx, 'pages', 'section_id', sectionId, index, id);
        await pages.setPosition(tx, id, position);
        return { sectionId, position, after };
      }),
    );
    after();
    publish({ type: 'tree', workspaceId: a.workspaceId });
    return { ok: true, sectionId, position };
  }),
);

/**
 * POST /pages/move { pageIds: string[], sectionId, index? } → { ok, moved, sectionId }
 * Move several pages into one section in a single transaction (all or nothing), keeping their relative order
 * (the order of `pageIds`), at `index` among the section's other pages (default: the end). Needs manage rights on
 * every page and edit rights on the target section; all in one workspace. Used by multi-select drag-and-drop.
 */
pageRoutes.post(
  '/pages/move',
  h(async (req) => {
    const { pageIds, sectionId } = req.body ?? {};
    if (!Array.isArray(pageIds) || !pageIds.length || !pageIds.every((x) => typeof x === 'string') || typeof sectionId !== 'string')
      throw new HttpError(400, 'pageIds (a list) and sectionId are required');
    if (pageIds.length > 500) throw new HttpError(400, 'Too many pages at once');
    const ids = [...new Set(pageIds as string[])];
    const index = typeof req.body.index === 'number' ? req.body.index : Infinity;
    const accesses: Access[] = [];
    for (const id of ids) accesses.push(mustManage(await accessTo(id, req.user.id, { ignoreLock: true })));
    const wsId = accesses[0].workspaceId;
    if (accesses.some((a) => a.workspaceId !== wsId)) throw new HttpError(400, 'Cannot move between workspaces');
    const afters = await withOrgScope(wsId, (db) =>
      inTx(db, async (tx) => {
        const out: (() => void)[] = [];
        mustAccess(await sectionAccess(tx, sectionId, req.user.id), true); // may not edit it: nothing moves
        for (const [i, id] of ids.entries()) if ((await pages.sectionOf(tx, id)) !== sectionId) out.push(await movePageTo(tx, id, accesses[i], sectionId, req.user.id));
        // Pages already in the target stay in the batch: the move also places them in order.
        const positions = await pagePositionsAt(tx, sectionId, index, ids.length, ids);
        for (const [i, id] of ids.entries()) await pages.setPosition(tx, id, positions[i]);
        return out;
      }),
    );
    for (const f of afters) f();
    publish({ type: 'tree', workspaceId: wsId });
    return { ok: true, moved: ids.length, sectionId };
  }),
);

/**
 * POST /pages/trash { pageIds: string[], keepOpenTasks? } → { ok, pages, tasks, kept }
 * Move several pages to the Trash at once: what DELETE /pages/:id does, for each of them, in a single transaction (all
 * or nothing). Needs on every page what deleting it alone needs; when one of them may not be deleted, none is, and the
 * answer says how many. Each page is its own Trash entry (restore them one by one, as after single deletes).
 */
pageRoutes.post(
  '/pages/trash',
  h(async (req) => {
    const { pageIds } = req.body ?? {};
    if (!Array.isArray(pageIds) || !pageIds.length || !pageIds.every((x) => typeof x === 'string')) throw new HttpError(400, 'pageIds (a list) is required');
    if (pageIds.length > 500) throw new HttpError(400, 'Too many pages at once');
    const ids = [...new Set(pageIds as string[])];
    const accesses: Access[] = [];
    const refused: HttpError[] = [];
    for (const id of ids) {
      try {
        accesses.push(mustManage(await accessTo(id, req.user.id, { ignoreLock: true }))); // as DELETE /pages/:id
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        refused.push(e);
      }
    }
    if (refused.length) {
      // The status of a single delete (403 over 404), with a sentence that says nothing went.
      const status = refused.some((e) => e.status === 403) ? 403 : refused[0].status;
      const message =
        ids.length === 1
          ? refused[0].message
          : refused.length === ids.length
            ? 'You can’t delete these pages. Nothing was deleted.'
            : `You can’t delete ${refused.length} of these ${ids.length} pages. Nothing was deleted.`;
      throw new HttpError(status, message);
    }
    const wsId = accesses[0].workspaceId;
    if (accesses.some((a) => a.workspaceId !== wsId)) throw new HttpError(400, 'Cannot delete pages of several workspaces at once');
    const t = await withOrgScope(wsId, (db) => trashPages(db, ids, wsId, req.user.id, undefined, { keepOpenTasks: req.body.keepOpenTasks === true }));
    return { ok: true, ...t };
  }),
);

/**
 * POST /pages/:id/copy { sectionId?, title? } → { id }
 * Duplicate a page (default: right after the original, titled "<title> (copy)").
 * Embedded tasks are duplicated too, so the copy doesn't steal the original's tasks.
 */
pageRoutes.post(
  '/pages/:id/copy',
  h(async (req) => {
    const id = param(req, 'id');
    // A page share reaches this page only; copying it elsewhere in the workspace is for notebook-level access.
    const a = mustManage(await accessTo(id, req.user.id));
    if (a.locked) throw new HttpError(400, 'Remove the lock to duplicate this page');
    const { src, sectionId, position } = await withOrgScope(a.workspaceId, async (db) => {
      const src = await pages.copySource(db, id);
      const sectionId: string = typeof req.body.sectionId === 'string' ? req.body.sectionId : src.section_id;
      const t = mustAccess(await sectionAccess(db, sectionId, req.user.id), true);
      if (t.workspaceId !== a.workspaceId) throw new HttpError(400, 'Cannot copy between workspaces');
      let position: number | undefined;
      if (sectionId === src.section_id) {
        const next = await pages.nextPositionAfter(db, sectionId, src.position);
        position = next === null ? src.position + 1 : (src.position + next) / 2;
      }
      return { src, sectionId, position };
    });
    const title = typeof req.body.title === 'string' ? clip(req.body.title, 300) : sectionId === src.section_id ? `${src.title || 'Untitled'} (copy)` : src.title;
    const r = copyPage(id, sectionId, req.user.id, { title, position });
    publish({ type: 'tree', workspaceId: a.workspaceId });
    return { id: r.id };
  }),
);

pageRoutes.delete(
  '/pages/:id',
  h(async (req) => {
    const id = param(req, 'id');
    const a = mustManage(await accessTo(id, req.user.id, { ignoreLock: true })); // its owner may trash a locked page; it stays locked there
    // To the Trash, not gone: it can be restored for 60 days (server/data/trash/).
    // Its tasks go with it; `?keepOpenTasks=1` keeps the open ones in the task list (they leave the page).
    const keep = req.query.keepOpenTasks === '1' || req.body?.keepOpenTasks === true;
    const t = await withOrgScope(a.workspaceId, (db) => trashPage(db, id, a.workspaceId, req.user.id, undefined, { keepOpenTasks: keep }));
    return { ok: true, ...t };
  }),
);
