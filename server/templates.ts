// User page templates. The rules and SQL live once, in server/data/templates/core.ts (dual-mode, Postgres migration
// domain 13b), with the full description. This module runs them synchronously for code not ported yet (page creation
// in routes/pages.ts, file access in routes/files.ts, export); the template routes use the async versions in
// server/data/templates/repo.ts. Same names, signatures and behaviour as before.
import { db } from './db.ts';
import { runSync } from './platform/db/dual.ts';
import * as core from './data/templates/core.ts';
import type { FileRow, TemplateRow, TemplateScope } from './data/templates/core.ts';

export {
  CANVAS_BOX_NODE,
  MAX_SUBTASKS_PER_TASK,
  MAX_TEMPLATE_CONTENT_BYTES,
  MAX_TEMPLATE_FILE_BYTES,
  MAX_TEMPLATE_FILES,
  MAX_TEMPLATE_NAME,
  MAX_TEMPLATE_SECTIONS,
  MAX_TEMPLATE_TASKS,
  MAX_TEMPLATE_TASKS_TOTAL,
  MAX_TEMPLATES_PER_WORKSPACE,
  UPLOAD_URL,
  unlinkQuiet as removeFiles,
} from './data/templates/core.ts';
export type { TemplateKind, TemplateRow, TemplateScope, TplTask } from './data/templates/core.ts';

/** Attachment paths of these templates (rows go with the template via ON DELETE CASCADE). Call before deleting the row. */
export const templateFilePaths = (templateIds: string[]): string[] => runSync(db, core.templateFilePaths(templateIds));
/** A template the user may see: a workspace member, and (for private templates) its creator. */
export const visibleTemplate = (id: string, userId: string): TemplateRow | null => runSync(db, core.visibleTemplate(id, userId));
export const createTemplate = (opts: Parameters<typeof core.createTemplate>[0]): { id: string; taskCount: number; fileCount: number } =>
  runSync(db, core.createTemplate(opts));
export const useTemplate = (t: TemplateRow, pageId: string, userId: string): { content: unknown; taskIds: string[] } => runSync(db, core.useTemplate(t, pageId, userId));
export const templateScope = (templateId: string, userId: string): { scoped: boolean; visible: TemplateScope[] } => runSync(db, core.templateScope(templateId, userId));
export const setTemplateScope = (t: Pick<TemplateRow, 'id' | 'workspace_id'>, userId: string, input: unknown): void => runSync(db, core.setTemplateScope(t, userId, input));
/** Whether a template is offered in `sectionId` (tied to it or an ancestor, or offered everywhere). */
export const templateOfferedIn = (templateId: string, sectionId: string): boolean => runSync(db, core.templateOfferedIn(templateId, sectionId));
/** A template that may be a section's default: in the workspace, shared with it, and offered in the section. */
export const defaultableTemplate = (templateId: string, sectionId: string, workspaceId: string): TemplateRow | null =>
  runSync(db, core.defaultableTemplate(templateId, sectionId, workspaceId));
/** The template new pages in `sectionId` start from (own or inherited), if it is still usable there. */
export const sectionDefaultTemplate = (sectionId: string, workspaceId: string): TemplateRow | null => runSync(db, core.sectionDefaultTemplate(sectionId, workspaceId));
export type { FileRow };
