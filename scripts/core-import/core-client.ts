// A small HTTP client for the core's /v1 API, for the N1 import tool. Tokens are read from files (or minted with
// private_key_jwt from a key file) and are never logged. Like server/identity/core.ts, a request to the public core
// URL may go over a private base (CORE_INTERNAL_URL) with the public Host header.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';

import { readSecretFile, sha256 } from './files.ts';

export interface CoreTarget {
  /** The public /v1 base (= the core resource URI, no trailing slash), e.g. https://id.notiveloapp.com/v1. */
  api: string;
  /** Optional private base for the same host (http://core.internal.example:8080). */
  internal: string | null;
  /** Host header when going over `internal` (default: the public host). */
  internalHost?: string | null;
}

export interface CoreResponse {
  status: number;
  json: Record<string, unknown> | null;
  requestId: string | null;
  retryAfter: number | null;
}

const trimSlash = (s: string) => s.replace(/\/+$/, '');

/** Resolve the core location from options, falling back to the server's own env (CORE_API_URL, CORE_ISSUER, CORE_INTERNAL_URL). */
export function coreTarget(o: { coreUrl?: string; internal?: string }, env: NodeJS.ProcessEnv = process.env): CoreTarget {
  let api = o.coreUrl ?? '';
  if (!api) {
    const v = (env.CORE_API_URL ?? '').trim();
    if (v && !/^(off|-|none)$/i.test(v)) api = v;
    else if ((env.CORE_ISSUER ?? '').trim()) api = `${trimSlash(env.CORE_ISSUER!.trim())}/v1`;
  }
  if (!api) throw new Error('no core URL: pass --core-url https://<core host>/v1 (or set CORE_ISSUER)');
  api = trimSlash(api);
  if (!/^https?:\/\/[^/]+\/v1$/.test(api)) throw new Error(`--core-url must be the core resource URI ending in /v1 (got ${api})`);
  const internal = o.internal ?? (env.CORE_INTERNAL_URL ?? '').trim();
  return { api, internal: internal ? trimSlash(internal) : null, internalHost: env.CORE_INTERNAL_HOST ?? null };
}

/** Where a URL under the public core origin really goes. */
function route(t: CoreTarget, url: string): { url: URL; host: string | null } {
  const pub = new URL(t.api);
  const u = new URL(url);
  if (!t.internal || u.origin !== pub.origin) return { url: u, host: null };
  return { url: new URL(t.internal + u.pathname + u.search), host: t.internalHost ?? pub.host };
}

export function rawRequest(
  t: CoreTarget,
  method: string,
  url: string,
  headers: Record<string, string>,
  body: string | undefined,
  timeoutMs = 20_000,
): Promise<{ status: number; text: string; headers: http.IncomingHttpHeaders }> {
  const r = route(t, url);
  const h: Record<string, string> = { ...headers };
  if (r.host) {
    h.host = r.host;
    h['x-forwarded-host'] = r.host;
    h['x-forwarded-proto'] = new URL(t.api).protocol.replace(':', '');
  }
  if (body !== undefined) h['content-length'] = String(Buffer.byteLength(body));
  const mod = r.url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.request(
      r.url,
      { method, headers: h, timeout: timeoutMs, ...(r.host && r.url.protocol === 'https:' ? { servername: r.host.replace(/:\d+$/, '') } : {}) },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error(`timeout after ${timeoutMs} ms`)));
    req.on('error', reject);
    req.end(body);
  });
}

const parse = (t: string): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(t) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

export type TokenSource = () => Promise<string>;

/** A token read from a file (re-read on every call, so an operator can drop a fresh one in during a long run). */
export const tokenFromFile = (file: string): TokenSource => async () => readSecretFile(file, 'token');

/**
 * client_credentials with private_key_jwt (service tokens contract §2–3): an ES256 assertion signed with the
 * client's PKCS#8 key, `resource` = the /v1 base. Cached until 30 s before expiry.
 */
