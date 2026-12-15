-- Core account erasure (docs/design/core-account-erasure.md; core account contract v0.10 §1.2, §2.5, T6). The core
-- sends `account.deleted` (and lists the same work at GET /v1/deletions?status=open): Notivelo erases what it holds for
-- the `sub`, then confirms with POST /v1/accounts/{sub}/deletions/{id}/confirm. One row per deletion task, keyed by
-- the core's deletion id, so a repeated webhook or poll entry is the same task (idempotent), and a crash between the
-- erasure and the confirm resumes at the confirm with the stored body (the core answers a replay the same way).
--
--   status   open      received, not erased yet (or erasure failed and will be retried)
--            erased    erasure committed (same transaction as this status); confirm pending / being retried
--            confirmed the core answered 200; `sub` is cleared
--            closed    the core answered 409 deletion_not_open (terminal, never retried); `sub` is cleared
--            failed    the core refused the confirm for good (404 not ours, 400/422); an alert was raised; `sub` kept
--   result   erased | no_data (the confirm body's `result`); counts: the confirm body's counts (JSON, ints only)
-- No former_member_ids are stored (the contract forbids keeping a sub -> former-member mapping). Additive.
CREATE TABLE IF NOT EXISTS core_account_deletions (
  deletion_id TEXT PRIMARY KEY,
  sub TEXT,
  status TEXT NOT NULL CHECK (status IN ('open', 'erased', 'confirmed', 'closed', 'failed')),
  result TEXT CHECK (result IN ('erased', 'no_data')),
  counts TEXT,
  deleted_at TEXT,
  erase_by TEXT,
  source TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  last_error TEXT,
  received_at TEXT NOT NULL,
  erased_at TEXT,
  confirmed_at TEXT
);
CREATE INDEX IF NOT EXISTS core_account_deletions_due ON core_account_deletions(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS core_account_deletions_sub ON core_account_deletions(sub);
