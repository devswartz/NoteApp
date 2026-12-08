// Which identity providers are on, and the Universal Core (OIDC) settings. docs/design/core-auth-migration.md §5.1.
// Everything is read on each call (not at import) so tests and a restart with new env switch modes cleanly.
//
//   AUTH_MODE=local  (default) email + password only; nothing OIDC is reachable. Production today.
//   AUTH_MODE=both   passwords and the core side by side: the migration window, and the rollback target.
//   AUTH_MODE=oidc   the core only: password sign-in, sign-up and reset are refused.
//
// Zero-downtime switching (docs/design/core-auth-migration.md §9): the mode can be changed at runtime, without a
// restart, by the runtime flag file <DATA_DIR>/auth-mode (one word: local, both or oidc), written by
// PUT /api/admin/auth-mode or by an operator (`echo both > /data/auth-mode`). The file wins over AUTH_MODE; deleting it
// returns to AUTH_MODE. It is re-read at most once a second.
//
// Existing sign-ins are honoured in every mode (no forced logouts at a switch): our own app tokens always work, and
// while OIDC is configured, web sessions and core tokens keep working in `local` too (only *new* core sign-ins stop);
// OIDC_HONOUR_IN_LOCAL=0 turns that off.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, PUBLIC_URL } from '../config.ts';

export type AuthMode = 'local' | 'oidc' | 'both';
const MODES: AuthMode[] = ['local', 'both', 'oidc'];
const parseMode = (v: string | undefined | null): AuthMode | null => {
  const m = (v ?? '').trim().toLowerCase();
  return (MODES as string[]).includes(m) ? (m as AuthMode) : null;
};

export const authModeFile = () => process.env.AUTH_MODE_FILE || path.join(DATA_DIR, 'auth-mode');
let cached: { at: number; file: string; mode: AuthMode | null } | null = null;

/** The runtime flag (null = none). Cached for a second; a broken file is ignored (logged once by the caller's mode). */
export function runtimeAuthMode(): AuthMode | null {
  const file = authModeFile();
  if (cached && cached.file === file && Date.now() - cached.at < 1000) return cached.mode;
  let mode: AuthMode | null = null;
  try {
    mode = parseMode(fs.readFileSync(file, 'utf8'));
  } catch {
    mode = null;
  }
  cached = { at: Date.now(), file, mode };
  return mode;
}

