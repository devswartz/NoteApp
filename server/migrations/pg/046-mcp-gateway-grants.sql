-- Postgres twin of server/migrations/046-mcp-gateway-grants.sql (same number and name; column names and order
-- exactly as in SQLite; types as in 034-baseline.sql).
-- MCP gateway D′ (docs/design/mcp-gateway.md): one row per user with the sealed core refresh token of the Suite
-- apps grant. See the SQLite file for the column meanings.
CREATE TABLE IF NOT EXISTS mcp_gateway_grants (
  user_id text COLLATE "C" REFERENCES users(id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  sub text COLLATE "C" NOT NULL,
  refresh_enc text COLLATE "C" NOT NULL,
  apps text COLLATE "C" NOT NULL DEFAULT '{}',
  created_at text COLLATE "C" NOT NULL,
  updated_at text COLLATE "C" NOT NULL,
  refreshed_at text COLLATE "C",
  refresh_lock_id text COLLATE "C",
  refresh_lock_until text COLLATE "C",
  PRIMARY KEY (user_id)
);
CREATE INDEX IF NOT EXISTS mcp_gateway_grants_sub ON mcp_gateway_grants(sub);
