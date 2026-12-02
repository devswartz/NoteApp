-- Change feed (M7, docs/rewrite/status/notes/m7-server.md): which tree and task records changed, and at which
-- position, so a client holding a cursor can ask GET /api/workspaces/:id/changes?since=<cursor> for what it missed.
-- One row per record, updated in place (a "last modified" index, not a history), holding no titles or content:
-- the endpoint reads the current record and applies today's permission and lock rules when it answers.
--
-- Entries are written by triggers, in the same transaction as the write, so no write path (routes, the AI
-- connector, imports, trash, account deletion, foreign-key side effects) can forget one. Triggers never fail a
-- write: when the record's workspace can't be found (a cascade from a deleted parent) they write nothing.

-- The position counter: one for the whole server, so cursors are comparable across workspaces and a
-- position is never handed out twice. `floor`: cursors below it can't be served (tombstones were pruned).
-- `epoch`: random; a cursor from another epoch (another database) is refused.
CREATE TABLE feed_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  seq INTEGER NOT NULL DEFAULT 0,
  floor INTEGER NOT NULL DEFAULT 0,
  epoch TEXT NOT NULL
);
INSERT INTO feed_meta (id, seq, floor, epoch) VALUES (1, 0, 0, lower(hex(randomblob(8))));

-- kind: notebook | section | page | task | access ('access' has entity_id '*': who may see what changed, so
-- clients reading past it do a full refetch). gone = 1: deleted or in the Trash. audience: when set, only that
-- user is told about a deleted record (a locked page, or a task on one).
CREATE TABLE changes (
  workspace_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  gone INTEGER NOT NULL DEFAULT 0,
  audience TEXT,
  changed_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, kind, entity_id)
) WITHOUT ROWID;
CREATE INDEX changes_seq ON changes (workspace_id, seq);
CREATE INDEX changes_gone ON changes (changed_at) WHERE gone = 1;

-- ───────── notebooks ─────────

CREATE TRIGGER feed_notebooks_insert AFTER INSERT ON notebooks BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO changes (workspace_id, kind, entity_id, seq, gone, audience, changed_at)
    SELECT ws, 'notebook', NEW.id, (SELECT seq FROM feed_meta WHERE id = 1), NEW.deleted_at IS NOT NULL, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM (SELECT (SELECT w.id FROM workspaces w WHERE w.id = NEW.workspace_id) AS ws) WHERE ws IS NOT NULL
    ON CONFLICT (workspace_id, kind, entity_id) DO UPDATE SET seq = excluded.seq, gone = excluded.gone, audience = excluded.audience, changed_at = excluded.changed_at;
END;

CREATE TRIGGER feed_notebooks_update AFTER UPDATE ON notebooks BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO changes (workspace_id, kind, entity_id, seq, gone, audience, changed_at)
    SELECT ws, 'notebook', NEW.id, (SELECT seq FROM feed_meta WHERE id = 1), NEW.deleted_at IS NOT NULL, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM (SELECT (SELECT w.id FROM workspaces w WHERE w.id = NEW.workspace_id) AS ws) WHERE ws IS NOT NULL
    ON CONFLICT (workspace_id, kind, entity_id) DO UPDATE SET seq = excluded.seq, gone = excluded.gone, audience = excluded.audience, changed_at = excluded.changed_at;
END;

CREATE TRIGGER feed_notebooks_delete AFTER DELETE ON notebooks BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO changes (workspace_id, kind, entity_id, seq, gone, audience, changed_at)
    SELECT ws, 'notebook', OLD.id, (SELECT seq FROM feed_meta WHERE id = 1), 1, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM (SELECT (SELECT w.id FROM workspaces w WHERE w.id = OLD.workspace_id) AS ws) WHERE ws IS NOT NULL
    ON CONFLICT (workspace_id, kind, entity_id) DO UPDATE SET seq = excluded.seq, gone = excluded.gone, audience = excluded.audience, changed_at = excluded.changed_at;
END;

