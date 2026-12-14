// User page templates (workspace-scoped). Owner: Editor & Notes.
//
//   GET    /workspaces/:id/templates       → TemplateMeta[]   (the ones this user may see; no content)
//   POST   /pages/:id/templates            { name, icon?, content, kind?, sections? } → TemplateMeta   "Save page as template"
//     kind 'canvas': content is a doc of canvasBox nodes (attrs x, y, w, z; content = the box's blocks)
//   PATCH  /templates/:id                  { name?, icon?, sections? }   rename / change where it's offered
//     sections: [{ sectionId, includeSubsections? (default true) }]; empty = offered everywhere
//   DELETE /templates/:id                                     (also removes the template's attachment copies)
//   POST   /templates/:id/use              { pageId } → TemplateUse   creates NEW tasks + file copies for that page
//   PUT    /sections/:id/default-template  { templateId | 'none' | null }   the section's default template
//   POST   /pages/:id/pending-template     { discard? } → PendingTemplateUse | null   fill a new page once
//
// Who may do what:
//   - See / use: every member of the workspace (viewers can list; using needs edit rights on the target page).
//     Exception: a template saved from a page in a PRIVATE notebook is visible to its creator only,
//     so private content never reaches people who couldn't read the page.
//   - Save: anyone who can edit the page (workspace member or above, with access to its notebook).
//   - Rename / delete: the creator, or a workspace owner/admin (for workspace-visible templates).
// Content is the editor's JSON (sent by the client from the live editor), see server/templates.ts.
import { Router } from 'express';
import { atLeast, mustAccess } from '../access.ts';
import { pageAccess, requireRole, roleIn, sectionAccess } from '../data/access/repo.ts';
import { withAccountScope, withOrgScope, type Db } from '../data/db.ts';
import { inTx } from '../platform/db/index.ts';
import * as repo from '../data/templates/repo.ts';
import { publish } from '../events.ts';
import { HttpError, h, param, str } from '../http.ts';
import { MAX_TEMPLATE_NAME, removeFiles, type TemplateRow } from '../templates.ts';
import { fileVisible } from '../data/files/core.ts';
import type { PendingTemplateUse, TemplateMeta } from '../../shared/types.ts';
import { sweepSoon } from '../storage/files.ts';

export const templateRoutes = Router();

async function meta(db: Db, r: TemplateRow, userId: string): Promise<TemplateMeta> {
  const scope = await repo.templateScope(db, r.id, userId);
  const fileCount = await repo.templateFileCount(db, r.id);
  let taskCount = 0;
  try {
    taskCount = (JSON.parse(r.tasks) as unknown[]).length;
  } catch {
    /* corrupt snapshot: list it anyway */
  }
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    name: r.name,
    icon: r.icon,
    visibility: r.visibility,
    kind: r.kind === 'canvas' ? 'canvas' : 'document',
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    taskCount,
    fileCount,
    canManage: await canManage(db, r, userId),
    scoped: scope.scoped,
    sections: scope.visible,
  };
}

async function canManage(db: Db, r: TemplateRow, userId: string): Promise<boolean> {
  const role = await roleIn(db, r.workspace_id, userId);
  if (!atLeast(role, 'member')) return false;
  return r.created_by === userId || (r.visibility === 'workspace' && atLeast(role, 'admin'));
}

/** Tell other clients to refetch the list; a private template only concerns its creator's own sessions. */
function changed(r: Pick<TemplateRow, 'workspace_id' | 'visibility' | 'created_by'>) {
  publish({ type: 'templates', workspaceId: r.workspace_id }, r.visibility === 'private' ? { userIds: [r.created_by] } : {});
}

function icon(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || v.length > 16) throw new HttpError(400, 'icon is invalid');
  return v;
}

async function managed(db: Db, req: Parameters<typeof param>[0]): Promise<TemplateRow> {
  const r = await repo.visibleTemplate(db, param(req, 'id'), req.user.id);
  if (!r) throw new HttpError(404, 'Not found');
  if (!(await canManage(db, r, req.user.id))) throw new HttpError(403, 'Only its creator or a workspace admin can change this template');
  return r;
}

