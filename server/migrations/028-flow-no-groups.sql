-- Notivelo Flow no longer has groups: where cards sit is layout only and nothing is inferred from it. Graphs that had
-- groups keep their look: each grouped node without a stored position gets the x/y the group column layout gave it
-- (columns left to right, or rows when group_direction was top_to_bottom; default card 232x76, gap 36 inside a group,
-- 150 (columns) / 110 (rows) between groups, members centred on the longest group). Then the groups are forgotten.
-- The tables and columns stay (SQLite cannot drop a column that has a foreign key) but nothing reads them.
INSERT OR IGNORE INTO flow_layout (graph_id, node_id, x, y, style)
SELECT m.graph_id, m.id,
  CASE WHEN g.group_direction = 'top_to_bottom'
    THEN CAST(ROUND((mx.longest - cnt.n) * (232 + 36) / 2.0 + (m.j * (232 + 36))) AS INTEGER)
    ELSE (m.gi * (232 + 150)) END,
  CASE WHEN g.group_direction = 'top_to_bottom'
    THEN (m.gi * (76 + 110))
    ELSE CAST(ROUND((mx.longest - cnt.n) * (76 + 36) / 2.0 + (m.j * (76 + 36))) AS INTEGER) END,
  '{}'
FROM (
  SELECT n.graph_id, n.id, n.group_id,
         ROW_NUMBER() OVER (PARTITION BY n.group_id ORDER BY n.group_pos, n.created_at, n.id) - 1 AS j,
         (SELECT COUNT(*) FROM flow_groups g2 WHERE g2.graph_id = n.graph_id
            AND (g2.position < fg.position OR (g2.position = fg.position AND (g2.created_at < fg.created_at OR (g2.created_at = fg.created_at AND g2.id < fg.id))))) AS gi
  FROM flow_nodes n JOIN flow_groups fg ON fg.id = n.group_id
) m
JOIN flow_graphs g ON g.id = m.graph_id
JOIN (SELECT group_id, COUNT(*) AS n FROM flow_nodes WHERE group_id IS NOT NULL GROUP BY group_id) cnt ON cnt.group_id = m.group_id
JOIN (SELECT n2.graph_id, MAX(c.n) AS longest
      FROM flow_nodes n2
      JOIN (SELECT group_id, COUNT(*) AS n FROM flow_nodes WHERE group_id IS NOT NULL GROUP BY group_id) c ON c.group_id = n2.group_id
      GROUP BY n2.graph_id) mx ON mx.graph_id = m.graph_id;

UPDATE flow_graphs SET layout_version = layout_version + 1
 WHERE id IN (SELECT DISTINCT graph_id FROM flow_groups);

UPDATE flow_nodes SET group_id = NULL, group_pos = 0 WHERE group_id IS NOT NULL;
DELETE FROM flow_groups;
