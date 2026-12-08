-- Account-wide change feed (docs/design/account-feed.md): GET /api/changes?since=<cursor> tells a client which
-- workspaces, notebooks, sections, pages and tasks it can see changed after its cursor, across every workspace it
-- is in, and which ones it lost (a revoked grant, a removed membership, Trash, a lock) as removes.
--
-- Additive and idempotent: new tables, views and triggers only (all IF NOT EXISTS), nothing existing is altered,
-- no backfill (records untouched since this migration come from the client's full fetch). The migration runner
-- applies it in one transaction, so a crash leaves either all of it or none. Rollback: an older server ignores
-- these tables; the triggers keep writing to them, which is harmless (drop them with a later migration if needed).
--
-- Two tables, both written only by the triggers below (so every write path is covered: REST routes, the AI
-- connector, OneNote import, Trash and purge, account deletion, foreign-key cascades), neither holding titles or
-- content, so nothing in them needs redacting. Permissions are judged when the feed is read, exactly as
-- GET /tree and GET /tasks judge them.
--
--   feed_changes  "this record changed": one row per (kind, record, workspace), updated in place (a last-modified
--                 index, not a history: fifty edits between two pulls are one entry). Read by every member of the
--                 workspace; the record goes out as an upsert to those who can see it now, and is skipped for the
--                 rest. Tasks also keep `revoke_seq` (the last change that may have hidden the task from someone:
--                 its page, audience, team, assignee, Trash, a lock on its page) and tombstones (`gone`), which go
--                 out as removes, ids only, as the live task-deleted events always have.
--   feed_access   "this user's view of this scope may have changed": one row per (user, scope), written for exactly
--                 the users concerned (whoever a grant names, a team's members, the member who joined or left,
--                 whoever could open a notebook before it went to Trash or a page before it was locked or moved).
--                 Read only by that user, who gets everything in the scope again: upserts for what they can see
--                 now, removes for what they can't. That is how a revocation becomes a remove without telling
--                 anyone else that the records exist.
--
-- Positions: one counter for the whole server (feed_meta.seq), bumped in the same transaction as the write.
-- SQLite has one writer, so positions are handed out in commit order and a cursor can never skip a change that
-- commits later. Gaps are normal. Several rows can share a position (one write touching many); the reader never
-- splits such a group across pages.

CREATE TABLE IF NOT EXISTS feed_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  seq INTEGER NOT NULL DEFAULT 0,
  -- Cursors below this were pruned past (server/feed.ts pruneFeed): 410 cursor_too_old, full resync.
  floor INTEGER NOT NULL DEFAULT 0,
  -- Changes when the data is replaced (a restore from backup re-issues positions): 410 epoch_changed.
  epoch TEXT NOT NULL
);
INSERT OR IGNORE INTO feed_meta (id, seq, floor, epoch) VALUES (1, 0, 0, lower(hex(randomblob(8))));

