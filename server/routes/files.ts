// File uploads (images and attachments). Owner: Editor & Notes.
//
//   POST /api/workspaces/:id/files?pageId=<optional>
//     body: the raw bytes, sent as Content-Type: application/octet-stream
//     header: X-Filename: <URI-encoded original name>
//     → UploadedFile { id, url, name, mime, size }
//   GET  /api/files/:id → UploadedFile (metadata; members of the file's workspace only)
//   POST /api/uploads   legacy, same body and headers, no workspace
//
//   GET  /api/files/key → FileKey (a fresh key for signing upload links; also in every AuthSession)
//
// Direct uploads (the bytes go from the client to the object store, never through this server; the web app uses them
// when GET /api/files/storage says `direct`). docs/design/file-storage.md:
//   GET  /api/files/storage → { provider, direct, maxBytes }
//   POST /api/workspaces/:id/files/presign { name, size, sha256, pageId? }
//     → { uploadId, upload: { url, method: 'PUT', headers, expiresAt }, commitToken, expiresAt }
//     the client PUTs the bytes to upload.url with exactly upload.headers (the SHA-256 is part of the signature)
//   POST /api/files/commit { commitToken } → UploadedFile (checks size and SHA-256 of what arrived, then stores it)
//
// Bytes live in the object store (server/storage/files.ts: STORAGE_PROVIDER, content-addressed, shared by
// identical files) or, for files from before migration 042, at $DATA_DIR/files/<id><ext>. serveUploads() serves
// them at /uploads/<id><ext>, but only with a valid signature from someone who may see the file
// (shared/fileLinks.ts explains the signed links and why they are links, not cookies):
//   no signature             → 401 (a browser opening an old unsigned link is sent to the app,
//                              which signs it for whoever is signed in: /open-file/<name>)
//   bad or expired signature → 403
//   signer can't see it      → 403 (canReadFile: page, page share, template or workspace)
//   allowed, S3/R2 store     → 302 to a presigned GET of the object, valid 5 minutes
//   allowed, disk            → the bytes
//
// XSS defence, two layers:
//   1. Allow-list: only extensions in SAFE_TYPES keep their extension; anything else is
//      stored without one and served as application/octet-stream.
//   2. Every file is served with X-Content-Type-Options: nosniff and
//      Content-Security-Policy: sandbox, and everything except raster images with
//      Content-Disposition: attachment, so nothing uploaded can run on our origin. (From S3/R2 the bytes come from
//      the bucket's own origin, with the same Content-Type and Content-Disposition set on the presigned GET.)
import express, { Router, type Request, type Response, type NextFunction } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { HttpError, h, param } from '../http.ts';
import { DATA_DIR, FILES_DIR } from '../config.ts';
import { db as sqlite, now } from '../db.ts';
import { onAccessChange } from '../access.ts';
import { withAccountScope, withOrgScope, type Db } from '../data/db.ts';
import { pageAccess, requireRole } from '../data/access/repo.ts';
import * as repo from '../data/files/repo.ts';
import * as core from '../data/files/core.ts';
import { runSync } from '../platform/db/dual.ts';
import { currentViewer, runAsViewer } from '../viewer.ts';
import { sidForLockTag } from '../data/locks/repo.ts';
import { fileKeyFor, fileKeySecret, getUser, secretTag } from '../auth.ts';
import { DiskStore, isSha256Hex } from '../storage/objectStore.ts';
import { blobKey, fileStorage, legacyPath, newFileId, promoteStaged, stagingKey, storeBlob } from '../storage/files.ts';
import { FILE_KEY_MAX_S, signFileName } from '../../shared/fileLinks.ts';
import type { UploadedFile } from '../../shared/types.ts';

// Dev databases created before DATA_DIR kept files in data/uploads.
const legacy = path.join(DATA_DIR, 'uploads');
if (!fs.existsSync(FILES_DIR) && fs.existsSync(legacy)) fs.renameSync(legacy, FILES_DIR);
fs.mkdirSync(FILES_DIR, { recursive: true });

