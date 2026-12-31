// Talking to the Universal Core: discovery, JWKS, validating its JWTs (access tokens, ID tokens, logout
// tokens) locally, and its token endpoint. docs/design/core-auth-migration.md §5.2, §5.6.
//
// Validation is synchronous against cached keys, so the WebSocket upgrade path (which can't wait) can use it;
// an unknown `kid` starts a background JWKS refresh (at most every 30 s) and the async variants wait for it.
import crypto, { type KeyObject } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import jwt from 'jsonwebtoken';
import { log } from '../log.ts';
import { coreInternalUrl, coreIssuer, corePromptCreate, oidcSettings, type OidcSettings } from './config.ts';
import { alert, coreServiceAuth, dropServiceKeyToken, LIFECYCLE_SCOPE, resetServiceKeyCache, serviceKeyAvailable, serviceKeyProblem, serviceKeyToken } from './serviceToken.ts';
import { workspaceAuthority } from './authority.ts';

export interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
  end_session_endpoint?: string;
  revocation_endpoint?: string;
  introspection_endpoint?: string;
  registration_endpoint?: string;
  /** RFC 9126 PAR (the MCP gateway's single-screen consent). */
  pushed_authorization_request_endpoint?: string;
  /** Initiating User Registration via OpenID Connect 1.0: lists `create` when the core opens straight on sign-up. */
  prompt_values_supported?: string[];
}

/**
 * Claims we read from core JWTs (core contract v0 §3). Notivelo's access tokens carry no org, role, ent or email:
 * memberships and entitlements come from the core's /v1 API and webhooks, email and name from the ID token or
 * GET /v1/accounts/{sub}. `sid` is in ID tokens and web/native access tokens, never in MCP tokens.
 */
export interface CoreClaims {
  iss: string;
  sub: string;
  aud: string | string[];
  exp: number;
  iat: number;
  nbf?: number;
  sid?: string;
  client_id?: string;
  scope?: string;
  acr?: string;
  amr?: string[];
  auth_time?: number;
  jti?: string;
  /** Connector (MCP) access tokens, display and audit only (core-v1.12 design §3.3): never used to authorize. */
  client_name?: string;
  client_verified?: boolean;
  /** ID tokens only (email / profile scopes). */
  email?: string;
  email_verified?: boolean;
  name?: string;
  nonce?: string;
  events?: Record<string, unknown>;
}

// Short, so a change at the core (a new or withdrawn `prompt=create`, moved endpoints) is followed within minutes. While
// the core can't be read, the last answer stays in use (getDiscovery).
export const DISCOVERY_TTL_MS = 5 * 60_000;
const JWKS_MIN_INTERVAL_MS = 30_000;
const SKEW_S = 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let discovery: { issuer: string; doc: Discovery; at: number } | null = null;
let keys: { issuer: string; byKid: Map<string, KeyObject>; at: number } | null = null;
let jwksInFlight: Promise<void> | null = null;

/** Tests: forget cached discovery and keys (a new mock provider). */
export function resetCoreCache() {
  discovery = null;
  createRefusedAt = 0;
  discoveryRefresh = null;
  keys = null;
  jwksInFlight = null;
  service = null;
  resetServiceKeyCache();
}

// ── Backchannel (CORE_INTERNAL_URL) ──
//
// The server may reach the core over a private address (e.g. http://core.internal.example:8080) while the issuer, and so
// every token's `iss`, the browser redirects and the apps, stay on the public name (CORE_ISSUER). Server-to-core calls
// (discovery, JWKS, token, revocation, userinfo, the /v1 app API) to a URL under the public issuer go to the internal
// base instead, with the public Host (and X-Forwarded-Host/-Proto) so the core answers as itself; over https the TLS
// name (SNI) is the public host too. Discovery's `issuer` is still checked against CORE_ISSUER, and the endpoints it
// lists (public URLs) are rewritten the same way when fetched. Browser-facing URLs (authorize, end session) are never
// rewritten.

interface Backchannel {
  url: URL;
  publicHost: string;
  publicProto: string;
}

/** Where a server-to-core request for `url` really goes; null = straight to `url`. */
export function backchannelFor(url: string, issuer = coreIssuer(), internal = coreInternalUrl()): Backchannel | null {
  if (!internal || !issuer) return null;
  const base = issuer.replace(/\/+$/, '');
  if (url !== base && !url.startsWith(`${base}/`) && !url.startsWith(`${base}?`)) return null;
  const pub = new URL(base);
  const host = process.env.CORE_INTERNAL_HOST ?? pub.host;
  return { url: new URL(internal.replace(/\/+$/, '') + url.slice(base.length)), publicHost: host, publicProto: pub.protocol.replace(':', '') };
}

