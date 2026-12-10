-- Task Trash (docs/design/task-model.md §6, phase 1). Deleting a task moves it to Trash instead of removing the row:
--   deleted_at    when it was trashed (NULL = live). Every task read filters it out through TASK_VISIBLE (access.ts).
--   deleted_by    who trashed it
--   trash_id      (019) the batch: the trashed task's own id for a task deleted on its own (its subtasks and recurring
--                 history rows carry the same id), or the page / section / notebook id when its page went to Trash.
--   trash_anchor  JSON on the batch's root task: where its line was on its page (box, path, parent task) and the line
--                 itself with its notes, so a restore puts the line back. NULL when it had no line.
-- Additive only: existing rows keep deleted_at NULL, so every existing task stays as it is.
ALTER TABLE tasks ADD COLUMN deleted_at TEXT;
ALTER TABLE tasks ADD COLUMN deleted_by TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE tasks ADD COLUMN trash_anchor TEXT;
CREATE INDEX IF NOT EXISTS tasks_live ON tasks(workspace_id, status) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS tasks_trashed ON tasks(workspace_id) WHERE deleted_at IS NOT NULL;
