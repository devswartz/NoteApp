-- Postgres twin of server/migrations/049-files-from-workspace.sql (same number and name; column names and order
-- exactly as in SQLite; types as in 034-baseline.sql). The workspace a file came from, once its page has left for
-- good; NULL otherwise. Gives nobody access; read only when a workspace is deleted. ON DELETE SET NULL. Additive.
ALTER TABLE files ADD COLUMN IF NOT EXISTS from_workspace_id text COLLATE "C" REFERENCES workspaces(id) ON DELETE SET NULL DEFERRABLE INITIALLY IMMEDIATE;
CREATE INDEX IF NOT EXISTS files_from_workspace ON files(from_workspace_id) WHERE from_workspace_id IS NOT NULL;