/** A request over the backchannel (node:http/https: fetch can't set Host or SNI). */
function backchannelRequest(b: Backchannel, init: { method?: string; headers?: Record<string, string>; body?: string }, timeoutMs: number): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const mod = b.url.protocol === 'https:' ? https : http;
    const headers: Record<string, string> = { ...(init.headers ?? {}) };
    if (b.publicHost && b.publicHost !== '-') {
      headers.host = b.publicHost;
      headers['x-forwarded-host'] = b.publicHost;
    }
    headers['x-forwarded-proto'] = b.publicProto;
    if (init.body !== undefined) headers['content-length'] = String(Buffer.byteLength(init.body));
    const req = mod.request(
      b.url,
      { method: init.method ?? 'GET', headers, timeout: timeoutMs, ...(b.url.protocol === 'https:' && b.publicHost && b.publicHost !== '-' ? { servername: b.publicHost.replace(/:\d+$/, '') } : {}) },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('core backchannel timeout')));
    req.on('error', reject);
    req.end(init.body);
  });
}

interface CoreInit {
  method?: string;
  headers?: Record<string, string>;
  body?: URLSearchParams | string;
}

/** A server-to-core HTTP call: over the backchannel when CORE_INTERNAL_URL covers `url`, else fetch. */
export async function coreFetch(url: string, init: CoreInit = {}, timeoutMs = 10_000, issuer?: string): Promise<{ status: number; text: string }> {
  const body = init.body === undefined ? undefined : String(init.body);
  const b = backchannelFor(url, issuer);
  if (b) return backchannelRequest(b, { method: init.method, headers: init.headers, body }, timeoutMs);
  const res = await fetch(url, { method: init.method, headers: init.headers, body, signal: AbortSignal.timeout(timeoutMs) });
  return { status: res.status, text: await res.text() };
}

async function getJson(url: string, init?: CoreInit, issuer?: string): Promise<unknown> {
  const res = await coreFetch(url, { ...init, headers: { accept: 'application/json', ...(init?.headers ?? {}) } }, 10_000, issuer);
  if (res.status < 200 || res.status >= 300) throw new CoreError(`core ${new URL(url).pathname} returned ${res.status}`, res.status, safeJson(res.text));
  return safeJson(res.text);
}
const safeJson = (t: string): unknown => {
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
};

export class CoreError extends Error {
  constructor(
    message: string,
    readonly status = 0,
    readonly body: unknown = null,
  ) {
    super(message);
  }
}

export async function getDiscovery(s: OidcSettings | null = oidcSettings()): Promise<Discovery> {
  if (!s) throw new CoreError('OIDC is not configured');
  const mine = discovery && discovery.issuer === s.issuer ? discovery : null;
  if (mine && Date.now() - mine.at < DISCOVERY_TTL_MS) return mine.doc;
  let doc: Discovery;
  try {
    doc = (await getJson(`${s.issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`)) as Discovery;
  } catch (err) {
    if (mine) return mine.doc; // the core is away: keep the last answer (the next call tries again)
    throw err;
  }
  if (!doc || doc.issuer !== s.issuer) throw new CoreError('core discovery: issuer mismatch');
  discovery = { issuer: s.issuer, doc, at: Date.now() };
  return doc;
}

/** The core says it understands `prompt=create` (an authorization that opens on its sign-up page). */
export const supportsPromptCreate = (d: Discovery | null | undefined): boolean =>
  Array.isArray(d?.prompt_values_supported) && d.prompt_values_supported.includes('create');

let createRefusedAt = 0;
/**
 * Whether `prompt=create` may be sent now: discovery lists it, CORE_PROMPT_CREATE isn't `off`, and the core hasn't
 * just refused it (`promptCreateRefused`). Whether sign-up is open is not read from here (CORE_SIGNUP decides that:
 * a core lists the value even while its sign-up is closed).
 */
export const promptCreateUsable = (d: Discovery | null | undefined): boolean =>
  corePromptCreate() !== 'off' && Date.now() - createRefusedAt >= DISCOVERY_TTL_MS && supportsPromptCreate(d);

