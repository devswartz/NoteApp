// A small in-process S3 for tests (path-style: http://127.0.0.1:<port>/<bucket>/<key>). It checks every request's
// SigV4 signature (header or presigned) by signing the received request again with server/storage/objectStore.ts's
// signer, honours x-amz-checksum-sha256 on PUT (refuses other bytes, as S3/R2 do) and returns it on HEAD with
// x-amz-checksum-mode, and supports server-side copy. `requests` records what came in.
import http from 'node:http';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { signV4 } from '../../server/storage/objectStore.ts';

export interface MockS3 {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  objects: Map<string, { body: Buffer; sha256?: string; contentType?: string }>;
  requests: { method: string; key: string; auth: 'header' | 'presigned' | 'none'; status: number }[];
  /** When true, PUTs ignore the checksum header (to test the server's own check). */
  skipChecksum: boolean;
  close(): Promise<void>;
}

const parseAmzDate = (s: string) => new Date(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(9, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}Z`);

export async function startMockS3(opts: { bucket?: string; region?: string } = {}): Promise<MockS3> {
  const bucket = opts.bucket ?? 'test-bucket';
  const region = opts.region ?? 'auto';
  const accessKeyId = 'AKIDMOCK';
  const secretAccessKey = crypto.randomBytes(20).toString('hex');
  const credentials = { accessKeyId, secretAccessKey, region, service: 's3' };
  const objects: MockS3['objects'] = new Map();
  const requests: MockS3['requests'] = [];
  let origin = '';

  /** Is the request correctly signed? */
  function verify(req: http.IncomingMessage, url: URL): 'header' | 'presigned' | null {
    const q = url.searchParams;
    if (q.has('X-Amz-Signature')) {
      const expires = Number(q.get('X-Amz-Expires'));
      const date = parseAmzDate(q.get('X-Amz-Date') ?? '');
      if (!(date.getTime() + expires * 1000 > Date.now())) return null;
      if (!q.get('X-Amz-Credential')?.startsWith(`${accessKeyId}/`)) return null;
      const unsigned = new URL(url.toString());
      for (const k of ['X-Amz-Algorithm', 'X-Amz-Credential', 'X-Amz-Date', 'X-Amz-Expires', 'X-Amz-SignedHeaders', 'X-Amz-Signature']) unsigned.searchParams.delete(k);
      const headers: Record<string, string> = {};
      for (const h of (q.get('X-Amz-SignedHeaders') ?? '').split(';')) if (h !== 'host') headers[h] = String(req.headers[h] ?? '');
      const again = new URL(signV4({ method: req.method!, url: unsigned.toString(), headers, credentials, date, presign: { expiresIn: expires } }).url);
      return again.searchParams.get('X-Amz-Signature') === q.get('X-Amz-Signature') ? 'presigned' : null;
    }
    const auth = String(req.headers.authorization ?? '');
    const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/[^,]+, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(auth);
    if (!m || m[1] !== accessKeyId) return null;
    const headers: Record<string, string> = {};
    for (const h of m[2].split(';')) if (h !== 'host' && h !== 'x-amz-date' && h !== 'x-amz-content-sha256') headers[h] = String(req.headers[h] ?? '');
    const date = parseAmzDate(String(req.headers['x-amz-date'] ?? ''));
    const again = signV4({ method: req.method!, url: url.toString(), headers, payloadHash: String(req.headers['x-amz-content-sha256'] ?? ''), credentials, date });
    return again.headers.authorization.endsWith(`Signature=${m[3]}`) ? 'header' : null;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', origin);
    const parts = url.pathname.split('/').slice(1);
    const key = parts.slice(1).map(decodeURIComponent).join('/');
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const send = (status: number, text = '', headers: Record<string, string> = {}) => {
      requests.push({ method: req.method!, key, auth: authKind ?? 'none', status });
      res.writeHead(status, { 'access-control-allow-origin': '*', ...headers });
      res.end(req.method === 'HEAD' ? undefined : text);
    };
    const err = (status: number, code: string) => send(status, `<?xml version="1.0"?><Error><Code>${code}</Code></Error>`, { 'content-type': 'application/xml' });
    const authKind = verify(req, url);
    if (parts[0] !== bucket) return err(404, 'NoSuchBucket');
    if (!authKind) return err(403, 'SignatureDoesNotMatch');
    const obj = objects.get(key);
    switch (req.method) {
      case 'PUT': {
        const source = req.headers['x-amz-copy-source'];
        if (source) {
          const from = decodeURIComponent(String(source)).replace(`/${bucket}/`, '');
          const src = objects.get(from);
          if (!src) return err(404, 'NoSuchKey');
          objects.set(key, { ...src });
          return send(200, '<CopyObjectResult><ETag>"x"</ETag></CopyObjectResult>', { 'content-type': 'application/xml' });
        }
        const sum = req.headers['x-amz-checksum-sha256'] as string | undefined;
        const actual = crypto.createHash('sha256').update(body).digest('base64');
        if (sum && sum !== actual && !mock.skipChecksum) return err(400, 'BadDigest');
        objects.set(key, { body, sha256: sum ? actual : undefined, contentType: req.headers['content-type'] });
        return send(200, '', { etag: '"x"' });
      }
      case 'GET':
        if (!obj) return err(404, 'NoSuchKey');
        return send(200, obj.body as unknown as string, {
          'content-type': url.searchParams.get('response-content-type') ?? obj.contentType ?? 'application/octet-stream',
          ...(url.searchParams.get('response-content-disposition') ? { 'content-disposition': url.searchParams.get('response-content-disposition')! } : {}),
        });
      case 'HEAD': {
        if (!obj) return send(404);
        const h: Record<string, string> = { 'content-length': String(obj.body.length) };
        if (obj.sha256 && req.headers['x-amz-checksum-mode'] === 'ENABLED') h['x-amz-checksum-sha256'] = obj.sha256;
        return send(200, '', h);
      }
      case 'DELETE':
        objects.delete(key);
        return send(204);
      default:
        return err(405, 'MethodNotAllowed');
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const mock: MockS3 = {
    endpoint: origin,
    bucket,
    accessKeyId,
    secretAccessKey,
    objects,
    requests,
    skipChecksum: false,
    close: () => {
      server.closeAllConnections();
      return new Promise((r) => server.close(() => r()));
    },
  };
  return mock;
}
