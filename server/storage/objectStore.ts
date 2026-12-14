// Object storage behind one small interface, with a disk implementation and an S3-compatible one (Cloudflare R2,
// AWS S3, Backblaze B2). Self-contained: Node built-ins only (node:crypto, node:fs, fetch), no app imports and no
// SDK, so other suite apps can copy this file as it is. docs/design/file-storage.md describes the contract.
//
//   const { store, prefix } = storeFromEnv(process.env, { localRoot: '/data/files', localPublicBase: '/api/storage/local', localSecret })
//   await store.put(`${prefix}sha256/ab/abcd…`, bytes, { sha256: 'abcd…' })
//   const url = await store.presignGet(key, { expiresIn: 300, contentDisposition: 'inline; filename="a.png"' })
//
// Env (suite-wide):
//   STORAGE_PROVIDER   r2 | s3 | b2 | local (default local: files under `localRoot`)
//   S3_ENDPOINT        https://<account>.r2.cloudflarestorage.com (r2/s3/b2)
//   S3_REGION          default auto
//   S3_BUCKET
//   S3_PREFIX          every key goes under it (default: the app's own, e.g. notivelo/); '' or ending in '/'
//   S3_FORCE_PATH_STYLE  true → https://endpoint/bucket/key; default false → https://bucket.endpoint/key
//   S3_ACCESS_KEY_ID_FILE, S3_SECRET_ACCESS_KEY_FILE   files holding the credentials (first line; mode 0400)
//
// The S3 signer is AWS Signature Version 4 (header and query/presigned forms), checked against AWS's published
// examples in tests/object-store.test.ts.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';

export interface ObjectInfo {
  size: number;
  /** Hex SHA-256 of the content, when the backend reports it (S3: only for objects stored with a SHA-256 checksum). */
  sha256?: string;
}

export interface PresignedRequest {
  url: string;
  method: 'PUT' | 'GET';
  /** Headers the caller must send exactly as given (they are part of the signature). */
  headers: Record<string, string>;
  /** Unix seconds. */
  expiresAt: number;
}

export interface PresignGetOptions {
  /** Seconds (default 300). */
  expiresIn?: number;
  contentType?: string;
  contentDisposition?: string;
  cacheControl?: string;
}

export interface ObjectStore {
  readonly kind: 'local' | 's3';
  /** Stores `body` at `key`. With `sha256` (hex) the backend checks the bytes against it. */
  put(key: string, body: Buffer, opts?: { contentType?: string; sha256?: string }): Promise<void>;
  /** The object's bytes, or null if there is none. */
  get(key: string): Promise<Buffer | null>;
  /** Size (and checksum when asked and known), or null if there is no object. */
  head(key: string, opts?: { checksum?: boolean }): Promise<ObjectInfo | null>;
  /** Removes the object; no error when it is already gone. */
  delete(key: string): Promise<void>;
  /** Server-side copy (the bytes never pass through the caller). */
  copy(fromKey: string, toKey: string): Promise<void>;
  /** A signed PUT the client sends the bytes with. The backend refuses bytes whose SHA-256 isn't `sha256`. */
  presignPut(key: string, opts: { sha256: string; expiresIn?: number }): Promise<PresignedRequest>;
  /** A signed, short-lived GET. */
  presignGet(key: string, opts?: PresignGetOptions): Promise<PresignedRequest>;
  /** Removes objects under `prefix` older than `olderThanMs` (disk only; S3 buckets use a lifecycle rule). */
  expire?(prefix: string, olderThanMs: number): Promise<number>;
}

export class StorageError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code = '',
  ) {
    super(message);
  }
}

const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9!_.*'()/-]*$/;
/** Keys are plain relative paths: no "..", no empty segments, no backslashes. */
export function checkKey(key: string): string {
  if (key.length > 1024 || !SAFE_KEY.test(key) || key.split('/').some((s) => s === '' || s === '.' || s === '..'))
    throw new StorageError(`Invalid object key: ${key}`, 400, 'InvalidKey');
  return key;
}

