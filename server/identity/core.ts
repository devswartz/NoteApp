// Talking to the Universal Core: discovery, JWKS, validating its JWTs (access tokens, ID tokens, logout
// tokens) locally, and its token endpoint. docs/design/core-auth-migration.md §5.2, §5.6.
//
// Validation is synchronous against cached keys, so the WebSocket upgrade path (which can't wait) can use it;
// an unknown `kid` starts a background JWKS refresh (at most every 30 s) and the async variants wait for it.
import crypto, { type KeyObject } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { log } from '../log.ts';
import { oidcSettings, type OidcSettings } from './config.ts';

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
}

/** Claims we read from a core access token. Anything else is ignored. */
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
  /** Active org. */
  org?: string;
  /** App role in the active org. */
  role?: string;
  /** Compact plan codes for the active org. */
  ent?: string[] | string;
  acr?: string;
  amr?: string[];
  email?: string;
  email_verified?: boolean;
  name?: string;
  nonce?: string;
  events?: Record<string, unknown>;
}

const DISCOVERY_TTL_MS = 60 * 60_000;
const JWKS_MIN_INTERVAL_MS = 30_000;
const SKEW_S = 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let discovery: { issuer: string; doc: Discovery; at: number } | null = null;
let keys: { issuer: string; byKid: Map<string, KeyObject>; at: number } | null = null;
let jwksInFlight: Promise<void> | null = null;

/** Tests: forget cached discovery and keys (a new mock provider). */
export function resetCoreCache() {
  discovery = null;
  keys = null;
  jwksInFlight = null;
}

async function getJson(url: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000), headers: { accept: 'application/json', ...(init?.headers ?? {}) } });
  const text = await res.text();
  if (!res.ok) throw new CoreError(`core ${new URL(url).pathname} returned ${res.status}`, res.status, safeJson(text));
  return safeJson(text);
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
  if (discovery && discovery.issuer === s.issuer && Date.now() - discovery.at < DISCOVERY_TTL_MS) return discovery.doc;
  const doc = (await getJson(`${s.issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`)) as Discovery;
  if (!doc || doc.issuer !== s.issuer) throw new CoreError('core discovery: issuer mismatch');
  discovery = { issuer: s.issuer, doc, at: Date.now() };
  return doc;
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
export function verifyCoreJwtSync(token: string, opts: { audience: string | string[]; typ?: 'access' | 'id' | 'logout' }): VerifyResult {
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

/** Normalise `ent` (array or space-separated string) to a list of plan codes; undefined when absent. */
export function entList(ent: CoreClaims['ent']): string[] | undefined {
  if (ent === undefined || ent === null) return undefined;
  if (Array.isArray(ent)) return ent.filter((e): e is string => typeof e === 'string');
  if (typeof ent === 'string') return ent.split(/\s+/).filter(Boolean);
  return [];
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
    await fetch(d.revocation_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...clientAuth(s!) }, body, signal: AbortSignal.timeout(5000) });
  } catch (err) {
    log.warn('core revocation failed', { err: err instanceof Error ? err.message : String(err) });
  }
}

/** Org memberships of the token's user: [{ id, name, role }]. Null when the core can't be asked. */
export async function fetchOrgs(accessToken: string): Promise<{ id: string; name: string | null; role: string }[] | null> {
  const s = oidcSettings();
  if (!s) return null;
  try {
    const out = (await getJson(s.orgsEndpoint, { headers: { authorization: `Bearer ${accessToken}` } })) as unknown;
    const list = Array.isArray(out) ? out : Array.isArray((out as { orgs?: unknown })?.orgs) ? (out as { orgs: unknown[] }).orgs : null;
    if (!list) return null;
    return list.flatMap((o) => {
      const r = o as { id?: unknown; name?: unknown; role?: unknown; roles?: unknown };
      if (typeof r.id !== 'string' || !r.id) return [];
      const role = typeof r.role === 'string' ? r.role : Array.isArray(r.roles) && typeof r.roles[0] === 'string' ? (r.roles[0] as string) : 'member';
      return [{ id: r.id, name: typeof r.name === 'string' ? r.name : null, role }];
    });
  } catch (err) {
    log.warn('core orgs fetch failed', { err: err instanceof Error ? err.message : String(err) });
    return null;
  }
}
