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
   in `core_account_deletions` (primary key = the deletion id; `deleted_at`, `erase_by` kept; of `former_member_ids`
   only the keys, i.e. the org ids, in `org_ids` (migration 045) until the confirm; `confirm_url` not). New → `202`; a redelivery → `200 {duplicate:true}`; no usable sub or deletion id → `400`; the
   database down → `503` (the core retries). The 2xx means "received", nothing more (contract §2.5).
2. **Safety net.** `GET /v1/deletions?status=open&limit=100&cursor=…` at start-up and every 15 min records any open
   deletion we never heard of (`source = poll`), and re-opens one we hold as confirmed/closed that the core still lists
   open (our confirm's answer was lost): its stored confirm is sent again.
   On receipt (new or duplicate, webhook or poll) access ends at once, before erasure: the MCP gateway grants, then
   `revokeCore(sub, null)` for a sub we hold an account for (core tokens, web sessions, sockets, and every connection
   made with Notivelo's own OAuth server; docs/design/mcp-gateway.md). A sub with no local account gets no revocation
   row, so its confirm stays `no_data`.
3. **Erase** (the runner: single-flight, on receipt, on a 60 s tick for retries). In one database transaction per
   local account:
   - every local account for the sub (`users.external_sub = sub`, or `users.id = sub` from the v1.1 import) is deleted
     with the normal account deletion (`deleteAccount`), with `coreErasure`: no "ask the core first" block (the account
     is already gone at the core), and workspaces mapped to a core org are never handed over locally. Contract §5.3:
     only the account's **personal org** (`org_workspaces.kind = 'personal'`) is deleted with its content, when nobody
     else is in it (and not one shown to be someone else's: "Personal orgs that are someone else's" below); a **team
     org's** workspace always stays (the account's membership goes), even when the account was
     its only member: the core closes such an org and `org.closed` starts Notivelo's 30-day retention clock. Content
     the account wrote in workspaces that stay is attributed to the "Deleted user" stand-in (as for any deletion);
   - the personal org's workspace **also when the account no longer has a membership in it** (see "Personal orgs
     closed first" below), with its notebooks, pages, tasks and files, counted in the confirm;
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

## Personal orgs closed first (event order)

For an account deletion the core first closes the personal org (`org.closed`) and ends the memberships
(`membership.removed`), and only then sends `account.deleted` (staging, 2026-12-15: about a second apart; prod the
same). By then the account is no longer a member of its personal workspace, so the account deletion alone does not
reach it, and it used to stay (closed, read-only, member-less) until the 30-day closed-org retention while the confirm
said `erased`. Now the erasure looks for the sub's personal orgs (`kind = 'personal'`, any status) through:

- the keys of the event's `data.former_member_ids` (and of the `GET /v1/deletions` entry), the org ids the account had
  a membership in (team org ids among them are ignored: only personal kinds match);
- the membership mirror (`core_memberships`) and the account's `workspace_members` rows (when `account.deleted` comes
  first);
- the workspaces the account created (`workspaces.created_by`), for an event whose `former_member_ids` is empty or
  redacted.

The org ids found are added to the task's `org_ids` (committed) **before** anything is erased: the account deletion
re-points `created_by` to the stand-in, so a run that crashes after deleting the account still finds the workspace on
the next attempt. In the transaction that marks the task erased, every such personal workspace still there with no
other account in it, and not shown to be someone else's (next section), is deleted (files' rows, search index, activity, then the workspace with everything in it; file
bytes by the storage sweep) and its notebooks, pages, tasks and files are added to the confirm's counts. Either event
order gives the same result: when `account.deleted` comes first the account deletion removes the workspace and the
late `org.closed` finds nothing mapped (a no-op). `org_ids` is cleared with the sub when the task is confirmed or
closed.