/**
 * The core answered `invalid_request` to an authorization that carried `prompt=create` (a rolled-back core that still
 * lists the value, or a stale discovery): stop sending it for one cache lifetime and read discovery again.
 */
export function promptCreateRefused() {
  createRefusedAt = Date.now();
  if (discovery) discovery = { ...discovery, at: 0 };
  log.warn('core refused prompt=create: not sending it for a while', { minutes: DISCOVERY_TTL_MS / 60_000 });
}

let discoveryRefresh: Promise<unknown> | null = null;
/**
 * `promptCreateUsable` for /auth/config, which must never wait for the core: answers from the cached discovery
 * (false while none is known) and re-reads a missing or old one in the background, one read at a time.
 */
export function promptCreateKnown(s: OidcSettings | null = oidcSettings()): boolean {
  if (!s) return false;
  const mine = discovery && discovery.issuer === s.issuer ? discovery : null;
  if ((!mine || Date.now() - mine.at >= DISCOVERY_TTL_MS) && !discoveryRefresh) {
    discoveryRefresh = getDiscovery(s)
      .catch(() => {})
      .finally(() => (discoveryRefresh = null));
  }
  return promptCreateUsable(mine?.doc);
}

/** Is `issuer` a usable core? Discovery must name exactly it and list a JWKS with keys. Null = yes, else the reason. */
export async function checkIssuer(issuer: string): Promise<string | null> {
  try {
    const doc = (await getJson(`${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`, undefined, issuer)) as Partial<Discovery> | null;
    if (!doc || doc.issuer !== issuer) return 'discovery issuer mismatch';
    if (!doc.jwks_uri || !doc.token_endpoint || !doc.authorization_endpoint) return 'discovery is missing endpoints';
    const set = (await getJson(doc.jwks_uri, undefined, issuer)) as { keys?: unknown[] } | null;
    if (!set?.keys?.length) return 'no signing keys';
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** Fetch the JWKS now (deduplicated; at most every 30 s unless `force`). */
export function refreshJwks(force = false): Promise<void> {
  const s = oidcSettings();
  if (!s) return Promise.resolve();
  if (!force && keys && keys.issuer === s.issuer && Date.now() - keys.at < JWKS_MIN_INTERVAL_MS) return Promise.resolve();
  jwksInFlight ??= (async () => {
    try {
      const d = await getDiscovery(s);
      const set = (await getJson(d.jwks_uri)) as { keys?: Record<string, unknown>[] } | null;
      const byKid = new Map<string, KeyObject>();
      for (const k of set?.keys ?? []) {
        if (typeof k.kid !== 'string' || (k.use && k.use !== 'sig')) continue;
        try {
          byKid.set(k.kid, crypto.createPublicKey({ key: k as never, format: 'jwk' }));
        } catch {
          /* unsupported key type: skip */
        }
      }
      keys = { issuer: s.issuer, byKid, at: Date.now() };
    } catch (err) {
      log.warn('core jwks fetch failed', { err: err instanceof Error ? err.message : String(err) });
    } finally {
      jwksInFlight = null;
    }
  })();
  return jwksInFlight;
}

export type VerifyFailure = 'malformed' | 'not_core' | 'unknown_key' | 'invalid';
export type VerifyResult = { ok: true; claims: CoreClaims } | { ok: false; reason: VerifyFailure };

/** A JWT signed with an asymmetric algorithm (ours are HS256): worth checking against the core. */
export function looksLikeCoreJwt(token: string): boolean {
  const d = jwt.decode(token, { complete: true });
  return !!d && typeof d === 'object' && typeof d.header.alg === 'string' && d.header.alg !== 'HS256' && d.header.alg !== 'none';
}

/**
 * Validate a core-signed JWT with the cached keys: signature, alg allow-list, iss, aud, exp/nbf (60 s skew).
 * `unknown_key` means the keys aren't cached (yet): a background refresh has been started.
 */
/**
 * `typ: 'mcp'` is the strict check for connector tokens at /mcp (core-v1.12 design §7.3, ADR-082): header typ at+jwt
 * (required), `aud` exactly the one resource (a string, or an array holding only it), exp present, a UUID `sub` that
 * isn't the `client_id` (a service token is refused), `client_id`, `jti` and `scope` present, no nonce.
 */
/**
 * `typ: 'service'` is the strict check for client_credentials service tokens (GET /api/admin/metrics,
 * server/identity/metricsAuth.ts): header typ at+jwt (required), `aud` exactly the one resource, exp present,
 * `client_id` and `scope` present, `sub` equal to `client_id` (no user behind it), no `sid` and no nonce.
 */
export function verifyCoreJwtSync(token: string, opts: { audience: string | string[]; typ?: 'access' | 'id' | 'logout' | 'mcp' | 'service' }): VerifyResult {
  const s = oidcSettings();
  if (!s) return { ok: false, reason: 'not_core' };
  const d = jwt.decode(token, { complete: true });
  if (!d || typeof d !== 'object' || typeof d.payload !== 'object') return { ok: false, reason: 'malformed' };
  if (!s.algorithms.includes(d.header.alg)) return { ok: false, reason: 'not_core' };
  if ((d.payload as { iss?: unknown }).iss !== s.issuer) return { ok: false, reason: 'not_core' };
  const key = d.header.kid && keys?.issuer === s.issuer ? keys.byKid.get(d.header.kid) : undefined;
  if (!key) {
    void refreshJwks();
    return { ok: false, reason: 'unknown_key' };
  }
  try {
    const claims = jwt.verify(token, key, {
      algorithms: s.algorithms as jwt.Algorithm[],
      issuer: s.issuer,
      audience: opts.audience as string | [string],
      clockTolerance: SKEW_S,
      // Logout tokens have no exp requirement in the spec, but the core sets one; ID and access tokens must.
    }) as CoreClaims;
    if (typeof claims.sub !== 'string' || !claims.sub) return { ok: false, reason: 'invalid' };
    if (opts.typ === 'access') {
      // RFC 9068 tokens say typ "at+jwt"; the core spike does. Don't accept an ID token as an access token.
      const typ = String(d.header.typ ?? '').toLowerCase();
      if (typ && typ !== 'at+jwt' && typ !== 'application/at+jwt' && typ !== 'jwt') return { ok: false, reason: 'invalid' };
      if (claims.nonce !== undefined) return { ok: false, reason: 'invalid' };
      if (!UUID.test(claims.sub)) return { ok: false, reason: 'invalid' };
    }
    if (opts.typ === 'mcp') {
      const typ = String(d.header.typ ?? '').toLowerCase();
      if (typ !== 'at+jwt' && typ !== 'application/at+jwt') return { ok: false, reason: 'invalid' };
      const want = Array.isArray(opts.audience) ? opts.audience : [opts.audience];
      const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      if (want.length !== 1 || aud.length !== 1 || aud[0] !== want[0]) return { ok: false, reason: 'invalid' };
      if (typeof claims.exp !== 'number') return { ok: false, reason: 'invalid' };
      if (claims.nonce !== undefined || !UUID.test(claims.sub)) return { ok: false, reason: 'invalid' };
      for (const k of ['client_id', 'jti', 'scope'] as const) if (typeof claims[k] !== 'string' || !claims[k]) return { ok: false, reason: 'invalid' };
      if (claims.client_id === claims.sub) return { ok: false, reason: 'invalid' };
    }
    if (opts.typ === 'service') {
      const typ = String(d.header.typ ?? '').toLowerCase();
      if (typ !== 'at+jwt' && typ !== 'application/at+jwt') return { ok: false, reason: 'invalid' };
      const want = Array.isArray(opts.audience) ? opts.audience : [opts.audience];
      const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      if (want.length !== 1 || aud.length !== 1 || aud[0] !== want[0]) return { ok: false, reason: 'invalid' };
      if (typeof claims.exp !== 'number' || claims.nonce !== undefined || claims.sid !== undefined) return { ok: false, reason: 'invalid' };
      for (const k of ['client_id', 'scope'] as const) if (typeof claims[k] !== 'string' || !claims[k]) return { ok: false, reason: 'invalid' };
      if (claims.sub !== claims.client_id) return { ok: false, reason: 'invalid' };
    }
    return { ok: true, claims };
  } catch {
    return { ok: false, reason: 'invalid' };
  }
}

/** As verifyCoreJwtSync, but waits for the keys when they aren't cached (one refresh). */
export async function verifyCoreJwt(token: string, opts: Parameters<typeof verifyCoreJwtSync>[1]): Promise<VerifyResult> {
  const first = verifyCoreJwtSync(token, opts);
  if (first.ok || first.reason !== 'unknown_key') return first;
  await refreshJwks(true);
  return verifyCoreJwtSync(token, opts);
}

// ── Token endpoint (web BFF: confidential client) ──

export interface CoreTokenSet {
  access_token: string;
  token_type: string;
  expires_in?: number;
  refresh_token?: string;
  id_token?: string;
  scope?: string;
}

function clientAuth(s: OidcSettings): Record<string, string> {
  if (!s.clientSecret) return {};
  const basic = Buffer.from(`${encodeURIComponent(s.clientId)}:${encodeURIComponent(s.clientSecret)}`).toString('base64');
  return { authorization: `Basic ${basic}` };
}

export async function tokenRequest(params: Record<string, string>, s: OidcSettings | null = oidcSettings()): Promise<CoreTokenSet> {
  if (!s) throw new CoreError('OIDC is not configured');
  const d = await getDiscovery(s);
  const body = new URLSearchParams(s.clientSecret ? params : { ...params, client_id: s.clientId });
  const out = (await getJson(d.token_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...clientAuth(s) },
    body,
  })) as CoreTokenSet;
  if (!out || typeof out.access_token !== 'string') throw new CoreError('core token endpoint: no access_token');
  return out;
}

