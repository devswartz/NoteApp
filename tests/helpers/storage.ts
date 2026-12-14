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

/**
 * Runs the object sweep as it would go once upload pins have expired. A blob is pinned for an hour from its upload
 * (server/storage/files.ts PIN_MS), so in production a file deleted within that hour loses its object at the first
 * sweep after the pin; tests delete files seconds after uploading them, so the pins of unreferenced blobs are expired here.
 */
export async function settled(): Promise<void> {
  const { db } = await import('../../server/db.ts');
  const { sweepSoon } = await import('../../server/storage/files.ts');
  await sweepSoon(); // the sweep a delete queued, if any
  db.prepare('UPDATE file_blobs SET pinned_until = NULL WHERE refs <= 0').run();
  await sweepSoon();
}
