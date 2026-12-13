-- Postgres twin of server/migrations/038-drop-task-views.sql (same number and name).
-- Saved task views above workspaces, step 2 (docs/rewrite/tasks-workspaces-calendar.md §3): 037 copied every
-- task_views row into saved_task_views and left the old table read-only so an app rollback to before 037 still found
-- its views. Nothing has read or written task_views since 037, so it goes now, before 2.0. After this an app image
-- older than 037 can't start on this database; roll back to 037 or later.
DROP INDEX IF EXISTS task_views_workspace;
DROP TABLE IF EXISTS task_views;