A personal workspace **of the erased owner** that stays because another account is in it is marked in that same
transaction: `org_workspaces.mapped_by = 'personal_erased'`. "Of the owner": the mirror names the sub as owner of the
org, or one of the sub's accounts created a workspace Notivelo made for the org; a personal org the sub was only a
member of is not marked, and neither is one taken out of the erasure as someone else's (next section). The mark holds no id of the erased person, sits on the mapping row (which the confirm and
`purgeSub` do not touch), and is rolled back with the erasure when the transaction fails. It is what the closed-org
retention reads later as proof that the owner's account was deleted, so that what the erased person left in a shared
personal workspace can still go 30 days after the org closed, once nobody else is in the workspace, has a share in
it or has work in it; until then the job keeps it and alerts ([core-org-authority.md](core-org-authority.md) "Closed
orgs", step 3, "Other people in the workspace"). The orgs found to be the sub's own are recorded on the task before anything is erased, as
`"owned:<org id>"` entries in the same `org_ids` array (no new column; a server from before this reads such an entry
as an org id that matches nothing), and the mark is set from there: a sub with two accounts whose erasure stops after
the first one would otherwise no longer be found to own a workspace that account created. A deletion made only in Notivelo (no `account.deleted` task) never writes it, and erasures finished
before the mark existed left none: those workspaces are kept by the retention and reported.

## Personal orgs that are someone else's

The search above finds every personal org the account had to do with, also one it was a member or guest of. Normally
that does no harm: the owner is in the workspace, so it is "someone else still uses it" and stays. But when the core
closes a personal org and ends its owner's membership although the owner's account exists, the owner is no longer in
the workspace, and the erasure of the last guest then deleted the owner's content.

So, before anything is erased, the personal orgs that stored rows show to be **someone else's** are taken out
(`personalOrgsOfOthers`):

1. the membership mirror names **another sub** as owner of the org. `membership.removed` ends a mirror row and keeps
   its role, so the owner is still named after the core ended the membership; the role is compared in any letter
   case; or
2. the mirror does not name the erased sub as owner, and the workspace was **created by another account that still
   exists** (not one of the sub's, not the "Deleted user" stand-in). Where the mirror names the erased sub as the
   owner and nobody else, the core's statement wins over who created the workspace.

For an org taken out, the erasure does what it does for a team org: the account, its membership, its mirror rows and
its own data go; the workspace, its mapping, the other subs' mirror rows and the org's caches stay, whoever is left
in the workspace. No `personal_erased` mark is written (the mark says "the owner was erased"). A warning is logged
with the deletion id and the org id. The closed-org retention decides about the workspace later, on its own evidence
([core-org-authority.md](core-org-authority.md) "Closed orgs").

Everything else is erased as before, **also a personal org nothing names an owner for**: it may be the account's own
(a server that never mirrored the membership, a workspace whose creator is no longer recorded), and an erasure must
not answer `erased` while the person's own workspace stays. Not used as a sign either way: a mirror row of the
erased sub with another role, and the keys of `former_member_ids` (they say the account had a membership, not which
role).

**The stand-in row of a membership never mirrored.** When `membership.removed` arrives for a sub and org this server
holds no mirror row for, an ended row is stored so that the version is remembered. Its role is `owner` when the org's
mapping row says the org is personal: in the core a personal org has its owner as its only member, so the membership
that ended there was the owner's, whatever the reason of the event (`app_disabled` included). Without this the row
said `guest`, and an erased owner whose workspace another, still existing account had created (an admin, an imported
workspace) was taken for a guest of someone else's org by rule 2: the account went, the workspace stayed unmarked and
the confirm said `erased`. The role is `guest` as before for a team org, for an org with no mapping row or a mapping
row without a kind (nothing here says it is personal), and when the row is stored for another reason than the core's
own `membership.removed`: a member lookup answered with 404, a pair the core no longer lists, an ended entry of the
changes list. A row that exists keeps the role it has, also an ended `guest` row an older version stored.

Both signs are read from rows that the erasure of the sub's own accounts does not change, so a resumed run takes out
the same orgs.

**What this does not cover.** A live owner's workspace is still deleted by the erasure of its last guest when
**both** signs are missing: no mirror row names the owner as owner, and the workspace does not name a living creator
other than the erased account. The owner's mirror row is missing, or does not say owner, when this server never read
the membership and the core's ending of it was stored as a `guest` stand-in (by a version before the stand-in rule
above, or because the ending came by the changes list or a 404 and not as `membership.removed`, or the org had no
mapping row of kind personal at that moment), or when the server ran with `workspace authority = local` afterwards (that mode's sync replaces all of a sub's rows with the memberships the core
lists, which drops ended rows; shadow and core mode only end rows, and nothing sweeps ended rows away). The creator
is missing when the workspace was made by someone else whose account is gone, or by the guest. For a workspace
Notivelo made for the org (`personal_new`) the owner is the creator, so the second sign holds as long as the owner's
account exists here.

Three more cases stay as they are:

- **Rows already stored as `guest`.** The stand-in rule changes no existing row. An owner whose ended row says
  `guest` is still read as "not named owner": their own erasure keeps the workspace, unmarked, when another living
  account created it (and answers `erased`), and a guest's erasure deletes it when no living creator other than the
  guest is named.
- **No mirror row at all, and the org still open at the core.** The erasure does not read the org from the core
  before it deletes a personal workspace, and does not look at the stored status either: with no owner named and no
  living creator other than the erased account, the workspace of an org that is active at the core is deleted. The
  core's rule (delete a personal org's content only on `account.deleted` for its owner and a fresh read that says
  closed) is not met here yet; the read is planned as the next change.
- **Two subs named as owner of one personal org.** The core never produces this. If stored rows say so, the org is
  taken out for either of them (rule 1) and kept.

## What is kept

`core_account_deletions`: deletion id, status, result, integer counts, timestamps, attempts and the last error; the sub
and `org_ids` (with its `owned:` entries) only while the task is open, erased (awaiting its confirm) or failed. No mapping from the sub to former
member ids (contract: forbidden): only the org ids are stored, never the former-member ids.

`retained` is `[]`: Notivelo keeps nothing under a legal hold or retention policy. A team org's workspace the account
was the only member of is not retained data of the account: it is org content that stays until the core's
`org.closed` and Notivelo's closed-org retention remove it (contract §5.3; the retention's own checks:
[core-org-authority.md](core-org-authority.md) "Closed orgs").

## Operating it

- `GET /api/admin/workspace-authority` shows `accountDeletions` (counts per status, no subs).
- `CORE_ACCOUNT_ERASURE=off` holds every task open (receipt and poll still record them) until it is unset.
- The scope `core:accounts.lifecycle` must be granted to `notivelo-core` at the core (granted on staging and prod,
  2026-12-15). Without it the token request fails, the confirm is retried and `core_deletion_scope_missing` /
  `core_service_token_refused` alerts fire; the directory token is not affected.
- Staging check: `core-admin accounts delete-request <synthetic sub> --now` at the core; the task should reach
  `confirmed` within seconds (or within 15 min via the poll).
