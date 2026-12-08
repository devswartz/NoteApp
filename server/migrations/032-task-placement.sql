-- Task placement (docs/design/task-model.md §1, §7; phase 2). A task is a row of its own that may be placed on one
-- page: the page document holds its line (a taskRef with the task's notes under it) and stays the truth for where it
-- is; the row caches where.
--   box_id       the canvas box its line is in (the `box:<id>` fragment's id; NULL in a page's legacy `default`
--                fragment, or when it has no line). Kept up to date on every page save (collab.ts) and by the move /
--                attach / detach API (server/taskPlacement.ts). Filled for existing tasks by a data migration
--                (server/dataMigrations.ts, backfillTaskBoxes), which reads pages and never changes them.
--   notes        the notes of a task without a line on a page: the children of its taskRef as ProseMirror JSON
--                (an array of nodes). Set when a task is detached from its page, moved back onto a page when it is
--                attached. NULL while it is placed (its notes are in the page) or when it has none.
--   copied_from  the task a duplicate was made from (POST /tasks/duplicate). Provenance only; no foreign key, so
--                deleting the original changes nothing.
-- data_migrations records data steps that have finished, so a large database isn't re-read on every start. A step
-- that is interrupted (a crash, a deploy) simply runs again: each one is idempotent.
-- Additive only: every existing row keeps its values (the new columns start NULL), so old servers (rollback) and old
-- clients see exactly what they saw before.
ALTER TABLE tasks ADD COLUMN box_id TEXT;
ALTER TABLE tasks ADD COLUMN notes TEXT;
ALTER TABLE tasks ADD COLUMN copied_from TEXT;
CREATE TABLE IF NOT EXISTS data_migrations (name TEXT PRIMARY KEY, done_at TEXT NOT NULL);
