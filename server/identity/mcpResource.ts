// /mcp as an OAuth resource server for two authorization servers: our own (server/oauth/, `nvo_at_…` tokens) and the
// identity core (ADR-082: the core becomes the only AS for AI connectors). Which one new connections use is the
// MCP_AS switch (./mcpAs.ts), separate from AUTH_MODE. Runbook: docs/design/adr-082-notivelo.md.
//
//   MCP_AS=own   PRM lists our AS only (default; AUTH_MODE=local or both as before).
//   MCP_AS=both  PRM lists the core first, then us; both take new connections.
//   MCP_AS=core  PRM lists the core only; our /oauth only refreshes connections made with it, until MCP_OAUTH_END_DATE,
//                after which our tokens are refused too (N4: every such connection reconnects through the core).
//
// A core token is checked strictly (core.ts, typ 'mcp'): signed by the core (JWKS from discovery), iss = the core
// issuer, aud exactly MCP_RESOURCE (default <PUBLIC_URL>/mcp), typ at+jwt, exp/nbf, a UUID sub that is a user, not
// revoked (MCP tokens have no `sid`: only an account-wide revocation reaches them). Its `scope` uses the core's names
// (notivelo:read / notivelo:write); ours (notes:*) are the same permissions, both are accepted (parseScopes).
// `sub` is our users.external_sub; an unknown one is looked up at the core (GET /v1/accounts/{sub}, linked by verified
// email) when CORE_API_URL is on, else /mcp answers 401 `account_not_linked` with a clear message.
import { verifyAccessToken as verifyLocalToken } from '../oauth/verify.ts';
import { parseScopes, type Scope } from '../oauth/config.ts';
import { oidcHonoured, oidcSettings } from './config.ts';
import { looksLikeCoreJwt, verifyCoreJwt } from './core.ts';
import { coreTokenRevoked } from './sessions.ts';
import { userIdForSub } from './users.ts';
import { resolveUnknownSub } from './memberships.ts';
import { mcpAs, oauthPhase } from './mcpAs.ts';

export { mcpAdvertisedScopes, mcpAs, mcpChallengeScope, mcpCoreAsEnabled, oauthPhase } from './mcpAs.ts';

export interface McpAuth {
  userId: string;
  scopes: Scope[];
  clientId: string;
  /** For display (Activity: "through Claude") and the audit log only; never for authorization. */
  clientName: string;
  /** Which authorization server issued the token: decides which scope names a step-up asks for. Absent = ours. */
  source?: 'notivelo' | 'core';
  /** Core tokens: the core's `client_verified` claim (its verified-client list). */
  clientVerified?: boolean;
}

/** A valid core token whose account has no Notivelo account (yet): /mcp says so instead of a bare invalid_token. */
export interface McpRefusal {
  refused: 'account_not_linked';
}

export const isRefusal = (a: McpAuth | McpRefusal | null): a is McpRefusal => !!a && 'refused' in a;

/** Core tokens are checked whenever the core is configured and either honoured (AUTH_MODE) or listed (MCP_AS). */
const coreTokensAccepted = () => oidcHonoured() || mcpAs() !== 'own';

/** A display name for a client: the token's client_name, else the host of a CIMD client id, else the id. */
export function clientDisplayName(clientName: unknown, clientId: string): string {
  const name = typeof clientName === 'string' ? clientName.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, 100) : '';
  if (name) return name;
  try {
    const u = new URL(clientId);
    if (u.protocol === 'https:') return u.host;
  } catch {
    /* not a URL: a registered client id */
  }
  return clientId;
}

export async function verifyMcpToken(token: string): Promise<McpAuth | McpRefusal | null> {
  if (typeof token !== 'string' || !token) return null;
  // Our own tokens: honoured until N4 (MCP_OAUTH_END_DATE with MCP_AS=core); no forced disconnect before that.
  if (token.startsWith('nvo_at_')) {
    if (oauthPhase() === 'off') return null;
    const local = await verifyLocalToken(token);
    return local ? { ...local, source: 'notivelo' } : null;
  }
  const s = oidcSettings();
  if (!s || !coreTokensAccepted() || !looksLikeCoreJwt(token)) return null;
  const v = await verifyCoreJwt(token, { audience: s.mcpResource, typ: 'mcp' });
  if (!v.ok || (await coreTokenRevoked(v.claims))) return null;
  const c = v.claims;
  // A connector user who never signed in to Notivelo with the core: MCP tokens carry no email (contract §1 Q5) and
  // userinfo refuses audience-bound tokens, so ask GET /v1/accounts/{sub} and link by verified email.
  const userId = (await userIdForSub(c.sub)) ?? (await resolveUnknownSub(c.sub));
  if (!userId) return { refused: 'account_not_linked' };
  const clientId = c.client_id as string; // present: checked by verifyCoreJwt (typ 'mcp')
  return {
    userId,
    scopes: parseScopes(c.scope),
    clientId,
    clientName: clientDisplayName(c.client_name, clientId),
    source: 'core',
    clientVerified: c.client_verified === true,
  };
}

/**
 * RFC 9728 `authorization_servers` for /mcp (MCP_AS, ./mcpAs.ts). The core's entry is MCP_AUTHORIZATION_SERVER
 * (default: the core issuer).
 */
export function mcpAuthorizationServers(ownOrigin: string): string[] {
  const s = oidcSettings();
  const as = mcpAs();
  if (!s || as === 'own') return [ownOrigin];
  return as === 'core' ? [s.mcpAuthorizationServer] : [s.mcpAuthorizationServer, ownOrigin];
}

/**
 * The resource identifier /mcp advertises: MCP_RESOURCE when the core is listed (MCP_AS both/core), else <origin>/mcp,
 * the resource our own AS binds its tokens to (/oauth/authorize refuses any other). With MCP_AS=own that holds in every
 * AUTH_MODE, oidc included, so a client that sends the PRM's resource to our AS is never refused for a mismatch.
 */
export function mcpResourceId(ownResource: string): string {
  const s = oidcSettings();
  return s && mcpAs() !== 'own' ? s.mcpResource : ownResource;
}
