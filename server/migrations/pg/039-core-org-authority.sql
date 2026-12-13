-- Postgres twin of server/migrations/039-core-org-authority.sql (same number and name; types as in 034-baseline.sql,
-- column names and order exactly as in SQLite).
-- The identity core becomes the authority for workspaces, memberships and roles (docs/design/core-org-authority.md;
-- Church Platform notivelo-core-org-authority-change-spec §2). N0: additive only. Every new table stays empty and
-- every new column unused while WORKSPACE_AUTHORITY=local (the default and every local-only install), so rolling the
-- flag back needs no schema change. Numbered 039: 038 is reserved for another change; the runner applies any
-- unrecorded migration whatever its number, so either order works (neither depends on the other).

-- The workspace <-> core org reference and org cache (exactly one row per workspace from N1 on).
ALTER TABLE org_workspaces ADD COLUMN kind text COLLATE "C" NOT NULL DEFAULT 'team' CHECK (kind IN ('team', 'personal'));
ALTER TABLE org_workspaces ADD COLUMN org_version bigint;
ALTER TABLE org_workspaces ADD COLUMN org_status text COLLATE "C";
ALTER TABLE org_workspaces ADD COLUMN mapped_by text COLLATE "C";
ALTER TABLE org_workspaces ADD COLUMN synced_at text COLLATE "C";

-- Orgs Notivelo never maps or auto-creates a workspace for (the leftover kept-id org of a remapped personal
-- workspace, or any org an operator says to skip).
CREATE TABLE IF NOT EXISTS core_ignored_orgs (
  org_id text COLLATE "C" PRIMARY KEY,
  reason text COLLATE "C" NOT NULL,
  created_at text COLLATE "C" NOT NULL
);

-- The raw membership cache (per sub x org), now also the org-side member list (people without a Notivelo account).
ALTER TABLE core_memberships ADD COLUMN display_name text COLLATE "C";
CREATE INDEX IF NOT EXISTS core_memberships_org ON core_memberships(org_id);

-- The access read model: in `core` mode rebuilt from core_memberships x org_workspaces x users.external_sub.
ALTER TABLE workspace_members ADD COLUMN membership_version bigint;
ALTER TABLE workspace_members ADD COLUMN synced_at text COLLATE "C";

-- The delta sweep's opaque sync token (one row, name 'memberships'), written only with the last page's changes.
CREATE TABLE IF NOT EXISTS core_sync_state (
  name text COLLATE "C" PRIMARY KEY,
  sync_token text COLLATE "C" NOT NULL,
  updated_at text COLLATE "C" NOT NULL,
  last_full_at text COLLATE "C"
);

-- The webhook inbox: verify -> insert (dedupe on id) -> 2xx -> the worker applies. status NULL = a row from before 039.
ALTER TABLE core_webhook_events ADD COLUMN payload text COLLATE "C";
ALTER TABLE core_webhook_events ADD COLUMN org_id text COLLATE "C";
ALTER TABLE core_webhook_events ADD COLUMN subject text COLLATE "C";
ALTER TABLE core_webhook_events ADD COLUMN status text COLLATE "C" CHECK (status IN ('received', 'applied', 'ignored', 'failed'));
ALTER TABLE core_webhook_events ADD COLUMN attempts bigint DEFAULT 0;
ALTER TABLE core_webhook_events ADD COLUMN processed_at text COLLATE "C";
ALTER TABLE core_webhook_events ADD COLUMN error text COLLATE "C";
ALTER TABLE core_webhook_events ADD COLUMN next_attempt_at text COLLATE "C";
CREATE INDEX IF NOT EXISTS core_webhook_events_due ON core_webhook_events(status, next_attempt_at);

-- Every membership write Notivelo makes at the core (retry with the same key; evidence that writes went through it).
CREATE TABLE IF NOT EXISTS core_write_log (
  idempotency_key text COLLATE "C" PRIMARY KEY,
  action text COLLATE "C" NOT NULL,
  workspace_id text COLLATE "C",
  actor_user_id text COLLATE "C",
  target_sub text COLLATE "C",
  request_hash text COLLATE "C",
  core_status bigint,
  core_request_id text COLLATE "C",
  result text COLLATE "C",
  created_at text COLLATE "C" NOT NULL
);

-- Notivelo-only extras of a core invitation (teams and notebook grants handed out on accept; migration 029 grants).
CREATE TABLE IF NOT EXISTS core_invite_grants (
  invitation_id text COLLATE "C" PRIMARY KEY,
  workspace_id text COLLATE "C" NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  email_hash text COLLATE "C" NOT NULL,
  grants text COLLATE "C" NOT NULL,
  expires_at text COLLATE "C",
  created_at text COLLATE "C" NOT NULL
);
CREATE INDEX IF NOT EXISTS core_invite_grants_ws ON core_invite_grants(workspace_id);

-- Shadow compare log (N2): the local answer and the core's for an access check or a full diff. No emails.
CREATE TABLE IF NOT EXISTS workspace_authority_mismatches (
  id text COLLATE "C" PRIMARY KEY,
  detected_at text COLLATE "C" NOT NULL,
  source text COLLATE "C" NOT NULL,
  kind text COLLATE "C" NOT NULL,
  workspace_id text COLLATE "C",
  org_id text COLLATE "C",
  user_id text COLLATE "C",
  sub text COLLATE "C",
  local text COLLATE "C",
  core text COLLATE "C",
  explained text COLLATE "C",
  resolved_at text COLLATE "C"
);
CREATE INDEX IF NOT EXISTS workspace_authority_mismatches_open ON workspace_authority_mismatches(kind, workspace_id, user_id) WHERE resolved_at IS NULL;

-- Frozen rollback copy of workspace_members, taken at the cutover to `core` (dropped at N4). No foreign keys: it must
-- survive whatever happens to the live tables.
CREATE TABLE IF NOT EXISTS workspace_members_pre_core (
  workspace_id text COLLATE "C" NOT NULL,
  user_id text COLLATE "C" NOT NULL,
  role text COLLATE "C" NOT NULL,
  joined_at text COLLATE "C" NOT NULL,
  via_org text COLLATE "C",
  membership_version bigint,
  synced_at text COLLATE "C",
  snapshot_at text COLLATE "C" NOT NULL,
  PRIMARY KEY (workspace_id, user_id)
);
