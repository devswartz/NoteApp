// Notivelo's uploaded-file bytes on top of the generic object store (./objectStore.ts). docs/design/file-storage.md.
//
//   files.sha256 set   → object <prefix>sha256/<ab>/<hash> in the configured store (STORAGE_PROVIDER), shared by
//                        every files row with that hash; file_blobs.refs counts them (DB triggers, migration 042)
//   files.sha256 NULL  → a file from before migration 042, still at $DATA_DIR/files/<id><ext> (legacy layout)
//
// Deleting files rows (any path: workspace, template, account deletion) only lowers refs. sweepBlobs() then deletes
// objects nobody references. A writer pins the blob row before it stores the object and the sweep skips pinned rows;
// both take a per-hash lock, so a sweep can't delete an object between a writer's put and its files insert.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { FILES_DIR } from '../config.ts';
import { secretTag } from '../auth.ts';
import { withSystemScope } from '../data/db.ts';
import { all, run } from '../platform/db/index.ts';
import { log } from '../log.ts';
import { contentKey, sha256Hex, storeFromEnv, type ObjectStore, type StorageProvider } from './objectStore.ts';

export { sha256Hex };

/** Where the disk store's presigned URLs point (routes/files.ts serves them). */
export const LOCAL_STORAGE_PATH = '/api/storage/local';
/** How long a pin protects a blob that is being written (an upload that never commits is swept after this). */
const PIN_MS = 60 * 60_000;
/** Presigned uploads left in staging longer than this are removed (disk; R2 uses a lifecycle rule on uploads/). */
const STAGING_MAX_AGE_MS = 24 * 3600_000;

interface Storage {
  store: ObjectStore;
  prefix: string;
  provider: StorageProvider;
}
let current: Storage | null = null;

/** The configured store (read from the environment on first use). */
export function fileStorage(): Storage {
  if (!current)
    current = storeFromEnv(process.env, {
      root: FILES_DIR,
      publicBase: LOCAL_STORAGE_PATH,
      secret: secretTag('storage-local', 'v1'),
      defaultPrefix: 'notivelo/',
    });
  return current;
}

/** Tests: use another store (null: back to the environment's). */
export function setFileStorage(s: Storage | null) {
  current = s;
}

export const blobKey = (sha256: string) => contentKey(fileStorage().prefix, sha256);
export const stagingKey = (uploadId: string) => `${fileStorage().prefix}uploads/${uploadId}`;
/** A pre-042 file's path on disk. */
export const legacyPath = (row: { id: string; ext: string }) => path.join(FILES_DIR, row.id + row.ext);

// ── Per-hash lock (one server process per environment; the migration script pins and verifies instead) ──

const locks = new Map<string, Promise<unknown>>();
export async function withHashLock<R>(sha256: string, fn: () => Promise<R>): Promise<R> {
  const prev = locks.get(sha256) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  locks.set(sha256, next);
  try {
    return await next;
  } finally {
    if (locks.get(sha256) === next) locks.delete(sha256);
  }
}

const isoIn = (ms: number) => new Date(Date.now() + ms).toISOString();

/** Keeps the sweep away from this blob for a while (creating its row with refs 0 if it has none). */
export async function pinBlob(sha256: string, size: number) {
  const until = isoIn(PIN_MS);
  await withSystemScope('file storage', async (db) => {
    await run(db, 'INSERT OR IGNORE INTO file_blobs (sha256, size, refs, created_at, pinned_until) VALUES (?, ?, 0, ?, ?)', [sha256, size, new Date().toISOString(), until]);
    await run(db, 'UPDATE file_blobs SET pinned_until = ? WHERE sha256 = ?', [until, sha256]);
  });
}

/**
 * Stores `bytes` as a content-addressed object (once per content) and returns its hash. The caller then inserts the
 * files row with that sha256 (the trigger counts the reference). Must not be called inside a transaction.
 */
export async function storeBlob(bytes: Buffer): Promise<{ sha256: string; size: number }> {
  const sha256 = sha256Hex(bytes);
  const { store } = fileStorage();
  await withHashLock(sha256, async () => {
    await pinBlob(sha256, bytes.length);
    const key = blobKey(sha256);
    if (!(await store.head(key))) await store.put(key, bytes, { sha256 });
  });
  return { sha256, size: bytes.length };
}

/** Moves a verified presigned upload from staging to its content key (server-side copy) and drops the staging object. */
export async function promoteStaged(staging: string, sha256: string, size: number) {
  const { store } = fileStorage();
  await withHashLock(sha256, async () => {
    await pinBlob(sha256, size);
    const key = blobKey(sha256);
    if (!(await store.head(key))) await store.copy(staging, key);
  });
  await store.delete(staging).catch((e) => log.warn('storage: staging delete failed', { key: staging, error: String(e) }));
}

