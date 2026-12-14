-- Postgres twin of server/migrations/042-file-storage.sql (same number and name; column names and order exactly as
-- in SQLite). docs/design/file-storage.md.
ALTER TABLE files ADD COLUMN sha256 text COLLATE "C";
CREATE INDEX files_sha256 ON files(sha256) WHERE sha256 IS NOT NULL;

CREATE TABLE file_blobs (
  sha256 text COLLATE "C",
  size bigint NOT NULL,
  refs bigint NOT NULL DEFAULT 0,
  created_at text COLLATE "C" NOT NULL,
  pinned_until text COLLATE "C",
  PRIMARY KEY (sha256)
);
CREATE INDEX file_blobs_released ON file_blobs(refs) WHERE refs <= 0;

CREATE TABLE file_usage (
  user_id text COLLATE "C" REFERENCES users(id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  bytes bigint NOT NULL DEFAULT 0,
  files bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id)
);
INSERT INTO file_usage (user_id, bytes, files)
  SELECT created_by, SUM(size), COUNT(*) FROM files WHERE created_by IN (SELECT id FROM users) GROUP BY created_by;

-- Refcounts and per-user usage, as the four SQLite triggers do (files_storage_update stands for SQLite's rehash and owner).
CREATE FUNCTION trg_files_storage() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP <> 'INSERT' THEN
    IF OLD.sha256 IS NOT NULL AND (TG_OP = 'DELETE' OR OLD.sha256 IS DISTINCT FROM NEW.sha256) THEN
      UPDATE file_blobs SET refs = refs - 1 WHERE sha256 = OLD.sha256;
    END IF;
    IF TG_OP = 'DELETE' OR OLD.created_by IS DISTINCT FROM NEW.created_by THEN
      UPDATE file_usage SET bytes = bytes - OLD.size, files = files - 1 WHERE user_id = OLD.created_by;
    END IF;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    IF NEW.sha256 IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.sha256 IS DISTINCT FROM NEW.sha256) THEN
      INSERT INTO file_blobs (sha256, size, refs, created_at) VALUES (NEW.sha256, NEW.size, 0, NEW.created_at) ON CONFLICT (sha256) DO NOTHING;
      UPDATE file_blobs SET refs = refs + 1 WHERE sha256 = NEW.sha256;
    END IF;
    IF TG_OP = 'INSERT' OR OLD.created_by IS DISTINCT FROM NEW.created_by THEN
      INSERT INTO file_usage (user_id, bytes, files) SELECT NEW.created_by, 0, 0 WHERE EXISTS (SELECT 1 FROM users WHERE id = NEW.created_by)
        ON CONFLICT (user_id) DO NOTHING;
      UPDATE file_usage SET bytes = bytes + NEW.size, files = files + 1 WHERE user_id = NEW.created_by;
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER files_storage_insert AFTER INSERT ON files FOR EACH ROW EXECUTE FUNCTION trg_files_storage();
CREATE TRIGGER files_storage_delete AFTER DELETE ON files FOR EACH ROW EXECUTE FUNCTION trg_files_storage();
-- One UPDATE trigger for both columns (two would each run the whole function when an UPDATE changes both).
CREATE TRIGGER files_storage_update AFTER UPDATE OF sha256, created_by ON files FOR EACH ROW
  WHEN (OLD.sha256 IS DISTINCT FROM NEW.sha256 OR OLD.created_by IS DISTINCT FROM NEW.created_by) EXECUTE FUNCTION trg_files_storage();
