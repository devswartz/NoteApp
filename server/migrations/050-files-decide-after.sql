-- A file whose fate is still owed (docs/design/delete-forever-files.md, "Decide again"). When pages are removed for
-- good, their files are decided right afterwards: deleted when nothing else uses them, kept otherwise. That decision
-- could be lost: the search failed or ran out of time, or the server stopped between the pages' deletion and the
-- decision. Such files then stayed stored with nothing ever looking at them again.
--   decide_after  set in the same transaction that removes the pages (or the workspace, or the account); cleared when
--                 the decision has been made. A job (hourly and at server start) decides the files whose mark is
--                 older than a few minutes, by the same search. NULL for every other file.
--   decide_why    what set the mark: 'trash' (Delete forever, Empty Trash), 'expiry' (the 60-day removal; acted on
--                 only while TRASH_EXPIRY_DELETES_FILES is on) or 'deletion' (a workspace or an account went).
-- A marked file is not opened for its uploader as such (as with detached_at): only through a page that shows it.
-- Additive: two nullable columns and an index. Older server versions ignore them (a mark then waits).
ALTER TABLE files ADD COLUMN decide_after TEXT;
ALTER TABLE files ADD COLUMN decide_why TEXT;
CREATE INDEX IF NOT EXISTS files_decide_after ON files(decide_after) WHERE decide_after IS NOT NULL;
