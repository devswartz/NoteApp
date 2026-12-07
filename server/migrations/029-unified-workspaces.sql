-- Unified workspaces, phase 1 (docs/design/unified-workspaces.md, docs/design/unified-workspaces-server-notes.md).
-- Notebook access moves from "shared with the whole workspace / private + notebook_shares" to explicit grants.
-- Additive only: nothing is dropped or rewritten that an old server (rollback) or an old client reads.
--   notebooks.visibility  kept and still written: the compatibility flag old clients show (see access.ts).
--   notebook_shares       kept, still mirrored by PUT /notebooks/:id/shares (rollback safety).
--   tasks.private_owner_only kept and still written; tasks.audience is the new truth and is kept in step by triggers.

-- ── Schema ──

-- Who may open a notebook. principal_kind 'user' → users.id, 'group' → teams.id (covers its subteams' members),
-- 'workspace' → workspaces.id (everyone in the notebook's workspace; only made by old clients' "Share with
-- workspace" or explicitly). No foreign key on principal_id (it points at three tables): triggers below clean up.
CREATE TABLE IF NOT EXISTS notebook_grants (
  notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
  principal_kind TEXT NOT NULL CHECK (principal_kind IN ('user','group','workspace')),
  principal_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('view','edit','manage')),
  created_by TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (notebook_id, principal_kind, principal_id)
);
CREATE INDEX IF NOT EXISTS notebook_grants_principal ON notebook_grants(principal_kind, principal_id);

-- Who sees a standalone task (no page): the workspace, a group (tasks.team_id), or creator + assignee only.
ALTER TABLE tasks ADD COLUMN audience TEXT NOT NULL DEFAULT 'workspace' CHECK (audience IN ('workspace','group','private'));
-- Invites that also hand out groups and notebooks on accept (JSON; used from phase 2).
ALTER TABLE workspace_invites ADD COLUMN grants TEXT;
-- Where new standalone tasks and notebooks land when the client doesn't say (used from phase 2).
ALTER TABLE users ADD COLUMN default_workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL;

-- ── Keeping things in step ──

-- Every new notebook: its creator manages it. One created "shared" (old clients, imports, seed content) is also
-- granted to the whole workspace, which is what "shared" meant to them.
CREATE TRIGGER IF NOT EXISTS notebooks_initial_grants AFTER INSERT ON notebooks BEGIN
  INSERT OR IGNORE INTO notebook_grants (notebook_id, principal_kind, principal_id, role, created_by, created_at)
    VALUES (NEW.id, 'user', NEW.created_by, 'manage', NEW.created_by, NEW.created_at);
  INSERT OR IGNORE INTO notebook_grants (notebook_id, principal_kind, principal_id, role, created_by, created_at)
    SELECT NEW.id, 'workspace', NEW.workspace_id, 'edit', NEW.created_by, NEW.created_at WHERE NEW.visibility = 'shared';
END;

CREATE TRIGGER IF NOT EXISTS users_drop_grants AFTER DELETE ON users BEGIN
  DELETE FROM notebook_grants WHERE principal_kind = 'user' AND principal_id = OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS teams_drop_grants AFTER DELETE ON teams BEGIN
  DELETE FROM notebook_grants WHERE principal_kind = 'group' AND principal_id = OLD.id;
END;

-- Code from before this migration only knows private_owner_only. Keep audience in step with it:
-- made private (left a private notebook, subtask of a private task, imported) → 'private';
-- put on a page (private_owner_only cleared) → back to 'workspace' (a page task follows its page anyway).
CREATE TRIGGER IF NOT EXISTS tasks_audience_insert AFTER INSERT ON tasks
  WHEN NEW.private_owner_only = 1 AND NEW.audience = 'workspace' BEGIN
  UPDATE tasks SET audience = 'private' WHERE id = NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS tasks_audience_private AFTER UPDATE OF private_owner_only ON tasks
  WHEN NEW.private_owner_only = 1 AND NEW.audience = 'workspace' BEGIN
  UPDATE tasks SET audience = 'private' WHERE id = NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS tasks_audience_on_page AFTER UPDATE OF private_owner_only ON tasks
  WHEN NEW.private_owner_only = 0 AND OLD.private_owner_only = 1 AND NEW.page_id IS NOT NULL AND NEW.audience != 'workspace' BEGIN
  UPDATE tasks SET audience = 'workspace' WHERE id = NEW.id;
END;

-- A default workspace for everyone who has one: set on first join, moved on when they leave it.
CREATE TRIGGER IF NOT EXISTS members_default_workspace_join AFTER INSERT ON workspace_members BEGIN
  UPDATE users SET default_workspace_id = NEW.workspace_id WHERE id = NEW.user_id AND default_workspace_id IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS members_default_workspace_leave AFTER DELETE ON workspace_members BEGIN
  UPDATE users SET default_workspace_id = (
    SELECT m.workspace_id FROM workspace_members m WHERE m.user_id = OLD.user_id ORDER BY m.joined_at, m.workspace_id LIMIT 1
  ) WHERE id = OLD.user_id AND default_workspace_id = OLD.workspace_id;
END;

-- ── BACKFILL (idempotent: tests/unified-migration.test.ts runs this part twice) ──
-- Everyone keeps exactly what they can see and edit today. No "everyone" grant: future members get nothing.

-- 1. Shared notebooks (Trash included): every current member. Creator, owners, admins manage; everyone else edit.
--    Viewers get 'edit' too: the workspace role caps them to view (as today), and promoting them later gives them
--    edit rights, as it does today.
INSERT OR IGNORE INTO notebook_grants (notebook_id, principal_kind, principal_id, role, created_by, created_at)
  SELECT n.id, 'user', m.user_id,
         CASE WHEN m.user_id = n.created_by OR m.role IN ('owner','admin') THEN 'manage' ELSE 'edit' END,
         NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM notebooks n JOIN workspace_members m ON m.workspace_id = n.workspace_id
  JOIN users u ON u.id = m.user_id
  WHERE n.visibility = 'shared';

-- 2. Private notebooks: their creator manages them (also when no longer a member: rejoining gives it back, as today).
INSERT OR IGNORE INTO notebook_grants (notebook_id, principal_kind, principal_id, role, created_by, created_at)
  SELECT n.id, 'user', n.created_by, 'manage', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM notebooks n JOIN users u ON u.id = n.created_by
  WHERE n.visibility = 'private';

-- 3. The people a private notebook was shared with: edit (their workspace role still caps it, as today).
INSERT OR IGNORE INTO notebook_grants (notebook_id, principal_kind, principal_id, role, created_by, created_at)
  SELECT ns.notebook_id, 'user', ns.user_id, 'edit', ns.created_by, ns.created_at
  FROM notebook_shares ns JOIN notebooks n ON n.id = ns.notebook_id JOIN users u ON u.id = ns.user_id;

-- 4. Standalone tasks: private_owner_only → 'private'; the rest stay workspace-wide (the column default).
UPDATE tasks SET audience = 'private' WHERE private_owner_only = 1 AND audience = 'workspace';

-- 5. Default workspace: the oldest one the user created and is in, else the one they joined first.
UPDATE users SET default_workspace_id = (
  SELECT m.workspace_id FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
  WHERE m.user_id = users.id ORDER BY (w.created_by = users.id) DESC, m.joined_at, w.created_at, w.id LIMIT 1
) WHERE default_workspace_id IS NULL;
