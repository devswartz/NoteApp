-- Postgres twin of server/migrations/047-user-display-prefs.sql (same number and name; column names and order
-- exactly as in SQLite; types as in 034-baseline.sql). Language and display preferences, NULL = follow the device.
ALTER TABLE users ADD COLUMN IF NOT EXISTS locale text COLLATE "C";
ALTER TABLE users ADD COLUMN IF NOT EXISTS first_day_of_week integer CHECK (first_day_of_week IS NULL OR first_day_of_week BETWEEN 0 AND 6);
ALTER TABLE users ADD COLUMN IF NOT EXISTS time_format text COLLATE "C" CHECK (time_format IS NULL OR time_format IN ('12', '24'));
