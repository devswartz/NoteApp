// OneNote import (domain 13e; rules in server/onenote.ts): the rows an import creates. Same SQL as before; the
// position and the insert run in one transaction each (one synchronous run before).
import { inTx, run } from '../../platform/db/index.ts';
import { nextPos, nextSectionPos } from '../tree/repo.ts';
import type { Db } from '../db.ts';

export const renameNotebook = (exec: Db, id: string, name: string) => run(exec, 'UPDATE notebooks SET name = ? WHERE id = ?', [name, id]);

export const insertNotebook = (exec: Db, v: { id: string; workspaceId: string; name: string; color: string; userId: string; ts: () => string }) =>
  inTx(exec, async (tx) => {
    await run(tx, 'INSERT INTO notebooks (id, workspace_id, name, color, visibility, created_by, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
      v.id, v.workspaceId, v.name, v.color, 'private', v.userId, await nextPos(tx, 'notebooks', 'workspace_id', v.workspaceId), v.ts(),
    ]);
  });

export const insertSection = (exec: Db, v: { id: string; notebookId: string; parentId: string | null; name: string; color: string; ts: () => string }) =>
  inTx(exec, async (tx) => {
    await run(tx, 'INSERT INTO sections (id, notebook_id, parent_id, name, color, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
      v.id, v.notebookId, v.parentId, v.name, v.color, await nextSectionPos(tx, v.notebookId, v.parentId), v.ts(),
    ]);
  });

/** `ts` is created_at (and updated_at unless `updatedTs` is given: imports keep the source's dates). */
export const insertPage = (exec: Db, v: { id: string; sectionId: string; title: string; userId: string; ts: string; updatedTs?: string }) =>
  inTx(exec, async (tx) => {
    await run(
      tx,
      `INSERT INTO pages (id, section_id, title, icon, kind, ydoc, text, position, created_by, created_at, updated_at, updated_by)
     VALUES (?, ?, ?, NULL, ?, NULL, '', ?, ?, ?, ?, ?)`,
      [v.id, v.sectionId, v.title, 'canvas', await nextPos(tx, 'pages', 'section_id', v.sectionId), v.userId, v.ts, v.updatedTs ?? v.ts, v.userId],
    );
  });

export const insertFile = (exec: Db, v: unknown[]) =>
  run(exec, 'INSERT INTO files (id, workspace_id, page_id, name, ext, mime, size, created_by, created_at, sha256) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', v);
