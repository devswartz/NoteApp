-- Postgres twin of server/migrations/044-core-account-deletions.sql (same number and name; column names and order
-- exactly as in SQLite; types as in 034-baseline.sql).
-- Core account erasure (docs/design/core-account-erasure.md; core account contract v0.10 §1.2, §2.5, T6): one row per
-- core deletion task, keyed by the core's deletion id. See the SQLite file for the status and column meanings.
CREATE TABLE IF NOT EXISTS core_account_deletions (
  deletion_id text COLLATE "C" PRIMARY KEY,
  sub text COLLATE "C",
  status text COLLATE "C" NOT NULL CHECK (status IN ('open', 'erased', 'confirmed', 'closed', 'failed')),
  result text COLLATE "C" CHECK (result IN ('erased', 'no_data')),
  counts text COLLATE "C",
  deleted_at text COLLATE "C",
  erase_by text COLLATE "C",
  source text COLLATE "C" NOT NULL,
  attempts bigint NOT NULL DEFAULT 0,
  next_attempt_at text COLLATE "C",
  last_error text COLLATE "C",
  received_at text COLLATE "C" NOT NULL,
  erased_at text COLLATE "C",
  confirmed_at text COLLATE "C"
);
CREATE INDEX IF NOT EXISTS core_account_deletions_due ON core_account_deletions(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS core_account_deletions_sub ON core_account_deletions(sub);
