// OAuth (connected AI apps, server/oauth/): authorization requests and codes, grants (connections), tokens and
// clients. The rules live in server/oauth/store.ts, clients.ts and verify.ts.
import { all, column, first, run } from '../../platform/db/index.ts';
import type { Db } from '../db.ts';

/** Revoke every connected app of a user: their tokens, then the grants. */
export async function revokeAllGrantsOfUser(exec: Db, userId: string, ts: string): Promise<void> {
  await exec
    .updateTable('oauth_tokens')
    .set({ revoked_at: ts })
    .where('revoked_at', 'is', null)
    .where('grant_id', 'in', (eb) => eb.selectFrom('oauth_grants').select('id').where('user_id', '=', userId))
    .execute();
  await exec.updateTable('oauth_grants').set({ revoked_at: ts }).where('user_id', '=', userId).where('revoked_at', 'is', null).execute();
}

// ── The rest of the domain (server/oauth/store.ts, clients.ts, verify.ts): same SQL and order as before ──

/** oauth_requests row (an authorization request, later holding its one-time code). */
export interface OAuthRequestRow {
  id: string;
  client_id: string;
  redirect_uri: string;
  scopes: string;
  state: string | null;
  code_challenge: string;
  resource: string;
  created_at: string;
  expires_at: string;
  user_id: string | null;
  code_hash: string | null;
  code_expires_at: string | null;
  grant_id: string | null;
  used_at: string | null;
}

export interface OAuthTokenRow {
  id: string;
  grant_id: string;
  kind: 'access' | 'refresh';
  scopes: string;
  expires_at: string;
  used_at: string | null;
  revoked_at: string | null;
}

export interface OAuthClientRow {
  id: string;
  kind: 'dcr' | 'cimd';
  name: string;
  client_uri: string | null;
  redirect_uris: string;
  expires_at: string | null;
}

// Requests and codes

