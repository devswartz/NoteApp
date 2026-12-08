-- Request access (docs/design/unified-workspaces.md follow-up): a workspace member asks to open a notebook they have
-- no grant on; its owner and every Manage holder can approve (with View, Edit or Manage: that creates the grant) or
-- decline, and the requester is told the outcome.
--   status       pending → approved | declined | cancelled (the requester withdrew it, or left the workspace)
--   role         the role asked for (optional), then the role given on approval
--   decided_by   who approved or declined it
-- At most one pending request per (notebook, requester): asking again returns the open one (deduplication).
-- Rate limits (new requests per hour, re-asking soon after a decline) are counted from these rows.
--
-- users.workspace_order: the user's own order of their workspaces (JSON list of ids; NULL = never set). Kept with the
-- account so every device shows the same order; clients fall back to the device's order when it is NULL.
--
-- workspaces.icon, workspaces.icon_color (docs/design/workspace-icons.md): the workspace's icon ("folder", "home",
-- "briefcase", "church", "school", "team", "heart", "star", or "emoji:<emoji>") and its colour ("#rrggbb"). NULL icon =
-- the neutral folder, NULL colour = no colour: every existing workspace keeps its look until someone picks one.
--
-- Additive only: a new table and new nullable columns. Nothing existing changes, so a code rollback to the previous
-- release is safe (it ignores both). The migration runs in one transaction and is recorded in schema_migrations, so
-- an interrupted start re-runs it from scratch and a second start skips it.
CREATE TABLE IF NOT EXISTS access_requests (
  id TEXT PRIMARY KEY,
  notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT CHECK (role IN ('view', 'edit', 'manage')),
  message TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined', 'cancelled')),
  decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS access_requests_one_pending ON access_requests(notebook_id, requester_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS access_requests_requester ON access_requests(requester_id, created_at);
CREATE INDEX IF NOT EXISTS access_requests_notebook ON access_requests(notebook_id, status);
ALTER TABLE users ADD COLUMN workspace_order TEXT;
ALTER TABLE workspaces ADD COLUMN icon TEXT;
ALTER TABLE workspaces ADD COLUMN icon_color TEXT;
