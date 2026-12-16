-- MCP gateway D′ (docs/design/mcp-gateway.md): Notivelo's /mcp proxies the Suite apps' tools (Docs, Sheets, Slides,
-- Files) as the confidential core client notivelo_mcp_gateway. One row per user who connected the Suite apps: the
-- core refresh token (one grant covering every app resource), sealed with sealSecret('mcp-gateway-refresh', …) so a
-- copy of the database alone can't use it. The core rotates it on every refresh; the new one replaces it in the same
-- statement that the refresh succeeded. invalid_grant (revoked, expired, reused) deletes the row.
--
--   sub          the core account the grant belongs to (must equal users.external_sub at connect time)
--   refresh_enc  the sealed refresh token
--   apps         JSON {"docs":"write","sheets":"read",…}: what the core granted per app, learned from each
--                refresh's `scope` (an app the core refused is absent). Informational: the token decides.
--   refresh_lock_id, refresh_lock_until
--                a lease held while one refresh is at the core. The core rotates the refresh token on every use and,
--                for this client, revokes the grant on any reuse or parallel use (no grace; refreshParallelPolicy
--                revoke), so refreshes of one user must never overlap, also across a restart or two containers
--                during a deploy. The lease expires by itself (a process that died while holding it).
-- Additive.
CREATE TABLE IF NOT EXISTS mcp_gateway_grants (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  sub TEXT NOT NULL,
  refresh_enc TEXT NOT NULL,
  apps TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  refreshed_at TEXT,
  refresh_lock_id TEXT,
  refresh_lock_until TEXT
);
CREATE INDEX IF NOT EXISTS mcp_gateway_grants_sub ON mcp_gateway_grants(sub);