/** Best effort: tell the core a refresh token is no longer used. Never throws. */
export async function revokeAtCore(token: string, hint: 'refresh_token' | 'access_token' = 'refresh_token') {
  const s = oidcSettings();
  try {
    const d = await getDiscovery(s);
    if (!d.revocation_endpoint || !s) return;
    const body = new URLSearchParams(s.clientSecret ? { token, token_type_hint: hint } : { token, token_type_hint: hint, client_id: s.clientId });
    await coreFetch(d.revocation_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...clientAuth(s!) }, body }, 5000);
  } catch (err) {
    log.warn('core revocation failed', { err: err instanceof Error ? err.message : String(err) });
  }
}

// ── The core's app API (contract §5): a client_credentials service token, then /v1 ──

/** A /v1 path as error messages and alerts name it: no query, and no person's id. */
const logPath = (path: string) => path.split('?')[0].replace(/^\/accounts\/[^/]+/, '/accounts/{sub}').replace(/\/members\/[^/]+/, '/members/{sub}');

/** A status that /v1 itself answered with, unlike a refusal on the way there (discovery, the token endpoint). */
export class CoreAnswerError extends CoreError {}

let service: { key: string; token: string; exp: number } | null = null;
let serviceInFlight: Promise<string> | null = null;

/** A service access token for the core's /v1 API (client_credentials, resource = coreApi). Cached until 60 s before expiry. */
export function serviceToken(s: OidcSettings | null = oidcSettings()): Promise<string> {
  if (!s) return Promise.reject(new CoreError('OIDC is not configured'));
  const key = `${s.issuer} ${s.serviceClientId} ${s.coreApi}`;
  if (service && service.key === key && service.exp - 60_000 > Date.now()) return Promise.resolve(service.token);
  serviceInFlight ??= (async () => {
    try {
      const d = await getDiscovery(s);
      const basic: Record<string, string> = s.serviceClientSecret
        ? { authorization: `Basic ${Buffer.from(`${encodeURIComponent(s.serviceClientId)}:${encodeURIComponent(s.serviceClientSecret)}`).toString('base64')}` }
        : {};
      const body = new URLSearchParams({ grant_type: 'client_credentials', resource: s.coreApi, ...(s.serviceClientSecret ? {} : { client_id: s.serviceClientId }) });
      const out = (await getJson(d.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...basic }, body })) as CoreTokenSet;
      if (!out || typeof out.access_token !== 'string') throw new CoreError('core service token: no access_token');
      service = { key, token: out.access_token, exp: Date.now() + (out.expires_in ?? 300) * 1000 };
      return out.access_token;
    } finally {
      serviceInFlight = null;
    }
  })();
  return serviceInFlight;
}