/** Set (or clear, with null) the runtime flag. Atomic (write + rename); takes effect at once in this process. */
export function setRuntimeAuthMode(mode: AuthMode | null) {
  const file = authModeFile();
  if (mode === null) fs.rmSync(file, { force: true });
  else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${mode}\n`);
    fs.renameSync(tmp, file);
  }
  cached = null;
}

export function authMode(env: NodeJS.ProcessEnv = process.env): AuthMode {
  if (env === process.env) {
    const rt = runtimeAuthMode();
    if (rt) return rt;
  }
  return parseMode(env.AUTH_MODE) ?? 'local';
}

/** Email + password sign-in, sign-up, reset and change are allowed. */
export const localEnabled = (env = process.env) => authMode(env) !== 'oidc';
/** New core sign-ins (web BFF login, native linking) and advertising the core: AUTH_MODE both/oidc and configured. */
export const oidcEnabled = (env = process.env) => authMode(env) !== 'local' && !!oidcSettings(env);
/**
 * Existing core credentials (web sessions, core access tokens, core-issued MCP tokens, back-channel logout) are
 * accepted: in both/oidc, and in local too unless OIDC_HONOUR_IN_LOCAL=0, as long as OIDC is configured.
 */
export const oidcHonoured = (env = process.env) => !!oidcSettings(env) && (authMode(env) !== 'local' || env.OIDC_HONOUR_IN_LOCAL !== '0');

export interface OidcSettings {
  issuer: string;
  /** Web BFF: confidential client. */
  clientId: string;
  clientSecret: string | null;
  /** Native apps: public client (advertised to them). */
  nativeClientId: string | null;
  /**
   * `aud` of core access tokens sent to the REST API and the WebSockets: an absolute URI (RFC 8707 resource
   * indicator), default `<PUBLIC_URL>/api` (core contract v0 §3). Clients also send it as `resource`.
   */
  audience: string;
  /** `aud` of core access tokens sent to /mcp (the connector resource). */
  mcpResource: string;
  /** What /mcp's protected-resource metadata lists as its authorization server. */
  mcpAuthorizationServer: string;
  providerName: string;
  scopes: string;
  algorithms: string[];
  orgWorkspaces: 'mapped' | 'auto';
  /** The core's app API (`/v1/memberships`, `/v1/entitlements`, `/v1/accounts/{sub}`; contract §5). Also the
   *  `resource` (and so `aud`) of the service token we get with client_credentials. */
  coreApi: string;
  /** Our service client at the core (client_credentials). Default: the web client's own credentials. */
  serviceClientId: string;
  serviceClientSecret: string | null;
  /** HMAC secrets for core webhooks (comma-separated in env: the current one first, then one being retired). */
  webhookSecrets: string[];
}

const trimSlash = (s: string) => s.replace(/\/+$/, '');

/** An absolute http(s) URI without a fragment (RFC 8707 §2). http only for localhost (dev and tests). */
export function isAbsoluteUri(v: string): boolean {
  try {
    const u = new URL(v);
    if (u.hash) return false;
    return u.protocol === 'https:' || (u.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname));
  } catch {
    return false;
  }
}

/** Null when OIDC isn't configured (no issuer or client id). */
export function oidcSettings(env: NodeJS.ProcessEnv = process.env): OidcSettings | null {
  const issuer = (env.OIDC_ISSUER ?? '').trim();
  const clientId = (env.OIDC_CLIENT_ID ?? '').trim();
  if (!issuer || !clientId) return null;
  const publicUrl = trimSlash(env.PUBLIC_URL || PUBLIC_URL);
  const algs = (env.OIDC_ALLOWED_ALGS ?? 'ES256')
    .split(/[\s,]+/)
    .filter((a) => /^(ES|RS|PS)(256|384|512)$|^EdDSA$/.test(a));
  return {
    issuer,
    clientId,
    clientSecret: env.OIDC_CLIENT_SECRET || null,
    nativeClientId: env.OIDC_NATIVE_CLIENT_ID || null,
    audience: trimSlash(env.OIDC_AUDIENCE || `${publicUrl}/api`),
    mcpResource: trimSlash(env.MCP_RESOURCE || `${publicUrl}/mcp`),
    mcpAuthorizationServer: env.MCP_AUTHORIZATION_SERVER || issuer,
    providerName: (env.OIDC_PROVIDER_NAME || 'Universal Core').slice(0, 60),
    scopes: env.OIDC_SCOPES || 'openid email profile offline_access',
    algorithms: algs.length ? algs : ['ES256'],
    orgWorkspaces: env.OIDC_ORG_WORKSPACES === 'auto' ? 'auto' : 'mapped',
    coreApi: trimSlash(env.CORE_API_URL || `${trimSlash(issuer)}/v1`),
    serviceClientId: env.CORE_SERVICE_CLIENT_ID || clientId,
    serviceClientSecret: env.CORE_SERVICE_CLIENT_ID ? env.CORE_SERVICE_CLIENT_SECRET || null : env.OIDC_CLIENT_SECRET || null,
    webhookSecrets: (env.CORE_WEBHOOK_SECRET ?? '').split(',').map((x) => x.trim()).filter(Boolean),
  };
}

/** Production refuses to start in oidc/both mode without the settings (docs/DEPLOY_CONTRACT.md style check). */
export function checkIdentityConfig(env: NodeJS.ProcessEnv = process.env): string | null {
  const mode = authMode(env);
  if (mode === 'local') return null;
  const s = oidcSettings(env);
  if (!s) return `AUTH_MODE=${mode} needs OIDC_ISSUER and OIDC_CLIENT_ID`;
  if (!s.clientSecret) return `AUTH_MODE=${mode} needs OIDC_CLIENT_SECRET (the web client is confidential)`;
  // RFC 8707: resource indicators (and so our audiences) are absolute URIs; the core refuses anything else.
  for (const [k, v] of [['OIDC_AUDIENCE', s.audience], ['MCP_RESOURCE', s.mcpResource], ['CORE_API_URL', s.coreApi]] as const)
    if (!isAbsoluteUri(v)) return `${k} must be an absolute https URI (got "${v}")`;
  return null;
}
