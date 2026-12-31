-- Postgres twin of server/migrations/051-core-deletion-requests.sql (same number and name; column names and order
-- exactly as in SQLite; types as in 034-baseline.sql). One row per request to delete an account that the account
-- service told us about, keyed by the service's id. See the SQLite file for the status and column meanings. Additive.
CREATE TABLE IF NOT EXISTS core_deletion_requests (
  deletion_id text COLLATE "C" PRIMARY KEY,
  sub text COLLATE "C" NOT NULL,
  account_version bigint,
  requested_at text COLLATE "C",
  planned_at text COLLATE "C",
  status text COLLATE "C" NOT NULL CHECK (status IN ('pending', 'cancelled', 'ended')),
  source text COLLATE "C" NOT NULL,
  received_at text COLLATE "C" NOT NULL,
  closed_at text COLLATE "C",
  checked_at text COLLATE "C",
  check_error text COLLATE "C"
);
CREATE INDEX IF NOT EXISTS core_deletion_requests_sub ON core_deletion_requests(sub);
-- One person never has two pending requests.
CREATE UNIQUE INDEX IF NOT EXISTS core_deletion_requests_one_pending ON core_deletion_requests(sub) WHERE status = 'pending';