/**
 * The token for /v1: the notivelo-core key (private_key_jwt) when its file is readable, else the legacy
 * client_secret_basic token of the web client (installs that never provisioned the key).
 * CORE_SERVICE_AUTH=private_key_jwt: always the key, in every WORKSPACE_AUTHORITY (no legacy fallback).
 */
export function apiToken(s: OidcSettings): Promise<string> {
  // WORKSPACE_AUTHORITY=local keeps today's client_secret_basic token even once the key file is provisioned (the
  // cutover installs it before the flag moves), so local stays exactly as before, unless CORE_SERVICE_AUTH says
  // otherwise (a core that refuses client_credentials on the web client).
  const forceKey = coreServiceAuth() === 'private_key_jwt';
  if (!forceKey && (workspaceAuthority() === 'local' || !serviceKeyAvailable())) return serviceToken(s);
  return keyToken(s);
}

/** The notivelo-core key token with the directory scopes, whatever WORKSPACE_AUTHORITY says. */
function keyToken(s: OidcSettings): Promise<string> {
  return serviceKeyToken(
    s,
    async () => (await getDiscovery(s)).token_endpoint,
    async (url, body) => {
      const r = await coreFetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body });
      return { status: r.status, body: safeJson(r.text) };
    },
  );
}

function dropApiToken() {
  service = null;
  dropServiceKeyToken();
}

