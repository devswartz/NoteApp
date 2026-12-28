-- "Delete forever" also removes a page's files (docs/design/delete-forever-files.md).
--   detached_at  when the page a file was attached to was deleted forever and the file was KEPT because something else
--                still used it. NULL for every other file, including every file orphaned before this feature: only
--                files with this mark can be removed later, when the last page that used them is deleted forever.
-- Additive: nothing is deleted or rewritten.
ALTER TABLE files ADD COLUMN detached_at TEXT;
