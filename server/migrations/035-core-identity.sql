-- Universal Core (OIDC) identity, docs/design/core-auth-migration.md. Additive only: every new column is
-- nullable and every new table is unused while AUTH_MODE=local (the default), so rolling AUTH_MODE back
-- needs no schema change. Tables and indexes use IF NOT EXISTS; the runner records this migration once.

-- The core's `sub` (a UUID) for a linked account. Unique when set.
ALTER TABLE users ADD COLUMN external_sub TEXT;
ALTER TABLE users ADD COLUMN external_linked_at TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS users_external_sub ON users(external_sub) WHERE external_sub IS NOT NULL;

-- A membership created from a core org (the org id). NULL = added inside Notivelo; org sync never touches those.
ALTER TABLE workspace_members ADD COLUMN via_org TEXT;

-- Which workspace a core org maps to.
CREATE TABLE IF NOT EXISTS org_workspaces (
  org_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL UNIQUE REFERENCES workspaces(id) ON DELETE CASCADE,
  org_name TEXT,
  created_at TEXT NOT NULL
);

-- A web sign-in in progress (BFF): state → PKCE verifier and nonce. Single use, 10 minutes.
CREATE TABLE IF NOT EXISTS oidc_login_states (
  state_hash TEXT PRIMARY KEY,
  browser_hash TEXT NOT NULL,
  verifier TEXT NOT NULL,
  nonce TEXT NOT NULL,
  return_to TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

-- Web sessions (BFF): the browser holds an HttpOnly cookie, the server holds the core tokens.
CREATE TABLE IF NOT EXISTS bff_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  core_sub TEXT NOT NULL,
  core_sid TEXT,
  refresh_enc TEXT,
  id_token_enc TEXT,
  access_expires_at TEXT NOT NULL,
  claims TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS bff_sessions_user ON bff_sessions(user_id);
CREATE INDEX IF NOT EXISTS bff_sessions_sub ON bff_sessions(core_sub, core_sid);

-- Back-channel logout / kills: core access tokens for `sub` (and `sid`, when given) issued at or before
-- revoked_at are refused. Pruned once older than the longest core access token.
CREATE TABLE IF NOT EXISTS core_revocations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sub TEXT NOT NULL,
  sid TEXT,
  revoked_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS core_revocations_sub ON core_revocations(sub);

-- Our projection of the core's memberships (core contract v0 §5: GET /v1/memberships, refreshed by webhooks and an
-- hourly sweep). Notivelo tokens carry no org claims; this is the membership source. One row per (sub, org).
CREATE TABLE IF NOT EXISTS core_memberships (
  sub TEXT NOT NULL,
  org_id TEXT NOT NULL,
  org_kind TEXT,
  org_name TEXT,
  status TEXT NOT NULL,
  org_role TEXT NOT NULL,
  roles TEXT NOT NULL,
  membership_version INTEGER NOT NULL,
  synced_at TEXT NOT NULL,
  PRIMARY KEY (sub, org_id)
);
-- When each linked account's memberships were last fetched (the hourly sweep takes the oldest first).
CREATE TABLE IF NOT EXISTS core_membership_syncs (
  sub TEXT PRIMARY KEY,
  synced_at TEXT NOT NULL
);

-- Per-org entitlements for Notivelo (GET /v1/entitlements, refreshed on entitlement.changed). values: JSON object.
CREATE TABLE IF NOT EXISTS core_entitlements (
  org_id TEXT PRIMARY KEY,
  plan TEXT,
  version INTEGER NOT NULL,
  ent_values TEXT NOT NULL,
  synced_at TEXT NOT NULL
);

-- Inbound core webhooks already handled (de-duplication by event id).
CREATE TABLE IF NOT EXISTS core_webhook_events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  received_at TEXT NOT NULL
);

-- Outbound task webhooks (docs/design/task-webhooks-api.md).
CREATE TABLE IF NOT EXISTS webhook_subscriptions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  secret_enc TEXT NOT NULL,
  events TEXT NOT NULL,
  description TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  disabled_reason TEXT
);
CREATE INDEX IF NOT EXISTS webhook_subscriptions_ws ON webhook_subscriptions(workspace_id);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES webhook_subscriptions(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  last_status INTEGER,
  last_error TEXT,
  created_at TEXT NOT NULL,
  delivered_at TEXT
);
CREATE INDEX IF NOT EXISTS webhook_deliveries_due ON webhook_deliveries(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS webhook_deliveries_sub ON webhook_deliveries(subscription_id, created_at);