/** An answer from /v1 (any status; the caller decides). `body` is parsed JSON or null. */
export interface CoreApiResponse {
  status: number;
  body: unknown;
}

/** The service-token write guard refused a request (never sent). */
export class ServiceWriteRefused extends Error {}

/**
 * The one guard on writes with the notivelo-core SERVICE token (Church Platform's condition for core:orgs.write;
 * docs/design/core-org-authority.md "Service token writes"): reads (GET) pass; the only write is `POST /v1/orgs`, and
 * only with `owner_sub` equal to the acting user's sub. Anything else throws before a byte is sent. Temporary: removed
 * when native creates move to the native user token (ADR-081).
 */
export function assertServiceTokenRequest(method: string, path: string, body: unknown, actorSub: string | null | undefined): void {
  const m = method.toUpperCase();
  if (m === 'GET' || m === 'HEAD') return;
  if (m !== 'POST' || path.split('?')[0] !== '/orgs') throw new ServiceWriteRefused(`service token write refused: ${m} ${logPath(path)} (only POST /orgs)`);
  const owner = body && typeof body === 'object' ? (body as { owner_sub?: unknown }).owner_sub : undefined;
  if (typeof owner !== 'string' || !owner) throw new ServiceWriteRefused('service token write refused: POST /orgs without owner_sub');
  if (!actorSub || owner !== actorSub) throw new ServiceWriteRefused('service token write refused: owner_sub is not the acting user');
}

/**
 * <method> <coreApi><path> with the service token. A 401 gets one new token and one retry; a second 401 fails closed
 * (CoreError 401) and raises an alert. Network errors throw CoreError status 0. Writes pass assertServiceTokenRequest
 * (`actorSub`: the acting user's sub) or throw ServiceWriteRefused unsent. `key`: always the notivelo-core key token,
 * also under WORKSPACE_AUTHORITY=local (the account erasure's org read: its tasks come through the key as well, and
 * the legacy token may not read orgs).
 */
