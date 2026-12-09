-- Postgres twin of server/migrations/036-catch-up.sql (same number and name; types as in 034-baseline.sql).
-- Catch up (docs/design/catch-up-plan.md §1). Additive only, no triggers.

CREATE TABLE IF NOT EXISTS follow_levels (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL REFERENCES users(id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  workspace_id text COLLATE "C" NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  notebook_id text COLLATE "C" REFERENCES notebooks(id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  page_id text COLLATE "C" REFERENCES pages(id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  level text COLLATE "C" NOT NULL CHECK (level IN ('all', 'catchup', 'muted')),
  updated_at text COLLATE "C" NOT NULL,
  CHECK ((notebook_id IS NULL) <> (page_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS follow_levels_nb ON follow_levels(user_id, notebook_id) WHERE notebook_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS follow_levels_pg ON follow_levels(user_id, page_id) WHERE page_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS follow_levels_all ON follow_levels(notebook_id, level);

CREATE TABLE IF NOT EXISTS catchup_cursors (
  user_id text COLLATE "C" NOT NULL REFERENCES users(id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  workspace_id text COLLATE "C" NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  scope_id text COLLATE "C" NOT NULL,
  caught_up_at text COLLATE "C" NOT NULL,
  caught_up_id text COLLATE "C" NOT NULL DEFAULT '',
  updated_at text COLLATE "C" NOT NULL,
  PRIMARY KEY (user_id, scope_id)
);

CREATE TABLE IF NOT EXISTS page_seen (
  user_id text COLLATE "C" NOT NULL REFERENCES users(id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  workspace_id text COLLATE "C" NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  page_id text COLLATE "C" NOT NULL REFERENCES pages(id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  seen_at text COLLATE "C" NOT NULL,
  marker bytea,
  PRIMARY KEY (user_id, page_id)
);
CREATE INDEX IF NOT EXISTS page_seen_age ON page_seen(user_id, seen_at);

CREATE TABLE IF NOT EXISTS page_clients (
  page_id text COLLATE "C" NOT NULL REFERENCES pages(id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  client_id bigint NOT NULL,
  user_id text COLLATE "C" NOT NULL REFERENCES users(id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  workspace_id text COLLATE "C" NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  first_seen_at text COLLATE "C" NOT NULL,
  PRIMARY KEY (page_id, client_id)
);
CREATE INDEX IF NOT EXISTS page_clients_user ON page_clients(page_id, user_id);

ALTER TABLE activity ADD COLUMN page_id text COLLATE "C";
CREATE INDEX IF NOT EXISTS activity_page ON activity(page_id, created_at) WHERE page_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS activity_nb_time ON activity(notebook_id, created_at);

ALTER TABLE notification_settings ADD COLUMN push_mentions bigint NOT NULL DEFAULT 1;
ALTER TABLE notification_settings ADD COLUMN push_followed bigint NOT NULL DEFAULT 1;
ALTER TABLE notification_settings ADD COLUMN catchup bigint NOT NULL DEFAULT 1;
ALTER TABLE notification_settings ADD COLUMN catchup_toast bigint NOT NULL DEFAULT 1;