export function tokenFromKey(t: CoreTarget, o: { keyFile: string; clientId: string; kid: string; scope: string; issuer?: string }): TokenSource {
  let cached: { token: string; exp: number } | null = null;
  return async () => {
    if (cached && cached.exp - 30_000 > Date.now()) return cached.token;
    const issuer = trimSlash(o.issuer ?? new URL(t.api).origin);
    const disc = await rawRequest(t, 'GET', `${issuer}/.well-known/openid-configuration`, { accept: 'application/json' }, undefined);
    const tokenEndpoint = parse(disc.text)?.token_endpoint;
    if (disc.status !== 200 || typeof tokenEndpoint !== 'string') throw new Error(`core discovery failed (${disc.status})`);
    let pem: string;
    try {
      pem = fs.readFileSync(o.keyFile, 'utf8');
    } catch (err) {
      throw new Error(`cannot read the private key file ${o.keyFile} (${(err as NodeJS.ErrnoException).code ?? 'error'})`);
    }
    const key = crypto.createPrivateKey(pem);
    const b64 = (v: unknown) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
    const nowS = Math.floor(Date.now() / 1000);
    const head = b64({ alg: 'ES256', typ: 'JWT', kid: o.kid });
    const claims = b64({ iss: o.clientId, sub: o.clientId, aud: tokenEndpoint, jti: crypto.randomUUID(), iat: nowS, exp: nowS + 120 });
    const sig = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    const form = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: o.clientId,
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: `${head}.${claims}.${sig}`,
      resource: t.api,
      scope: o.scope,
    }).toString();
    const res = await rawRequest(t, 'POST', tokenEndpoint, { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, form);
    const j = parse(res.text);
    const at = j?.access_token;
    if (res.status !== 200 || typeof at !== 'string') throw new Error(`core token request failed (${res.status} ${String(j?.error ?? '')})`);
    cached = { token: at, exp: Date.now() + Number(j?.expires_in ?? 300) * 1000 };
    return cached.token;
  };
}

export class CoreClient {
  /** Requests made (for tests and the receipt). */
  calls = 0;
  constructor(
    readonly target: CoreTarget,
    private readonly token: TokenSource,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  /**
   * One call with retries: 429 (Retry-After) up to 6 times, network errors and 5xx up to 3 times, always with the
   * same Idempotency-Key. The key is derived from the method, path and body, so a re-run of the same plan sends the
   * same key (the core replays instead of re-applying where it stores keys).
   */
  async request(method: string, pathAndQuery: string, body?: unknown): Promise<CoreResponse> {
    const raw = body === undefined ? undefined : JSON.stringify(body);
    const idem = `notivelo-import:${sha256(`${method} ${pathAndQuery} ${raw ?? ''}`).slice(0, 48)}`;
    let limited = 0;
    let failed = 0;
    for (;;) {
      const headers: Record<string, string> = { accept: 'application/json', authorization: `Bearer ${await this.token()}` };
      if (raw !== undefined) headers['content-type'] = 'application/json';
      if (method !== 'GET') headers['idempotency-key'] = idem;
      this.calls++;
      let res: Awaited<ReturnType<typeof rawRequest>>;
      try {
        res = await rawRequest(this.target, method, `${this.target.api}${pathAndQuery}`, headers, raw);
      } catch (err) {
        if (++failed > 3) throw new Error(`${method} ${redactPath(pathAndQuery)}: ${(err as Error).message}`);
        await this.sleep(1000 * failed);
        continue;
      }
      const retryAfter = Number(res.headers['retry-after'] ?? '') || null;
      if (res.status === 429 && ++limited <= 6) {
        await this.sleep(1000 * (retryAfter ?? 2));
        continue;
      }
      if (res.status >= 500 && ++failed <= 3) {
        await this.sleep(1000 * failed);
        continue;
      }
      const rid = res.headers['x-request-id'];
      return { status: res.status, json: parse(res.text), requestId: typeof rid === 'string' ? rid : null, retryAfter };
    }
  }
}

/** Paths carry no emails (invitation keys are hashes), but keep error lines short. */
const redactPath = (p: string) => p.split('?')[0];
