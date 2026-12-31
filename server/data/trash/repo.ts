// Trash for repository code: the dual-mode computations in core.ts, run through Kysely (scoped handle first).
import { runAsync } from '../../platform/db/dual.ts';
import { now } from '../../db.ts';
import * as core from './core.ts';
import type { TrashItem, TrashKind } from '../../../shared/types.ts';
import type { Db } from '../db.ts';

export const trashPage = (exec: Db, pageId: string, workspaceId: string, userId: string, at = now(), opts: { keepOpenTasks?: boolean } = {}): Promise<core.Trashed> =>
  runAsync(exec, core.trashPage(pageId, workspaceId, userId, at, opts));
export const trashPages = (exec: Db, pageIds: string[], workspaceId: string, userId: string, at = now(), opts: { keepOpenTasks?: boolean } = {}): Promise<core.TrashedPages> =>
  runAsync(exec, core.trashPages(pageIds, workspaceId, userId, at, opts));
export const trashSection = (exec: Db, sectionId: string, workspaceId: string, userId: string, at = now()): Promise<core.Trashed> =>
  runAsync(exec, core.trashSection(sectionId, workspaceId, userId, at));
export const trashNotebook = (exec: Db, notebookId: string, workspaceId: string, userId: string, at = now()): Promise<core.Trashed> =>
  runAsync(exec, core.trashNotebook(notebookId, workspaceId, userId, at));
export const listTrash = (exec: Db, workspaceId: string, userId: string, at = new Date()): Promise<TrashItem[]> => runAsync(exec, core.listTrash(workspaceId, userId, at));
export const restoreItem = (exec: Db, kind: TrashKind, id: string, userId: string, opts: { placeLine?: boolean } = {}): Promise<core.Restored> =>
  runAsync(exec, core.restoreItem(kind, id, userId, opts));
export const purgeItem = (exec: Db, kind: TrashKind, id: string, userId: string | null): Promise<void> => runAsync(exec, core.purgeItem(kind, id, userId));
export const emptyTrash = (exec: Db, workspaceId: string, userId: string): Promise<number> => runAsync(exec, core.emptyTrash(workspaceId, userId));
export const purgeExpired = (exec: Db, at = new Date()): Promise<number> => runAsync(exec, core.purgeExpired(at));
