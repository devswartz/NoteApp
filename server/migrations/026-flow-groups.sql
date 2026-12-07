-- Notivelo Flow groups (docs/flow/DESIGN.md §Groups): named, ordered clusters of nodes ("Interfaces", "Core", "Data").
-- Groups are semantic graph data (agents read and set them; writes bump flow_graphs.version). A node is in at most
-- one group; group_pos orders the members. Where the clusters sit on the canvas stays layout data: flow_layout, plus
-- the direction the groups read in (flow_graphs.group_direction, a layout write).
CREATE TABLE flow_groups (
  id TEXT PRIMARY KEY,
  graph_id TEXT NOT NULL REFERENCES flow_graphs(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX flow_groups_graph ON flow_groups(graph_id);

ALTER TABLE flow_nodes ADD COLUMN group_id TEXT REFERENCES flow_groups(id) ON DELETE SET NULL;
ALTER TABLE flow_nodes ADD COLUMN group_pos INTEGER NOT NULL DEFAULT 0;
CREATE INDEX flow_nodes_group ON flow_nodes(group_id);

ALTER TABLE flow_graphs ADD COLUMN group_direction TEXT NOT NULL DEFAULT 'left_to_right' CHECK (group_direction IN ('left_to_right','top_to_bottom'));
