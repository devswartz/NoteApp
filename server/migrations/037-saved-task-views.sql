-- Saved task views above workspaces (docs/rewrite/tasks-workspaces-calendar.md §2-§3). A view belongs to its owner,
-- not to a workspace; its workspace scope is 'all' of the owner's workspaces or the picked ones (join table, so a
-- deleted workspace drops out by cascade). A shared view is the same row with shared_workspace_id set (scope = that
-- workspace). task_views is copied, then left in place read-only (nothing writes it after 037) so an app rollback
-- still finds its views; a later migration drops it. Idempotent: IF NOT EXISTS and ON CONFLICT DO NOTHING.

CREATE TABLE IF NOT EXISTS saved_task_views (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  shared_workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  workspace_scope TEXT NOT NULL DEFAULT 'all' CHECK (workspace_scope IN ('all', 'picked')),
  presentation TEXT NOT NULL DEFAULT 'list' CHECK (presentation IN ('list', 'calendar')),
  calendar_mode TEXT CHECK (calendar_mode IN ('week', 'month')),
  name TEXT NOT NULL,
  query TEXT NOT NULL,
  position REAL NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS saved_task_views_owner ON saved_task_views(owner_id, position);
CREATE INDEX IF NOT EXISTS saved_task_views_shared ON saved_task_views(shared_workspace_id) WHERE shared_workspace_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS saved_task_view_workspaces (
  view_id TEXT NOT NULL REFERENCES saved_task_views(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  PRIMARY KEY (view_id, workspace_id)
);
CREATE INDEX IF NOT EXISTS saved_task_view_workspaces_ws ON saved_task_view_workspaces(workspace_id);

-- Shared views: anchored to their workspace, position kept.
INSERT INTO saved_task_views (id, owner_id, shared_workspace_id, workspace_scope, presentation, calendar_mode, name, query, position, created_at, updated_at)
SELECT tv.id, tv.owner_id, tv.workspace_id, 'picked',
  CASE WHEN json_extract(tv.query, '$.layout') = 'calendar' THEN 'calendar' ELSE 'list' END,
  NULL, tv.name, json_remove(tv.query, '$.filters.workspaces', '$.layout'), tv.position, tv.created_at, tv.created_at
FROM task_views tv
WHERE tv.shared = 1
ON CONFLICT(id) DO NOTHING;

-- Personal views: filters.workspaces [] = all; a list = picked (join rows below); none (legacy) = picked [workspace_id].
-- Positions from different workspaces collide, so they are renumbered per owner (workspace age, old position, id).
INSERT INTO saved_task_views (id, owner_id, shared_workspace_id, workspace_scope, presentation, calendar_mode, name, query, position, created_at, updated_at)
SELECT tv.id, tv.owner_id, NULL,
  CASE WHEN json_type(tv.query, '$.filters.workspaces') IS NOT 'array' THEN 'picked'
       WHEN json_array_length(tv.query, '$.filters.workspaces') = 0 THEN 'all'
       ELSE 'picked' END,
  CASE WHEN json_extract(tv.query, '$.layout') = 'calendar' THEN 'calendar' ELSE 'list' END,
  NULL, tv.name, json_remove(tv.query, '$.filters.workspaces', '$.layout'),
  ROW_NUMBER() OVER (PARTITION BY tv.owner_id ORDER BY w.created_at, tv.position, tv.id),
  tv.created_at, tv.created_at
FROM task_views tv JOIN workspaces w ON w.id = tv.workspace_id
WHERE tv.shared = 0
ON CONFLICT(id) DO NOTHING;

-- Picks that still exist as workspaces the owner belongs to (only for copies nobody has changed since).
INSERT INTO saved_task_view_workspaces (view_id, workspace_id)
SELECT tv.id, j.value
FROM task_views tv JOIN saved_task_views s ON s.id = tv.id, json_each(tv.query, '$.filters.workspaces') j
WHERE tv.shared = 0 AND s.shared_workspace_id IS NULL AND s.workspace_scope = 'picked' AND s.updated_at = s.created_at
  AND json_type(tv.query, '$.filters.workspaces') = 'array' AND j.type = 'text'
  AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = j.value AND m.user_id = tv.owner_id)
ON CONFLICT DO NOTHING;

-- Legacy views, and views none of whose picks survive: the workspace they were saved in, so none ends up empty.
INSERT INTO saved_task_view_workspaces (view_id, workspace_id)
SELECT tv.id, tv.workspace_id
FROM task_views tv JOIN saved_task_views s ON s.id = tv.id
WHERE tv.shared = 0 AND s.shared_workspace_id IS NULL AND s.workspace_scope = 'picked' AND s.updated_at = s.created_at
  AND NOT EXISTS (SELECT 1 FROM saved_task_view_workspaces x WHERE x.view_id = tv.id)
ON CONFLICT DO NOTHING;
