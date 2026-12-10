// Templates for repository code: the dual-mode computations in core.ts run through Kysely (scoped handle first), and
// the template routes' own queries (server/routes/templates.ts).
import { runAsync } from '../../platform/db/dual.ts';
import { all, first, run, value } from '../../platform/db/raw.ts';
import * as core from './core.ts';
import type { TemplateRow, TemplateScope } from './core.ts';
import type { Db } from '../db.ts';

export const templateRow = (exec: Db, id: string): Promise<TemplateRow | undefined> => runAsync(exec, core.templateRow(id));
export const templateFilePaths = (exec: Db, templateIds: string[]): Promise<string[]> => runAsync(exec, core.templateFilePaths(templateIds));
export const visibleTemplate = (exec: Db, id: string, userId: string): Promise<TemplateRow | null> => runAsync(exec, core.visibleTemplate(id, userId));
export const createTemplate = (exec: Db, opts: Parameters<typeof core.createTemplate>[0]): Promise<{ id: string; taskCount: number; fileCount: number }> =>
  runAsync(exec, core.createTemplate(opts));
export const useTemplate = (exec: Db, t: TemplateRow, pageId: string, userId: string): Promise<{ content: unknown; taskIds: string[] }> =>
  runAsync(exec, core.useTemplate(t, pageId, userId));
export const templateScope = (exec: Db, templateId: string, userId: string): Promise<{ scoped: boolean; visible: TemplateScope[] }> =>
  runAsync(exec, core.templateScope(templateId, userId));
export const setTemplateScope = (exec: Db, t: Pick<TemplateRow, 'id' | 'workspace_id'>, userId: string, input: unknown): Promise<void> =>
  runAsync(exec, core.setTemplateScope(t, userId, input));
export const templateOfferedIn = (exec: Db, templateId: string, sectionId: string): Promise<boolean> => runAsync(exec, core.templateOfferedIn(templateId, sectionId));
export const defaultableTemplate = (exec: Db, templateId: string, sectionId: string, workspaceId: string): Promise<TemplateRow | null> =>
  runAsync(exec, core.defaultableTemplate(templateId, sectionId, workspaceId));
export const sectionDefaultTemplate = (exec: Db, sectionId: string, workspaceId: string): Promise<TemplateRow | null> =>
  runAsync(exec, core.sectionDefaultTemplate(sectionId, workspaceId));

// ── The routes' queries ──

/** The workspace's templates `userId` may see: shared ones and their own private ones, oldest first. */
export const listTemplates = (exec: Db, workspaceId: string, userId: string): Promise<TemplateRow[]> =>
  all<TemplateRow>(exec, `SELECT * FROM templates WHERE workspace_id = ? AND (visibility = 'workspace' OR created_by = ?) ORDER BY created_at, id`, [workspaceId, userId]);

export const templateFileCount = async (exec: Db, templateId: string): Promise<number> =>
  (await first<{ n: number }>(exec, 'SELECT COUNT(*) AS n FROM files WHERE template_id = ?', [templateId]))!.n;

export const notebookVisibility = (exec: Db, notebookId: string): Promise<string | undefined> =>
  value<string>(exec, 'SELECT visibility FROM notebooks WHERE id = ?', [notebookId]);

/** Delete a template (its file rows and scope rows cascade). */
export const deleteTemplate = (exec: Db, id: string): Promise<number> => run(exec, 'DELETE FROM templates WHERE id = ?', [id]);

export const renameTemplate = (exec: Db, id: string, name: string, icon: string | null, at: string): Promise<number> =>
  run(exec, 'UPDATE templates SET name = ?, icon = ?, updated_at = ? WHERE id = ?', [name, icon, at, id]);

/** Clear a section's default template; `none` = "no default here" (don't inherit the parent's). */
export const clearSectionDefault = (exec: Db, sectionId: string, none: boolean): Promise<number> =>
  run(exec, 'UPDATE sections SET default_template_id = NULL, no_default_template = ? WHERE id = ?', [none ? 1 : 0, sectionId]);

export const setSectionDefault = (exec: Db, sectionId: string, templateId: string): Promise<number> =>
  run(exec, 'UPDATE sections SET default_template_id = ?, no_default_template = 0 WHERE id = ?', [templateId, sectionId]);

/** A page's pending template and its creator. */
export const pendingTemplateOf = (exec: Db, pageId: string): Promise<{ t: string | null; by: string } | undefined> =>
  first<{ t: string | null; by: string }>(exec, 'SELECT pending_template_id AS t, created_by AS by FROM pages WHERE id = ?', [pageId]);

/** Compare-and-clear a page's pending template; 1 if this call claimed it. */
export const claimPendingTemplate = (exec: Db, pageId: string, templateId: string): Promise<number> =>
  run(exec, 'UPDATE pages SET pending_template_id = NULL WHERE id = ? AND pending_template_id = ?', [pageId, templateId]);