/** Files are stored on disk in FILES_DIR and served at /uploads/<name>. */
export const UPLOAD_DIR = FILES_DIR;

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/** Raster images: safe to show inline (SVG is deliberately not here: it can carry script). */
const INLINE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
};

/** Extensions we keep, with the Content-Type we serve them as. Everything else is application/octet-stream. */
export const SAFE_TYPES: Record<string, string> = {
  ...INLINE_TYPES,
  '.heic': 'image/heic',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json',
  '.rtf': 'application/rtf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.odp': 'application/vnd.oasis.opendocument.presentation',
  '.key': 'application/vnd.apple.keynote',
  '.pages': 'application/vnd.apple.pages',
  '.numbers': 'application/vnd.apple.numbers',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
};

export const fileRoutes = Router();
const raw = express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES });

/** Extension for the stored file name: kept only if it's on the allow-list, else "". */
export function storedExt(original: string): string {
  const ext = path.extname(original).toLowerCase();
  return Object.hasOwn(SAFE_TYPES, ext) ? ext : '';
}

function cleanName(req: Request): string {
  let name = 'file';
  try {
    name = decodeURIComponent(String(req.headers['x-filename'] ?? 'file'));
  } catch {
    name = String(req.headers['x-filename'] ?? 'file');
  }
  return cleanFileName(name);
}

function cleanFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  name = path.basename(name.replace(/\\/g, '/')).replace(/[\u0000-\u001f]/g, '').trim();
  return name.slice(0, 200) || 'file';
}

/** The type we record and report: from the allow-listed extension, never from the client. */
function mimeOf(ext: string): string {
  return (SAFE_TYPES[ext] ?? 'application/octet-stream').split(';')[0];
}

function uploadBody(req: Request): Buffer {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'Empty upload');
  return req.body;
}

/** Where an upload into workspace `workspaceId` goes: a page the user may edit, or the workspace (members). */
async function uploadTarget(db: Db, userId: string, workspaceId: string, pageIdIn: unknown): Promise<string | null> {
  if (typeof pageIdIn === 'string' && pageIdIn) {
    // Into a page: whoever may edit it (a page share with edit counts, #98).
    const a = await pageAccess(db, pageIdIn, userId);
    if (!a || a.workspaceId !== workspaceId) throw new HttpError(404, 'Page not found');
    if (!a.canEdit) throw new HttpError(403, 'You have view-only access');
    return pageIdIn;
  }
  await requireRole(db, workspaceId, userId, 'member');
  return null;
}

async function insertUploaded(
  exec: Db,
  f: { id: string; workspaceId: string | null; pageId: string | null; name: string; sha256: string; size: number; userId: string },
): Promise<UploadedFile> {
  const ext = storedExt(f.name);
  const mime = mimeOf(ext);
  await repo.insertFile(exec, { id: f.id, workspaceId: f.workspaceId, pageId: f.pageId, name: f.name, ext, mime, size: f.size, createdBy: f.userId, createdAt: now(), sha256: f.sha256 });
  return { id: f.id, url: `/uploads/${f.id}${ext}`, name: f.name, mime, size: f.size };
}

fileRoutes.post(
  '/workspaces/:id/files',
  raw,
  h(async (req) => {
    const workspaceId = param(req, 'id');
    const body = uploadBody(req);
    // Authorize, store the bytes (outside any transaction), then record the file.
    const pageId = await withOrgScope(workspaceId, (db) => uploadTarget(db, req.user.id, workspaceId, req.query.pageId));
    const { sha256, size } = await storeBlob(body);
    return withOrgScope(workspaceId, (db) => insertUploaded(db, { id: newFileId(), workspaceId, pageId, name: cleanName(req), sha256, size, userId: req.user.id }));
  }),
);

// ── Direct uploads (presigned PUT → commit) ──