export const sha256Hex = (data: Buffer | string) => crypto.createHash('sha256').update(data).digest('hex');
export const hexToBase64 = (hex: string) => Buffer.from(hex, 'hex').toString('base64');
export const base64ToHex = (b64: string) => Buffer.from(b64, 'base64').toString('hex');
export const isSha256Hex = (s: string) => /^[0-9a-f]{64}$/.test(s);

/** Content-addressed key: <prefix>sha256/<first two>/<hash>. */
export const contentKey = (prefix: string, sha256: string) => {
  if (!isSha256Hex(sha256)) throw new StorageError('Invalid SHA-256', 400, 'InvalidDigest');
  return `${prefix}sha256/${sha256.slice(0, 2)}/${sha256}`;
};

// ── Disk ──

/**
 * Objects as files under `root` (key = relative path). Writes go to a temporary file and are renamed into place, so a
 * reader never sees half an object. Presigned requests are HMAC-signed URLs under `publicBase`, which the app routes
 * to acceptSignedPut / verifySigned.
 */
export class DiskStore implements ObjectStore {
  readonly kind = 'local' as const;
  constructor(
    readonly root: string,
    private readonly opts: { publicBase?: string; secret?: string | Buffer } = {},
  ) {}

  pathOf(key: string): string {
    return path.join(this.root, ...checkKey(key).split('/'));
  }

