// Trash: deleting a page, section, notebook or task moves it here for 60 days. The rules and SQL live once, in
// server/data/trash/core.ts (dual-mode, Postgres migration domain 7), with the full description. This module runs
// them synchronously for code not ported yet (the page routes, housekeeping); the Trash and tree routes use the async
// versions in server/data/trash/repo.ts. Same names, signatures and behaviour as before.
import { db, now } from './db.ts';
import { runSync } from './platform/db/dual.ts';
import * as core from './data/trash/core.ts';
import type { TrashItem, TrashKind } from '../shared/types.ts';

export { TRASH_DAYS } from './data/trash/core.ts';
export type { TrashKind };
export type { Trashed, Restored } from './data/trash/core.ts';

/** Move a page to Trash with its tasks; with `keepOpenTasks`, its open tasks stay (as standalone tasks). */
export const trashPage = (pageId: string, workspaceId: string, userId: string, at = now(), opts: { keepOpenTasks?: boolean } = {}): core.Trashed =>
  runSync(db, core.trashPage(pageId, workspaceId, userId, at, opts));
/** Move a section, its subsections and their pages to Trash. */
export const trashSection = (sectionId: string, workspaceId: string, userId: string, at = now()): core.Trashed =>
  runSync(db, core.trashSection(sectionId, workspaceId, userId, at));
/** Move a notebook, with its sections and pages, to Trash. */
export const trashNotebook = (notebookId: string, workspaceId: string, userId: string, at = now()): core.Trashed =>
  runSync(db, core.trashNotebook(notebookId, workspaceId, userId, at));
/** The workspace's Trash as `userId` may see it, newest first. */
export const listTrash = (workspaceId: string, userId: string, at = new Date()): TrashItem[] => runSync(db, core.listTrash(workspaceId, userId, at));
export const restoreItem = (kind: TrashKind, id: string, userId: string, opts: { placeLine?: boolean } = {}): core.Restored =>
  runSync(db, core.restoreItem(kind, id, userId, opts));
export const purgeItem = (kind: TrashKind, id: string, userId: string | null): void => runSync(db, core.purgeItem(kind, id, userId));
/** Delete forever everything in a workspace's Trash that `userId` can see. Returns how many entries went. */
export const emptyTrash = (workspaceId: string, userId: string): number => runSync(db, core.emptyTrash(workspaceId, userId));
/** The daily job: delete forever whatever has been in Trash longer than TRASH_DAYS. `at` is injectable for tests. */
export const purgeExpired = (at = new Date()): number => runSync(db, core.purgeExpired(at));