/** How long the client has to send the bytes, and to commit after the presign. */
const PRESIGN_S = 15 * 60;
const COMMIT_S = 60 * 60;

interface CommitClaims {
  u: string; // user
  w: string; // workspace
  p: string | null; // page
  n: string; // file name
  s: number; // size
  h: string; // sha256
  i: string; // upload id (= the file's id)
  e: number; // expiry, unix seconds
}

const commitTag = (payload: string) => secretTag('file-commit', payload);
function commitToken(c: CommitClaims): string {
  const payload = Buffer.from(JSON.stringify(c)).toString('base64url');
  return `${payload}.${commitTag(payload)}`;
}
function readCommitToken(token: unknown): CommitClaims | null {
  if (typeof token !== 'string' || token.length > 4096) return null;
  const [payload, tag] = token.split('.');
  if (!payload || !tag || tag.length !== 64) return null;
  if (!crypto.timingSafeEqual(Buffer.from(commitTag(payload)), Buffer.from(tag))) return null;
  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString()) as CommitClaims;
  } catch {
    return null;
  }
}

fileRoutes.get(
  '/files/storage',
  h(() => {
    const { provider } = fileStorage();
    return { provider, direct: provider !== 'local', maxBytes: MAX_UPLOAD_BYTES };
  }),
);

fileRoutes.post(
  '/workspaces/:id/files/presign',
  h(async (req) => {
    const workspaceId = param(req, 'id');
    const b = (req.body ?? {}) as { name?: unknown; size?: unknown; sha256?: unknown; pageId?: unknown };
    const size = Number(b.size);
    const sha256 = typeof b.sha256 === 'string' ? b.sha256.toLowerCase() : '';
    if (!Number.isInteger(size) || size <= 0) throw new HttpError(400, 'size must be a positive whole number of bytes');
    if (size > MAX_UPLOAD_BYTES) throw new HttpError(413, `Files can be up to ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`);
    if (!isSha256Hex(sha256)) throw new HttpError(400, 'sha256 must be 64 hex characters');
    const name = cleanFileName(typeof b.name === 'string' ? b.name : 'file');
    const pageId = await withOrgScope(workspaceId, (db) => uploadTarget(db, req.user.id, workspaceId, b.pageId));
    const uploadId = newFileId();
    const upload = await fileStorage().store.presignPut(stagingKey(uploadId), { sha256, expiresIn: PRESIGN_S });
    const expiresAt = Math.floor(Date.now() / 1000) + COMMIT_S;
    const token = commitToken({ u: req.user.id, w: workspaceId, p: pageId, n: name, s: size, h: sha256, i: uploadId, e: expiresAt });
    return { uploadId, upload, commitToken: token, expiresAt };
  }),
);

const committing = new Set<string>();

fileRoutes.post(
  '/files/commit',
  h(async (req) => {
    const c = readCommitToken((req.body ?? {}).commitToken);
    if (!c || c.u !== req.user.id) throw new HttpError(400, 'Invalid commit token');
    if (c.e < Date.now() / 1000) throw new HttpError(410, 'This upload has expired; upload the file again');
    if (committing.has(c.i)) throw new HttpError(409, 'This upload is already being committed');
    committing.add(c.i);
    try {
      // Committed already (a retried request): the same answer again.
      const done = await withOrgScope(c.w, (db) => repo.fileById(db, c.i));
      if (done) {
        if (done.created_by !== c.u) throw new HttpError(400, 'Invalid commit token');
        return { id: done.id, url: `/uploads/${done.id}${done.ext}`, name: done.name, mime: done.mime, size: done.size } satisfies UploadedFile;
      }
      // Still allowed to upload there?
      await withOrgScope(c.w, (db) => uploadTarget(db, c.u, c.w, c.p));
      const staging = stagingKey(c.i);
      const info = await fileStorage().store.head(staging, { checksum: true });
      if (!info) throw new HttpError(409, 'The file has not been uploaded yet');
      if (info.size !== c.s || info.sha256 !== c.h) {
        await fileStorage().store.delete(staging).catch(() => undefined);
        throw new HttpError(422, 'The uploaded file does not match its size or SHA-256');
      }
      await promoteStaged(staging, c.h, c.s);
      return await withOrgScope(c.w, (db) => insertUploaded(db, { id: c.i, workspaceId: c.w, pageId: c.p, name: c.n, sha256: c.h, size: c.s, userId: c.u }));
    } finally {
      committing.delete(c.i);
    }
  }),
);

