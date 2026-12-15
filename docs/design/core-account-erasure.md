# Core account erasure (`account.deleted` → erase → confirm)

Status: built (branch `casa/4ca7e842-confirm-account-deleted`, 2026-12-15). Server: `server/identity/accountErasure.ts`,
`server/data/accountDeletions/repo.ts`, `server/accounts.ts` (`deleteAccountWith`, option `coreErasure`),
`server/identity/core.ts` (`coreLifecycleRequest`), `server/identity/serviceToken.ts` (a token per scope set),
`server/identity/routes.ts` (`POST /api/core/webhooks`). Migration `044-core-account-deletions` (+ Postgres twin).
Tests: `tests/core-account-erasure.test.ts` (mock core: `tests/fixtures/mockCore.ts` `lifecycle`, `addDeletion`,
`deletionEvent`). Contract: Church Platform core account & entitlements contract v0.10 §1.2, §2.5, T6.

## Why

The core deletes accounts (the person asks at the core, or an operator does) and tells every app with the webhook
`account.deleted`. Each app must erase what it holds about the account within 72 h (`erase_by`) and confirm it. Until
now Notivelo answered `202 ignored` (the type was in neither the inbox's nor the local handler's list): nothing was
stored, erased or confirmed, and the core's deletion stayed open.

## Flow

1. **Receive.** `POST /api/core/webhooks` (signature checked as for every core event), in every
   `WORKSPACE_AUTHORITY` mode: `account.deleted` with `subject` = the sub and `data.deletion_id` is stored as a task
   in `core_account_deletions` (primary key = the deletion id; `deleted_at`, `erase_by` kept, `former_member_ids` and
   `confirm_url` not). New → `202`; a redelivery → `200 {duplicate:true}`; no usable sub or deletion id → `400`; the
   database down → `503` (the core retries). The 2xx means "received", nothing more (contract §2.5).
2. **Safety net.** `GET /v1/deletions?status=open&limit=100&cursor=…` at start-up and every 15 min records any open
   deletion we never heard of (`source = poll`), and re-opens one we hold as confirmed/closed that the core still lists
   open (our confirm's answer was lost): its stored confirm is sent again.
3. **Erase** (the runner: single-flight, on receipt, on a 60 s tick for retries). In one database transaction per
   local account:
   - every local account for the sub (`users.external_sub = sub`, or `users.id = sub` from the v1.1 import) is deleted
     with the normal account deletion (`deleteAccount`), with `coreErasure`: no "ask the core first" block (the account
     is already gone at the core), and workspaces mapped to a core org are never handed over locally: one someone
     else still uses stays (the account's membership goes), one nobody else uses is deleted with its content. Content
     the account wrote in workspaces that stay is attributed to the "Deleted user" stand-in (as for any deletion);
   - everything else about the sub (`purgeSub`): the `core_memberships` mirror rows (and, for the erased personal
     org, everyone's rows of that org), `core_membership_syncs`, `core_revocations`, `bff_sessions` by `core_sub`,
     `workspace_authority_mismatches`, `workspace_members_pre_core`, every `core_webhook_events` row whose subject is
     the sub, and for the erased personal org its processed inbox rows, `core_entitlements` and `core_ignored_orgs`.
     `core_write_log` rows stay as evidence of writes but lose the sub (`target_sub = NULL`). Feed and metrics rows
     keyed by the user id without a foreign key (`feed_access`, `user_activity_days` by hash) go too;
   - the task is marked `erased` with the confirm's `result` and `counts` **in the same transaction**, so a crash never
     confirms an erasure that did not commit and never erases twice.

   File bytes: rows of deleted files go in the transaction; stored objects are removed by the storage sweep
   (`sweepSoon`, then hourly) because nothing references them any more, which is the durable queue the contract asks
   for. Legacy files under `FILES_DIR` are unlinked after the commit (best effort, as for any account deletion).
4. **Confirm.** `POST /v1/accounts/{sub}/deletions/{id}/confirm` (path built from the stored sub and id, never from
   `confirm_url`), header `Idempotency-Key: <deletion id>`, with a `notivelo-core` key token (private_key_jwt) for
   scope `core:accounts.lifecycle` only, cached apart from the directory token. Body:
   - `{"result":"erased","counts":{…},"retained":[]}` when anything was held: `counts` are integers only
     (`accounts_deleted`, `workspaces_deleted`, `notebooks_deleted`, `pages_deleted`, `tasks_deleted`,
     `files_deleted`, `core_records_deleted`); nothing is retained (no legal hold or retention policy applies);
   - `{"result":"no_data"}` when Notivelo held nothing for the sub.

   | answer                          | task      | then                                                          |
   |---------------------------------|-----------|---------------------------------------------------------------|
   | 2xx (incl. `Idempotent-Replayed`) | confirmed | the sub is cleared from the task row                        |
   | 409 `deletion_not_open`         | closed    | terminal, never retried; the sub is cleared                   |
   | 404, 400, 422                   | failed    | terminal; alert `core_deletion_confirm_refused`; sub kept for the operator |
   | network, 5xx, 429, 401, 403     | erased    | retried after 1, 2, 4 … 60 min with the same body; 403 raises `core_deletion_scope_missing` |

   A retry past `erase_by` raises `core_deletion_overdue` on every attempt; from the 4th attempt
   `core_deletion_retrying`. An erasure that throws is retried the same way (status stays `open`).

The lifecycle token may only call `GET /v1/deletions` and the confirm (`assertLifecycleRequest`); the directory token's
write guard (only `POST /v1/orgs`) is unchanged.

## What is kept

`core_account_deletions`: deletion id, status, result, integer counts, timestamps, attempts and the last error; the sub
only while the task is open, erased (awaiting its confirm) or failed. No mapping from the sub to former member ids
(contract: forbidden).

## Operating it

- `GET /api/admin/workspace-authority` shows `accountDeletions` (counts per status, no subs).
- `CORE_ACCOUNT_ERASURE=off` holds every task open (receipt and poll still record them) until it is unset.
- The scope `core:accounts.lifecycle` must be granted to `notivelo-core` at the core (granted on staging and prod,
  2026-12-15). Without it the token request fails, the confirm is retried and `core_deletion_scope_missing` /
  `core_service_token_refused` alerts fire; the directory token is not affected.
- Staging check: `core-admin accounts delete-request <synthetic sub> --now` at the core; the task should reach
  `confirmed` within seconds (or within 15 min via the poll).