export const insertRequest = (
  exec: Db,
  r: { id: string; clientId: string; redirectUri: string; scopes: string; state: string | null; codeChallenge: string; resource: string; createdAt: string; expiresAt: string },
) =>
  run(
    exec,
    `INSERT INTO oauth_requests (id, client_id, redirect_uri, scopes, state, code_challenge, resource, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [r.id, r.clientId, r.redirectUri, r.scopes, r.state, r.codeChallenge, r.resource, r.createdAt, r.expiresAt],
  );
export const requestById = (exec: Db, id: string) => first<OAuthRequestRow>(exec, 'SELECT * FROM oauth_requests WHERE id = ?', [id]);
export const requestByCodeHash = (exec: Db, codeHash: string) => first<OAuthRequestRow>(exec, 'SELECT * FROM oauth_requests WHERE code_hash = ?', [codeHash]);
/** The user's decision: who, the code (hashed) and its expiry, the grant it leads to. */
export const setRequestCode = (exec: Db, id: string, userId: string, codeHash: string, codeExpiresAt: string, grantId: string) =>
  run(exec, 'UPDATE oauth_requests SET user_id = ?, code_hash = ?, code_expires_at = ?, grant_id = ? WHERE id = ?', [userId, codeHash, codeExpiresAt, grantId, id]);
/** A request that was refused: it can't be answered again. */
export const closeRequest = (exec: Db, id: string, ts: string) => run(exec, 'UPDATE oauth_requests SET used_at = ? WHERE id = ? AND used_at IS NULL', [ts, id]);
/** A code that was exchanged. */
export const markRequestUsed = (exec: Db, id: string, ts: string) => run(exec, 'UPDATE oauth_requests SET used_at = ? WHERE id = ?', [ts, id]);

// Grants (connections)

export const insertGrant = (exec: Db, g: { id: string; userId: string; clientId: string; scopes: string; resource: string; createdAt: string }) =>
  run(exec, 'INSERT INTO oauth_grants (id, user_id, client_id, scopes, resource, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
    g.id,
    g.userId,
    g.clientId,
    g.scopes,
    g.resource,
    g.createdAt,
  ]);
export const grantScopes = (exec: Db, id: string) => first<{ scopes: string; revoked_at: string | null }>(exec, 'SELECT scopes, revoked_at FROM oauth_grants WHERE id = ?', [id]);
export const grantById = (exec: Db, id: string) => first<{ client_id: string; resource: string; revoked_at: string | null }>(exec, 'SELECT * FROM oauth_grants WHERE id = ?', [id]);
/** Revoke one connection: the grant (keeping an earlier revocation time), then its live tokens. */
export async function revokeGrantRows(exec: Db, grantId: string, ts: string): Promise<void> {
  await run(exec, 'UPDATE oauth_grants SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?', [ts, grantId]);
  await run(exec, 'UPDATE oauth_tokens SET revoked_at = ? WHERE grant_id = ? AND revoked_at IS NULL', [ts, grantId]);
}
export const liveGrantIds = (exec: Db, userId: string, clientId: string) =>
  column<string>(exec, 'SELECT id FROM oauth_grants WHERE user_id = ? AND client_id = ? AND revoked_at IS NULL', [userId, clientId]);
export const touchGrant = (exec: Db, grantId: string, ts: string) => run(exec, 'UPDATE oauth_grants SET last_used_at = ? WHERE id = ?', [ts, grantId]);

/** A user's live connections (an unrevoked, unexpired refresh token), oldest first, with their client. */
export const connectedAppRows = (exec: Db, userId: string, ts: string) =>
  all<{ client_id: string; name: string; client_uri: string | null; kind: 'dcr' | 'cimd'; scopes: string; created_at: string; last_used_at: string | null }>(
    exec,
    `SELECT g.client_id, c.name, c.client_uri, c.kind, g.scopes, g.created_at, g.last_used_at
         FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id
        WHERE g.user_id = ? AND g.revoked_at IS NULL
          AND EXISTS (SELECT 1 FROM oauth_tokens t WHERE t.grant_id = g.id AND t.kind = 'refresh' AND t.revoked_at IS NULL AND t.expires_at > ?)
        ORDER BY g.created_at, g.id`,
    [userId, ts],
  );

// Tokens

export const insertToken = (exec: Db, t: { id: string; grantId: string; kind: 'access' | 'refresh'; tokenHash: string; scopes: string; createdAt: string; expiresAt: string }) =>
  run(exec, 'INSERT INTO oauth_tokens (id, grant_id, kind, token_hash, scopes, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
    t.id,
    t.grantId,
    t.kind,
    t.tokenHash,
    t.scopes,
    t.createdAt,
    t.expiresAt,
  ]);
export const refreshTokenByHash = (exec: Db, tokenHash: string) =>
  first<OAuthTokenRow>(exec, "SELECT * FROM oauth_tokens WHERE token_hash = ? AND kind = 'refresh'", [tokenHash]);
export const tokenWithClientByHash = (exec: Db, tokenHash: string) =>
  first<OAuthTokenRow & { client_id: string }>(exec, 'SELECT t.*, g.client_id FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id WHERE t.token_hash = ?', [tokenHash]);
export const markTokenUsed = (exec: Db, id: string, ts: string) => run(exec, 'UPDATE oauth_tokens SET used_at = ? WHERE id = ?', [ts, id]);
export const revokeTokenRow = (exec: Db, id: string, ts: string) => run(exec, 'UPDATE oauth_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', [ts, id]);

/** An access token with its connection, client and (existing) user: what /mcp checks on every request. */
export const accessTokenInfo = (exec: Db, tokenHash: string) =>
  first<{
    scopes: string;
    expires_at: string;
    revoked_at: string | null;
    grant_id: string;
    user_id: string;
    client_id: string;
    resource: string;
    grant_revoked: string | null;
    last_used_at: string | null;
    client_name: string;
  }>(
    exec,
    `SELECT t.scopes, t.expires_at, t.revoked_at, g.id AS grant_id, g.user_id, g.client_id, g.resource, g.revoked_at AS grant_revoked,
              g.last_used_at, c.name AS client_name
         FROM oauth_tokens t
         JOIN oauth_grants g ON g.id = t.grant_id
         JOIN oauth_clients c ON c.id = g.client_id
         JOIN users u ON u.id = g.user_id
        WHERE t.token_hash = ? AND t.kind = 'access'`,
    [tokenHash],
  );

// Clients

export const insertClient = (exec: Db, c: { id: string; name: string; clientUri: string | null; redirectUris: string; createdAt: string }) =>
  run(exec, 'INSERT INTO oauth_clients (id, kind, name, client_uri, redirect_uris, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
    c.id,
    'dcr',
    c.name,
    c.clientUri,
    c.redirectUris,
    c.createdAt,
  ]);
export const clientById = (exec: Db, id: string) => first<OAuthClientRow>(exec, 'SELECT * FROM oauth_clients WHERE id = ?', [id]);
export const cimdClientById = (exec: Db, id: string) => first<OAuthClientRow>(exec, "SELECT * FROM oauth_clients WHERE id = ? AND kind = 'cimd'", [id]);
/** Cache a fetched client metadata document (insert, or refresh the cached copy). */
export const putCimdClient = (exec: Db, c: { id: string; name: string; clientUri: string | null; redirectUris: string; createdAt: string; expiresAt: string }) =>
  run(
    exec,
    `INSERT INTO oauth_clients (id, kind, name, client_uri, redirect_uris, created_at, expires_at) VALUES (?, 'cimd', ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, client_uri = excluded.client_uri, redirect_uris = excluded.redirect_uris, expires_at = excluded.expires_at`,
    [c.id, c.name, c.clientUri, c.redirectUris, c.createdAt, c.expiresAt],
  );

// Housekeeping

/** Finished requests, expired or long-revoked tokens, and connections with nothing left. */
export async function pruneOAuthRows(exec: Db, ts: string, weekAgo: string, dayAgo: string): Promise<void> {
  await run(exec, 'DELETE FROM oauth_requests WHERE expires_at < ? AND (code_expires_at IS NULL OR code_expires_at < ?)', [ts, ts]);
  await run(exec, 'DELETE FROM oauth_tokens WHERE expires_at < ? OR revoked_at < ?', [ts, weekAgo]);
  await run(
    exec,
    `DELETE FROM oauth_grants WHERE (revoked_at < ? OR created_at < ?)
       AND NOT EXISTS (SELECT 1 FROM oauth_tokens t WHERE t.grant_id = oauth_grants.id)
       AND NOT EXISTS (SELECT 1 FROM oauth_requests r WHERE r.grant_id = oauth_grants.id)`,
    [weekAgo, dayAgo],
  );
}
/** Registered clients nobody ever connected, and stale cached documents nobody uses. */
export const pruneClientRows = (exec: Db, weekAgo: string, ts: string) =>
  run(
    exec,
    `DELETE FROM oauth_clients WHERE NOT EXISTS (SELECT 1 FROM oauth_grants g WHERE g.client_id = oauth_clients.id)
       AND NOT EXISTS (SELECT 1 FROM oauth_requests r WHERE r.client_id = oauth_clients.id)
       AND ((kind = 'dcr' AND created_at < ?) OR (kind = 'cimd' AND expires_at < ?))`,
    [weekAgo, ts],
  );