CREATE TABLE IF NOT EXISTS feed_changes (
  kind TEXT NOT NULL CHECK (kind IN ('workspace','notebook','section','page','task')),
  entity_id TEXT NOT NULL,
  -- The workspace the record is (or was) in. A task moved to another workspace keeps a row for the old one.
  workspace_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  revoke_seq INTEGER NOT NULL DEFAULT 0,
  gone INTEGER NOT NULL DEFAULT 0,
  -- Tombstones of tasks on a locked page: only the locker is told (everyone else lost the task at the lock).
  audience TEXT,
  changed_at TEXT NOT NULL,
  PRIMARY KEY (kind, entity_id, workspace_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS feed_changes_ws_seq ON feed_changes (workspace_id, seq);
CREATE INDEX IF NOT EXISTS feed_changes_seq ON feed_changes (seq);

CREATE TABLE IF NOT EXISTS feed_access (
  user_id TEXT NOT NULL,
  -- 'joined' (everything in the workspace), 'left' (left, removed, or the workspace deleted: the workspace goes),
  -- 'membership' (role or default workspace: the workspace entry), 'notebook', 'section' (with its subsections),
  -- 'page' (the page and the tasks on it), 'team' (standalone tasks for that team).
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('joined','left','membership','notebook','section','page','team')),
  scope_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  changed_at TEXT NOT NULL,
  PRIMARY KEY (user_id, scope_kind, scope_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS feed_access_user_seq ON feed_access (user_id, seq);
CREATE INDEX IF NOT EXISTS feed_access_seq ON feed_access (seq);

-- Retention (server/feed.ts pruneFeed): the head position at each 6-hourly housekeeping pass, so "the position 90
-- days ago" is a lookup. Everything at or below it can go; the floor rises to it.
CREATE TABLE IF NOT EXISTS feed_marks (
  at TEXT PRIMARY KEY,
  seq INTEGER NOT NULL
) WITHOUT ROWID;

-- ── Who is concerned (views, so the triggers stay readable) ──

-- Members of a team, its subteams' members included (a grant to a team covers them: server/access.ts MY_GROUPS_SQL).
CREATE VIEW IF NOT EXISTS feed_team_users AS
  SELECT t.id AS team_id, tm.user_id AS user_id FROM teams t
  JOIN teams ts ON ts.id = t.id OR ts.parent_id = t.id
  JOIN team_members tm ON tm.team_id = ts.id;

-- Members of a notebook's workspace holding a grant on it, Trash or not (server/access.ts NOTEBOOK_VISIBLE_ANY).
CREATE VIEW IF NOT EXISTS feed_notebook_readers AS
  SELECT n.id AS notebook_id, n.workspace_id AS workspace_id, wm.user_id AS user_id FROM notebooks n
  JOIN workspace_members wm ON wm.workspace_id = n.workspace_id
  WHERE EXISTS (SELECT 1 FROM notebook_grants g WHERE g.notebook_id = n.id AND (
    (g.principal_kind = 'user' AND g.principal_id = wm.user_id)
    OR (g.principal_kind = 'workspace' AND g.principal_id = n.workspace_id)
    OR (g.principal_kind = 'team' AND EXISTS (SELECT 1 FROM feed_team_users tu WHERE tu.team_id = g.principal_id AND tu.user_id = wm.user_id))));

-- ── Workspaces and membership ──

CREATE TRIGGER IF NOT EXISTS feed_workspaces_rename AFTER UPDATE OF name, icon, icon_color ON workspaces
  WHEN OLD.name IS NOT NEW.name OR OLD.icon IS NOT NEW.icon OR OLD.icon_color IS NOT NEW.icon_color BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_changes (kind, entity_id, workspace_id, seq, changed_at)
    SELECT 'workspace', NEW.id, NEW.id, m.seq, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM feed_meta m WHERE m.id = 1
    ON CONFLICT (kind, entity_id, workspace_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
END;

-- Before the cascades: the members are still there to be told.
CREATE TRIGGER IF NOT EXISTS feed_workspaces_delete BEFORE DELETE ON workspaces BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT wm.user_id, 'left', OLD.id, OLD.id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM workspace_members wm WHERE wm.workspace_id = OLD.id
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
  DELETE FROM feed_changes WHERE workspace_id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS feed_members_insert AFTER INSERT ON workspace_members BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT NEW.user_id, 'joined', NEW.workspace_id, NEW.workspace_id, m.seq, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM feed_meta m WHERE m.id = 1
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
  -- Everyone else: whether a notebook is open to "only me" may have changed.
  INSERT INTO feed_changes (kind, entity_id, workspace_id, seq, changed_at)
    SELECT 'notebook', n.id, n.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM notebooks n WHERE n.workspace_id = NEW.workspace_id
    ON CONFLICT (kind, entity_id, workspace_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
END;

CREATE TRIGGER IF NOT EXISTS feed_members_delete AFTER DELETE ON workspace_members BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT OLD.user_id, 'left', OLD.workspace_id, OLD.workspace_id, m.seq, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM feed_meta m WHERE m.id = 1
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
  INSERT INTO feed_changes (kind, entity_id, workspace_id, seq, changed_at)
    SELECT 'notebook', n.id, n.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM notebooks n WHERE n.workspace_id = OLD.workspace_id
    ON CONFLICT (kind, entity_id, workspace_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
END;

CREATE TRIGGER IF NOT EXISTS feed_members_role AFTER UPDATE OF role ON workspace_members WHEN OLD.role IS NOT NEW.role BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT NEW.user_id, 'membership', NEW.workspace_id, NEW.workspace_id, m.seq, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM feed_meta m WHERE m.id = 1
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
  -- The role caps (viewer) or lifts (owner/admin on a workspace grant) every notebook's myRole.
  INSERT INTO feed_changes (kind, entity_id, workspace_id, seq, changed_at)
    SELECT 'notebook', n.id, n.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM notebooks n WHERE n.workspace_id = NEW.workspace_id
    ON CONFLICT (kind, entity_id, workspace_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
END;

CREATE TRIGGER IF NOT EXISTS feed_users_default_workspace AFTER UPDATE OF default_workspace_id ON users
  WHEN OLD.default_workspace_id IS NOT NEW.default_workspace_id BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT NEW.id, 'membership', wm.workspace_id, wm.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM workspace_members wm WHERE wm.user_id = NEW.id AND (wm.workspace_id = OLD.default_workspace_id OR wm.workspace_id = NEW.default_workspace_id)
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
END;

-- ── Notebooks and their grants ──

CREATE TRIGGER IF NOT EXISTS feed_notebooks_insert AFTER INSERT ON notebooks BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_changes (kind, entity_id, workspace_id, seq, changed_at)
    SELECT 'notebook', NEW.id, NEW.workspace_id, m.seq, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM feed_meta m WHERE m.id = 1
    ON CONFLICT (kind, entity_id, workspace_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
END;

CREATE TRIGGER IF NOT EXISTS feed_notebooks_update AFTER UPDATE ON notebooks
  WHEN OLD.name IS NOT NEW.name OR OLD.color IS NOT NEW.color OR OLD.visibility IS NOT NEW.visibility OR OLD.position IS NOT NEW.position
    OR OLD.created_by IS NOT NEW.created_by OR OLD.deleted_at IS NOT NEW.deleted_at OR OLD.workspace_id IS NOT NEW.workspace_id BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_changes (kind, entity_id, workspace_id, seq, changed_at)
    SELECT 'notebook', NEW.id, NEW.workspace_id, m.seq, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM feed_meta m WHERE m.id = 1
    ON CONFLICT (kind, entity_id, workspace_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
END;

-- To or from the Trash: everyone who could open it gets the notebook and everything in it again.
CREATE TRIGGER IF NOT EXISTS feed_notebooks_trash AFTER UPDATE OF deleted_at ON notebooks WHEN OLD.deleted_at IS NOT NEW.deleted_at BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT r.user_id, 'notebook', NEW.id, NEW.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM feed_notebook_readers r WHERE r.notebook_id = NEW.id
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
END;

-- Before the cascades (sections, pages, grants): the readers can still be found.
CREATE TRIGGER IF NOT EXISTS feed_notebooks_delete BEFORE DELETE ON notebooks BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT r.user_id, 'notebook', OLD.id, OLD.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM feed_notebook_readers r WHERE r.notebook_id = OLD.id
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
END;

-- A grant added or removed: the people it names get the notebook and everything in it again; everyone who can see
-- the notebook gets it again too (its myRole / onlyMe may have changed).
CREATE TRIGGER IF NOT EXISTS feed_grants_insert AFTER INSERT ON notebook_grants BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_changes (kind, entity_id, workspace_id, seq, changed_at)
    SELECT 'notebook', n.id, n.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM notebooks n WHERE n.id = NEW.notebook_id
    ON CONFLICT (kind, entity_id, workspace_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT wm.user_id, 'notebook', n.id, n.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM notebooks n JOIN workspace_members wm ON wm.workspace_id = n.workspace_id
    WHERE n.id = NEW.notebook_id AND (
      (NEW.principal_kind = 'user' AND wm.user_id = NEW.principal_id)
      OR NEW.principal_kind = 'workspace'
      OR (NEW.principal_kind = 'team' AND EXISTS (SELECT 1 FROM feed_team_users tu WHERE tu.team_id = NEW.principal_id AND tu.user_id = wm.user_id)))
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
END;

CREATE TRIGGER IF NOT EXISTS feed_grants_delete AFTER DELETE ON notebook_grants BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_changes (kind, entity_id, workspace_id, seq, changed_at)
    SELECT 'notebook', n.id, n.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM notebooks n WHERE n.id = OLD.notebook_id
    ON CONFLICT (kind, entity_id, workspace_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT wm.user_id, 'notebook', n.id, n.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM notebooks n JOIN workspace_members wm ON wm.workspace_id = n.workspace_id
    WHERE n.id = OLD.notebook_id AND (
      (OLD.principal_kind = 'user' AND wm.user_id = OLD.principal_id)
      OR OLD.principal_kind = 'workspace'
      OR (OLD.principal_kind = 'team' AND EXISTS (SELECT 1 FROM feed_team_users tu WHERE tu.team_id = OLD.principal_id AND tu.user_id = wm.user_id)))
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
END;

-- A role changed in place: who can see the notebook stays the same, its myRole doesn't.
CREATE TRIGGER IF NOT EXISTS feed_grants_update AFTER UPDATE ON notebook_grants BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_changes (kind, entity_id, workspace_id, seq, changed_at)
    SELECT 'notebook', n.id, n.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM notebooks n WHERE n.id = NEW.notebook_id OR n.id = OLD.notebook_id
    ON CONFLICT (kind, entity_id, workspace_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT wm.user_id, 'notebook', n.id, n.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM notebooks n JOIN workspace_members wm ON wm.workspace_id = n.workspace_id
    WHERE (n.id = OLD.notebook_id OR n.id = NEW.notebook_id)
      AND (OLD.principal_kind IS NOT NEW.principal_kind OR OLD.principal_id IS NOT NEW.principal_id OR OLD.notebook_id IS NOT NEW.notebook_id)
      AND (
        (OLD.principal_kind = 'user' AND wm.user_id = OLD.principal_id) OR OLD.principal_kind = 'workspace'
        OR (OLD.principal_kind = 'team' AND EXISTS (SELECT 1 FROM feed_team_users tu WHERE tu.team_id = OLD.principal_id AND tu.user_id = wm.user_id))
        OR (NEW.principal_kind = 'user' AND wm.user_id = NEW.principal_id) OR NEW.principal_kind = 'workspace'
        OR (NEW.principal_kind = 'team' AND EXISTS (SELECT 1 FROM feed_team_users tu WHERE tu.team_id = NEW.principal_id AND tu.user_id = wm.user_id)))
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
END;

-- ── Teams (a grant to a team, a task for a team) ──

-- Joining or leaving a team: that member gets the notebooks granted to the team (or to its parent, which covers
-- subteams) and the team's standalone tasks again. Everyone who can see those notebooks gets them again (onlyMe).
CREATE TRIGGER IF NOT EXISTS feed_team_members_insert AFTER INSERT ON team_members BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT NEW.user_id, 'notebook', n.id, n.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM notebook_grants g JOIN notebooks n ON n.id = g.notebook_id
    WHERE g.principal_kind = 'team' AND (g.principal_id = NEW.team_id OR g.principal_id = (SELECT parent_id FROM teams WHERE id = NEW.team_id))
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT NEW.user_id, 'team', t.id, t.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM teams t WHERE t.id = NEW.team_id OR t.id = (SELECT parent_id FROM teams WHERE id = NEW.team_id)
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
  INSERT INTO feed_changes (kind, entity_id, workspace_id, seq, changed_at)
    SELECT 'notebook', n.id, n.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM notebook_grants g JOIN notebooks n ON n.id = g.notebook_id
    WHERE g.principal_kind = 'team' AND (g.principal_id = NEW.team_id OR g.principal_id = (SELECT parent_id FROM teams WHERE id = NEW.team_id))
    ON CONFLICT (kind, entity_id, workspace_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
END;

CREATE TRIGGER IF NOT EXISTS feed_team_members_delete AFTER DELETE ON team_members BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT OLD.user_id, 'notebook', n.id, n.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM notebook_grants g JOIN notebooks n ON n.id = g.notebook_id
    WHERE g.principal_kind = 'team' AND (g.principal_id = OLD.team_id OR g.principal_id = (SELECT parent_id FROM teams WHERE id = OLD.team_id))
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT OLD.user_id, 'team', t.id, t.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM teams t WHERE t.id = OLD.team_id OR t.id = (SELECT parent_id FROM teams WHERE id = OLD.team_id)
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
  INSERT INTO feed_changes (kind, entity_id, workspace_id, seq, changed_at)
    SELECT 'notebook', n.id, n.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM notebook_grants g JOIN notebooks n ON n.id = g.notebook_id
    WHERE g.principal_kind = 'team' AND (g.principal_id = OLD.team_id OR g.principal_id = (SELECT parent_id FROM teams WHERE id = OLD.team_id))
    ON CONFLICT (kind, entity_id, workspace_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
END;

-- A team deleted: before the cascades take its members and grants, tell its members.
CREATE TRIGGER IF NOT EXISTS feed_teams_delete BEFORE DELETE ON teams BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT tu.user_id, 'notebook', n.id, n.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM feed_team_users tu JOIN notebook_grants g ON g.principal_kind = 'team' AND g.principal_id = OLD.id JOIN notebooks n ON n.id = g.notebook_id
    WHERE tu.team_id = OLD.id
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT tu.user_id, 'team', OLD.id, OLD.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM feed_team_users tu WHERE tu.team_id = OLD.id
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
END;

-- A team moved under another parent: its members leave the old parent's coverage and enter the new one's.
CREATE TRIGGER IF NOT EXISTS feed_teams_reparent AFTER UPDATE OF parent_id ON teams WHEN OLD.parent_id IS NOT NEW.parent_id BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT tu.user_id, 'notebook', n.id, n.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM feed_team_users tu JOIN notebook_grants g ON g.principal_kind = 'team' AND (g.principal_id = OLD.parent_id OR g.principal_id = NEW.parent_id)
    JOIN notebooks n ON n.id = g.notebook_id
    WHERE tu.team_id = NEW.id
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT tu.user_id, 'team', t.id, t.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM feed_team_users tu JOIN teams t ON t.id = OLD.parent_id OR t.id = NEW.parent_id
    WHERE tu.team_id = NEW.id
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
END;

-- ── Sections ──

CREATE TRIGGER IF NOT EXISTS feed_sections_insert AFTER INSERT ON sections BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_changes (kind, entity_id, workspace_id, seq, changed_at)
    SELECT 'section', NEW.id, n.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM notebooks n WHERE n.id = NEW.notebook_id
    ON CONFLICT (kind, entity_id, workspace_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
END;

CREATE TRIGGER IF NOT EXISTS feed_sections_update AFTER UPDATE ON sections
  WHEN OLD.name IS NOT NEW.name OR OLD.color IS NOT NEW.color OR OLD.position IS NOT NEW.position OR OLD.parent_id IS NOT NEW.parent_id
    OR OLD.notebook_id IS NOT NEW.notebook_id OR OLD.deleted_at IS NOT NEW.deleted_at
    OR OLD.default_template_id IS NOT NEW.default_template_id OR OLD.no_default_template IS NOT NEW.no_default_template BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_changes (kind, entity_id, workspace_id, seq, changed_at)
    SELECT 'section', NEW.id, n.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM notebooks n WHERE n.id = NEW.notebook_id
    ON CONFLICT (kind, entity_id, workspace_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
END;

-- To or from the Trash, or into another notebook: whoever could open either notebook gets the section, its
-- subsections, their pages and the pages' tasks again.
CREATE TRIGGER IF NOT EXISTS feed_sections_access AFTER UPDATE OF deleted_at, notebook_id ON sections
  WHEN OLD.deleted_at IS NOT NEW.deleted_at OR OLD.notebook_id IS NOT NEW.notebook_id BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT r.user_id, 'section', NEW.id, r.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM feed_notebook_readers r WHERE r.notebook_id = OLD.notebook_id OR r.notebook_id = NEW.notebook_id
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
END;

CREATE TRIGGER IF NOT EXISTS feed_sections_delete BEFORE DELETE ON sections BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT r.user_id, 'section', OLD.id, r.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM feed_notebook_readers r WHERE r.notebook_id = OLD.notebook_id
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
END;

-- ── Pages (meta only: content syncs over /collab) ──

CREATE TRIGGER IF NOT EXISTS feed_pages_insert AFTER INSERT ON pages BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_changes (kind, entity_id, workspace_id, seq, changed_at)
    SELECT 'page', NEW.id, n.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM sections s JOIN notebooks n ON n.id = s.notebook_id WHERE s.id = NEW.section_id
    ON CONFLICT (kind, entity_id, workspace_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
END;

-- A content save sets updated_at, so a page shows up once per save (every 1-5 s per active page), never per keystroke.
CREATE TRIGGER IF NOT EXISTS feed_pages_update AFTER UPDATE OF title, icon, kind, section_id, position, deleted_at, locked_by, updated_at, updated_by ON pages
  WHEN OLD.title IS NOT NEW.title OR OLD.icon IS NOT NEW.icon OR OLD.kind IS NOT NEW.kind OR OLD.section_id IS NOT NEW.section_id
    OR OLD.position IS NOT NEW.position OR OLD.deleted_at IS NOT NEW.deleted_at OR OLD.locked_by IS NOT NEW.locked_by
    OR OLD.updated_at IS NOT NEW.updated_at OR OLD.updated_by IS NOT NEW.updated_by BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_changes (kind, entity_id, workspace_id, seq, changed_at)
    SELECT 'page', NEW.id, n.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM sections s JOIN notebooks n ON n.id = s.notebook_id WHERE s.id = NEW.section_id
    ON CONFLICT (kind, entity_id, workspace_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
END;

-- To or from the Trash, into another section, locked or unlocked: whoever could open the page's notebook (before or
-- after) and its page-share holders get the page and its tasks again. Its tasks are also marked as possibly hidden
-- from someone (a lock hides them from their assignee and creator too).
CREATE TRIGGER IF NOT EXISTS feed_pages_access AFTER UPDATE OF section_id, deleted_at, locked_by ON pages
  WHEN OLD.section_id IS NOT NEW.section_id OR OLD.deleted_at IS NOT NEW.deleted_at OR OLD.locked_by IS NOT NEW.locked_by BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT r.user_id, 'page', NEW.id, r.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM feed_notebook_readers r
    WHERE r.notebook_id = (SELECT notebook_id FROM sections WHERE id = OLD.section_id) OR r.notebook_id = (SELECT notebook_id FROM sections WHERE id = NEW.section_id)
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT ps.user_id, 'page', NEW.id, n.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM page_shares ps JOIN sections s ON s.id = NEW.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE ps.page_id = NEW.id
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
  INSERT INTO feed_changes (kind, entity_id, workspace_id, seq, revoke_seq, changed_at)
    SELECT 'task', t.id, t.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM tasks t WHERE t.page_id = NEW.id
    ON CONFLICT (kind, entity_id, workspace_id) DO UPDATE SET seq = excluded.seq, revoke_seq = excluded.revoke_seq, changed_at = excluded.changed_at;
END;

-- Before the cascades: readers and share holders can still be found. A locked page: only its locker.
CREATE TRIGGER IF NOT EXISTS feed_pages_delete BEFORE DELETE ON pages BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT r.user_id, 'page', OLD.id, r.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM feed_notebook_readers r
    WHERE r.notebook_id = (SELECT notebook_id FROM sections WHERE id = OLD.section_id) AND (OLD.locked_by IS NULL OR r.user_id = OLD.locked_by)
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT ps.user_id, 'page', OLD.id, n.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM page_shares ps JOIN sections s ON s.id = OLD.section_id JOIN notebooks n ON n.id = s.notebook_id
    WHERE ps.page_id = OLD.id AND OLD.locked_by IS NULL
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
END;

-- A page share given or taken: its holder gets the page's tasks again.
CREATE TRIGGER IF NOT EXISTS feed_page_shares_insert AFTER INSERT ON page_shares BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT NEW.user_id, 'page', NEW.page_id, n.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE p.id = NEW.page_id
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
END;

CREATE TRIGGER IF NOT EXISTS feed_page_shares_delete AFTER DELETE ON page_shares BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at)
    SELECT OLD.user_id, 'page', OLD.page_id, n.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE p.id = OLD.page_id
    ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at;
END;

-- ── Tasks ──

CREATE TRIGGER IF NOT EXISTS feed_tasks_insert AFTER INSERT ON tasks BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_changes (kind, entity_id, workspace_id, seq, gone, audience, changed_at)
    SELECT 'task', NEW.id, NEW.workspace_id, m.seq, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM feed_meta m WHERE m.id = 1
    ON CONFLICT (kind, entity_id, workspace_id) DO UPDATE SET seq = excluded.seq, gone = 0, audience = NULL, changed_at = excluded.changed_at;
END;

-- Any change to what GET /tasks shows. A change to who may see the task (its page, audience, team, assignee,
-- creator, Trash, workspace) also sets revoke_seq: anyone who no longer sees it gets a remove.
CREATE TRIGGER IF NOT EXISTS feed_tasks_update AFTER UPDATE ON tasks
  WHEN OLD.title IS NOT NEW.title OR OLD.description IS NOT NEW.description OR OLD.status IS NOT NEW.status OR OLD.priority IS NOT NEW.priority
    OR OLD.due_date IS NOT NEW.due_date OR OLD.due_time IS NOT NEW.due_time OR OLD.recurrence IS NOT NEW.recurrence OR OLD.reminder_at IS NOT NEW.reminder_at
    OR OLD.assignee_id IS NOT NEW.assignee_id OR OLD.created_by IS NOT NEW.created_by OR OLD.page_id IS NOT NEW.page_id OR OLD.parent_id IS NOT NEW.parent_id
    OR OLD.team_id IS NOT NEW.team_id OR OLD.audience IS NOT NEW.audience OR OLD.assigned_by IS NOT NEW.assigned_by
    OR OLD.checklist_done IS NOT NEW.checklist_done OR OLD.checklist_total IS NOT NEW.checklist_total OR OLD.box_id IS NOT NEW.box_id
    OR OLD.notes IS NOT NEW.notes OR OLD.copied_from IS NOT NEW.copied_from OR OLD.completed_at IS NOT NEW.completed_at
    OR OLD.completed_by IS NOT NEW.completed_by OR OLD.updated_at IS NOT NEW.updated_at OR OLD.deleted_at IS NOT NEW.deleted_at
    OR OLD.workspace_id IS NOT NEW.workspace_id OR OLD.private_owner_only IS NOT NEW.private_owner_only OR OLD.occurrence_of IS NOT NEW.occurrence_of BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_changes (kind, entity_id, workspace_id, seq, revoke_seq, gone, audience, changed_at)
    SELECT 'task', NEW.id, NEW.workspace_id, m.seq,
      CASE WHEN OLD.page_id IS NOT NEW.page_id OR OLD.audience IS NOT NEW.audience OR OLD.team_id IS NOT NEW.team_id
        OR OLD.assignee_id IS NOT NEW.assignee_id OR OLD.created_by IS NOT NEW.created_by OR OLD.deleted_at IS NOT NEW.deleted_at
        OR OLD.private_owner_only IS NOT NEW.private_owner_only OR OLD.workspace_id IS NOT NEW.workspace_id THEN m.seq ELSE 0 END,
      0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM feed_meta m WHERE m.id = 1
    ON CONFLICT (kind, entity_id, workspace_id) DO UPDATE SET seq = excluded.seq, revoke_seq = MAX(feed_changes.revoke_seq, excluded.revoke_seq),
      gone = 0, audience = NULL, changed_at = excluded.changed_at;
  -- Moved to another workspace: the old workspace's members lose it.
  INSERT INTO feed_changes (kind, entity_id, workspace_id, seq, revoke_seq, gone, audience, changed_at)
    SELECT 'task', NEW.id, OLD.workspace_id, m.seq, m.seq, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM feed_meta m
    WHERE m.id = 1 AND OLD.workspace_id IS NOT NEW.workspace_id
    ON CONFLICT (kind, entity_id, workspace_id) DO UPDATE SET seq = excluded.seq, revoke_seq = excluded.revoke_seq, changed_at = excluded.changed_at;
END;

-- Deleted for good (Trash purge, workspace or account deletion): a tombstone. On a locked page only its locker is
-- told (everyone else lost the task when the page was locked).
CREATE TRIGGER IF NOT EXISTS feed_tasks_delete AFTER DELETE ON tasks BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_changes (kind, entity_id, workspace_id, seq, gone, audience, changed_at)
    SELECT 'task', OLD.id, OLD.workspace_id, m.seq, 1, (SELECT locked_by FROM pages WHERE id = OLD.page_id), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM feed_meta m WHERE m.id = 1
    ON CONFLICT (kind, entity_id, workspace_id) DO UPDATE SET seq = excluded.seq, gone = 1, audience = excluded.audience, changed_at = excluded.changed_at;
END;

-- Tags are part of a task (tagIds).
CREATE TRIGGER IF NOT EXISTS feed_task_tags_insert AFTER INSERT ON task_tags BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_changes (kind, entity_id, workspace_id, seq, changed_at)
    SELECT 'task', t.id, t.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM tasks t WHERE t.id = NEW.task_id
    ON CONFLICT (kind, entity_id, workspace_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
END;

CREATE TRIGGER IF NOT EXISTS feed_task_tags_delete AFTER DELETE ON task_tags BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO feed_changes (kind, entity_id, workspace_id, seq, changed_at)
    SELECT 'task', t.id, t.workspace_id, (SELECT seq FROM feed_meta WHERE id = 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM tasks t WHERE t.id = OLD.task_id
    ON CONFLICT (kind, entity_id, workspace_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
END;
