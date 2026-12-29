-- Postgres twin of server/migrations/050-files-decide-after.sql (same number and name; column names and order
-- exactly as in SQLite; types as in 034-baseline.sql). A file whose fate is still owed after its pages, workspace or
-- uploader went: decide_after (when it was marked) and decide_why ('trash', 'expiry', 'deletion'); both NULL
-- otherwise. Additive.
ALTER TABLE files ADD COLUMN IF NOT EXISTS decide_after text COLLATE "C";
ALTER TABLE files ADD COLUMN IF NOT EXISTS decide_why text COLLATE "C";
CREATE INDEX IF NOT EXISTS files_decide_after ON files(decide_after) WHERE decide_after IS NOT NULL;