-- Made private or shared: who can see its sections, pages and tasks changed.
CREATE TRIGGER feed_notebooks_visibility AFTER UPDATE OF visibility ON notebooks WHEN OLD.visibility IS NOT NEW.visibility BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO changes (workspace_id, kind, entity_id, seq, gone, audience, changed_at)
    SELECT ws, 'access', '*', (SELECT seq FROM feed_meta WHERE id = 1), 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM (SELECT (SELECT w.id FROM workspaces w WHERE w.id = NEW.workspace_id) AS ws) WHERE ws IS NOT NULL
    ON CONFLICT (workspace_id, kind, entity_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
END;

-- ───────── sections ─────────

CREATE TRIGGER feed_sections_insert AFTER INSERT ON sections BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO changes (workspace_id, kind, entity_id, seq, gone, audience, changed_at)
    SELECT ws, 'section', NEW.id, (SELECT seq FROM feed_meta WHERE id = 1), NEW.deleted_at IS NOT NULL, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM (SELECT (SELECT w.id FROM notebooks n JOIN workspaces w ON w.id = n.workspace_id WHERE n.id = NEW.notebook_id) AS ws) WHERE ws IS NOT NULL
    ON CONFLICT (workspace_id, kind, entity_id) DO UPDATE SET seq = excluded.seq, gone = excluded.gone, audience = excluded.audience, changed_at = excluded.changed_at;
END;

CREATE TRIGGER feed_sections_update AFTER UPDATE ON sections BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO changes (workspace_id, kind, entity_id, seq, gone, audience, changed_at)
    SELECT ws, 'section', NEW.id, (SELECT seq FROM feed_meta WHERE id = 1), NEW.deleted_at IS NOT NULL, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM (SELECT (SELECT w.id FROM notebooks n JOIN workspaces w ON w.id = n.workspace_id WHERE n.id = NEW.notebook_id) AS ws) WHERE ws IS NOT NULL
    ON CONFLICT (workspace_id, kind, entity_id) DO UPDATE SET seq = excluded.seq, gone = excluded.gone, audience = excluded.audience, changed_at = excluded.changed_at;
END;

CREATE TRIGGER feed_sections_delete AFTER DELETE ON sections BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO changes (workspace_id, kind, entity_id, seq, gone, audience, changed_at)
    SELECT ws, 'section', OLD.id, (SELECT seq FROM feed_meta WHERE id = 1), 1, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM (SELECT (SELECT w.id FROM notebooks n JOIN workspaces w ON w.id = n.workspace_id WHERE n.id = OLD.notebook_id) AS ws) WHERE ws IS NOT NULL
    ON CONFLICT (workspace_id, kind, entity_id) DO UPDATE SET seq = excluded.seq, gone = excluded.gone, audience = excluded.audience, changed_at = excluded.changed_at;
END;

-- Moved into another notebook where one of the two is private: its pages may have appeared or disappeared for people.
CREATE TRIGGER feed_sections_move_access AFTER UPDATE OF notebook_id ON sections
  WHEN OLD.notebook_id IS NOT NEW.notebook_id
    AND EXISTS (SELECT 1 FROM notebooks n WHERE n.id IN (OLD.notebook_id, NEW.notebook_id) AND n.visibility = 'private')
BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO changes (workspace_id, kind, entity_id, seq, gone, audience, changed_at)
    SELECT ws, 'access', '*', (SELECT seq FROM feed_meta WHERE id = 1), 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM (SELECT (SELECT w.id FROM notebooks n JOIN workspaces w ON w.id = n.workspace_id WHERE n.id = NEW.notebook_id) AS ws) WHERE ws IS NOT NULL
    ON CONFLICT (workspace_id, kind, entity_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
END;

-- ───────── pages (meta only: content is synced by the collab socket) ─────────

CREATE TRIGGER feed_pages_insert AFTER INSERT ON pages BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO changes (workspace_id, kind, entity_id, seq, gone, audience, changed_at)
    SELECT ws, 'page', NEW.id, (SELECT seq FROM feed_meta WHERE id = 1), NEW.deleted_at IS NOT NULL, NEW.locked_by, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM (SELECT (SELECT w.id FROM sections s JOIN notebooks n ON n.id = s.notebook_id JOIN workspaces w ON w.id = n.workspace_id WHERE s.id = NEW.section_id) AS ws) WHERE ws IS NOT NULL
    ON CONFLICT (workspace_id, kind, entity_id) DO UPDATE SET seq = excluded.seq, gone = excluded.gone, audience = excluded.audience, changed_at = excluded.changed_at;
END;

-- Not `text`, `ydoc` or FTS-only writes on their own: a content save also sets updated_at, which is listed.
CREATE TRIGGER feed_pages_update AFTER UPDATE OF title, icon, kind, section_id, position, deleted_at, locked_by, updated_at, updated_by ON pages BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO changes (workspace_id, kind, entity_id, seq, gone, audience, changed_at)
    SELECT ws, 'page', NEW.id, (SELECT seq FROM feed_meta WHERE id = 1), NEW.deleted_at IS NOT NULL, NEW.locked_by, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM (SELECT (SELECT w.id FROM sections s JOIN notebooks n ON n.id = s.notebook_id JOIN workspaces w ON w.id = n.workspace_id WHERE s.id = NEW.section_id) AS ws) WHERE ws IS NOT NULL
    ON CONFLICT (workspace_id, kind, entity_id) DO UPDATE SET seq = excluded.seq, gone = excluded.gone, audience = excluded.audience, changed_at = excluded.changed_at;
END;

CREATE TRIGGER feed_pages_delete AFTER DELETE ON pages BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO changes (workspace_id, kind, entity_id, seq, gone, audience, changed_at)
    SELECT ws, 'page', OLD.id, (SELECT seq FROM feed_meta WHERE id = 1), 1, OLD.locked_by, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM (SELECT (SELECT w.id FROM sections s JOIN notebooks n ON n.id = s.notebook_id JOIN workspaces w ON w.id = n.workspace_id WHERE s.id = OLD.section_id) AS ws) WHERE ws IS NOT NULL
    ON CONFLICT (workspace_id, kind, entity_id) DO UPDATE SET seq = excluded.seq, gone = excluded.gone, audience = excluded.audience, changed_at = excluded.changed_at;
END;

-- Locked or unlocked: its tasks read differently now (redacted, or gone for everyone else), though no task row changed.
-- Touching them fires their own trigger below.
CREATE TRIGGER feed_pages_lock_tasks AFTER UPDATE OF locked_by ON pages WHEN OLD.locked_by IS NOT NEW.locked_by BEGIN
  UPDATE tasks SET updated_at = updated_at WHERE page_id = NEW.id;
END;

-- Moved into another notebook where one of the two is private.
CREATE TRIGGER feed_pages_move_access AFTER UPDATE OF section_id ON pages
  WHEN (SELECT notebook_id FROM sections WHERE id = OLD.section_id) IS NOT (SELECT notebook_id FROM sections WHERE id = NEW.section_id)
    AND EXISTS (SELECT 1 FROM sections s JOIN notebooks n ON n.id = s.notebook_id WHERE s.id IN (OLD.section_id, NEW.section_id) AND n.visibility = 'private')
BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO changes (workspace_id, kind, entity_id, seq, gone, audience, changed_at)
    SELECT ws, 'access', '*', (SELECT seq FROM feed_meta WHERE id = 1), 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM (SELECT (SELECT w.id FROM sections s JOIN notebooks n ON n.id = s.notebook_id JOIN workspaces w ON w.id = n.workspace_id WHERE s.id = NEW.section_id) AS ws) WHERE ws IS NOT NULL
    ON CONFLICT (workspace_id, kind, entity_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
END;

-- ───────── tasks (and their tags) ─────────

CREATE TRIGGER feed_tasks_insert AFTER INSERT ON tasks BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO changes (workspace_id, kind, entity_id, seq, gone, audience, changed_at)
    SELECT ws, 'task', NEW.id, (SELECT seq FROM feed_meta WHERE id = 1), 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM (SELECT (SELECT w.id FROM workspaces w WHERE w.id = NEW.workspace_id) AS ws) WHERE ws IS NOT NULL
    ON CONFLICT (workspace_id, kind, entity_id) DO UPDATE SET seq = excluded.seq, gone = excluded.gone, audience = excluded.audience, changed_at = excluded.changed_at;
END;

CREATE TRIGGER feed_tasks_update AFTER UPDATE ON tasks BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO changes (workspace_id, kind, entity_id, seq, gone, audience, changed_at)
    SELECT ws, 'task', NEW.id, (SELECT seq FROM feed_meta WHERE id = 1), 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM (SELECT (SELECT w.id FROM workspaces w WHERE w.id = NEW.workspace_id) AS ws) WHERE ws IS NOT NULL
    ON CONFLICT (workspace_id, kind, entity_id) DO UPDATE SET seq = excluded.seq, gone = excluded.gone, audience = excluded.audience, changed_at = excluded.changed_at;
END;

CREATE TRIGGER feed_tasks_delete AFTER DELETE ON tasks BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO changes (workspace_id, kind, entity_id, seq, gone, audience, changed_at)
    SELECT ws, 'task', OLD.id, (SELECT seq FROM feed_meta WHERE id = 1), 1,
      (SELECT p.locked_by FROM pages p WHERE p.id = OLD.page_id), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM (SELECT (SELECT w.id FROM workspaces w WHERE w.id = OLD.workspace_id) AS ws) WHERE ws IS NOT NULL
    ON CONFLICT (workspace_id, kind, entity_id) DO UPDATE SET seq = excluded.seq, gone = excluded.gone, audience = excluded.audience, changed_at = excluded.changed_at;
END;

-- A tag added to or taken off a task is a change to the task (its tagIds). Also fires when a tag is deleted.
CREATE TRIGGER feed_task_tags_insert AFTER INSERT ON task_tags BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO changes (workspace_id, kind, entity_id, seq, gone, audience, changed_at)
    SELECT ws, 'task', NEW.task_id, (SELECT seq FROM feed_meta WHERE id = 1), 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM (SELECT (SELECT w.id FROM tasks t JOIN workspaces w ON w.id = t.workspace_id WHERE t.id = NEW.task_id) AS ws) WHERE ws IS NOT NULL
    ON CONFLICT (workspace_id, kind, entity_id) DO UPDATE SET seq = excluded.seq, gone = excluded.gone, audience = excluded.audience, changed_at = excluded.changed_at;
END;

CREATE TRIGGER feed_task_tags_delete AFTER DELETE ON task_tags BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO changes (workspace_id, kind, entity_id, seq, gone, audience, changed_at)
    SELECT ws, 'task', OLD.task_id, (SELECT seq FROM feed_meta WHERE id = 1), 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM (SELECT (SELECT w.id FROM tasks t JOIN workspaces w ON w.id = t.workspace_id WHERE t.id = OLD.task_id) AS ws) WHERE ws IS NOT NULL
    ON CONFLICT (workspace_id, kind, entity_id) DO UPDATE SET seq = excluded.seq, gone = excluded.gone, audience = excluded.audience, changed_at = excluded.changed_at;
END;

-- ───────── who may see what: rare, so clients answer with a full refetch ─────────

CREATE TRIGGER feed_notebook_shares_insert AFTER INSERT ON notebook_shares BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO changes (workspace_id, kind, entity_id, seq, gone, audience, changed_at)
    SELECT ws, 'access', '*', (SELECT seq FROM feed_meta WHERE id = 1), 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM (SELECT (SELECT w.id FROM notebooks n JOIN workspaces w ON w.id = n.workspace_id WHERE n.id = NEW.notebook_id) AS ws) WHERE ws IS NOT NULL
    ON CONFLICT (workspace_id, kind, entity_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
END;

CREATE TRIGGER feed_notebook_shares_delete AFTER DELETE ON notebook_shares BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO changes (workspace_id, kind, entity_id, seq, gone, audience, changed_at)
    SELECT ws, 'access', '*', (SELECT seq FROM feed_meta WHERE id = 1), 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM (SELECT (SELECT w.id FROM notebooks n JOIN workspaces w ON w.id = n.workspace_id WHERE n.id = OLD.notebook_id) AS ws) WHERE ws IS NOT NULL
    ON CONFLICT (workspace_id, kind, entity_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
END;

-- A page share also lets a member see the tasks on that page (TASK_VISIBLE).
CREATE TRIGGER feed_page_shares_insert AFTER INSERT ON page_shares BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO changes (workspace_id, kind, entity_id, seq, gone, audience, changed_at)
    SELECT ws, 'access', '*', (SELECT seq FROM feed_meta WHERE id = 1), 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM (SELECT (SELECT w.id FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id JOIN workspaces w ON w.id = n.workspace_id WHERE p.id = NEW.page_id) AS ws) WHERE ws IS NOT NULL
    ON CONFLICT (workspace_id, kind, entity_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
END;

CREATE TRIGGER feed_page_shares_delete AFTER DELETE ON page_shares BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO changes (workspace_id, kind, entity_id, seq, gone, audience, changed_at)
    SELECT ws, 'access', '*', (SELECT seq FROM feed_meta WHERE id = 1), 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM (SELECT (SELECT w.id FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id JOIN workspaces w ON w.id = n.workspace_id WHERE p.id = OLD.page_id) AS ws) WHERE ws IS NOT NULL
    ON CONFLICT (workspace_id, kind, entity_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
END;

-- Someone left or was removed: tasks they created or were assigned may be reassigned or hidden.
CREATE TRIGGER feed_members_delete AFTER DELETE ON workspace_members BEGIN
  UPDATE feed_meta SET seq = seq + 1 WHERE id = 1;
  INSERT INTO changes (workspace_id, kind, entity_id, seq, gone, audience, changed_at)
    SELECT ws, 'access', '*', (SELECT seq FROM feed_meta WHERE id = 1), 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM (SELECT (SELECT w.id FROM workspaces w WHERE w.id = OLD.workspace_id) AS ws) WHERE ws IS NOT NULL
    ON CONFLICT (workspace_id, kind, entity_id) DO UPDATE SET seq = excluded.seq, changed_at = excluded.changed_at;
END;

-- A deleted workspace takes its feed with it (clients get 404 and forget it).
CREATE TRIGGER feed_workspaces_delete AFTER DELETE ON workspaces BEGIN
  DELETE FROM changes WHERE workspace_id = OLD.id;
END;
