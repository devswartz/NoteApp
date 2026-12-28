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
import { checkMcpAsConfig } from './mcpAs.ts';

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

// ── The core's issuer: ONE value (docs/design/core-auth-migration.md §5.1 "Swapping the core's domain") ──
//
// CORE_ISSUER (OIDC_ISSUER is the older name) is the only core host we know. Everything else comes from it:
// endpoints and JWKS from discovery, the /v1 app API (<issuer>/v1), the issuer the apps are told about
// (/api/auth/config, /.well-known/notivelo-auth). Audiences are ours (<PUBLIC_URL>/api, /mcp) and don't change.
// The runtime file <DATA_DIR>/core-issuer (PUT /api/admin/core-issuer) overrides the env without a restart,
// exactly like the auth-mode flag; caches are keyed by issuer, so a swap takes effect within a second.

export const coreIssuerFile = () => process.env.CORE_ISSUER_FILE || path.join(DATA_DIR, 'core-issuer');
let issuerCache: { at: number; file: string; issuer: string | null } | null = null;

/** The runtime issuer override (null = none). Cached for a second. */
export function runtimeCoreIssuer(): string | null {
  const file = coreIssuerFile();
  if (issuerCache && issuerCache.file === file && Date.now() - issuerCache.at < 1000) return issuerCache.issuer;
  let issuer: string | null = null;
  try {
    issuer = fs.readFileSync(file, 'utf8').trim() || null;
  } catch {
    issuer = null;
  }
  if (issuer && !isAbsoluteUri(issuer)) issuer = null;
  issuerCache = { at: Date.now(), file, issuer };
  return issuer;
}