  private async writeAtomic(key: string, write: (tmp: string) => Promise<void>) {
    const file = this.pathOf(key);
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      await write(tmp);
      await fs.promises.rename(tmp, file);
    } catch (e) {
      await fs.promises.rm(tmp, { force: true });
      throw e;
    }
  }

  async put(key: string, body: Buffer, opts: { sha256?: string } = {}) {
    if (opts.sha256 && sha256Hex(body) !== opts.sha256) throw new StorageError('Checksum mismatch', 400, 'BadDigest');
    await this.writeAtomic(key, (tmp) => fs.promises.writeFile(tmp, body));
  }

  async get(key: string) {
    try {
      return await fs.promises.readFile(this.pathOf(key));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }

  async head(key: string, opts: { checksum?: boolean } = {}) {
    try {
      const st = await fs.promises.stat(this.pathOf(key));
      if (!st.isFile()) return null;
      const info: ObjectInfo = { size: st.size };
      if (opts.checksum) info.sha256 = await hashFile(this.pathOf(key));
      return info;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }

  async delete(key: string) {
    await fs.promises.rm(this.pathOf(key), { force: true });
  }

  async copy(fromKey: string, toKey: string) {
    const from = this.pathOf(fromKey);
    if (!fs.existsSync(from)) throw new StorageError(`No object ${fromKey}`, 404, 'NoSuchKey');
    await this.writeAtomic(toKey, (tmp) => fs.promises.copyFile(from, tmp));
  }

  private sign(method: string, key: string, exp: number, extra: string) {
    if (!this.opts.secret) throw new StorageError('DiskStore has no signing secret', 500, 'NotConfigured');
    return crypto.createHmac('sha256', this.opts.secret).update(`${method}\n${key}\n${exp}\n${extra}`).digest('hex');
  }

  private signedUrl(method: 'PUT' | 'GET', key: string, expiresIn: number, extra: string, query: Record<string, string> = {}) {
    const exp = Math.floor(Date.now() / 1000) + expiresIn;
    const q = new URLSearchParams({ ...query, exp: String(exp), sig: this.sign(method, key, exp, extra) });
    return { url: `${this.opts.publicBase ?? ''}/${key}?${q}`, exp };
  }

  async presignPut(key: string, opts: { sha256: string; expiresIn?: number }) {
    checkKey(key);
    if (!isSha256Hex(opts.sha256)) throw new StorageError('Invalid SHA-256', 400, 'InvalidDigest');
    const { url, exp } = this.signedUrl('PUT', key, opts.expiresIn ?? 900, opts.sha256);
    return { url, method: 'PUT' as const, headers: { 'x-amz-checksum-sha256': hexToBase64(opts.sha256) }, expiresAt: exp };
  }

  async presignGet(key: string, opts: PresignGetOptions = {}) {
    checkKey(key);
    const query: Record<string, string> = {};
    if (opts.contentType) query['response-content-type'] = opts.contentType;
    if (opts.contentDisposition) query['response-content-disposition'] = opts.contentDisposition;
    if (opts.cacheControl) query['response-cache-control'] = opts.cacheControl;
    const extra = JSON.stringify(query);
    const { url, exp } = this.signedUrl('GET', key, opts.expiresIn ?? 300, extra, query);
    return { url, method: 'GET' as const, headers: {}, expiresAt: exp };
  }

  /** Is this a valid, unexpired signed GET for `key`? Returns the response-* overrides it was signed with. */
  verifySignedGet(key: string, query: Record<string, unknown>): Record<string, string> | null {
    const exp = Number(query.exp);
    if (!Number.isInteger(exp) || exp < Date.now() / 1000 || typeof query.sig !== 'string') return null;
    const overrides: Record<string, string> = {};
    for (const k of ['response-content-type', 'response-content-disposition', 'response-cache-control'])
      if (typeof query[k] === 'string') overrides[k] = query[k] as string;
    if (!safeEqual(this.sign('GET', checkKey(key), exp, JSON.stringify(overrides)), query.sig)) return null;
    return overrides;
  }

  /**
   * Receives a presigned PUT: checks the signature and expiry, streams the body to a temporary file (at most
   * `maxBytes`), checks its SHA-256 against the signed one and moves it into place. Returns an HTTP status.
   */
  async acceptSignedPut(key: string, query: Record<string, unknown>, req: IncomingMessage, maxBytes: number): Promise<{ status: number; error?: string }> {
    try {
      checkKey(key);
    } catch {
      return { status: 400, error: 'InvalidKey' };
    }
    const exp = Number(query.exp);
    const b64 = String(req.headers['x-amz-checksum-sha256'] ?? '');
    const sha = base64ToHex(b64);
    if (!Number.isInteger(exp) || exp < Date.now() / 1000 || typeof query.sig !== 'string' || !isSha256Hex(sha)) return { status: 403, error: 'AccessDenied' };
    if (!safeEqual(this.sign('PUT', key, exp, sha), query.sig)) return { status: 403, error: 'SignatureDoesNotMatch' };
    const hash = crypto.createHash('sha256');
    let size = 0;
    let tooBig = false;
    try {
      await this.writeAtomic(key, async (tmp) => {
        const out = fs.createWriteStream(tmp);
        try {
          for await (const chunk of req) {
            size += (chunk as Buffer).length;
            if (size > maxBytes) {
              tooBig = true;
              throw new StorageError('Too large', 413, 'EntityTooLarge');
            }
            hash.update(chunk as Buffer);
            if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
          }
        } finally {
          await new Promise<void>((r) => out.end(r));
        }
        if (hash.digest('hex') !== sha) throw new StorageError('Checksum mismatch', 400, 'BadDigest');
      });
    } catch (e) {
      if (tooBig) return { status: 413, error: 'EntityTooLarge' };
      if (e instanceof StorageError) return { status: e.status, error: e.code };
      throw e;
    }
    return { status: 200 };
  }

  async expire(prefix: string, olderThanMs: number) {
    const dir = path.join(this.root, ...prefix.split('/').filter(Boolean));
    let n = 0;
    let names: string[] = [];
    try {
      names = await fs.promises.readdir(dir);
    } catch {
      return 0;
    }
    const cutoff = Date.now() - olderThanMs;
    for (const name of names) {
      const p = path.join(dir, name);
      try {
        const st = await fs.promises.stat(p);
        if (st.isFile() && st.mtimeMs < cutoff) {
          await fs.promises.rm(p, { force: true });
          n++;
        }
      } catch {
        /* gone meanwhile */
      }
    }
    return n;
  }
}

async function hashFile(file: string): Promise<string> {
  const h = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) h.update(chunk as Buffer);
  return h.digest('hex');
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// ── AWS Signature Version 4 ──

/** RFC 3986 percent-encoding, as SigV4 wants it (unreserved characters stay; everything else is %XX). */
export const encodeRfc3986 = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const encodeKeyPath = (key: string) => key.split('/').map(encodeRfc3986).join('/');
const hmac = (key: crypto.BinaryLike, data: string) => crypto.createHmac('sha256', key).update(data).digest();
const amzDate = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

export interface SigV4Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  service?: string;
}