templateRoutes.get(
  '/workspaces/:id/templates',
  h((req) => {
    const wsId = param(req, 'id');
    return withOrgScope(wsId, async (db) => {
      await requireRole(db, wsId, req.user.id, 'viewer');
      const rows = await repo.listTemplates(db, wsId, req.user.id);
      const out: TemplateMeta[] = [];
      for (const r of rows) out.push(await meta(db, r, req.user.id));
      return out;
    });
  }),
);

templateRoutes.post(
  '/pages/:id/templates',
  h(async (req) => {
    const pageId = param(req, 'id');
    const a = mustAccess(await withAccountScope(req.user.id, (db) => pageAccess(db, pageId, req.user.id)), true);
    // Templates belong to the workspace: page-share-only access (#98) can't add to its list.
    if (!a.member || a.viaPageShare) throw new HttpError(403, 'Only people with access to its notebook can save this page as a template');
    // A template is shared with the workspace: a locked page's content must not leave through one (server/locks.ts).
    if (a.locked) throw new HttpError(400, 'Remove the lock to save this page as a template');
    const body = req.body ?? {};
    const name = str(body.name, 'name', MAX_TEMPLATE_NAME);
    return withOrgScope(a.workspaceId, async (db) => {
      const nbVisibility = (await repo.notebookVisibility(db, a.notebookId))!;
      const visibility = nbVisibility === 'private' ? 'private' : 'workspace';
      const made = await repo.createTemplate(db, {
        workspaceId: a.workspaceId,
        userId: req.user.id,
        name,
        icon: icon(body.icon),
        visibility,
        content: body.content,
        kind: body.kind === 'canvas' ? 'canvas' : 'document',
        canSeeFile: (f) => fileVisible(f, req.user.id),
      });
      if (body.sections !== undefined) {
        try {
          await repo.setTemplateScope(db, { id: made.id, workspace_id: a.workspaceId }, req.user.id, body.sections);
        } catch (e) {
          removeFiles(await repo.templateFilePaths(db, [made.id]));
          await repo.deleteTemplate(db, made.id);
          void sweepSoon();
          throw e;
        }
      }
      const row = (await repo.templateRow(db, made.id))!;
      changed(row);
      return meta(db, row, req.user.id);
    });
  }),
);

templateRoutes.patch(
  '/templates/:id',
  h((req) =>
    withAccountScope(req.user.id, async (db) => {
      const r = await managed(db, req);
      const b = req.body ?? {};
      const name = b.name === undefined ? r.name : str(b.name, 'name', MAX_TEMPLATE_NAME);
      const ic = b.icon === undefined ? r.icon : icon(b.icon);
      return withOrgScope(r.workspace_id, async (db) => {
        if (b.sections !== undefined) await repo.setTemplateScope(db, r, req.user.id, b.sections);
        await repo.renameTemplate(db, r.id, name, ic, new Date().toISOString());
        changed(r);
        return meta(db, (await repo.templateRow(db, r.id))!, req.user.id);
      });
    }),
  ),
);

templateRoutes.delete(
  '/templates/:id',
  h((req) =>
    withAccountScope(req.user.id, async (db) => {
      const r = await managed(db, req);
      const paths = await withOrgScope(r.workspace_id, async (db) => {
        const paths = await repo.templateFilePaths(db, [r.id]);
        await repo.deleteTemplate(db, r.id); // its file rows cascade
        return paths;
      });
      removeFiles(paths);
      void sweepSoon(); // objects only its attachment copies referenced
      changed(r);
      return { ok: true };
    }),
  ),
);

/**
 * PUT /sections/:id/default-template { templateId: string | 'none' | null } → { ok }
 * The template new pages in this section start from. null = inherit the parent section's
 * default; 'none' = no default here, even if a parent has one. Editors of the notebook only
 * (not viewers, not page-share grantees). The template must be shared with the workspace and
 * offered in the section.
 */
