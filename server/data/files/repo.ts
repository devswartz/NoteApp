// Uploaded files (domain 10). The rules and SQL are in ./core.ts (dual-mode); these run them through Kysely.
import { runAsync } from '../../platform/db/dual.ts';
import * as core from './core.ts';
import type { Db } from '../db.ts';

export type { FileMeta, NewFile } from './core.ts';

export const insertFile = (exec: Db, f: core.NewFile): Promise<void> => runAsync(exec, core.insertFile(f));
export const fileById = (exec: Db, id: string): Promise<core.FileMeta | undefined> => runAsync(exec, core.fileById(id));
export const fileName = (exec: Db, id: string): Promise<string | undefined> => runAsync(exec, core.fileName(id));
export const fileVisible = (exec: Db, row: core.FileMeta, userId: string): Promise<boolean> => runAsync(exec, core.fileVisible(row, userId));
/** Uncached; call it as the viewer `{ userId, sid }` (runAsViewer). */
export const canReadFile = (exec: Db, fileId: string, userId: string, sid: string | null): Promise<boolean> =>
  runAsync(exec, core.canReadFile(fileId, userId, sid));
