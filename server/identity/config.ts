// Which identity providers are on, and the Universal Core (OIDC) settings. docs/design/core-auth-migration.md §5.1.
// Everything is read on each call (not at import) so tests and a restart with new env switch modes cleanly.
//
//   AUTH_MODE=local  (default) email + password only; nothing OIDC is reachable. Production today.
//   AUTH_MODE=both   passwords and the core side by side: the migration window, and the rollback target.
//   AUTH_MODE=oidc   the core only: password sign-in, sign-up and reset are refused.
import { PUBLIC_URL } from '../config.ts';

export type AuthMode = 'local' | 'oidc' | 'both';

export function authMode(env: NodeJS.ProcessEnv = process.env): AuthMode {
  const v = (env.AUTH_MODE ?? '').trim().toLowerCase();
  return v === 'oidc' || v === 'both' ? v : 'local';
}

/** Email + password sign-in, sign-up, reset and change are allowed. */
export const localEnabled = (env = process.env) => authMode(env) !== 'oidc';
/** The core (web BFF, core access tokens, core-issued MCP tokens) is on and configured. */
export const oidcEnabled = (env = process.env) => authMode(env) !== 'local' && !!oidcSettings(env);

export interface OidcSettings {
  issuer: string;
  /** Web BFF: confidential client. */
  clientId: string;
  clientSecret: string | null;
  /** Native apps: public client (advertised to them). */
  nativeClientId: string | null;
  /** `aud` of core access tokens sent to the REST API and the WebSockets. */
  audience: string;
  /** `aud` of core access tokens sent to /mcp (the connector resource). */
  mcpResource: string;
  /** What /mcp's protected-resource metadata lists as its authorization server. */
  mcpAuthorizationServer: string;
  providerName: string;
  scopes: string;
  algorithms: string[];
  orgWorkspaces: 'mapped' | 'auto';
  /** Core endpoints that discovery doesn't name. */
  orgsEndpoint: string;
  webhookSecret: string | null;
}

const trimSlash = (s: string) => s.replace(/\/+$/, '');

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
    audience: env.OIDC_AUDIENCE || 'notivelo',
    mcpResource: trimSlash(env.MCP_RESOURCE || `${publicUrl}/mcp`),
    mcpAuthorizationServer: env.MCP_AUTHORIZATION_SERVER || issuer,
    providerName: (env.OIDC_PROVIDER_NAME || 'Universal Core').slice(0, 60),
    scopes: env.OIDC_SCOPES || 'openid email profile offline_access',
    algorithms: algs.length ? algs : ['ES256'],
    orgWorkspaces: env.OIDC_ORG_WORKSPACES === 'auto' ? 'auto' : 'mapped',
    orgsEndpoint: env.OIDC_ORGS_ENDPOINT || `${trimSlash(issuer)}/orgs`,
    webhookSecret: env.CORE_WEBHOOK_SECRET || null,
  };
}

/** Production refuses to start in oidc/both mode without the settings (docs/DEPLOY_CONTRACT.md style check). */
export function checkIdentityConfig(env: NodeJS.ProcessEnv = process.env): string | null {
  const mode = authMode(env);
  if (mode === 'local') return null;
  const s = oidcSettings(env);
  if (!s) return `AUTH_MODE=${mode} needs OIDC_ISSUER and OIDC_CLIENT_ID`;
  if (!s.clientSecret) return `AUTH_MODE=${mode} needs OIDC_CLIENT_SECRET (the web client is confidential)`;
  return null;
}