templateRoutes.put(
  '/sections/:id/default-template',
  h(async (req) => {
    const sectionId = param(req, 'id');
    const a = mustAccess(await withAccountScope(req.user.id, (db) => sectionAccess(db, sectionId, req.user.id)), true);
    if (!a.member || !atLeast(a.role, 'member')) throw new HttpError(403, 'Only editors can choose a section’s default template');
    const v = req.body?.templateId;
    await withOrgScope(a.workspaceId, async (db) => {
      if (v === null || v === undefined || v === 'none') {
        await repo.clearSectionDefault(db, sectionId, v === 'none');
      } else {
        const id = str(v, 'templateId', 100);
        if (!(await repo.defaultableTemplate(db, id, sectionId, a.workspaceId)))
          throw new HttpError(400, 'That template can’t be this section’s default: it must be shared with the workspace and offered in this section');
        await repo.setSectionDefault(db, sectionId, id);
      }
    });
    publish({ type: 'tree', workspaceId: a.workspaceId });
    return { ok: true };
  }),
);

/**
 * POST /pages/:id/pending-template { discard? } → PendingTemplateUse | null
 * A page made with New page in a section with a default template (or with "New page from
 * template") carries pages.pending_template_id. Its creator's client claims it here once the page
 * is open: the claim clears it atomically, so it is applied once even with several clients open,
 * and creates the template's tasks and attachment copies for the page. null when there is
 * nothing to claim (already claimed, or the template was deleted). `discard` just clears it.
 */
templateRoutes.post(
  '/pages/:id/pending-template',
  h(async (req) => {
    const pageId = param(req, 'id');
    const a = mustAccess(await withAccountScope(req.user.id, (db) => pageAccess(db, pageId, req.user.id)), true);
    if (!a.member || a.viaPageShare) throw new HttpError(403, 'Only people with access to its notebook can do that');
    // One transaction: the claim (compare-and-clear) and the tasks/files it creates stand or fall together.
    return withOrgScope(a.workspaceId, (db) =>
      inTx(db, async (tx): Promise<PendingTemplateUse | null> => {
        const row = (await repo.pendingTemplateOf(tx, pageId))!;
        if (!row.t) return null;
        if (row.by !== req.user.id) throw new HttpError(403, 'Only the page’s creator fills it from its template');
        const claimed = await repo.claimPendingTemplate(tx, pageId, row.t);
        if (claimed !== 1 || req.body?.discard === true) return null;
        const t = await repo.templateRow(tx, row.t);
        if (!t || t.workspace_id !== a.workspaceId || (t.visibility === 'private' && t.created_by !== req.user.id)) return null;
        await requireRole(tx, t.workspace_id, req.user.id, 'member');
        const out = await repo.useTemplate(tx, t, pageId, req.user.id);
        return { templateId: t.id, name: t.name, title: t.name, icon: t.icon, kind: t.kind === 'canvas' ? 'canvas' : 'document', content: out.content, taskIds: out.taskIds };
      }),
    );
  }),
);

templateRoutes.post(
  '/templates/:id/use',
  h((req) =>
    withAccountScope(req.user.id, async (db) => {
      const t = await repo.visibleTemplate(db, param(req, 'id'), req.user.id);
      if (!t) throw new HttpError(404, 'Not found');
      const pageId = str(req.body?.pageId, 'pageId', 100);
      // Into a page you can edit, as a member of the template's workspace (#98 review).
      const a = mustAccess(await pageAccess(db, pageId, req.user.id), true);
      if (a.workspaceId !== t.workspace_id) throw new HttpError(400, 'That template belongs to a different workspace');
      await requireRole(db, t.workspace_id, req.user.id, 'member');
      const out = await withOrgScope(t.workspace_id, (db) => repo.useTemplate(db, t, pageId, req.user.id));
      return { title: t.name, icon: t.icon, kind: t.kind === 'canvas' ? 'canvas' : 'document', content: out.content, taskIds: out.taskIds };
    }),
  ),
);
