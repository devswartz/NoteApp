// /mcp as an OAuth resource server for the Universal Core (decision 2026-12-08: the core is the authorization
// server for AI connectors). docs/design/core-auth-migration.md §2.
//
//   AUTH_MODE=local  only our own tokens (nvo_at_…, server/oauth/), exactly as before.
//   AUTH_MODE=both   our tokens and core JWTs; metadata lists the core first, then our own AS (rollback path).
//   AUTH_MODE=oidc   new connections through the core only; connections made with our AS before the switch keep
//                    working (refresh + revoke stay open) until unused for 30 days.
//
// A core token must be signed by the core (JWKS), iss = OIDC_ISSUER, aud ∋ MCP_RESOURCE (default <PUBLIC_URL>/mcp),
// not expired or revoked by back-channel logout. Its `scope` maps exactly as our own server parses scopes
// (parseScopes: unknown ignored, notes:write implies notes:read, nothing recognised → notes:read).
import { verifyAccessToken as verifyLocalToken } from '../oauth/verify.ts';
import { parseScopes } from '../oauth/config.ts';
import { authMode, oidcEnabled, oidcHonoured, oidcSettings } from './config.ts';
import { looksLikeCoreJwt, verifyCoreJwt } from './core.ts';
import { coreTokenRevoked } from './sessions.ts';
import { resolveCoreUser, userIdForSub } from './users.ts';
import { log } from '../log.ts';

type McpAuth = Awaited<ReturnType<typeof verifyLocalToken>>;

export async function verifyMcpToken(token: string): Promise<McpAuth> {
  if (typeof token !== 'string' || !token) return null;
  // Our own tokens: honoured in every mode until they lapse (no forced disconnects at the switch).
  if (token.startsWith('nvo_at_')) return verifyLocalToken(token);
  const s = oidcSettings();
  if (!oidcHonoured() || !s || !looksLikeCoreJwt(token)) return null;
  const v = await verifyCoreJwt(token, { audience: s.mcpResource, typ: 'access' });
  if (!v.ok || coreTokenRevoked(v.claims)) return null;
  const c = v.claims;
  let userId = userIdForSub(c.sub);
  // A connector user who never signed in to Notivelo with the core: link by verified email when the token says it.
  if (!userId && c.email && c.email_verified === true) {
    try {
      userId = (await resolveCoreUser({ sub: c.sub, email: c.email, emailVerified: true, name: c.name })).userId;
    } catch (err) {
      log.warn('mcp core user link failed', { err: err instanceof Error ? err.message : String(err) });
    }
  }
  if (!userId) return null;
  const clientId = typeof c.client_id === 'string' ? c.client_id : 'core';
  return { userId, scopes: parseScopes(c.scope), clientId, clientName: clientId };
}

/** RFC 9728 `authorization_servers` for /mcp in the current mode. */
export function mcpAuthorizationServers(ownOrigin: string): string[] {
  const s = oidcSettings();
  const mode = authMode();
  if (mode === 'local' || !s) return [ownOrigin];
  return mode === 'oidc' ? [s.mcpAuthorizationServer] : [s.mcpAuthorizationServer, ownOrigin];
}

/** The resource identifier /mcp advertises: MCP_RESOURCE with OIDC on, else <origin>/mcp. */
export function mcpResourceId(ownResource: string): string {
  return oidcEnabled() ? (oidcSettings()?.mcpResource ?? ownResource) : ownResource;
}
