-- Catch up (docs/design/catch-up-plan.md §1, docs/design/catch-up-api.md). Additive only: four new tables, two new
-- columns on activity/notification_settings, no triggers. Every row carries workspace_id (the future org_id); ids are
-- UUIDv7 text; times are ISO text. Missing rows mean the defaults (level 'catchup', cursor = the later of the release
-- moment, the grant and the join), so nothing is backfilled.

-- Follow level per notebook, or per page for a single-page share. A missing row = 'catchup'.
CREATE TABLE IF NOT EXISTS follow_levels (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  notebook_id TEXT REFERENCES notebooks(id) ON DELETE CASCADE,
  page_id TEXT REFERENCES pages(id) ON DELETE CASCADE,
  level TEXT NOT NULL CHECK (level IN ('all', 'catchup', 'muted')),
  updated_at TEXT NOT NULL,
  CHECK ((notebook_id IS NULL) <> (page_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS follow_levels_nb ON follow_levels(user_id, notebook_id) WHERE notebook_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS follow_levels_pg ON follow_levels(user_id, page_id) WHERE page_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS follow_levels_all ON follow_levels(notebook_id, level);

-- "Caught up to" per notebook (or shared page). A missing row = the default cursor.
CREATE TABLE IF NOT EXISTS catchup_cursors (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  scope_id TEXT NOT NULL,
  caught_up_at TEXT NOT NULL,
  caught_up_id TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, scope_id)
);

-- Per-page seen state (opened, or edited), short-lived. marker: the page's Yjs state when seen (for highlights);
-- NULL = seen, no highlight.
CREATE TABLE IF NOT EXISTS page_seen (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  seen_at TEXT NOT NULL,
  marker BLOB,
  PRIMARY KEY (user_id, page_id)
);
CREATE INDEX IF NOT EXISTS page_seen_age ON page_seen(user_id, seen_at);

-- Which Yjs clientID is which user, per page (highlights leave out your own edits).
CREATE TABLE IF NOT EXISTS page_clients (
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  client_id INTEGER NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  first_seen_at TEXT NOT NULL,
  PRIMARY KEY (page_id, client_id)
);
CREATE INDEX IF NOT EXISTS page_clients_user ON page_clients(page_id, user_id);

-- The page an entry is about (edits, renames, comments, tasks on a page).
ALTER TABLE activity ADD COLUMN page_id TEXT;
CREATE INDEX IF NOT EXISTS activity_page ON activity(page_id, created_at) WHERE page_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS activity_nb_time ON activity(notebook_id, created_at);

-- Settings: push for @mentions; push for notebooks set to All activity; Catch up on/off (off: nothing collected or
-- shown); the return summary toast on/off.
ALTER TABLE notification_settings ADD COLUMN push_mentions INTEGER NOT NULL DEFAULT 1;
ALTER TABLE notification_settings ADD COLUMN push_followed INTEGER NOT NULL DEFAULT 1;
ALTER TABLE notification_settings ADD COLUMN catchup INTEGER NOT NULL DEFAULT 1;
ALTER TABLE notification_settings ADD COLUMN catchup_toast INTEGER NOT NULL DEFAULT 1;
