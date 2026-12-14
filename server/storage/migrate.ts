// Moves pre-042 uploads ($DATA_DIR/files/<id><ext>, files.sha256 NULL) into the configured object store
// (STORAGE_PROVIDER), content-addressed like new uploads. Run by scripts/storage-migrate.ts; docs/design/file-storage.md.
//
// - Idempotent: a row is migrated once (sha256 set); running again only verifies.
// - Safe beside a running server: the blob is pinned before the object is written, so the sweep leaves it alone, and the
//   row's sha256 is set only after the stored object has been read back and its hash checked.
// - Leaves the source files in place (delete $DATA_DIR/files/<id><ext> by hand once the store is trusted).
import fs from 'node:fs';
import { withSystemScope } from '../data/db.ts';
import { all, run } from '../platform/db/index.ts';
import { blobKey, fileStorage, legacyPath, pinBlob, withHashLock } from './files.ts';
import { sha256Hex } from './objectStore.ts';

export interface MigrateReport {
  /** Legacy rows looked at. */
  legacy: number;
  /** Rows moved to the store (dry run: would be). */
  migrated: number;
  /** Bytes in those rows. */
  bytes: number;
  /** Objects written (fewer than `migrated` when contents repeat or are already stored). */
  uploaded: number;
  /** Legacy rows whose file is missing on disk (left as they are). */
  missing: string[];
  /** Rows whose file size differs from files.size (migrated; the size column is left as it is). */
  sizeMismatch: string[];
  /** Rows not migrated because the stored object didn't read back with the right hash. */
  failed: string[];
  /** Verify pass: rows with sha256 whose object is missing or has other content. */
  unverified: string[];
  /** Rows with sha256 checked by the verify pass. */
  verified: number;
}

interface Row {
  id: string;
  ext: string;
  size: number;
}

const PAGE = 200;

/** Reads the object back and checks its content hash (the store's own checksum when it has one, else the bytes). */
async function objectMatches(key: string, sha256: string): Promise<boolean> {
  const { store } = fileStorage();
  const info = await store.head(key, { checksum: true });
  if (!info) return false;
  if (info.sha256) return info.sha256 === sha256;
  const bytes = await store.get(key);
  return !!bytes && sha256Hex(bytes) === sha256;
}

export async function migrateLegacyFiles(opts: { dryRun?: boolean; verify?: boolean; log?: (line: string) => void } = {}): Promise<MigrateReport> {
  const say = opts.log ?? (() => {});
  const { store } = fileStorage();
  const r: MigrateReport = { legacy: 0, migrated: 0, bytes: 0, uploaded: 0, missing: [], sizeMismatch: [], failed: [], unverified: [], verified: 0 };
  const seen = new Set<string>(); // dry run: contents counted once

  let after = '';
  for (;;) {
    const rows = await withSystemScope('file storage migration', (db) =>
      all<Row>(db, 'SELECT id, ext, size FROM files WHERE sha256 IS NULL AND id > ? ORDER BY id LIMIT ?', [after, PAGE]),
    );
    if (!rows.length) break;
    after = rows[rows.length - 1].id;
    for (const row of rows) {
      r.legacy++;
      const file = legacyPath(row);
      if (!fs.existsSync(file)) {
        r.missing.push(row.id);
        say(`missing  ${row.id}${row.ext}`);
        continue;
      }
      const bytes = await fs.promises.readFile(file);
      const sha256 = sha256Hex(bytes);
      if (bytes.length !== row.size) r.sizeMismatch.push(row.id);
      const key = blobKey(sha256);
      if (opts.dryRun) {
        if (!seen.has(sha256) && !(await store.head(key))) r.uploaded++;
        seen.add(sha256);
        r.migrated++;
        r.bytes += bytes.length;
        say(`would    ${row.id}${row.ext} → ${key}`);
        continue;
      }
      const ok = await withHashLock(sha256, async () => {
        await pinBlob(sha256, bytes.length);
        if (!(await store.head(key))) {
          await store.put(key, bytes, { sha256 });
          r.uploaded++;
        }
        return objectMatches(key, sha256);
      });
      if (!ok) {
        r.failed.push(row.id);
        say(`FAILED   ${row.id}${row.ext}: the stored object doesn't match`);
        continue;
      }
      // The trigger counts the reference (file_blobs.refs); usage already counted this row.
      const n = await withSystemScope('file storage migration', (db) => run(db, 'UPDATE files SET sha256 = ? WHERE id = ? AND sha256 IS NULL', [sha256, row.id]));
      if (n) {
        r.migrated++;
        r.bytes += bytes.length;
        say(`moved    ${row.id}${row.ext} → ${key}`);
      }
    }
  }

  if (opts.verify ?? true) {
    const checked = new Map<string, boolean>();
    after = '';
    for (;;) {
      const rows = await withSystemScope('file storage migration', (db) =>
        all<{ id: string; sha256: string }>(db, 'SELECT id, sha256 FROM files WHERE sha256 IS NOT NULL AND id > ? ORDER BY id LIMIT ?', [after, PAGE]),
      );
      if (!rows.length) break;
      after = rows[rows.length - 1].id;
      for (const row of rows) {
        let ok = checked.get(row.sha256);
        if (ok === undefined) {
          ok = await objectMatches(blobKey(row.sha256), row.sha256);
          checked.set(row.sha256, ok);
        }
        r.verified++;
        if (!ok) {
          r.unverified.push(row.id);
          say(`BAD      ${row.id}: ${blobKey(row.sha256)} is missing or has other content`);
        }
      }
    }
  }
  return r;
}