export type FileMeta = core.FileMeta;

/**
 * Who may see a file's metadata. A file attached to a page is visible exactly to the people who can
 * view that page (private notebooks included); a template's copy to whoever can see that template;
 * otherwise to workspace members, or for legacy workspace-less uploads only to the uploader.
 */
export function fileVisible(row: FileMeta, userId: string): boolean {
  // Synchronous runner for code not ported yet (routes/templates.ts, 13b); the rules are in data/files/core.ts.
  return runSync(sqlite, core.fileVisible(row, userId));
}

// ── Who may read a file's bytes ──

const readCache = new Map<string, { ok: boolean; at: number }>(); // `${fileId}:${userId}` → allowed
const READ_CACHE_MS = 60_000;
const READ_CACHE_MAX = 20_000;
onAccessChange(() => readCache.clear()); // a role, membership, share or move changed: ask again

/**
 * May `userId` read file `fileId` (the bytes at /uploads)? Yes when they may see its metadata
 * (fileVisible: the page it was uploaded to, its template or its workspace), or when it appears in
 * a page they can open, or in that page's version history. The second rule keeps images working
 * after content was copied or moved to another page, for page-share grantees who are not workspace
 * members, and for old files with no page recorded. A "yes" is cached for a minute and dropped
 * whenever access is taken away anywhere.
 */
export function canReadFile(fileId: string, userId: string, sid: string | null = viewerSid(userId)): boolean {
  // Synchronous runner for code not ported yet (userExport.ts, 13d).
  const key = `${fileId}:${userId}:${sid ?? ''}`;
  const hit = cachedRead(key);
  if (hit !== undefined) return hit;
  // As that sign-in: files on the user's locked pages only while it has them unlocked. Locking, relocking and an
  // unlock lapsing all call accessChanged(), which empties the cache, so links stop working at once.
  return remember(key, runAsViewer({ userId, sid }, () => runSync(sqlite, core.canReadFile(fileId, userId, sid))));
}

/** canReadFile through the repository (same rules, same cache). */
export async function canReadFileAsync(exec: Db, fileId: string, userId: string, sid: string | null): Promise<boolean> {
  const key = `${fileId}:${userId}:${sid ?? ''}`;
  const hit = cachedRead(key);
  if (hit !== undefined) return hit;
  return remember(key, await runAsViewer({ userId, sid }, () => repo.canReadFile(exec, fileId, userId, sid)));
}

function cachedRead(key: string): boolean | undefined {
  const hit = readCache.get(key);
  return hit && Date.now() - hit.at < READ_CACHE_MS ? hit.ok : undefined;
}

function remember(key: string, ok: boolean): boolean {
  // Only "yes" is cached: a new share or membership doesn't announce itself (accessChanged is for losing access).
  if (ok) {
    if (readCache.size >= READ_CACHE_MAX) readCache.clear();
    readCache.set(key, { ok, at: Date.now() });
  }
  return ok;
}

/** The current viewer's sign-in, when it is `userId`'s. */
const viewerSid = (userId: string) => {
  const v = currentViewer();
  return v && v.userId === userId ? v.sid : null;
};

/** Tests only. */
export function clearFileReadCache() {
  readCache.clear();
}

/**
 * Checks a signed upload link's query (u, e, s) for stored file `name`. Returns the signer's user
 * id, or a status: 401 without a signature, 403 for a bad or expired one or an unverified account.
 */
