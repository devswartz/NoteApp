-- The workspace a file came from, once its page has left for good (docs/design/delete-forever-files.md, "A whole
-- workspace goes"). When a page is removed for good and its files stay stored, the files lose their workspace
-- (`workspace_id = NULL`), so that their details are not listed to the whole workspace. Nothing could then find them
-- when that workspace was deleted later, and they stayed stored for good.
--   from_workspace_id  set where `workspace_id` is cleared for that reason; NULL for every other file, including
--                      every file left behind before this migration (no backfill: their workspace is not known).
-- It gives nobody access and is read only by the deletion of a workspace (server/data/files/workspaceFiles.ts).
-- ON DELETE SET NULL, not CASCADE: a deletion that does not go through that helper leaves the file stored and never
-- deletes one without the "is it still used elsewhere?" search.
-- Additive: one nullable column and its index. Older server versions ignore it.
ALTER TABLE files ADD COLUMN from_workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS files_from_workspace ON files(from_workspace_id) WHERE from_workspace_id IS NOT NULL;