export async function coreApiRequest(
  method: string,
  path: string,
  init: { body?: unknown; headers?: Record<string, string>; actorSub?: string | null; key?: boolean } = {},
): Promise<CoreApiResponse> {
  assertServiceTokenRequest(method, path, init.body, init.actorSub);
  const s = oidcSettings();
  if (!s || !s.coreApiEnabled) throw new CoreError('the core /v1 API is not configured');
  const send = async () => {
    const headers: Record<string, string> = { accept: 'application/json', authorization: `Bearer ${await (init.key ? keyToken(s) : apiToken(s))}`, ...(init.headers ?? {}) };
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    let r: { status: number; text: string };
    try {
      r = await coreFetch(`${s.coreApi}${path}`, { method, headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
    } catch (err) {
      throw new CoreError(`core ${logPath(path)} unreachable: ${err instanceof Error ? err.message : String(err)}`, 0);
    }
    return { status: r.status, body: safeJson(r.text) };
  };
  let r = await send();
  if (r.status !== 401) return r;
  dropApiToken();
  r = await send();
  if (r.status === 401) {
    dropApiToken();
    alert('core_api_unauthorized', { path: logPath(path) });
    throw new CoreError(`core ${logPath(path)} refused the service token (401)`, 401, r.body);
  }
  return r;
}

/**
 * <method> <coreApi><path> with a given bearer token (a user-bound /v1 token, ADR-080 option A). No retry here: the
 * caller (server/identity/coreWrites.ts) decides what a 401 means. Network errors and timeouts throw CoreError status 0.
 */
export async function coreApiRequestWithToken(method: string, path: string, token: string, init: { body?: unknown; headers?: Record<string, string>; timeoutMs?: number } = {}): Promise<CoreApiResponse> {
  const s = oidcSettings();
  if (!s || !s.coreApiEnabled) throw new CoreError('the core /v1 API is not configured');
  const headers: Record<string, string> = { accept: 'application/json', authorization: `Bearer ${token}`, ...(init.headers ?? {}) };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  let r: { status: number; text: string };
  try {
    r = await coreFetch(`${s.coreApi}${path}`, { method, headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) }, init.timeoutMs ?? 10_000);
  } catch (err) {
    throw new CoreError(`core ${logPath(path)} unreachable: ${err instanceof Error ? err.message : String(err)}`, 0);
  }
  return { status: r.status, body: safeJson(r.text) };
}

/** The only requests the lifecycle token may make: the open-deletions list and one deletion's confirm (contract §2.5). */
export function assertLifecycleRequest(method: string, path: string): void {
  const m = method.toUpperCase();
  const bare = path.split('?')[0];
  if (m === 'GET' && bare === '/deletions') return;
  if (m === 'POST' && /^\/accounts\/[^/]+\/deletions\/[^/]+\/confirm$/.test(bare)) return;
  throw new ServiceWriteRefused(`lifecycle token request refused: ${m} ${logPath(path)}`);
}

/**
 * <method> <coreApi><path> with the notivelo-core key token for scope core:accounts.lifecycle only (account erasure,
 * server/identity/accountErasure.ts). Always the key (no legacy client_secret token: the scope is granted to
 * notivelo-core only). A 401 gets one new token and one retry. Network errors throw CoreError status 0.
 */
export async function coreLifecycleRequest(method: 'GET' | 'POST', path: string, init: { body?: unknown; headers?: Record<string, string> } = {}): Promise<CoreApiResponse> {
  assertLifecycleRequest(method, path);
  const s = oidcSettings();
  if (!s || !s.coreApiEnabled) throw new CoreError('the core /v1 API is not configured');
  const problem = serviceKeyProblem();
  if (problem) throw new CoreError(`account lifecycle needs the notivelo-core key: ${problem}`);
  const token = () =>
    serviceKeyToken(
      s,
      async () => (await getDiscovery(s)).token_endpoint,
      async (url, body) => {
        const r = await coreFetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body });
        return { status: r.status, body: safeJson(r.text) };
      },
      LIFECYCLE_SCOPE,
    );
  const send = async () => coreApiRequestWithToken(method, path, await token(), init);
  let r = await send();
  if (r.status !== 401) return r;
  dropServiceKeyToken();
  r = await send();
  if (r.status === 401) {
    dropServiceKeyToken();
    alert('core_api_unauthorized', { path: logPath(path), scope: LIFECYCLE_SCOPE });
  }
  return r;
}

/** GET <coreApi><path>: the JSON body of a 2xx, else CoreError with the status (401 already retried once). */
async function coreApiGet(path: string): Promise<unknown> {
  const r = await coreApiRequest('GET', path);
  if (r.status < 200 || r.status >= 300) throw new CoreAnswerError(`core ${logPath(path)} returned ${r.status}`, r.status, r.body);
  return r.body;
}

/** One row of GET /v1/memberships (contract §5). Only orgs where Notivelo is installed are listed. */
export interface CoreMembership {
  org: string;
  org_kind: 'team' | 'personal' | string;
  org_name: string | null;
  status: 'active' | 'suspended' | string;
  org_role: 'owner' | 'admin' | 'member' | 'guest' | string;
  roles: string[];
  membership_version: number;
  app_installation: 'enabled' | string;
}

/** The account's memberships for this app. Throws CoreError when the core can't be asked (callers keep the projection). */
export async function fetchMemberships(sub: string): Promise<{ asOf: string | null; memberships: CoreMembership[] }> {
  const out = (await coreApiGet(`/memberships?sub=${encodeURIComponent(sub)}`)) as { as_of?: unknown; memberships?: unknown } | null;
  if (!out || !Array.isArray(out.memberships)) throw new CoreError('core memberships: unexpected answer');
  const memberships = out.memberships.flatMap((m): CoreMembership[] => {
    const r = m as Record<string, unknown>;
    if (typeof r.org !== 'string' || !r.org) return [];
    return [
      {
        org: r.org,
        org_kind: typeof r.org_kind === 'string' ? r.org_kind : 'team',
        org_name: typeof r.org_name === 'string' ? r.org_name : null,
        status: typeof r.status === 'string' ? r.status : '',
        org_role: typeof r.org_role === 'string' ? r.org_role : 'member',
        roles: Array.isArray(r.roles) ? r.roles.filter((x): x is string => typeof x === 'string') : [],
        membership_version: Number.isFinite(Number(r.membership_version)) ? Number(r.membership_version) : 0,
        app_installation: typeof r.app_installation === 'string' ? r.app_installation : 'enabled',
      },
    ];
  });
  return { asOf: typeof out.as_of === 'string' ? out.as_of : null, memberships };
}

