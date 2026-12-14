// Test helpers for uploaded-file storage (server/storage/files.ts): where a file's bytes are on disk, and waiting for
// the sweep that deletes unreferenced objects after a delete.
import path from 'node:path';

/** Path on disk of a files row's bytes (the default disk store, or the pre-042 legacy layout). */
export async function storedPath(id: string): Promise<string> {
  const { db } = await import('../../server/db.ts');
  const { FILES_DIR } = await import('../../server/config.ts');
  const { blobKey, fileStorage, legacyPath } = await import('../../server/storage/files.ts');
  const row = db.prepare('SELECT id, ext, sha256 FROM files WHERE id = ?').get(id) as { id: string; ext: string; sha256: string | null } | undefined;
  if (!row) throw new Error(`no files row ${id}`);
  const store = fileStorage().store as { pathOf?: (k: string) => string };
  if (row.sha256 && store.pathOf) return store.pathOf(blobKey(row.sha256));
  return row.sha256 ? path.join(FILES_DIR, blobKey(row.sha256)) : legacyPath(row);
}

/** Waits for the object sweep a delete queued (or runs one). */
export async function settled(): Promise<void> {
  const { sweepSoon } = await import('../../server/storage/files.ts');
  await sweepSoon();
}
