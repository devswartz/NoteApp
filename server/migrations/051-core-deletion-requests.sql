-- Requests to delete an account that the account service told us about (docs/design/shared-account-delete.md,
-- "Deletion requests on record"). The service sends `account.deletion_requested` when a person asks for their account
-- to be deleted and `account.deletion_cancelled` when they take that back; the account is only deleted later
-- (`account.deleted`, migration 044). This table only remembers the request: nothing reads it to delete anything.
-- Rows are written only while SHARED_SPACE_WARNING=record; with the switch off (the default) the table stays empty.
--
--   deletion_id      the service's id of the request (a new request after a cancel has a new id)
--   sub              the person. A personal identifier: the erasure removes the row (purgeSub)
--   account_version  the event's account_version; the service only raises it, so an account event at or below the
--                    highest one stored for the person is an old one. NULL when the row came from an account read
--   requested_at     from the event; NULL when a cancel or an account read made the row
--   planned_at       the service's final_at: the day it plans to delete. It can move, and it can lie in the past while
--                    the account still exists (a hold, a failed erasure): it never closes the row by itself
--   status           pending    the request stands as far as we know
--                    cancelled  the person took it back (also written when the cancel arrives before the request,
--                               so that the late request changes nothing)
--                    ended      a later request of the same person replaced it, or an account read named another
--                               request or said none is open
--   source           what made the row: webhook | poll (an account read)
--   closed_at        when the row left `pending`; cancelled and ended rows are deleted 90 days after it.
--                    A pending row is never pruned
--   checked_at, check_error   the last account read for this row and why it failed, if it did
-- Additive: one new table. Older server versions ignore it.
CREATE TABLE IF NOT EXISTS core_deletion_requests (
  deletion_id TEXT PRIMARY KEY,
  sub TEXT NOT NULL,
  account_version INTEGER,
  requested_at TEXT,
  planned_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'cancelled', 'ended')),
  source TEXT NOT NULL,
  received_at TEXT NOT NULL,
  closed_at TEXT,
  checked_at TEXT,
  check_error TEXT
);
CREATE INDEX IF NOT EXISTS core_deletion_requests_sub ON core_deletion_requests(sub);
-- One person never has two pending requests.
CREATE UNIQUE INDEX IF NOT EXISTS core_deletion_requests_one_pending ON core_deletion_requests(sub) WHERE status = 'pending';
