// Which OAuth authorization server(s) AI connectors use for /mcp: the MCP_AS switch (ADR-082, core-v1.12 design §5,
// docs/design/adr-082-notivelo.md). It is separate from AUTH_MODE, which decides how people sign in to the app.
//
//   MCP_AS=own (or notivelo)  our own /oauth only: the PRM lists us; /oauth takes new connections and refreshes.  (N1)
//   MCP_AS=both               the PRM lists the core first, then us; /oauth still takes new connections (staging, rollback).
//   MCP_AS=core               the PRM lists the core only (N2). /oauth/register and /oauth/authorize refuse new
//                             connections (410 + a pointer); refresh and revoke keep working for connections made here,
//                             and the web shows the reconnect prompt to people who still have one (N3).
//     + MCP_OAUTH_END_DATE    (core only) from that instant /oauth is off entirely (N4): refresh answers invalid_grant,
//                             our nvo_at_ tokens are refused at /mcp, the AS metadata answers 404. Before it, the date is
//                             shown in the reconnect prompt. A date alone (YYYY-MM-DD) means 00:00 UTC that day.
//
// MCP_AS unset: own in every AUTH_MODE, oidc included (owner decision 2026-12-13: the published connectors stay on our
// own AS for good, so signing people in only through the core must never move or break them). The one exception kept
// from v1.5.80: AUTH_MODE=both with the older MCP_CORE_AS=1 → both. (Before this, unset + AUTH_MODE=oidc meant core,
// with /oauth/register|authorize answering 404: one forgotten MCP_AS at the oidc flip would have cut every connector.)
// MCP_AUTHORIZATION_SERVER (default: the core issuer) is still the address listed for the core.
import { authMode, oidcSettings } from './config.ts';

export type McpAs = 'own' | 'both' | 'core';

/** The explicit MCP_AS value, or null when unset. Unknown values are null too (checkIdentityConfig refuses them). */
export function mcpAsSetting(env: NodeJS.ProcessEnv = process.env): McpAs | null {
  const v = (env.MCP_AS ?? '').trim().toLowerCase();
  if (v === 'own' || v === 'notivelo') return 'own';
  if (v === 'both' || v === 'core') return v;
  return null;
}

/** MCP_CORE_AS=1 (v1.5.80): the older way to say MCP_AS=both while AUTH_MODE=both. */
export const mcpCoreAsEnabled = (env: NodeJS.ProcessEnv = process.env) => env.MCP_CORE_AS === '1';

/**
 * The effective setting. The core can only be listed when OIDC is configured (CORE_ISSUER); without it this is
 * always `own`, whatever MCP_AS says (checkIdentityConfig refuses that combination at startup).
 */
export function mcpAs(env: NodeJS.ProcessEnv = process.env): McpAs {
  if (!oidcSettings(env)) return 'own';
  const explicit = mcpAsSetting(env);
  if (explicit) return explicit;
  // Never derived from AUTH_MODE=oidc: see the header (owner decision 2026-12-13).
  if (authMode(env) === 'both' && mcpCoreAsEnabled(env)) return 'both';
  return 'own';
}

/** MCP_OAUTH_END_DATE as a time, or null (unset or not a date; checkIdentityConfig refuses a bad value). */
export function oauthEndDate(env: NodeJS.ProcessEnv = process.env): Date | null {
  const raw = (env.MCP_OAUTH_END_DATE ?? '').trim();
  if (!raw) return null;
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00Z` : raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * What our own /oauth does now:
 *   open          new connections, refresh and revoke (own, both)
 *   refresh_only  refresh and revoke for connections made here; no new ones (core, before the end date)
 *   off           nothing but revoke: refresh fails, nvo_at_ tokens are refused, the AS metadata is gone (core, after it)
 */
export type OAuthPhase = 'open' | 'refresh_only' | 'off';

export function oauthPhase(env: NodeJS.ProcessEnv = process.env, now = Date.now()): OAuthPhase {
  const as = mcpAs(env);
  if (as !== 'core') return 'open';
  const end = oauthEndDate(env);
  // The end date only counts with an explicit MCP_AS=core (core is never the default).
  return end && mcpAsSetting(env) === 'core' && now >= end.getTime() ? 'off' : 'refresh_only';
}

/** Problems with the switch, for checkIdentityConfig (null when fine). */
export function checkMcpAsConfig(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = (env.MCP_AS ?? '').trim();
  if (raw && !mcpAsSetting(env)) return `MCP_AS must be own, both or core (got "${raw}")`;
  const as = mcpAsSetting(env);
  if ((as === 'both' || as === 'core') && !oidcSettings(env)) return `MCP_AS=${as} needs CORE_ISSUER (the core is listed as the authorization server)`;
  if ((env.MCP_OAUTH_END_DATE ?? '').trim()) {
    if (!oauthEndDate(env)) return `MCP_OAUTH_END_DATE must be a date (YYYY-MM-DD) or an ISO date-time (got "${env.MCP_OAUTH_END_DATE}")`;
    if (as !== 'core') return 'MCP_OAUTH_END_DATE only applies with MCP_AS=core (it ends our own /oauth after the switch to the core)';
  }
  return null;
}

/**
 * Scope names for the PRM's `scopes_supported` (no token yet: which AS the client goes to decides the names).
 * own: ours, read and write (as before). both: every name (both servers know all of them). core: the core's names,
 * read and write up front (Church Platform's recommendation, so a new core connection can edit from the start; the
 * 403 insufficient_scope step-up stays for tokens granted read only). Either name works at either server.
 */
export function mcpAdvertisedScopes(env: NodeJS.ProcessEnv = process.env): string[] {
  const as = mcpAs(env);
  if (as === 'core') return ['notivelo:read', 'notivelo:write'];
  if (as === 'both') return ['notivelo:read', 'notivelo:write', 'notes:read', 'notes:write'];
  return ['notes:read', 'notes:write'];
}

/** The `scope` of /mcp's 401 challenge: own → `notes:read notes:write` (as before); both and core → the core's names
 * for the same, `notivelo:read notivelo:write` (write asked for up front; the 403 step-up remains). */
export function mcpChallengeScope(env: NodeJS.ProcessEnv = process.env): string {
  const as = mcpAs(env);
  return as === 'own' ? 'notes:read notes:write' : 'notivelo:read notivelo:write';
}

/** The core's Connected apps page (core-v1.12 design §4.2), where connections made through the core are listed. */
export function coreAppsUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const s = oidcSettings(env);
  return s ? `${s.issuer.replace(/\/+$/, '')}/account/apps` : null;
}
