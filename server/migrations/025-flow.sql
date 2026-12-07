-- Notivelo Flow (docs/flow/DESIGN.md): architecture maps inside a workspace. Four new tables, nothing existing changes.
-- Everything cascades from the workspace, so workspace and account deletion need no new code.
-- Layout (positions a person dragged) is kept apart from the semantic graph: layout writes bump only layout_version.
CREATE TABLE flow_graphs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  layout_version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX flow_graphs_workspace ON flow_graphs(workspace_id);

CREATE TABLE flow_nodes (
  id TEXT PRIMARY KEY,
  graph_id TEXT NOT NULL REFERENCES flow_graphs(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL CHECK (type IN ('application','database','service','module','process','data_entity','custom')),
  custom_type TEXT,
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','in_development','implemented','deprecated')),
  metadata TEXT NOT NULL DEFAULT '{}',
  links TEXT NOT NULL DEFAULT '[]',
  parent_id TEXT REFERENCES flow_nodes(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX flow_nodes_graph ON flow_nodes(graph_id);
CREATE INDEX flow_nodes_parent ON flow_nodes(parent_id);

-- Several edges between the same two nodes are allowed (no unique constraint).
CREATE TABLE flow_edges (
  id TEXT PRIMARY KEY,
  graph_id TEXT NOT NULL REFERENCES flow_graphs(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES flow_nodes(id) ON DELETE CASCADE,
  target_id TEXT NOT NULL REFERENCES flow_nodes(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('reads','writes','exports','imports','depends_on','contains','communicates_with','custom')),
  custom_type TEXT,
  label TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  metadata TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','in_development','implemented','deprecated')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX flow_edges_graph ON flow_edges(graph_id);
CREATE INDEX flow_edges_source ON flow_edges(source_id);
CREATE INDEX flow_edges_target ON flow_edges(target_id);

CREATE TABLE flow_layout (
  graph_id TEXT NOT NULL REFERENCES flow_graphs(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL REFERENCES flow_nodes(id) ON DELETE CASCADE,
  x REAL NOT NULL,
  y REAL NOT NULL,
  style TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (graph_id, node_id)
);
