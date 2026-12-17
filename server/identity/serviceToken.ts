// The service token for the core's /v1 API as the separate client `notivelo-core` (private_key_jwt, ES256; Church
// Platform core-service-tokens-contract §3, orgs contract §1, §6.2). docs/design/core-org-authority.md.
//
//   client      CORE_SERVICE_KEY_CLIENT_ID      default notivelo-core
//   key         CORE_SERVICE_KEY_FILE           default /etc/notivelo/notivelo-core.key (PKCS#8 PEM, EC P-256;
//                                               scripts/core-key-gen.mjs makes it). Never logged or returned.
//   kid         CORE_SERVICE_KEY_ID             default notivelo-core-2026-12 (the kid registered in the core's appKeys)
//   scopes      CORE_SERVICE_SCOPES             default "core:orgs.read core:members.read";
//               CORE_ORGS_WRITE=1               adds core:orgs.write (opt-in at the core: asking for it unregistered
//                                               is refused, invalid_scope; then the request is retried once without
//                                               it and the alert core_service_scope_dropped is raised)
//   resource    the /v1 resource (CORE_API_URL, no trailing slash)
//   lifecycle   a second token with scope core:accounts.lifecycle only (account erasure: GET /v1/deletions and the
//               confirm; server/identity/accountErasure.ts), cached separately, so a core without that grant never
//               breaks the directory token
//   switch      CORE_SERVICE_AUTH               unset/auto: the key in shadow/core, the legacy token in local (below);
//                                               private_key_jwt: the key in every mode, local too, never the legacy
//                                               token (a core that refuses client_credentials on the web client, e.g.
//                                               core-v1.13 staging). A missing key then fails the /v1 call, no fallback.
//
// Assertion: iss = sub = client id, aud = the token endpoint, fresh jti, iat now, exp now + 60 s. The token is reused
// until 30 s before its exp; concurrent callers share one request. When the key file is not readable the legacy
// client_secret_basic token (server/identity/core.ts serviceToken) is used instead: that keeps today's behaviour for
// installs that never provisioned the key (shadow/core refuse to run without it, server/identity/authority.ts).
import crypto, { type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import jwt from 'jsonwebtoken';
import { log } from '../log.ts';
import type { OidcSettings } from './config.ts';
import { CoreError } from './core.ts';

export const DEFAULT_SERVICE_KEY_FILE = '/etc/notivelo/notivelo-core.key';
export const DEFAULT_SERVICE_KEY_ID = 'notivelo-core-2026-12';
export const DEFAULT_SERVICE_CLIENT_ID = 'notivelo-core';
export const DEFAULT_SERVICE_SCOPES = 'core:orgs.read core:members.read';

const ORGS_WRITE_SCOPE = 'core:orgs.write';

export type CoreServiceAuth = 'auto' | 'private_key_jwt';

/** CORE_SERVICE_AUTH: 'auto' (unset, empty or "auto") or 'private_key_jwt'; null for anything else. */
export function coreServiceAuth(env: NodeJS.ProcessEnv = process.env): CoreServiceAuth | null {
  const v = (env.CORE_SERVICE_AUTH ?? '').trim().toLowerCase();
  if (!v || v === 'auto') return 'auto';
  return v === 'private_key_jwt' ? 'private_key_jwt' : null;
}

export interface ServiceKeyConfig {
  clientId: string;
  keyFile: string;
  kid: string;
  scopes: string;
}

export function serviceKeyConfig(env: NodeJS.ProcessEnv = process.env): ServiceKeyConfig {
  const scopes = new Set((env.CORE_SERVICE_SCOPES || DEFAULT_SERVICE_SCOPES).split(/\s+/).filter(Boolean));
  if (env.CORE_ORGS_WRITE === '1') scopes.add('core:orgs.write');
  return {
    clientId: (env.CORE_SERVICE_KEY_CLIENT_ID || DEFAULT_SERVICE_CLIENT_ID).trim(),
    keyFile: (env.CORE_SERVICE_KEY_FILE || DEFAULT_SERVICE_KEY_FILE).trim(),
    kid: (env.CORE_SERVICE_KEY_ID || DEFAULT_SERVICE_KEY_ID).trim(),
    scopes: [...scopes].join(' '),
  };
}

let keyCache: { at: number; file: string; key: KeyObject | null; problem: string | null } | null = null;

/** The private key (null + the reason when it can't be used). Re-read at most every 10 s, so a rotation is picked up. */
function loadKey(file: string): { key: KeyObject | null; problem: string | null } {
  if (keyCache && keyCache.file === file && Date.now() - keyCache.at < 10_000) return keyCache;
  let key: KeyObject | null = null;
  let problem: string | null = null;
  try {
    const k = crypto.createPrivateKey(fs.readFileSync(file));
    const d = k.asymmetricKeyDetails;
    if (k.asymmetricKeyType !== 'ec' || (d?.namedCurve && d.namedCurve !== 'prime256v1')) problem = `CORE_SERVICE_KEY_FILE ${file} is not an EC P-256 private key`;
    else key = k;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    problem = code ? `CORE_SERVICE_KEY_FILE ${file} cannot be read (${code})` : `CORE_SERVICE_KEY_FILE ${file} is not a private key`;
  }
  keyCache = { at: Date.now(), file, key, problem };
  return keyCache;
}

/** Null when the notivelo-core key is usable, else why (names the file, never its content). */
export function serviceKeyProblem(env: NodeJS.ProcessEnv = process.env): string | null {
  return loadKey(serviceKeyConfig(env).keyFile).problem;
}

/** Whether /v1 calls use the notivelo-core key (private_key_jwt). */
export const serviceKeyAvailable = (env: NodeJS.ProcessEnv = process.env) => serviceKeyProblem(env) === null;

/** The client assertion (RFC 7523) for the token endpoint `aud`. */
export function clientAssertion(aud: string, cfg: ServiceKeyConfig = serviceKeyConfig(), nowS = Math.floor(Date.now() / 1000)): string {
  const { key, problem } = loadKey(cfg.keyFile);
  if (!key) throw new Error(problem ?? 'no service key');
  return jwt.sign({ iss: cfg.clientId, sub: cfg.clientId, aud, jti: crypto.randomUUID(), iat: nowS, exp: nowS + 60 }, key, {
    algorithm: 'ES256',
    header: { alg: 'ES256', kid: cfg.kid, typ: 'JWT' },
  });
}

// ── The token itself ──

// One cached token (and one request in flight) per issuer/client/kid/resource/scopes: the lifecycle token
// (core:accounts.lifecycle, server/identity/accountErasure.ts) is a separate token next to the directory one.
const cachedTokens = new Map<string, { token: string; exp: number }>();
const inFlight = new Map<string, Promise<string>>();

/** The scope of the account-lifecycle token (deletion tasks and confirms; contract v0.10 §2.5, §8). */
export const LIFECYCLE_SCOPE = 'core:accounts.lifecycle';

/** Forget the cached tokens (after a 401 from /v1, and in tests). */
export function dropServiceKeyToken() {
  cachedTokens.clear();
}

/** Tests: forget the tokens and the key. */
export function resetServiceKeyCache() {
  cachedTokens.clear();
  inFlight.clear();
  keyCache = null;
}

/** Raised by alert(): one structured line an operator's log alerting can match ({"type":"alert","code":…}). */
export function alert(code: string, fields: Record<string, unknown> = {}) {
  log.error('core alert', { type: 'alert', code, ...fields });
}

/**
 * A notivelo-core access token for `s.coreApi`. `post` sends the form to the token endpoint (server/identity/core.ts
 * passes its backchannel-aware fetch) and returns the status and JSON body.
 */
export function serviceKeyToken(
  s: OidcSettings,
  tokenEndpoint: () => Promise<string>,
  post: (url: string, body: URLSearchParams) => Promise<{ status: number; body: unknown }>,
  scopes?: string,
): Promise<string> {
  const base = serviceKeyConfig();
  const cfg = scopes ? { ...base, scopes } : base;
  const cacheKey = `${s.issuer} ${cfg.clientId} ${cfg.kid} ${s.coreApi} ${cfg.scopes}`;
  const cached = cachedTokens.get(cacheKey);
  if (cached && cached.exp - 30_000 > Date.now()) return Promise.resolve(cached.token);
  const pending = inFlight.get(cacheKey);
  if (pending) return pending;
  const p = (async () => {
    try {
      const endpoint = await tokenEndpoint();
      const request = (scope: string) =>
        post(
          endpoint,
          new URLSearchParams({
            grant_type: 'client_credentials',
            client_id: cfg.clientId,
            client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
            client_assertion: clientAssertion(endpoint, cfg),
            resource: s.coreApi,
            scope,
          }),
        );
      const parse = (r: { status: number; body: unknown }) => {
        const out = r.body as { access_token?: unknown; expires_in?: unknown; error?: unknown } | null;
        const ok = r.status >= 200 && r.status < 300 && !!out && typeof out.access_token === 'string';
        return { ok, out, error: out && typeof out.error === 'string' ? out.error : null };
      };
      let r = await request(cfg.scopes);
      let p = parse(r);
      // A core that no longer grants core:orgs.write to this client answers invalid_scope for the whole request. Retry
      // once without it: reads keep working, org creates that need it fail with the core's own 403.
      if (!p.ok && r.status === 400 && p.error === 'invalid_scope' && cfg.scopes.split(' ').includes(ORGS_WRITE_SCOPE)) {
        const rest = cfg.scopes.split(' ').filter((x) => x !== ORGS_WRITE_SCOPE).join(' ');
        alert('core_service_scope_dropped', { scope: ORGS_WRITE_SCOPE, clientId: cfg.clientId });
        r = await request(rest);
        p = parse(r);
      }
      const out = p.out;
      if (!p.ok || !out) {
        alert('core_service_token_refused', { status: r.status, error: p.error, clientId: cfg.clientId });
        throw new CoreError(`core service token refused (${r.status}${p.error ? ` ${p.error}` : ''})`, r.status, out);
      }
      const ttl = Number(out.expires_in);
      cachedTokens.set(cacheKey, { token: out.access_token as string, exp: Date.now() + (Number.isFinite(ttl) && ttl > 0 ? ttl : 300) * 1000 });
      return out.access_token as string;
    } finally {
      inFlight.delete(cacheKey);
    }
  })();
  inFlight.set(cacheKey, p);
  return p;
}
