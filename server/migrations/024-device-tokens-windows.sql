-- Windows (WNS) push channels. device_tokens.token holds the channel URI for platform 'windows'.
-- SQLite can't alter a CHECK constraint, so the table is rebuilt with the same columns and the platform list widened.
-- Additive: every existing row is copied unchanged. Nothing references device_tokens.
CREATE TABLE device_tokens_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('ios','android','windows')),
  token TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_success_at TEXT
);
INSERT INTO device_tokens_new (id, user_id, platform, token, created_at, last_success_at)
  SELECT id, user_id, platform, token, created_at, last_success_at FROM device_tokens;
DROP TABLE device_tokens;
ALTER TABLE device_tokens_new RENAME TO device_tokens;
CREATE INDEX device_tokens_user ON device_tokens(user_id, platform);
