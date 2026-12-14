-- Daily active users for GET /api/admin/metrics (docs/api/admin-metrics.md): one row per (UTC day, user), written at
-- most once per user per day on authenticated API requests (server/metrics/activity.ts). No raw events and no user id:
-- user_hash is a SHA-256 of the user id, so a row says nothing about who was active. Pruned after 400 days.
CREATE TABLE IF NOT EXISTS user_activity_days (
  day TEXT NOT NULL,
  user_hash TEXT NOT NULL,
  PRIMARY KEY (day, user_hash)
);