/** Set (or clear, with null) the runtime issuer. Atomic; takes effect at once in this process. */
export function setRuntimeCoreIssuer(issuer: string | null) {
  const file = coreIssuerFile();
  if (issuer === null) fs.rmSync(file, { force: true });
  else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${issuer}\n`);
    fs.renameSync(tmp, file);
  }
  issuerCache = null;
}

/** The core's issuer: runtime file, else CORE_ISSUER, else OIDC_ISSUER. Empty when unset. */
export function coreIssuer(env: NodeJS.ProcessEnv = process.env): string {
  if (env === process.env) {
    const rt = runtimeCoreIssuer();
    if (rt) return rt;
  }
  return (env.CORE_ISSUER || env.OIDC_ISSUER || '').trim();
}

/**
 * CORE_INTERNAL_URL: optional private base URL for server-to-core calls (e.g. http://core.internal.example:8080). Tokens
 * are still validated against the issuer; browsers and apps still use the issuer. See backchannelFor in core.ts.
 */
export function coreInternalUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = (env.CORE_INTERNAL_URL ?? '').trim().replace(/\/+$/, '');
  if (!v) return null;
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:' ? v : null;
  } catch {
    return null;
  }
}

// ── The web client secret: OIDC_CLIENT_SECRET_FILE (a mounted secret) or OIDC_CLIENT_SECRET ──
//
// Like DATABASE_URL_FILE: the first line of the file, trimmed (production: /etc/notivelo/oidc-client-secret, 0400,
// on the read-only /etc/notivelo mount). The file wins; if both are set they must agree. The value is never logged,
// and errors name the variables only. Cached for a second, so a replaced file is picked up without a restart.

let secretCache: { at: number; file: string; value: string } | null = null;

function readSecretFile(file: string): string {
  if (secretCache && secretCache.file === file && Date.now() - secretCache.at < 1000) return secretCache.value;
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code ?? 'error';
    throw new Error(`OIDC_CLIENT_SECRET_FILE ${file} cannot be read (${code})`);
  }
  const value = raw.split(/\r?\n/)[0].trim();
  if (!value) throw new Error(`OIDC_CLIENT_SECRET_FILE ${file} is empty`);
  secretCache = { at: Date.now(), file, value };
  return value;
}

/**
 * The web client's secret, or null when neither variable is set. Throws (without the value) when the file can't be
 * read or is empty, or when OIDC_CLIENT_SECRET is also set and differs.
 */
export function oidcClientSecret(env: NodeJS.ProcessEnv = process.env): string | null {
  const direct = (env.OIDC_CLIENT_SECRET ?? '').trim();
  const file = (env.OIDC_CLIENT_SECRET_FILE ?? '').trim();
  if (!file) return direct || null;
  const fromFile = readSecretFile(file);
  if (direct && direct !== fromFile)
    throw new Error('OIDC_CLIENT_SECRET and OIDC_CLIENT_SECRET_FILE are both set and differ: set only OIDC_CLIENT_SECRET_FILE');
  return fromFile;
}

/** oidcClientSecret, or null on a problem (oidcSettings is read on every request and must not throw). */
function safeClientSecret(env: NodeJS.ProcessEnv): string | null {
  try {
    return oidcClientSecret(env);
  } catch {
    return null; // checkIdentityConfig reports it at startup (and production refuses to start)
  }
}

/** Native platforms, in the agreed rollout order (Devon, 2026-12-08). */
export const NATIVE_PLATFORMS = ['windows', 'apple', 'android'] as const;
export type NativePlatform = (typeof NATIVE_PLATFORMS)[number];

export interface OidcSettings {
  issuer: string;
  /** Web BFF: confidential client. */
  clientId: string;
  clientSecret: string | null;
  /** Native apps: public client (advertised to them). */
  nativeClientId: string | null;
  /**
   * Per platform: the client id each native app uses, for the platforms where "Sign in with …" is offered
   * (OIDC_NATIVE_PLATFORMS, default all three). A platform missing here keeps the password form: this is how the
   * rollout goes Windows → Apple → Android without a new build.
   */
  nativeClients: Partial<Record<NativePlatform, string>>;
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
  /** False when `CORE_API_URL=off` (or `-`): the core has no /v1 app API (core-v1). Then nothing asks for a service
   *  token or calls /v1; workspace memberships stay Notivelo's own and accounts are linked by `/api/admin/core-links`. */
  coreApiEnabled: boolean;
  /** Our service client at the core (client_credentials). Default: the web client's own credentials. */
  serviceClientId: string;
  serviceClientSecret: string | null;
  /** HMAC secrets for core webhooks (comma-separated in env: the current one first, then one being retired). */
  webhookSecrets: string[];
}

const trimSlash = (s: string) => s.replace(/\/+$/, '');
const coreApiOff = (env: NodeJS.ProcessEnv) => /^(off|-|none)$/i.test((env.CORE_API_URL ?? '').trim());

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
  const issuer = coreIssuer(env);
  // Contract §10: stable client ids, so only the issuer (and the web secret) are needed.
  const clientId = (env.OIDC_CLIENT_ID || 'notivelo-web').trim();
  if (!issuer) return null;
  const nativeClientId = env.OIDC_NATIVE_CLIENT_ID || 'notivelo-native';
  const clientSecret = safeClientSecret(env);
  const platforms = (env.OIDC_NATIVE_PLATFORMS ?? NATIVE_PLATFORMS.join(','))
    .split(/[\s,]+/)
    .filter((p): p is NativePlatform => (NATIVE_PLATFORMS as readonly string[]).includes(p));
  const nativeClients: Partial<Record<NativePlatform, string>> = {};
  for (const p of platforms) nativeClients[p] = env[`OIDC_NATIVE_CLIENT_ID_${p.toUpperCase()}`] || nativeClientId;
  const publicUrl = trimSlash(env.PUBLIC_URL || PUBLIC_URL);
  const algs = (env.OIDC_ALLOWED_ALGS ?? 'ES256')
    .split(/[\s,]+/)
    .filter((a) => /^(ES|RS|PS)(256|384|512)$|^EdDSA$/.test(a));
  return {
    issuer,
    clientId,
    clientSecret,
    nativeClientId,
    nativeClients,
    audience: trimSlash(env.OIDC_AUDIENCE || `${publicUrl}/api`),
    mcpResource: trimSlash(env.MCP_RESOURCE || `${publicUrl}/mcp`),
    mcpAuthorizationServer: env.MCP_AUTHORIZATION_SERVER || issuer,
    providerName: (env.OIDC_PROVIDER_NAME || 'Universal Core').slice(0, 60),
    scopes: env.OIDC_SCOPES || 'openid email profile offline_access',
    algorithms: algs.length ? algs : ['ES256'],
    orgWorkspaces: env.OIDC_ORG_WORKSPACES === 'auto' ? 'auto' : 'mapped',
    coreApi: coreApiOff(env) ? '' : trimSlash(env.CORE_API_URL || `${trimSlash(issuer)}/v1`),
    coreApiEnabled: !coreApiOff(env),
    serviceClientId: env.CORE_SERVICE_CLIENT_ID || clientId,
    serviceClientSecret: env.CORE_SERVICE_CLIENT_ID ? env.CORE_SERVICE_CLIENT_SECRET || null : clientSecret,
    webhookSecrets: (env.CORE_WEBHOOK_SECRET ?? '').split(',').map((x) => x.trim()).filter(Boolean),
  };
}

/** A page the core hosts (CORE_PASSWORD_RESET_URL): the setting, else `<CORE_ISSUER><path>`. `off`,
 * `none`, `-` or empty: none. Anything that isn't an absolute https URI (http only for localhost) is ignored the same
 * way. Null without a core. */
function coreHostedUrl(env: NodeJS.ProcessEnv, setting: string | undefined, path: string): string | null {
  const issuer = coreIssuer(env);
  if (!issuer) return null;
  const url = setting === undefined ? `${trimSlash(issuer)}${path}` : setting.trim();
  if (!url || /^(off|-|none)$/i.test(url)) return null;
  return isAbsoluteUri(url) ? url : null;
}

/**
 * The core's hosted "forgot password" page (`<issuer>/recover`), linked from the web's /login?mode=forgot in
 * AUTH_MODE=oidc (docs/design/core-auth-migration.md §6, "oidc-only sign-in pages").
 */
export const corePasswordResetUrl = (env: NodeJS.ProcessEnv = process.env) => coreHostedUrl(env, env.CORE_PASSWORD_RESET_URL, '/recover');

/**
 * "Delete account" for accounts on the shared login (docs/design/shared-account-delete.md): the core's own page,
 * `<CORE_ISSUER>/account/delete?app=<app id>&return_to=<url>`, deletes the whole account in every app that uses it.
 *
 *   CORE_ACCOUNT_DELETE_APP        the app id the core knows Notivelo by on that page. Default `notivelo` (staging and
 *                                  production, web and native; confirmed by the core's owners from source and live
 *                                  config, not yet exercised). `off`, `none` or `-`: the shared deletion is off and
 *                                  deleting works as before.
 *   CORE_ACCOUNT_DELETE_RETURN_TO  where the core's page links back to. Default: PUBLIC_URL + `/`. The core accepts
 *                                  only the app's registered https origin (any path and query, at most 2000
 *                                  characters); custom schemes, localhost and loopback are dropped silently, and it
 *                                  is shown as a link, never followed as a redirect. `off`, `none` or `-`: not sent.
 *
 * Null when off (no core, `off`, or an app id that isn't a plain identifier).
 */
export function coreAccountDeleteUrl(env: NodeJS.ProcessEnv = process.env, publicUrl = env.PUBLIC_URL || PUBLIC_URL): string | null {
  const issuer = coreIssuer(env);
  const app = (env.CORE_ACCOUNT_DELETE_APP ?? '').trim() || 'notivelo';
  if (!issuer || /^(off|-|none)$/i.test(app) || !/^[\w.:-]{1,100}$/.test(app) || !isAbsoluteUri(issuer)) return null;
  const q = new URLSearchParams({ app });
  const setting = env.CORE_ACCOUNT_DELETE_RETURN_TO?.trim();
  const back = setting === undefined || setting === '' ? (publicUrl ? `${trimSlash(publicUrl)}/` : '') : /^(off|-|none)$/i.test(setting) ? '' : setting;
  if (back && back.length <= 2000 && isAbsoluteUri(back)) q.set('return_to', back);
  return `${trimSlash(issuer)}/account/delete?${q}`;
}

/**
 * `CORE_SIGNUP=open|invite` (default `open`): whether the core lets strangers create an account. With `invite`, the
 * web's AUTH_MODE=oidc sign-up pages don't offer "Create an account" (the invitation email from the core does it).
 * Config only: the core advertises nothing a closed sign-up could be read from (discovery's `prompt_values_supported`
 * only says whether `prompt=create` is understood), so nothing is fetched or cached.
 */
export const coreSignup = (env: NodeJS.ProcessEnv = process.env): 'invite' | 'open' => (env.CORE_SIGNUP?.trim().toLowerCase() === 'invite' ? 'invite' : 'open');

/**
 * `CORE_PROMPT_CREATE=auto|off` (default `auto`): the off switch for `prompt=create`. `auto` follows the core's
 * discovery (and CORE_SIGNUP); `off` never sends it, whatever discovery lists, so "Create account" uses the explaining
 * page and the normal sign-in again. For a core that lists the value but refuses it (a rolled-back core): a restart
 * with the setting is enough, no release. `/auth/config` stops sending `signupDirect`, which the native apps follow.
 */
export const corePromptCreate = (env: NodeJS.ProcessEnv = process.env): 'auto' | 'off' =>
  ['off', 'false', '0', 'no'].includes(env.CORE_PROMPT_CREATE?.trim().toLowerCase() ?? '') ? 'off' : 'auto';

/** Production refuses to start in oidc/both mode without the settings (docs/DEPLOY_CONTRACT.md style check). */
export function checkIdentityConfig(env: NodeJS.ProcessEnv = process.env): string | null {
  // A broken secret (unreadable or empty file, or two different values) is an error in every mode: it would
  // otherwise only surface at the flip.
  try {
    oidcClientSecret(env);
  } catch (err) {
    return (err as Error).message;
  }
  // The MCP_AS switch (ADR-082) is checked in every mode: it is independent of AUTH_MODE.
  const mcp = checkMcpAsConfig(env);
  if (mcp) return mcp;
  const mode = authMode(env);
  if (mode === 'local') return null;
  const s = oidcSettings(env);
  if (!s) return `AUTH_MODE=${mode} needs CORE_ISSUER`;
  if (!isAbsoluteUri(s.issuer)) return `CORE_ISSUER must be an absolute https URI (got "${s.issuer}")`;
  if (!s.clientSecret) return `AUTH_MODE=${mode} needs OIDC_CLIENT_SECRET_FILE or OIDC_CLIENT_SECRET (the web client is confidential)`;
  // RFC 8707: resource indicators (and so our audiences) are absolute URIs; the core refuses anything else.
  const uris: [string, string][] = [['OIDC_AUDIENCE', s.audience], ['MCP_RESOURCE', s.mcpResource]];
  if (s.coreApiEnabled) uris.push(['CORE_API_URL', s.coreApi]);
  for (const [k, v] of uris)
    if (!isAbsoluteUri(v)) return `${k} must be an absolute https URI (got "${v}")`;
  if ((env.CORE_INTERNAL_URL ?? '').trim() && !coreInternalUrl(env)) return `CORE_INTERNAL_URL must be an http(s) URL (got "${env.CORE_INTERNAL_URL}")`;
  return null;
}
