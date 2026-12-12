-- Postgres twin of server/migrations/037-saved-task-views.sql (same number and name; types as in 034-baseline.sql,
-- column names and order exactly as in SQLite). Saved task views above workspaces
-- (docs/rewrite/tasks-workspaces-calendar.md §2-§3): create, then copy every task_views row. task_views stays.

CREATE TABLE IF NOT EXISTS saved_task_views (
  id text COLLATE "C" PRIMARY KEY,
  owner_id text COLLATE "C" NOT NULL REFERENCES users(id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  shared_workspace_id text COLLATE "C" REFERENCES workspaces(id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  workspace_scope text COLLATE "C" NOT NULL DEFAULT 'all' CHECK (workspace_scope IN ('all', 'picked')),
  presentation text COLLATE "C" NOT NULL DEFAULT 'list' CHECK (presentation IN ('list', 'calendar')),
  calendar_mode text COLLATE "C" CHECK (calendar_mode IN ('week', 'month')),
  name text COLLATE "C" NOT NULL,
  query text COLLATE "C" NOT NULL,
  position double precision NOT NULL,
  created_at text COLLATE "C" NOT NULL,
  updated_at text COLLATE "C" NOT NULL
);
CREATE INDEX IF NOT EXISTS saved_task_views_owner ON saved_task_views(owner_id, position);
CREATE INDEX IF NOT EXISTS saved_task_views_shared ON saved_task_views(shared_workspace_id) WHERE shared_workspace_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS saved_task_view_workspaces (
  view_id text COLLATE "C" NOT NULL REFERENCES saved_task_views(id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  workspace_id text COLLATE "C" NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  PRIMARY KEY (view_id, workspace_id)
);
CREATE INDEX IF NOT EXISTS saved_task_view_workspaces_ws ON saved_task_view_workspaces(workspace_id);

-- Shared views: anchored to their workspace, position kept.
INSERT INTO saved_task_views (id, owner_id, shared_workspace_id, workspace_scope, presentation, calendar_mode, name, query, position, created_at, updated_at)
SELECT tv.id, tv.owner_id, tv.workspace_id, 'picked',
  CASE WHEN q.j ->> 'layout' = 'calendar' THEN 'calendar' ELSE 'list' END,
  NULL, tv.name, ((q.j #- '{filters,workspaces}') - 'layout')::text, tv.position, tv.created_at, tv.created_at
FROM task_views tv CROSS JOIN LATERAL (SELECT tv.query::jsonb AS j) q
WHERE tv.shared = 1
ON CONFLICT (id) DO NOTHING;

-- Personal views: filters.workspaces [] = all; a list = picked (join rows below); none (legacy) = picked [workspace_id].
-- Positions from different workspaces collide, so they are renumbered per owner (workspace age, old position, id).
INSERT INTO saved_task_views (id, owner_id, shared_workspace_id, workspace_scope, presentation, calendar_mode, name, query, position, created_at, updated_at)
SELECT tv.id, tv.owner_id, NULL,
  CASE WHEN jsonb_typeof(q.j #> '{filters,workspaces}') IS DISTINCT FROM 'array' THEN 'picked'
       WHEN jsonb_array_length(q.j #> '{filters,workspaces}') = 0 THEN 'all'
       ELSE 'picked' END,
  CASE WHEN q.j ->> 'layout' = 'calendar' THEN 'calendar' ELSE 'list' END,
  NULL, tv.name, ((q.j #- '{filters,workspaces}') - 'layout')::text,
  ROW_NUMBER() OVER (PARTITION BY tv.owner_id ORDER BY w.created_at, tv.position, tv.id),
  tv.created_at, tv.created_at
FROM task_views tv JOIN workspaces w ON w.id = tv.workspace_id CROSS JOIN LATERAL (SELECT tv.query::jsonb AS j) q
WHERE tv.shared = 0
ON CONFLICT (id) DO NOTHING;

-- Picks that still exist as workspaces the owner belongs to (only for copies nobody has changed since).
INSERT INTO saved_task_view_workspaces (view_id, workspace_id)
SELECT DISTINCT tv.id, p.ws COLLATE "C"
FROM task_views tv
  JOIN saved_task_views s ON s.id = tv.id
  CROSS JOIN LATERAL (SELECT tv.query::jsonb #> '{filters,workspaces}' AS a) q
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(q.a) = 'array' THEN q.a ELSE '[]'::jsonb END) AS e(v)
  CROSS JOIN LATERAL (SELECT e.v #>> '{}' AS ws) p
WHERE tv.shared = 0 AND s.shared_workspace_id IS NULL AND s.workspace_scope = 'picked' AND s.updated_at = s.created_at
  AND jsonb_typeof(e.v) = 'string'
  AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = p.ws COLLATE "C" AND m.user_id = tv.owner_id)
ON CONFLICT DO NOTHING;

-- Legacy views, and views none of whose picks survive: the workspace they were saved in, so none ends up empty.
INSERT INTO saved_task_view_workspaces (view_id, workspace_id)
SELECT tv.id, tv.workspace_id
FROM task_views tv JOIN saved_task_views s ON s.id = tv.id
WHERE tv.shared = 0 AND s.shared_workspace_id IS NULL AND s.workspace_scope = 'picked' AND s.updated_at = s.created_at
  AND NOT EXISTS (SELECT 1 FROM saved_task_view_workspaces x WHERE x.view_id = tv.id)
ON CONFLICT DO NOTHING;
