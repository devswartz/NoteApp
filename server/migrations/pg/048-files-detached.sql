-- Postgres twin of server/migrations/048-files-detached.sql (same number and name; column names and order exactly as
-- in SQLite; types as in 034-baseline.sql). When a file's page was deleted forever and the file was kept because
-- something else still used it; NULL otherwise. Additive.
ALTER TABLE files ADD COLUMN IF NOT EXISTS detached_at text COLLATE "C";