/**
 * Signs a request. Header form (default): returns the headers to send, including Authorization. Presigned form
 * (`presign`): returns the URL with the X-Amz-* query and signature; `headers` are then the signed headers the
 * client must send. `payloadHash` is the hex SHA-256 of the body, or UNSIGNED-PAYLOAD (always, when presigning).
 */
export function signV4(input: {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payloadHash?: string;
  credentials: SigV4Credentials;
  date?: Date;
  presign?: { expiresIn: number };
}): { url: string; headers: Record<string, string> } {
  const { credentials: c } = input;
  const service = c.service ?? 's3';
  const date = input.date ?? new Date();
  const stamp = amzDate(date);
  const day = stamp.slice(0, 8);
  const scope = `${day}/${c.region}/${service}/aws4_request`;
  const url = new URL(input.url);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.headers ?? {})) headers[k.toLowerCase()] = String(v);
  headers.host = url.host;
  const payloadHash = input.presign ? 'UNSIGNED-PAYLOAD' : (input.payloadHash ?? 'UNSIGNED-PAYLOAD');
  if (!input.presign) {
    headers['x-amz-date'] = stamp;
    headers['x-amz-content-sha256'] = payloadHash;
  }
  const names = Object.keys(headers).sort();
  const signedHeaders = names.join(';');
  if (input.presign) {
    url.searchParams.set('X-Amz-Algorithm', 'AWS4-HMAC-SHA256');
    url.searchParams.set('X-Amz-Credential', `${c.accessKeyId}/${scope}`);
    url.searchParams.set('X-Amz-Date', stamp);
    url.searchParams.set('X-Amz-Expires', String(input.presign.expiresIn));
    url.searchParams.set('X-Amz-SignedHeaders', signedHeaders);
  }
  const query = [...url.searchParams.entries()]
    .map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)] as const)
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const canonicalHeaders = names.map((n) => `${n}:${headers[n].trim().replace(/\s+/g, ' ')}\n`).join('');
  const canonicalRequest = [input.method.toUpperCase(), url.pathname || '/', query, canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256Hex(canonicalRequest)].join('\n');
  const kDate = hmac(`AWS4${c.secretAccessKey}`, day);
  const kSigning = hmac(hmac(hmac(kDate, c.region), service), 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');
  if (input.presign) {
    const out = new URL(url.toString());
    out.search = `${query}&X-Amz-Signature=${signature}`;
    delete headers.host;
    return { url: out.toString(), headers };
  }
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${c.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  delete headers.host; // fetch sets it
  return { url: url.toString(), headers };
}

// ── S3-compatible ──

export interface S3Config {
  endpoint: string;
  bucket: string;
  region?: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
  /** For tests. */
  fetch?: typeof fetch;
}

export class S3Store implements ObjectStore {
  readonly kind = 's3' as const;
  private readonly creds: SigV4Credentials;
  private readonly fetch: typeof fetch;
  constructor(private readonly cfg: S3Config) {
    this.creds = { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, region: cfg.region || 'auto', service: 's3' };
    this.fetch = cfg.fetch ?? fetch;
  }

  /** The object's URL (no query). */
  urlOf(key: string): string {
    const ep = new URL(this.cfg.endpoint);
    const p = encodeKeyPath(checkKey(key));
    const base = ep.pathname.replace(/\/+$/, '');
    return this.cfg.forcePathStyle ? `${ep.protocol}//${ep.host}${base}/${encodeRfc3986(this.cfg.bucket)}/${p}` : `${ep.protocol}//${this.cfg.bucket}.${ep.host}${base}/${p}`;
  }

  private async send(method: string, key: string, opts: { headers?: Record<string, string>; body?: Buffer; payloadHash?: string } = {}) {
    const signed = signV4({ method, url: this.urlOf(key), headers: opts.headers, payloadHash: opts.payloadHash ?? sha256Hex(opts.body ?? Buffer.alloc(0)), credentials: this.creds });
    return this.fetch(signed.url, { method, headers: signed.headers, body: opts.body ? new Uint8Array(opts.body) : undefined, redirect: 'manual' });
  }

  private async fail(res: Response, what: string): Promise<never> {
    const text = await res.text().catch(() => '');
    const code = /<Code>([^<]*)<\/Code>/.exec(text)?.[1] ?? '';
    throw new StorageError(`S3 ${what} failed: ${res.status} ${code}`.trim(), res.status, code);
  }

  async put(key: string, body: Buffer, opts: { contentType?: string; sha256?: string } = {}) {
    const sha = opts.sha256 ?? sha256Hex(body);
    const headers: Record<string, string> = { 'x-amz-checksum-sha256': hexToBase64(sha) };
    if (opts.contentType) headers['content-type'] = opts.contentType;
    const res = await this.send('PUT', key, { headers, body, payloadHash: sha });
    if (!res.ok) await this.fail(res, `PUT ${key}`);
    await res.arrayBuffer().catch(() => undefined);
  }

  async get(key: string) {
    const res = await this.send('GET', key);
    if (res.status === 404) return (await res.arrayBuffer().catch(() => undefined), null);
    if (!res.ok) await this.fail(res, `GET ${key}`);
    return Buffer.from(await res.arrayBuffer());
  }

  async head(key: string, opts: { checksum?: boolean } = {}) {
    const res = await this.send('HEAD', key, { headers: opts.checksum ? { 'x-amz-checksum-mode': 'ENABLED' } : {} });
    if (res.status === 404) return null;
    if (!res.ok) await this.fail(res, `HEAD ${key}`);
    const info: ObjectInfo = { size: Number(res.headers.get('content-length') ?? 0) };
    const sum = res.headers.get('x-amz-checksum-sha256');
    // A multipart object's checksum is "<checksum of checksums>-<parts>": not the content's hash.
    if (sum && !sum.includes('-')) info.sha256 = base64ToHex(sum);
    return info;
  }

  async delete(key: string) {
    const res = await this.send('DELETE', key);
    if (!res.ok && res.status !== 404) await this.fail(res, `DELETE ${key}`);
    await res.arrayBuffer().catch(() => undefined);
  }

  async copy(fromKey: string, toKey: string) {
    const source = `/${encodeRfc3986(this.cfg.bucket)}/${encodeKeyPath(checkKey(fromKey))}`;
    const res = await this.send('PUT', toKey, { headers: { 'x-amz-copy-source': source } });
    const text = await res.text().catch(() => '');
    // S3 can answer a failed copy with 200 and an <Error> body.
    if (!res.ok || /<Error>/.test(text)) {
      const code = /<Code>([^<]*)<\/Code>/.exec(text)?.[1] ?? '';
      throw new StorageError(`S3 COPY ${fromKey} → ${toKey} failed: ${res.status} ${code}`.trim(), res.ok ? 500 : res.status, code);
    }
  }

  async presignPut(key: string, opts: { sha256: string; expiresIn?: number }) {
    if (!isSha256Hex(opts.sha256)) throw new StorageError('Invalid SHA-256', 400, 'InvalidDigest');
    const expiresIn = opts.expiresIn ?? 900;
    const headers = { 'x-amz-checksum-sha256': hexToBase64(opts.sha256) };
    const signed = signV4({ method: 'PUT', url: this.urlOf(key), headers, credentials: this.creds, presign: { expiresIn } });
    return { url: signed.url, method: 'PUT' as const, headers, expiresAt: Math.floor(Date.now() / 1000) + expiresIn };
  }

  async presignGet(key: string, opts: PresignGetOptions = {}) {
    const expiresIn = opts.expiresIn ?? 300;
    const u = new URL(this.urlOf(key));
    if (opts.cacheControl) u.searchParams.set('response-cache-control', opts.cacheControl);
    if (opts.contentDisposition) u.searchParams.set('response-content-disposition', opts.contentDisposition);
    if (opts.contentType) u.searchParams.set('response-content-type', opts.contentType);
    const signed = signV4({ method: 'GET', url: u.toString(), credentials: this.creds, presign: { expiresIn } });
    return { url: signed.url, method: 'GET' as const, headers: {}, expiresAt: Math.floor(Date.now() / 1000) + expiresIn };
  }
}

// ── From the environment ──

export type StorageProvider = 'local' | 'r2' | 's3' | 'b2';

export function storageProvider(env: Record<string, string | undefined>): StorageProvider {
  const v = (env.STORAGE_PROVIDER ?? '').trim().toLowerCase();
  if (v === '' || v === 'local' || v === 'disk') return 'local';
  if (v === 'r2' || v === 's3' || v === 'b2') return v;
  throw new Error(`STORAGE_PROVIDER must be r2, s3, b2 or local (got "${env.STORAGE_PROVIDER}")`);
}

/** First line of a secret file. */
export function readSecretFile(file: string | undefined, name: string): string {
  if (!file) throw new Error(`${name} is required for this STORAGE_PROVIDER`);
  const v = fs.readFileSync(file, 'utf8').split(/\r?\n/)[0].trim();
  if (!v) throw new Error(`${name} (${file}) is empty`);
  return v;
}

export function storagePrefix(env: Record<string, string | undefined>, fallback: string): string {
  const p = env.S3_PREFIX ?? fallback;
  if (p !== '' && (!p.endsWith('/') || p.startsWith('/') || !SAFE_KEY.test(p))) throw new Error(`S3_PREFIX must be empty or end with "/" (got "${p}")`);
  return p;
}

/**
 * The origin browsers send presigned requests to (for a page's CSP connect-src), or null for the disk store. Read from
 * the environment alone: no secrets needed.
 */
export function storageOrigin(env: Record<string, string | undefined>): string | null {
  let provider: StorageProvider;
  try {
    provider = storageProvider(env);
  } catch {
    return null;
  }
  const endpoint = env.S3_ENDPOINT?.trim();
  const bucket = env.S3_BUCKET?.trim();
  if (provider === 'local' || !endpoint || !bucket) return null;
  try {
    const ep = new URL(endpoint);
    return /^(1|true|yes)$/i.test(env.S3_FORCE_PATH_STYLE ?? '') ? ep.origin : `${ep.protocol}//${bucket}.${ep.host}`;
  } catch {
    return null;
  }
}

/**
 * The store the environment describes, and the key prefix to use with it. `local` stores under `localRoot`, with
 * presigned URLs under `localPublicBase`, signed with `localSecret`.
 */
export function storeFromEnv(
  env: Record<string, string | undefined>,
  local: { root: string; publicBase?: string; secret?: string | Buffer; defaultPrefix?: string },
): { store: ObjectStore; prefix: string; provider: StorageProvider } {
  const provider = storageProvider(env);
  const prefix = storagePrefix(env, local.defaultPrefix ?? '');
  if (provider === 'local') return { store: new DiskStore(local.root, { publicBase: local.publicBase, secret: local.secret }), prefix, provider };
  const endpoint = env.S3_ENDPOINT?.trim();
  const bucket = env.S3_BUCKET?.trim();
  if (!endpoint || !bucket) throw new Error(`STORAGE_PROVIDER=${provider} needs S3_ENDPOINT and S3_BUCKET`);
  const store = new S3Store({
    endpoint,
    bucket,
    region: env.S3_REGION?.trim() || 'auto',
    accessKeyId: readSecretFile(env.S3_ACCESS_KEY_ID_FILE, 'S3_ACCESS_KEY_ID_FILE'),
    secretAccessKey: readSecretFile(env.S3_SECRET_ACCESS_KEY_FILE, 'S3_SECRET_ACCESS_KEY_FILE'),
    forcePathStyle: /^(1|true|yes)$/i.test(env.S3_FORCE_PATH_STYLE ?? ''),
  });
  return { store, prefix, provider };
}
