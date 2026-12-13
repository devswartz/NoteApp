// /mcp as an OAuth resource server for the Universal Core (decision 2026-12-08: the core is the authorization
// server for AI connectors). docs/design/core-auth-migration.md §2.
//
//   AUTH_MODE=local  only our own tokens (nvo_at_…, server/oauth/), exactly as before.
//   AUTH_MODE=both   our tokens and core JWTs; metadata lists only our own AS (new connections must be able to
//                    register), or the core first, then our own AS, with MCP_CORE_AS=1 (ADR-082, later).
//   AUTH_MODE=oidc   new connections through the core only; connections made with our AS before the switch keep
//                    working (refresh + revoke stay open) until unused for 30 days.
//
// A core token must be signed by the core (JWKS), iss = OIDC_ISSUER, aud ∋ MCP_RESOURCE (default <PUBLIC_URL>/mcp, an
// absolute URI), not expired or revoked (MCP tokens have no `sid`: only an account-wide revocation reaches them). Its `scope` maps exactly as our own server parses scopes
// (parseScopes: unknown ignored, notes:write implies notes:read, nothing recognised → notes:read).
import { verifyAccessToken as verifyLocalToken } from '../oauth/verify.ts';
import { parseScopes } from '../oauth/config.ts';
import { authMode, oidcEnabled, oidcHonoured, oidcSettings } from './config.ts';
import { looksLikeCoreJwt, verifyCoreJwt } from './core.ts';
import { coreTokenRevoked } from './sessions.ts';
import { userIdForSub } from './users.ts';
import { resolveUnknownSub } from './memberships.ts';

type McpAuth = Awaited<ReturnType<typeof verifyLocalToken>>;

export async function verifyMcpToken(token: string): Promise<McpAuth> {
  if (typeof token !== 'string' || !token) return null;
  // Our own tokens: honoured in every mode until they lapse (no forced disconnects at the switch).
  if (token.startsWith('nvo_at_')) return verifyLocalToken(token);
  const s = oidcSettings();
  if (!oidcHonoured() || !s || !looksLikeCoreJwt(token)) return null;
  const v = await verifyCoreJwt(token, { audience: s.mcpResource, typ: 'access' });
  if (!v.ok || (await coreTokenRevoked(v.claims))) return null;
  const c = v.claims;
  // A connector user who never signed in to Notivelo with the core: MCP tokens carry no email (contract §1 Q5) and
  // userinfo refuses audience-bound tokens, so ask GET /v1/accounts/{sub} and link by verified email.
  const userId = (await userIdForSub(c.sub)) ?? (await resolveUnknownSub(c.sub));
  if (!userId) return null;
  const clientId = typeof c.client_id === 'string' ? c.client_id : 'core';
  return { userId, scopes: parseScopes(c.scope), clientId, clientName: clientId };
}

/** MCP_CORE_AS=1: list the core as an MCP authorization server (core-v1.12 / ADR-082 migration). Default off. */
export const mcpCoreAsEnabled = (env: NodeJS.ProcessEnv = process.env) => env.MCP_CORE_AS === '1';

/**
 * RFC 9728 `authorization_servers` for /mcp in the current mode.
 *
 * Until the core is the MCP authorization server (core-v1.12, ADR-082), its AS metadata has no registration_endpoint
 * and no client_id_metadata_document support, so a new Claude/ChatGPT connection that picks it cannot register.
 * So whenever our own /oauth takes new authorizations (AUTH_MODE local or both) our AS is the ONLY entry, unless
 * MCP_CORE_AS=1 (then both: core first, our own AS second, as the ADR-082 migration wants).
 * AUTH_MODE=oidc lists the core alone either way (our /oauth refuses new connections there), which means new
 * connector connections can't be made in that mode until the core supports them; prod doesn't run oidc.
 */
export function mcpAuthorizationServers(ownOrigin: string): string[] {
  const s = oidcSettings();
  const mode = authMode();
  if (mode === 'local' || !s) return [ownOrigin];
  if (mode === 'oidc') return [s.mcpAuthorizationServer];
  return mcpCoreAsEnabled() ? [s.mcpAuthorizationServer, ownOrigin] : [ownOrigin];
}

/** The resource identifier /mcp advertises: MCP_RESOURCE with OIDC on, else <origin>/mcp. */
export function mcpResourceId(ownResource: string): string {
  return oidcEnabled() ? (oidcSettings()?.mcpResource ?? ownResource) : ownResource;
}
