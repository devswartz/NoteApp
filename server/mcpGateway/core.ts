// The gateway's own core client (docs/design/mcp-gateway.md): private_key_jwt with the notivelo_mcp_gateway key
// (never the session.verify key nor the notivelo-core one), the token endpoint, revocation, and the `sub` of an
// access token the core issued for an app. Every core call goes through coreFetch (the backchannel when
// CORE_INTERNAL_URL covers it).
import crypto, { type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import jwt from 'jsonwebtoken';
import { coreFetch, getDiscovery, verifyCoreJwt } from '../identity/core.ts';
import type { GatewayConfig } from './config.ts';

export interface CoreEndpoints {
  authorization_endpoint: string;
  token_endpoint: string;
  revocation_endpoint?: string;
  /** RFC 9126 pushed authorization requests (the single-screen consent; core v1.16.4). */
  par_endpoint?: string;
}

/** A form for the core: a repeated parameter (resource) is an array. */
export type CoreForm = Record<string, string | readonly string[]>;

/** What the token endpoint answered: the status and the JSON body (null when it wasn't JSON). */
export interface TokenReply {
  status: number;
  body: Record<string, unknown> | null;
}

export interface GatewayCore {
  endpoints(): Promise<CoreEndpoints>;
  /** POST a form to the token, revocation or PAR endpoint with the client assertion added. */
  post(url: string, form: CoreForm, cfg: GatewayConfig): Promise<TokenReply>;
  /** The core `sub` of an access token issued for `resource` (verified: signature, issuer, aud), or null. */
  subOf(accessToken: string, resource: string): Promise<string | null>;
}

let keyCache: { at: number; file: string; key: KeyObject | null; problem: string | null } | null = null;

function loadKey(file: string): { key: KeyObject | null; problem: string | null } {
  if (keyCache && keyCache.file === file && Date.now() - keyCache.at < 10_000) return keyCache;
  let key: KeyObject | null = null;
  let problem: string | null = null;
  try {
    const k = crypto.createPrivateKey(fs.readFileSync(file));
    const d = k.asymmetricKeyDetails;
    if (k.asymmetricKeyType !== 'ec' || (d?.namedCurve && d.namedCurve !== 'prime256v1')) problem = `MCP_GATEWAY_KEY_FILE ${file} is not an EC P-256 private key`;
    else key = k;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    problem = code ? `MCP_GATEWAY_KEY_FILE ${file} cannot be read (${code})` : `MCP_GATEWAY_KEY_FILE ${file} is not a private key`;
  }
  keyCache = { at: Date.now(), file, key, problem };
  return keyCache;
}

/** Null when the gateway key is usable, else why (names the file, never its content). */
export const gatewayKeyProblem = (cfg: GatewayConfig) => loadKey(cfg.keyFile).problem;

/** RFC 7523 client assertion: iss = sub = the gateway client, aud = the token endpoint, fresh jti, 60 s. */
export function gatewayAssertion(aud: string, cfg: GatewayConfig, nowS = Math.floor(Date.now() / 1000)): string {
  const { key, problem } = loadKey(cfg.keyFile);
  if (!key) throw new Error(problem ?? 'no gateway key');
  return jwt.sign({ iss: cfg.clientId, sub: cfg.clientId, aud, jti: crypto.randomUUID(), iat: nowS, exp: nowS + 60 }, key, {
    algorithm: 'ES256',
    header: { alg: 'ES256', kid: cfg.kid, typ: 'JWT' },
  });
}

const parse = (text: string): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const realCore: GatewayCore = {
  async endpoints() {
    const d = await getDiscovery();
    return {
      authorization_endpoint: d.authorization_endpoint,
      token_endpoint: d.token_endpoint,
      revocation_endpoint: d.revocation_endpoint,
      par_endpoint: d.pushed_authorization_request_endpoint,
    };
  },
  async post(url, form, cfg) {
    // The assertion's aud is the token endpoint (the core accepts it at revocation and PAR too, like the issuer's other
    // clients).
    const { token_endpoint } = await this.endpoints();
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(form)) for (const x of typeof v === 'string' ? [v] : v) body.append(k, x);
    body.set('client_id', cfg.clientId);
    body.set('client_assertion_type', 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
    body.set('client_assertion', gatewayAssertion(token_endpoint, cfg));
    const res = await coreFetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body }, 10_000);
    return { status: res.status, body: parse(res.text) };
  },
  async subOf(accessToken, resource) {
    const r = await verifyCoreJwt(accessToken, { audience: resource, typ: 'mcp' });
    return r.ok ? r.claims.sub : null;
  },
};

let core: GatewayCore = realCore;

export const gatewayCore = () => core;

/** Tests only: a fake core (undefined restores the real one). */
export function setGatewayCore(c: GatewayCore | undefined) {
  core = c ?? realCore;
}

/** Tests: forget the cached key. */
export function resetGatewayKeyCache() {
  keyCache = null;
}
