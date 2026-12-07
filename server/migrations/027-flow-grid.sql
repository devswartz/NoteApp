-- Snap to grid for a Flow graph: shared by everyone who opens it (a layout setting, like group_direction).
ALTER TABLE flow_graphs ADD COLUMN snap_to_grid INTEGER NOT NULL DEFAULT 0 CHECK (snap_to_grid IN (0,1));
ALTER TABLE flow_graphs ADD COLUMN grid_size INTEGER NOT NULL DEFAULT 16 CHECK (grid_size IN (8,16,24,32));