export async function verifyFileSignature(
  name: string,
  q: Record<string, unknown>,
  nowS = Math.floor(Date.now() / 1000),
): Promise<{ userId: string; sid: string | null } | { status: 401 | 403 }> {
  const { u, e, s, l } = q;
  if (l !== undefined && (typeof l !== 'string' || !/^[0-9a-f]{24}$/.test(l))) return { status: 403 };
  if (typeof u !== 'string' || typeof e !== 'string' || typeof s !== 'string' || !u || !e || !s) return { status: 401 };
  const exp = Number(e);
  // Expired, or further out than any key we issue (a forged expiry).
  if (!/^\d{1,12}$/.test(e) || exp <= nowS || exp > nowS + FILE_KEY_MAX_S + 60) return { status: 403 };
  if (!/^[0-9a-f]{32}$/.test(s) || u.length > 100) return { status: 403 };
  const want = Buffer.from(signFileName(fileKeySecret(u, exp, l as string | undefined), name));
  if (!crypto.timingSafeEqual(want, Buffer.from(s))) return { status: 403 };
  const user = await getUser(u);
  if (!user || !user.emailVerified) return { status: 403 };
  // A link signed for an unlocked sign-in (server/locks.ts): only while that sign-in is still unlocked.
  if (typeof l === 'string') {
    const sid = await withAccountScope(u, (db) => sidForLockTag(db, u, l));
    if (!sid) return { status: 403 };
    return { userId: u, sid };
  }
  return { userId: u, sid: null };
}

/** A fresh key for signing upload links (the client also gets one with every session refresh). */
fileRoutes.get(
  '/files/key',
  h((req) => fileKeyFor(req.user.id)),
);

fileRoutes.get(
  '/files/:id',
  h((req) =>
    withAccountScope(req.user.id, async (db) => {
      const row = await repo.fileById(db, param(req, 'id'));
      // Always 404, never 403, so ids can't be probed.
      if (!row || !(await repo.fileVisible(db, row, req.user.id))) throw new HttpError(404, 'Not found');
      return { id: row.id, url: `/uploads/${row.id}${row.ext}`, name: row.name, mime: row.mime, size: row.size } satisfies UploadedFile;
    }),
  ),
);

fileRoutes.post(
  '/uploads',
  raw,
  h(async (req) => {
    const body = uploadBody(req);
    const { sha256, size } = await storeBlob(body);
    return withAccountScope(req.user.id, (db) => insertUploaded(db, { id: newFileId(), workspaceId: null, pageId: null, name: cleanName(req), sha256, size, userId: req.user.id }));
  }),
);

/** Turn express.raw's "too large" error into a clear 413. */
fileRoutes.use((err: { type?: string }, _req: Request, _res: express.Response, next: express.NextFunction) => {
  if (err?.type === 'entity.too.large') return next(new HttpError(413, `Files can be up to ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`));
  next(err);
});

/** Is this request a browser opening the link itself (a tab, not an <img> or fetch)? */
const isNavigation = (req: Request) => {
  const dest = req.get('sec-fetch-dest');
  return dest ? dest === 'document' : /text\/html/.test(req.get('accept') ?? '');
};

const DENIED = 'This link has expired, or you do not have access to this file';

/**
 * Serves /uploads/<id><ext> to someone who may see it (signed link: see the top of this file), with
 * headers that stop uploaded content from running on our origin.
 */