/** A file's bytes, wherever they are (the store, or the legacy path on disk). Null if missing. */
export async function readFileBytes(row: { id: string; ext: string; sha256?: string | null }): Promise<Buffer | null> {
  if (row.sha256) {
    const b = await fileStorage().store.get(blobKey(row.sha256));
    if (b) return b;
  }
  const legacy = legacyPath(row);
  return fs.existsSync(legacy) ? fs.promises.readFile(legacy) : null;
}

/** Copies a legacy file's bytes on disk to a new id (template copies of pre-042 files). Returns the path written. */
export function copyLegacyFile(from: { id: string; ext: string }, toId: string): string {
  const to = legacyPath({ id: toId, ext: from.ext });
  fs.copyFileSync(legacyPath(from), to);
  return to;
}

/** A fresh files id (32 hex). */
export const newFileId = () => crypto.randomBytes(16).toString('hex');

/** For tests: runs between the check and the object delete, to force an interleaving or a crash. */
export const sweepHooks: { beforeObjectDelete: ((sha256: string) => void | Promise<void>) | null } = { beforeObjectDelete: null };

/**
 * Deletes the objects of blobs nobody references any more (refs ≤ 0, pin expired) and their rows. Returns how many
 * objects went. Also clears old presigned uploads from disk staging.
 *
 * Per blob, under its hash lock: (1) check again that it is still unused, (2) delete the object, (3) delete the row,
 * still only if unused. The row is the record that an object may exist, so it goes LAST: a crash or a failed delete
 * after (1) leaves the row, and the next sweep deletes the object again (deleting a missing object is not an error).
 * Row first, as it was before, lost track of the object when the process died in between.
 *
 * Nothing can start using the blob between (1) and (3): uploads, imports and the storage migration take the same
 * hash lock; a template copy (the one writer without it) refuses a blob whose refs are 0 (templates/core.ts copyFile).
 */
export async function sweepBlobs(): Promise<number> {
  const { store, prefix } = fileStorage();
  let gone = 0;
  const failed = new Set<string>(); // not retried within this sweep
  for (;;) {
    const now = new Date().toISOString();
    const rows = await withSystemScope('file storage sweep', (db) =>
      all<{ sha256: string }>(db, 'SELECT sha256 FROM file_blobs WHERE refs <= 0 AND (pinned_until IS NULL OR pinned_until < ?) ORDER BY sha256 LIMIT 200', [now]),
    );
    const todo = rows.filter((r) => !failed.has(r.sha256));
    if (!todo.length) break;
    let progressed = false;
    for (const { sha256 } of todo) {
      await withHashLock(sha256, async () => {
        const unused = 'sha256 = ? AND refs <= 0 AND (pinned_until IS NULL OR pinned_until < ?)';
        // (1) Still unused? As an UPDATE, so that on Postgres it waits for a transaction that is changing the row.
        const claimed = await withSystemScope('file storage sweep', (db) => run(db, `UPDATE file_blobs SET pinned_until = NULL WHERE ${unused}`, [sha256, new Date().toISOString()]));
        if (!claimed) return;
        try {
          await sweepHooks.beforeObjectDelete?.(sha256);
          await store.delete(blobKey(sha256)); // (2)
        } catch (e) {
          // The row stays, so the next sweep retries the delete.
          failed.add(sha256);
          log.warn('storage: object delete failed', { sha256, error: String(e) });
          return;
        }
        // (3)
        const n = await withSystemScope('file storage sweep', (db) => run(db, `DELETE FROM file_blobs WHERE ${unused}`, [sha256, new Date().toISOString()]));
        if (n) {
          progressed = true;
          gone++;
        } else {
          // Must not happen (see above): a blob came into use while its object was being deleted.
          log.error('storage: blob in use after its object was deleted', { sha256 });
          failed.add(sha256);
        }
      });
    }
    if (!progressed || rows.length < 200) break;
  }
  if (store.expire) await store.expire(`${prefix}uploads/`, STAGING_MAX_AGE_MS).catch(() => 0);
  return gone;
}

let sweepQueued: Promise<number> | null = null;
/** Runs a sweep soon (after the caller's transaction has committed); calls made meanwhile share it. */
export function sweepSoon(): Promise<number> {
  if (!sweepQueued)
    sweepQueued = new Promise<void>((r) => setImmediate(r))
      .then(() => sweepBlobs())
      .catch((e) => {
        log.warn('storage: sweep failed', { error: String(e) });
        return 0;
      })
      .finally(() => {
        sweepQueued = null;
      });
  return sweepQueued;
}

/** Hourly sweep (catches anything a crash interrupted). Returns a stop function. */
export function startBlobSweeper(): () => void {
  const t = setInterval(() => void sweepSoon(), 3600_000);
  t.unref();
  void sweepSoon();
  return () => clearInterval(t);
}
