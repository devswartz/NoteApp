-- The identity core becomes the authority for workspaces, memberships and roles (docs/design/core-org-authority.md;
-- Church Platform notivelo-core-org-authority-change-spec §2). N0: additive only. Every new table stays empty and
-- every new column unused while WORKSPACE_AUTHORITY=local (the default and every local-only install), so rolling the
-- flag back needs no schema change. Numbered 039: 038 is reserved for another change; the runner applies any
-- unrecorded migration whatever its number, so either order works (neither depends on the other).

-- The workspace <-> core org reference and org cache (exactly one row per workspace from N1 on).
ALTER TABLE org_workspaces ADD COLUMN kind TEXT NOT NULL DEFAULT 'team' CHECK (kind IN ('team', 'personal'));
ALTER TABLE org_workspaces ADD COLUMN org_version INTEGER;
ALTER TABLE org_workspaces ADD COLUMN org_status TEXT;
ALTER TABLE org_workspaces ADD COLUMN mapped_by TEXT;
ALTER TABLE org_workspaces ADD COLUMN synced_at TEXT;

-- Orgs Notivelo never maps or auto-creates a workspace for (the leftover kept-id org of a remapped personal
-- workspace, or any org an operator says to skip).
CREATE TABLE IF NOT EXISTS core_ignored_orgs (
  org_id TEXT PRIMARY KEY,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- The raw membership cache (per sub x org), now also the org-side member list (people without a Notivelo account).
ALTER TABLE core_memberships ADD COLUMN display_name TEXT;
CREATE INDEX IF NOT EXISTS core_memberships_org ON core_memberships(org_id);

-- The access read model: in `core` mode rebuilt from core_memberships x org_workspaces x users.external_sub.
ALTER TABLE workspace_members ADD COLUMN membership_version INTEGER;
ALTER TABLE workspace_members ADD COLUMN synced_at TEXT;

-- The delta sweep's opaque sync token (one row, name 'memberships'), written only with the last page's changes.
CREATE TABLE IF NOT EXISTS core_sync_state (
  name TEXT PRIMARY KEY,
  sync_token TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_full_at TEXT
);

-- The webhook inbox: verify -> insert (dedupe on id) -> 2xx -> the worker applies. status NULL = a row from before 039.
ALTER TABLE core_webhook_events ADD COLUMN payload TEXT;
ALTER TABLE core_webhook_events ADD COLUMN org_id TEXT;
ALTER TABLE core_webhook_events ADD COLUMN subject TEXT;
ALTER TABLE core_webhook_events ADD COLUMN status TEXT CHECK (status IN ('received', 'applied', 'ignored', 'failed'));
ALTER TABLE core_webhook_events ADD COLUMN attempts INTEGER DEFAULT 0;
ALTER TABLE core_webhook_events ADD COLUMN processed_at TEXT;
ALTER TABLE core_webhook_events ADD COLUMN error TEXT;
ALTER TABLE core_webhook_events ADD COLUMN next_attempt_at TEXT;
CREATE INDEX IF NOT EXISTS core_webhook_events_due ON core_webhook_events(status, next_attempt_at);

-- Every membership write Notivelo makes at the core (retry with the same key; evidence that writes went through it).
CREATE TABLE IF NOT EXISTS core_write_log (
  idempotency_key TEXT PRIMARY KEY,
  action TEXT NOT NULL,
  workspace_id TEXT,
  actor_user_id TEXT,
  target_sub TEXT,
  request_hash TEXT,
  core_status INTEGER,
  core_request_id TEXT,
  result TEXT,
  created_at TEXT NOT NULL
);

-- Notivelo-only extras of a core invitation (teams and notebook grants handed out on accept; migration 029 grants).
CREATE TABLE IF NOT EXISTS core_invite_grants (
  invitation_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email_hash TEXT NOT NULL,
  grants TEXT NOT NULL,
  expires_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS core_invite_grants_ws ON core_invite_grants(workspace_id);

-- Shadow compare log (N2): the local answer and the core's for an access check or a full diff. No emails.
CREATE TABLE IF NOT EXISTS workspace_authority_mismatches (
  id TEXT PRIMARY KEY,
  detected_at TEXT NOT NULL,
  source TEXT NOT NULL,
  kind TEXT NOT NULL,
  workspace_id TEXT,
  org_id TEXT,
  user_id TEXT,
  sub TEXT,
  local TEXT,
  core TEXT,
  explained TEXT,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS workspace_authority_mismatches_open ON workspace_authority_mismatches(kind, workspace_id, user_id) WHERE resolved_at IS NULL;

-- Frozen rollback copy of workspace_members, taken at the cutover to `core` (dropped at N4). No foreign keys: it must
-- survive whatever happens to the live tables.
CREATE TABLE IF NOT EXISTS workspace_members_pre_core (
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL,
  joined_at TEXT NOT NULL,
  via_org TEXT,
  membership_version INTEGER,
  synced_at TEXT,
  snapshot_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, user_id)
);
