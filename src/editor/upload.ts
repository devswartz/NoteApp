// Upload helper for images and attachments (server/routes/files.ts, docs/design/file-storage.md).
//
// With an S3/R2 file store the server says `direct` (GET /files/storage) and the bytes go straight to the bucket:
// presign (name, size, SHA-256) → PUT to the presigned URL → commit. Otherwise, or if the direct path fails before the
// bytes are accepted, the file is POSTed to the server as before.
import { api } from '../api.ts';
import type { UploadedFile } from '../../shared/types.ts';

export const MAX_UPLOAD_MB = 25;

interface StorageInfo {
  provider: string;
  direct: boolean;
  maxBytes: number;
}

interface Presigned {
  uploadId: string;
  upload: { url: string; method: 'PUT'; headers: Record<string, string>; expiresAt: number };
  commitToken: string;
  expiresAt: number;
}

let storageInfo: Promise<StorageInfo | null> | null = null;
/** The server's file store (asked once; an older server without the endpoint means "not direct"). */
function storage(): Promise<StorageInfo | null> {
  storageInfo ??= api<StorageInfo>('/files/storage').catch(() => {
    storageInfo = null; // ask again next time
    return null;
  });
  return storageInfo;
}

const toHex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

async function uploadDirect(file: File, workspaceId: string, pageId?: string): Promise<UploadedFile> {
  const sha256 = toHex(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
  const p = await api<Presigned>(`/workspaces/${workspaceId}/files/presign`, {
    method: 'POST',
    json: { name: file.name || 'file', size: file.size, sha256, pageId: pageId ?? null },
  });
  const url = /^https?:/.test(p.upload.url) ? p.upload.url : new URL(p.upload.url, location.origin).toString();
  const put = await fetch(url, { method: 'PUT', body: file, headers: p.upload.headers });
  if (!put.ok) throw new DirectUploadError(`Upload failed (${put.status})`);
  return api<UploadedFile>('/files/commit', { method: 'POST', json: { commitToken: p.commitToken } });
}

/** The direct path failed at the bucket (network, CORS): the server upload is tried instead. */
class DirectUploadError extends Error {}

function uploadThroughServer(file: File, workspaceId: string, pageId?: string): Promise<UploadedFile> {
  const q = pageId ? `?pageId=${encodeURIComponent(pageId)}` : '';
  return api<UploadedFile>(`/workspaces/${workspaceId}/files${q}`, {
    method: 'POST',
    body: file,
    // octet-stream so the API's JSON body parser never touches the bytes.
    headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name || 'file') },
  });
}

export async function uploadFile(file: File, workspaceId: string, pageId?: string): Promise<UploadedFile> {
  if (file.size > MAX_UPLOAD_MB * 1024 * 1024) throw new Error(`“${file.name}” is larger than ${MAX_UPLOAD_MB} MB`);
  const info = file.size > 0 && typeof crypto !== 'undefined' && crypto.subtle ? await storage() : null;
  if (info?.direct) {
    try {
      return await uploadDirect(file, workspaceId, pageId);
    } catch (e) {
      // Only a failure at the bucket itself falls back; the server's own answers (403, 413, …) stand.
      if (!(e instanceof DirectUploadError) && !(e instanceof TypeError)) throw e;
    }
  }
  return uploadThroughServer(file, workspaceId, pageId);
}
