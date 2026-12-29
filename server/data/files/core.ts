// Uploaded files' metadata and who may read them, as dual-mode computations (server/platform/db/dual.ts): one copy
// of the rules and SQL, run asynchronously by server/data/files/repo.ts (the upload routes and /uploads) and
// synchronously by server/routes/files.ts for code not ported yet (templates, user export).
import { first, run, type Q } from '../../platform/db/dual.ts';
import * as access from '../access/core.ts';
import { PAGE_VISIBLE } from '../../access.ts';
import { visibleTemplate } from '../templates/core.ts';

export interface FileMeta {
  id: string;
  workspace_id: string | null;
  page_id: string | null;
  template_id?: string | null;
  name: string;
  ext: string;
  mime: string;
  size: number;
  created_by: string;
  /** Content hash: the bytes are in the object store (server/storage/files.ts); null for pre-042 files on disk. */
  sha256?: string | null;
  /** Set when the file was kept after its page or workspace went for good (migration 048; purge.ts, workspaceFiles.ts). */
  detached_at?: string | null;
  /** Set while the decision "delete or keep" is still owed for this file (migration 050; purge.ts decideAgain). */
  decide_after?: string | null;
}

export interface NewFile {
  id: string;
  workspaceId: string | null;
  pageId: string | null;
  name: string;
  ext: string;
  mime: string;
  size: number;
  createdBy: string;
  createdAt: string;
  /** Content hash of the stored object (storeBlob / promoteStaged). */
  sha256: string | null;
}

export function* insertFile(f: NewFile): Q<void> {
  yield* run(
    'INSERT INTO files (id, workspace_id, page_id, name, ext, mime, size, created_by, created_at, sha256) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [f.id, f.workspaceId, f.pageId, f.name, f.ext, f.mime, f.size, f.createdBy, f.createdAt, f.sha256],
  );
}

export function* fileById(id: string): Q<FileMeta | undefined> {
  return yield* first<FileMeta>('SELECT * FROM files WHERE id = ?', [id]);
}

export function* fileName(id: string): Q<string | undefined> {
  return (yield* first<{ name: string }>('SELECT name FROM files WHERE id = ?', [id]))?.name;
}

/**
 * Who may see a file's metadata. A file attached to a page is visible exactly to the people who can
 * view that page (private notebooks included); a template's copy to whoever can see that template;
 * otherwise to workspace members, or for workspace-less uploads only to the uploader. Except a file with the
 * `detached_at` mark (kept after its page or workspace went for good, because a page elsewhere may still show it): it
 * is visible to nobody here, not to its uploader either. It opens only through a page the person can open that shows
 * it (canReadFile). Otherwise an uploader who had lost access (removed from the workspace, or from the notebook)
 * would get the file back the moment its page or workspace is deleted. This takes away "I uploaded it" only: whoever
 * still has the file's link and puts it on a page they can open is shown the file, as for every file
 * (referencedInVisiblePage; docs/design/delete-forever-files.md §7, known limit).
 * The same holds while a file waits for its decision (the `decide_after` mark): its page is gone, and whether it is
 * deleted or kept for another page is not known yet.
 */
export function* fileVisible(row: FileMeta, userId: string): Q<boolean> {
  // A file on a locked page (server/locks.ts): its owner only, on a sign-in that has it unlocked (pageAccess checks the
  // current viewer: for upload links, the sign-in named by the link's lock tag, if any).
  if (row.page_id) return !!(yield* access.pageAccess(row.page_id, userId));
  // Templates (13b) not ported yet: a synchronous read (never inside a transaction here).
  if (row.template_id) return !!(yield* visibleTemplate(row.template_id, userId));
  if (row.workspace_id) return (yield* access.roleIn(row.workspace_id, userId)) !== null;
  if (row.detached_at || row.decide_after) return false;
  return row.created_by === userId;
}

/** True if a page `userId` can open (or one of its saved versions) contains the file id. Their locked pages count only while `unlocked`. */
function* referencedInVisiblePage(fileId: string, userId: string, unlocked: boolean): Q<boolean> {
  const needle = Buffer.from(fileId); // Yjs stores attribute strings as plain UTF-8 inside the update
  return !!(yield* first(
    `SELECT 1 FROM pages pg JOIN sections s ON s.id = pg.section_id JOIN notebooks n ON n.id = s.notebook_id
       WHERE ${PAGE_VISIBLE} AND (pg.locked_by IS NULL OR @unlocked = 1)
         AND (instr(pg.ydoc, @needle) > 0 OR EXISTS (SELECT 1 FROM page_versions v WHERE v.page_id = pg.id AND instr(v.ydoc, @needle) > 0))
       LIMIT 1`,
    { userId, needle, unlocked: unlocked ? 1 : 0 },
  ));
}

/**
 * May `userId` read file `fileId`'s bytes (uncached; routes/files.ts canReadFile caches it)? Run as the viewer
 * `{ userId, sid }`, so that pageAccess sees the right sign-in.
 */
export function* canReadFile(fileId: string, userId: string, sid: string | null): Q<boolean> {
  const row = yield* fileById(fileId);
  if (row && (yield* fileVisible(row, userId))) return true;
  return yield* referencedInVisiblePage(fileId, userId, yield* access.sessionUnlocked(userId, sid));
}
