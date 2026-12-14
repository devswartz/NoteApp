-- Uploaded-file storage on disk or an S3-compatible bucket (docs/design/file-storage.md).
--
-- files.sha256: the content's SHA-256 (hex). Set: the bytes are the object <S3_PREFIX>sha256/<ab>/<hash> in the
-- configured store, shared by every row with the same hash. NULL: a file stored before this migration, still at
-- $DATA_DIR/files/<id><ext> (scripts/storage-migrate.ts moves those into the store and sets the hash).
ALTER TABLE files ADD COLUMN sha256 TEXT;
CREATE INDEX files_sha256 ON files(sha256) WHERE sha256 IS NOT NULL;

-- One row per stored object: how many files rows use it. Kept exact by the triggers below on every insert, delete
-- (cascades from workspace, template and account deletion included) and re-hash. An object whose refs reach 0 is
-- deleted from the store by the sweep (server/storage/files.ts), unless pinned_until (set while an upload is being
-- committed) is still in the future.
CREATE TABLE file_blobs (
  sha256 TEXT PRIMARY KEY,
  size INTEGER NOT NULL,
  refs INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  pinned_until TEXT
);
CREATE INDEX file_blobs_released ON file_blobs(refs) WHERE refs <= 0;

-- Per-user metering: the logical bytes and number of files each user has uploaded (a deduplicated file counts in
-- full for every uploader; docs/design/file-storage.md explains why). Changed by the triggers below, so it counts
-- from the moment an upload is committed (its files row is written) until that row is deleted.
CREATE TABLE file_usage (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  bytes INTEGER NOT NULL DEFAULT 0,
  files INTEGER NOT NULL DEFAULT 0
);
INSERT INTO file_usage (user_id, bytes, files)
  SELECT created_by, SUM(size), COUNT(*) FROM files WHERE created_by IN (SELECT id FROM users) GROUP BY created_by;

CREATE TRIGGER files_storage_insert AFTER INSERT ON files BEGIN
  INSERT OR IGNORE INTO file_blobs (sha256, size, refs, created_at) SELECT new.sha256, new.size, 0, new.created_at WHERE new.sha256 IS NOT NULL;
  UPDATE file_blobs SET refs = refs + 1 WHERE sha256 = new.sha256;
  INSERT OR IGNORE INTO file_usage (user_id, bytes, files) SELECT new.created_by, 0, 0 WHERE EXISTS (SELECT 1 FROM users WHERE id = new.created_by);
  UPDATE file_usage SET bytes = bytes + new.size, files = files + 1 WHERE user_id = new.created_by;
END;

CREATE TRIGGER files_storage_delete AFTER DELETE ON files BEGIN
  UPDATE file_blobs SET refs = refs - 1 WHERE sha256 = old.sha256;
  UPDATE file_usage SET bytes = bytes - old.size, files = files - 1 WHERE user_id = old.created_by;
END;

CREATE TRIGGER files_storage_rehash AFTER UPDATE OF sha256 ON files WHEN old.sha256 IS NOT new.sha256 BEGIN
  UPDATE file_blobs SET refs = refs - 1 WHERE sha256 = old.sha256;
  INSERT OR IGNORE INTO file_blobs (sha256, size, refs, created_at) SELECT new.sha256, new.size, 0, new.created_at WHERE new.sha256 IS NOT NULL;
  UPDATE file_blobs SET refs = refs + 1 WHERE sha256 = new.sha256;
END;

-- Account deletion hands authorship of what stays to the deleted-user stand-in: the bytes move with it.
CREATE TRIGGER files_storage_owner AFTER UPDATE OF created_by ON files WHEN old.created_by IS NOT new.created_by BEGIN
  UPDATE file_usage SET bytes = bytes - old.size, files = files - 1 WHERE user_id = old.created_by;
  INSERT OR IGNORE INTO file_usage (user_id, bytes, files) SELECT new.created_by, 0, 0 WHERE EXISTS (SELECT 1 FROM users WHERE id = new.created_by);
  UPDATE file_usage SET bytes = bytes + new.size, files = files + 1 WHERE user_id = new.created_by;
END;