/** One org's entitlements for this app (GET /v1/entitlements?org=…, at most 50 orgs per call). */
export interface CoreEntitlements {
  org: string;
  plan: string | null;
  version: number;
  values: Record<string, boolean | number | string>;
}

export async function fetchEntitlements(orgs: string[]): Promise<CoreEntitlements[]> {
  const out: CoreEntitlements[] = [];
  for (let i = 0; i < orgs.length; i += 50) {
    const q = orgs.slice(i, i + 50).map((o) => `org=${encodeURIComponent(o)}`).join('&');
    const r = (await coreApiGet(`/entitlements?${q}`)) as { entitlements?: unknown } | null;
    if (!r || !Array.isArray(r.entitlements)) throw new CoreError('core entitlements: unexpected answer');
    for (const e of r.entitlements as Record<string, unknown>[]) {
      if (typeof e.org !== 'string') continue;
      out.push({
        org: e.org,
        plan: typeof e.plan === 'string' ? e.plan : null,
        version: Number(e.version) || 0,
        values: e.values && typeof e.values === 'object' ? (e.values as CoreEntitlements['values']) : {},
      });
    }
  }
  return out;
}

/**
 * GET /v1/accounts/{sub} (core patch v1.13.x; service scope core:accounts.read, email only with core:members.email):
 * {sub, display_name, status, email, email_verified} for an unknown sub (access tokens carry neither). Null on 404:
 * an older core without the endpoint, or an account with no membership in an installed org and no grant to the app.
 * `deletion` names the request only while the account waits to be deleted or is on hold: its id and the day the
 * core plans to delete (`final_at`; it can move, and it can lie in the past while the status is still `deleting`).
 * Otherwise it is null, which alone says nothing: null with `active` or `suspended` means no request is open, null
 * with `deleted` means the final erasure has begun (per core 1.18.1 code).
 */
export interface CoreAccount {
  sub: string;
  status: string;
  email: string | null;
  email_verified: boolean;
  verified_by: string | null;
  name: string | null;
  deletion: { id: string; final_at: string | null } | null;
  /** The answer carried a status. `status` reads `active` when it did not, so only this says that `active` was said. */
  status_stated?: boolean;
  /** The account's version as the answer gave it (a whole number that only rises); null when it gave none. */
  account_version?: number | null;
}

function accountDeletion(v: unknown): CoreAccount['deletion'] {
  if (!v || typeof v !== 'object') return null;
  const d = v as Record<string, unknown>;
  if (typeof d.id !== 'string' || !d.id) return null;
  return { id: d.id, final_at: typeof d.final_at === 'string' && !Number.isNaN(Date.parse(d.final_at)) ? d.final_at : null };
}

export async function fetchAccount(sub: string): Promise<CoreAccount | null> {
  try {
    const r = (await coreApiGet(`/accounts/${encodeURIComponent(sub)}`)) as Record<string, unknown> | null;
    if (!r || r.sub !== sub) return null;
    return {
      sub,
      status: typeof r.status === 'string' ? r.status : 'active',
      email: typeof r.email === 'string' ? r.email : null,
      email_verified: r.email_verified === true,
      verified_by: typeof r.verified_by === 'string' ? r.verified_by : null,
      name: typeof r.display_name === 'string' ? r.display_name : typeof r.name === 'string' ? r.name : null,
      deletion: accountDeletion(r.deletion),
      status_stated: typeof r.status === 'string',
      account_version: typeof r.account_version === 'number' && Number.isSafeInteger(r.account_version) && r.account_version >= 0 ? r.account_version : null,
    };
  } catch (err) {
    // Only /v1's own 404 says something about the account; one from discovery or the token endpoint is a failed read.
    if (err instanceof CoreAnswerError && err.status === 404) return null;
    throw err;
  }
}
