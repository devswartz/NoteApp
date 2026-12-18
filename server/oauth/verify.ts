// What the MCP endpoint (/mcp) uses to check the bearer token of each request, and the 401 challenge
// that sends clients to the protected-resource metadata (RFC 9728 §5.1).
import { now } from '../db.ts';
import { inTx } from '../platform/db/index.ts';
import { withSystemScope } from '../data/db.ts';
import * as repo from '../data/oauth/repo.ts';
import { ACCESS_PREFIX, MCP_PATH, hashToken, isOwnResource, scopeList } from './config.ts';
import { mcpChallengeScope } from '../identity/mcpAs.ts';
import { verifiedClientName } from './knownClients.ts';

/** last_used_at is written at most this often per connection. */
const LAST_USED_EVERY_MS = 60_000;

/**
 * The user, scopes and client behind an OAuth access token, or null if it is unknown, expired, revoked
 * (the token or its connection), or was issued for a resource other than this server's /mcp.
 * Records when the connection was last used (at most once a minute). User ids are strings (UUIDs).
 */
export async function verifyAccessToken(
  token: string,
): Promise<{ userId: string; scopes: ('notes:read' | 'notes:write')[]; clientId: string; clientName: string; clientVerified: boolean } | null> {
  if (typeof token !== 'string' || !token.startsWith(ACCESS_PREFIX) || token.length > 200) return null;
  // One run, as before: the lookup and the (throttled) last-used write.
  return withSystemScope('ai connector token', (db) =>
    inTx(db, async (tx) => {
      const r = await repo.accessTokenInfo(tx, hashToken(token));
      if (!r || r.revoked_at || r.grant_revoked) return null;
      const ts = now();
      if (r.expires_at <= ts) return null;
      if (!isOwnResource(r.resource)) return null;
      if (!r.last_used_at || Date.parse(ts) - Date.parse(r.last_used_at) >= LAST_USED_EVERY_MS) await repo.touchGrant(tx, r.grant_id, ts);
      // Same allowlist as the consent page's "Verified" badge: the client's registered redirect URIs.
      const c = await repo.clientById(tx, r.client_id);
      let uris: string[] = [];
      try {
        const v: unknown = c ? JSON.parse(c.redirect_uris) : [];
        if (Array.isArray(v)) uris = v.filter((x): x is string => typeof x === 'string');
      } catch {
        /* unreadable registration: unverified */
      }
      return { userId: r.user_id, scopes: scopeList(r.scopes), clientId: r.client_id, clientName: r.client_name, clientVerified: verifiedClientName(uris) !== null };
    }),
  );
}

/**
 * The WWW-Authenticate value for a 401 or 403 from /mcp (one Bearer challenge): where the protected-resource
 * metadata is, and the scopes to ask for. `origin` is the public origin, e.g. "https://notes.example.com".
 * `opts.error` adds an RFC 6750 error code (invalid_token, insufficient_scope) and `opts.description` its
 * error_description; `opts.scope` replaces the default scope list (MCP_AS decides it: mcpChallengeScope), e.g. with
 * the scopes a step-up needs.
 */
export function buildWwwAuthenticate(origin: string, opts: { error?: string; scope?: string; description?: string } = {}): string {
  const base = origin.replace(/\/+$/, '');
  const params = [`resource_metadata="${base}/.well-known/oauth-protected-resource${MCP_PATH}"`, `scope="${opts.scope ?? mcpChallengeScope()}"`];
  if (opts.error) params.push(`error="${opts.error}"`);
  if (opts.error && opts.description) params.push(`error_description="${opts.description.replace(/["\\]/g, '')}"`);
  return `Bearer ${params.join(', ')}`;
}
