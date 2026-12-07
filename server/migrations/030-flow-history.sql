-- Notivelo Flow graph history (server/flow/history.ts): every change to a graph (nodes, relationships, batches,
-- layout, arrange/auto layout, card sizes, grid, name) records a revision holding the graph's state after it
-- (gzipped JSON: nodes, relationships, positions and sizes, grid). Undo, redo and "restore this revision" put a
-- revision's state back and record that as a new revision: history is never rewound or rewritten.
-- Kept per graph: the last 100 revisions, and any younger than 30 days, within a size cap (pruned on write).
-- Additive and idempotent: one new table, nothing existing changes.
CREATE TABLE IF NOT EXISTS flow_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  graph_id TEXT NOT NULL REFERENCES flow_graphs(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  -- 'user' (the web or desktop app, the REST API) or 'agent' (the AI connector: client_name says which app)
  actor_kind TEXT NOT NULL DEFAULT 'user',
  client_name TEXT,
  -- base (state when history began) | created | edit | batch | layout | arrange | graph | undo | redo | restore
  kind TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  -- undo / redo / restore: the revision acted on
  target_id INTEGER,
  version INTEGER NOT NULL DEFAULT 0,
  layout_version INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  snapshot BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS flow_revisions_graph ON flow_revisions(graph_id, id);