export async function serveUploads(req: Request, res: Response, next: NextFunction) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const m = /^\/([0-9a-f]{32})(\.[a-z0-9]{1,10})?$/.exec(req.path);
  if (!m) return res.status(404).type('text/plain').send('Not found');
  const ext = m[2] ?? '';
  const stored = m[1] + ext;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  const signed = await verifyFileSignature(stored, req.query as Record<string, unknown>);
  if ('status' in signed) {
    // An old unsigned link opened in a browser tab: the web app signs it for whoever is signed in there.
    if (signed.status === 401 && isNavigation(req)) return res.redirect(302, `/open-file/${stored}`);
    return res
      .status(signed.status)
      .type('text/plain')
      .send(signed.status === 401 ? 'Sign in to open this file' : DENIED);
  }
  const { userId, sid } = signed;
  if (!(await withAccountScope(userId, (db) => canReadFileAsync(db, m[1], userId, sid)))) return res.status(403).type('text/plain').send(DENIED);
  const row = await withAccountScope(userId, (db) => repo.fileById(db, m[1]));
  if (!row || row.ext !== ext) return res.status(404).type('text/plain').send('Not found');
  const name = row.name || `file${ext}`;
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const disposition = `${Object.hasOwn(INLINE_TYPES, ext) ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
  const contentType = SAFE_TYPES[ext] ?? 'application/octet-stream';
  // Private (never in a shared cache), and only while the link itself is valid.
  const left = Math.max(0, Number(req.query.e) - Math.floor(Date.now() / 1000));
  const cacheControl = `private, max-age=${Math.min(left, 6 * 3600)}`;
  const { store } = fileStorage();
  let file: string | null = null;
  if (row.sha256) {
    if (!(store instanceof DiskStore)) {
      // S3/R2: the bucket serves the bytes, through a short-lived presigned GET with the same headers.
      const signedGet = await store.presignGet(blobKey(row.sha256), { expiresIn: 300, contentType, contentDisposition: disposition, cacheControl: 'private, max-age=300' });
      return res.redirect(302, signedGet.url);
    }
    file = store.pathOf(blobKey(row.sha256));
    if (!fs.existsSync(file)) file = null;
  }
  file ??= legacyPath(row);
  if (!fs.existsSync(file)) return res.status(404).type('text/plain').send('Not found');
  res.setHeader('Content-Security-Policy', UPLOAD_CSP);
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin'); // images are embedded by the native shells
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', disposition);
  res.sendFile(file, { headers: {}, lastModified: true, cacheControl: false }, (err) => err && next(err));
}

const UPLOAD_CSP = "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'";

/**
 * The disk store's presigned URLs (LOCAL_STORAGE_PATH, mounted before authentication: the signature is the
 * authority, as with S3). PUT receives a direct upload into the staging area; GET serves a signed object. 404 when
 * the store is not on disk.
 */
export async function serveLocalStorage(req: Request, res: Response, next: NextFunction) {
  const { store, prefix } = fileStorage();
  if (!(store instanceof DiskStore)) return next();
  let key: string;
  try {
    key = decodeURIComponent(req.path.slice(1));
  } catch {
    return res.status(400).type('text/plain').send('Bad key');
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'PUT') {
      if (!key.startsWith(`${prefix}uploads/`)) return res.status(403).type('text/plain').send('AccessDenied');
      const r = await store.acceptSignedPut(key, req.query as Record<string, unknown>, req, MAX_UPLOAD_BYTES);
      if (r.status === 413) res.setHeader('Connection', 'close');
      return res.status(r.status).type('text/plain').send(r.error ?? '');
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      const overrides = store.verifySignedGet(key, req.query as Record<string, unknown>);
      if (!overrides) return res.status(403).type('text/plain').send('AccessDenied');
      const file = store.pathOf(key);
      if (!fs.existsSync(file)) return res.status(404).type('text/plain').send('NoSuchKey');
      res.setHeader('Content-Security-Policy', UPLOAD_CSP);
      res.setHeader('Content-Type', overrides['response-content-type'] ?? 'application/octet-stream');
      if (overrides['response-content-disposition']) res.setHeader('Content-Disposition', overrides['response-content-disposition']);
      res.setHeader('Cache-Control', overrides['response-cache-control'] ?? 'private, max-age=300');
      return res.sendFile(file, { headers: {}, lastModified: true, cacheControl: false }, (err) => err && next(err));
    }
    return res.status(405).type('text/plain').send('Method not allowed');
  } catch {
    return res.status(400).type('text/plain').send('Bad key');
  }
}
