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
     only the account's **personal org** (`org_workspaces.kind = 'personal'`) is deleted with its content, and only
     when the rule in "Whose personal org" below holds; a **team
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

   A task that keeps a workspace is **not confirmed** ("A task that keeps a workspace" below).

   A retry past `erase_by` raises `core_deletion_overdue` on every attempt; from the 4th attempt
   `core_deletion_retrying`. An erasure that throws is retried the same way (status stays `open`).

   **Waiting for the core is not a failed attempt.** A task that waits because the core does not answer an org read,
   or says the org is still open, is looked at again after 1 to 60 minutes (as long as it has waited so far, and no
   later than the end of the 24 hours), with `attempts` unchanged and `last_error` beginning with `waiting:`. It
   raises one alert, `core_deletion_waiting`, when the wait begins, and never `core_deletion_retrying`.
   The alert and `last_error` say why, so that a fault does not look like the expected wait: how many orgs the core
   says are **not closed** (with the status it gave), and how many got **no usable answer** (with what came instead:
   the HTTP status, `unusable` for a 200 that is another org's or not an org, `error` for no response). A 403 on the
   org read also raises `core_deletion_scope_missing` (path `/orgs`), once per waiting task. A waiting task past
   `erase_by` raises `core_deletion_overdue` on every look, as a failed attempt does. A real failure during the
   erase still counts as a failed attempt (`attempts` up, `last_error` beginning with `erase:`); the wait that
   follows it does not raise `core_deletion_waiting` a second time. That memory is `last_error` plus the running
   process, so a restart right after such a failure says it once more.

The lifecycle token may only call `GET /v1/deletions` and the confirm (`assertLifecycleRequest`); the directory token's
write guard (only `POST /v1/orgs`) is unchanged.

## Whose personal org (the rule)

A personal org's workspace is deleted by an account erasure only when all of this holds (the core's rule, plus
Notivelo's own (d)). `decide` in `server/identity/accountErasure.ts` writes each decision on the task before anything
is erased.

| | what | read from |
|---|---|---|
| (a) | this org is the erased person's own | the org id is a key of the core's `former_member_ids` map (stored as `key:<org>`), **or** the membership mirror names the sub as owner, **or** it is the event's `personal_org_id` (provisional field, `pid:<org>`); and nothing says otherwise |
| (b) | the org is of kind `personal` | a fresh `GET /v1/orgs/{id}` |
| (c) | the org is `closed` | the same read |
| (d) | nobody else is in the workspace, has a share in it or has work in it | `othersInWorkspace` (members, shares, work; [core-org-authority.md](core-org-authority.md) "Other people in the workspace") |

The key alone proves nothing (team orgs are in the map too, also ones left long ago), and neither does "closed and
personal" without (a). What happens otherwise:

| case | workspace | task |
|---|---|---|
| not (a), and something names someone else: the mirror names another sub as owner, a living account that is not the sub's created the workspace, or the event names a different `personal_org_id` | stays, logged | confirmed as normal: not a kept record of this person |
| (a) holds, and the core says the org is of kind `team` (every org asked about is mapped here as `personal`, so the two records disagree) | stays: `kept:unknown:<org>`, logged | accounts erased, **not confirmed**, alerted |
| the org is mapped here as a team org | never looked at: stays | confirmed as normal |
| nothing names an owner (no key, no mirror owner, no `personal_org_id`, no other creator), or the evidence conflicts (a key, but the mirror names another owner or the event another personal org) | stays: `kept:unknown:<org>` | accounts erased, **not confirmed**, alerted |
| the core answers 404 for the org | stays: `kept:unknown:<org>` (404 never means closed) | the same |
| the core's answer names no kind, or one we do not know (anything but `personal` and `team`) | stays: `kept:unknown:<org>` (a missing kind is never read as `team`) | the same |
| the core does not answer (network, timeout, 5xx, 401, 403), or says the org is not closed | nothing is deleted yet, no account either | the whole task waits (not counted as failed attempts, see step 4) for 24 hours from when it was recorded (`received_at`); after that `kept:unknown:<org>` as above |
| (a), (b), (c) hold but (d) does not | stays: `kept:shared:<org>`, mapping marked `personal_erased` | accounts erased, **not confirmed**, alerted |
| all four hold | deleted with its content, counted in the confirm | confirmed |

A workspace **with no org mapping** that the sub's accounts own alone (it can exist on a core-linked server: made
before the link, or while workspaces could be made locally) follows (d) too. It has no org id, so it is recorded as
`kept:shared:ws:<workspace id>` (or `clear:ws:<workspace id>`). (a) to (c) do not apply to it.

**The map.** Of `former_member_ids` only the keys are stored, and of those only the ones that have a mapping row
here, any number of them. A map that is not an object, or has a key that is not an id, counts as no map (half a map would read as "not in that org" for every key left out). Keys are only ever added:
the core wipes the map to `{}` once the task is completed, so a later `{}` (a redelivery, the list) never removes a
stored key. Because a key with no mapping row is not stored, "not a key" could be wrong if the mapping row appears
while the task is open; so before "nothing names an owner" decides anything, the core's list is read once more (it
carries the full map as long as the task is open) and the keys are taken again. If that read fails, the decision is
made without it, which can only keep more.

**The org read** is made outside any database transaction, with the `notivelo-core` key token whatever
`WORKSPACE_AUTHORITY` says (in `local` mode the legacy token may not read orgs and got 403; the deletion tasks come
through the key as well). A 403, like any failed read, is "no answer": wait, then unknown. It is never read as closed.

**(d) and time.** (d) is asked in full, with every source of work, right before the deleting transaction of the
**same attempt**, before any of the sub's accounts is deleted (after that the sub's own work names the "Deleted user"
stand-in and could not be told from a former member's). The answer is written on the task as `clear:<org>`. A stored
`clear:` is never enough by itself: every later attempt (a retry, a restart, the wait for the core) asks (d) in full
again for each clear target and turns a hit into `kept:shared`, because someone may have been let in, have written
and have left in between. Inside the deleting transaction only members and shares are looked at again (the full
question reads tables of the whole instance and would hold the transaction open); a hit there rolls the transaction
back, records `kept:shared` and decides everything again (at most three times per run).

**(a) to (c) and time.** The same holds for the core's answer. "Fresh" means read in the attempt that deletes: in
every attempt each org that is not already kept, a stored `clear:<org>` included, goes through (a) again and is read
again at the core, and the answer is taken as for a new org (open or no answer: the task waits; 404, no kind, `team`
or conflicting ownership: `kept:unknown`). A stored `clear:` that no longer holds is removed. The stored
entry only remembers that (d) was asked before an account was deleted; no attempt deletes an org's workspace without
its own "personal and closed" read. If the reads of one attempt took longer than 30 seconds together (one org
answered slowly), all of them are made once more before anything is deleted; slow a second time, the attempt fails
with nothing deleted and is retried.

Known limits, accepted: a core that answers every org read slowly (the reads of one attempt take more than 30
seconds, twice) fails each attempt with "answered too slowly" and never reaches the 24-hour rule: the task stays
open and alerts `core_deletion_retrying` from the fourth attempt, with nothing deleted. For a sub with several
accounts the org reads are made once, before the first account is deleted, so an org re-opened at the core while the
earlier accounts are being deleted (and whose event has not arrived here) is still deleted with the last one; for
one account that window is milliseconds. A kept task whose deletion the core has cancelled or closed meanwhile keeps its daily alert
until an operator decides on the kept workspace (no code for this now). Work whose author column is empty (the
author's account was deleted) counts as someone else's where the column is emptied by an account's
deletion: that only keeps more.

- While none of the sub's accounts is deleted, work that names the stand-in or an account that no longer exists
  counts as someone else's: it cannot be shown to be the sub's.
- Once one of the sub's accounts is deleted (a sub with two accounts whose erasure stopped in between: the task
  carries `begun:1`; or no account is left), the sub's own work names the stand-in, so the repeated question counts
  living accounts only. A former member whose account was deleted before the first attempt was already counted then.
- Known limit: an account of the sub deleted **here**, by the local deletion, while its task is open and another
  account of the sub is left, is not marked `begun`; its work then counts as someone else's and the workspace is
  kept. The safe direction.
- Known gap: between the full question and the transaction (milliseconds, the same attempt) someone who is neither
  a member nor holds a share could still save work. The ways to write without either are listed in
  [core-org-authority.md](core-org-authority.md) "Writing without being a member".

**Suite apps.** Flow graphs live in this database and are part of (d). Documents, sheets, slides and files of the
other suite apps are stored by those apps and are not looked at here.

## A task that keeps a workspace

The core's confirmation can't be changed and the task never comes back, so a task with a `kept:` entry is **not
confirmed**: the accounts and the sub's own rows are erased, the task stays `erased` and unconfirmed, `retained`
stays empty, and an operator has to decide ("The operator's decision" below; nothing deletes a kept
workspace automatically, and the closed-org retention leaves it alone as long as the entry exists: counter
`keptByErasure`).

- `next_attempt_at` of such a task is the far-future sentinel `9999-12-31T00:00:00.000Z` (no new column), so the
  runner never takes it for due. The confirm step does not rely on that time: it refuses while any `kept:` entry
  exists, and the review puts the sentinel back if someone cleared it. **A server from before this change knows
  neither**: if it runs again (a rollback) and someone resets that time by hand, it confirms the task.
- Reviewed on every run (`reviewKept`): an entry whose workspace or org mapping is gone is dropped, and with none
  left the task confirms as normal.
- The review and an operator's decision can meet on one task (two requests, or two replicas). The review reads each
  task again right before it looks at it, and its write of the sentinel asks for a `kept:` entry in the same
  statement (`keepUnconfirmed`), so it cannot land on a task whose last entry was just decided. As a second net the
  worker takes an `erased` task that carries the sentinel but holds no `kept:` entry as due (`dueDeletions`) and
  confirms it: such a task would otherwise be on no list and never looked at again.
- Alerts: `core_deletion_kept` when the task is first kept and then at most once a day (deletion id, the entries,
  since when, `erase_by`; never the sub), and `core_deletion_overdue` with it once `erase_by` has passed. `attempts`
  counts the alerts; `last_error` holds `kept: alerted <time>`.
- `GET /api/admin/workspace-authority` shows `accountDeletionsKept`: the number of such tasks, how many entries are
  `shared` and `unknown`, and since when the oldest is kept.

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
the next attempt. In the transaction that marks the task erased, every such personal workspace still there that the rule above
allows is deleted (files' rows, search index, activity, then the workspace with everything in it; file
bytes by the storage sweep) and its notebooks, pages, tasks and files are added to the confirm's counts. Either event
order gives the same result: when `account.deleted` comes first the account deletion removes the workspace and the
late `org.closed` finds nothing mapped (a no-op). `org_ids` is cleared with the sub when the task is confirmed or
closed.

A personal workspace **of the erased owner** that stays because of someone else (`kept:shared:<org>`: (a), (b) and
(c) hold, (d) does not) is marked in that same transaction: `org_workspaces.mapped_by = 'personal_erased'`. One kept
as unknown, or taken out as someone else's, is not marked. The mark holds no id of the erased person, sits on the
mapping row (which the confirm and `purgeSub` do not touch), and is rolled back with the erasure when the transaction
fails. To the closed-org retention it means "an erasure kept this for other people". That job deletes no personal org's
workspace at all, marked or not, with or without a task on record: the erasure described here is the only automatic
path that deletes one, and an operator decides on what it kept. The mark makes the job's alert say so, also after
the task is confirmed and its entry forgotten, and also once those people have deleted their accounts ([core-org-authority.md](core-org-authority.md) "Closed orgs", step 3). The orgs found to be the sub's own by (a) are
recorded on the task before anything is erased, as `"owned:<org id>"` entries in the same `org_ids` array (no new
column; a server from before this reads such an entry as an org id that matches nothing): once the sub's mirror rows
are purged, an operator's later decision could not know otherwise. A deletion made only in Notivelo (no
`account.deleted` task) never writes the mark, and erasures finished before the mark existed left none: those
workspaces are kept by the retention and reported.

## Personal orgs that are someone else's

The search above finds every personal org the account had to do with, also one it was a member or guest of. Normally
that does no harm: the owner is in the workspace, so it is "someone else still uses it" and stays. But when the core
closes a personal org and ends its owner's membership although the owner's account exists, the owner is no longer in
the workspace, and the erasure of the last guest then deleted the owner's content.

So the personal orgs that stored rows show to be **someone else's** are left alone (first row of the table in
"Whose personal org"): (a) does not hold, and

1. the membership mirror names **another sub** as owner of the org (`membership.removed` ends a mirror row and keeps
   its role, so the owner is still named after the core ended the membership; any letter case); or
2. the workspace was **created by another account that still exists** (not one of the sub's, not the "Deleted user"
   stand-in); or
3. the event names a different org as the person's personal org (`personal_org_id`).

For such an org the erasure does what it does for a team org: the account, its membership, its mirror rows and its
own data go; the workspace, its mapping, the other subs' mirror rows and the org's caches stay, whoever is left in
the workspace. No `personal_erased` mark is written. A warning is logged with the deletion id and the org id, and the
task is confirmed as normal. The closed-org retention decides about the workspace later, on its own evidence, and
does not take such a task for a record of the owner's deletion (`personalOrgsOfOthers`;
[core-org-authority.md](core-org-authority.md) "Closed orgs").

A personal org **nothing names an owner for** is no longer deleted: it is unknown, kept and not confirmed. The same
when the evidence conflicts (a key of the map, but another owner in the mirror).

**The role of an ended membership.** When the core says a membership ended (`membership.removed`, an ended entry of
the changes list) the mirror row records whose it was (`endedRole` in `server/identity/orgSync.ts`): the event's own
`org_role` when it carries one (planned at the core, provisional name; absent when the membership ended by an
account erasure); without one, `owner` when the org's mapping row here says the org is personal (in the core a
personal org has its owner as its only member), whatever the reason of the event, `app_disabled` included; otherwise
`unknown`, never `guest`. A row stored for another reason (a member lookup answered with 404, a pair the core no
longer lists) says `unknown` as well. A stated role replaces what is stored; the inferred `owner` only replaces
`unknown`. Rows an older version stored as `guest` stay `guest`: under the rule that can only make an org unknown
(kept), no longer deleted.

`app_disabled` is never a reason to delete content: access ends, the content and the account stay, and the closed-org
retention does nothing for an org that is not closed. If the owner's account is erased while the app is switched off
for a living personal org, the core answers 404 for the org: unknown, kept.

**Cases the earlier text listed as not covered**, and what the rule does with them now:

- A live owner's workspace and the erasure of its last guest, with no row naming the owner: the guest's erasure has
  no (a) unless the org is a key of the guest's map. With a key, (b) and (c) are asked: an org that is open at the
  core is not deleted (wait, then unknown). Only an org the core closed although its owner lives (the wrong closing
  this work started from), with a key in the guest's map, no mirror row for the owner, a workspace not created by a
  living account other than the guest, and nothing of the owner's left that (d) sees, would still be deleted.
- No mirror row at all and the org still open at the core: covered by (c): nothing is deleted while the core says
  open; after 24 hours the workspace is kept as unknown.
- Two subs named as owner of one personal org (the core never produces this): the evidence conflicts for both: kept.

## What is kept

`core_account_deletions`: deletion id, status, result, integer counts, timestamps, attempts and the last error; the sub
and `org_ids` only while the task is open, erased (awaiting its confirm, or kept) or failed. `org_ids` is one JSON
array: plain org ids (the personal orgs found), and tagged entries a server from before them reads as org ids that
match nothing: `key:<org>` (a key of the core's map), `pid:<org>` (the event's `personal_org_id`), `owned:<org>` (the
sub's own by (a)), `clear:<org>` / `clear:ws:<workspace>` ((d) found nobody else, when it was asked),
`kept:shared:<org>` / `kept:shared:ws:<workspace>` / `kept:unknown:<org>` (kept, not confirmed), `alone:<org>` (a
workspace kept as unknown in which (d) found nobody else; "The operator's decision"), `begun:1` (one of
the sub's accounts is already deleted). No mapping from the sub to former
member ids (contract: forbidden): only the org ids are stored, never the former-member ids.

`retained` is `[]`: Notivelo keeps nothing under a legal hold or retention policy, and a kept workspace is not
reported there either (the core asked for that: such a task is left unconfirmed instead). A team org's workspace the account
was the only member of is not retained data of the account: it is org content that stays until the core's
`org.closed` and Notivelo's closed-org retention remove it (contract §5.3; the retention's own checks:
[core-org-authority.md](core-org-authority.md) "Closed orgs").

## The operator's decision

Two admin routes (the existing admin sign-in; `server/routes/admin.ts`, `keptList` and `decideKept` in
`server/identity/accountErasure.ts`). Every call writes a log line with who made it, the deletion id, the entry and
the decision, a refusal included. No answer and no log line carries a sub. The deletion id and the entry are text
the operator typed: the log has them as typed only when they named a task or an entry it holds, or have the form of an id
(a UUID, or `ws:<UUID>`); anything else is logged as `invalid`, so a pasted email or name does not reach the log.

`GET /api/admin/account-deletions/kept` returns

- `kept`: one row per `kept:` entry of an unconfirmed task: `deletionId`, `target` (the org id, or
  `ws:<workspace id>`), `reason` (`shared` or `unknown`), `orgId`, `workspaceId`, `since` (when the task was erased),
  `eraseBy`, `shownOwned` (did (a) hold when the erasure decided; always true for `ws:` and for `shared`),
  `aloneAtErasure` (an `unknown` entry for which the erasure recorded that nobody else was in the workspace; see
  below), `others`: `member`, `share`, `work` or null, for accounts that still exist **now**, and `decisions`: the
  decisions the route does not refuse outright for this entry (table below). An empty list means the workspace stays
  kept and its task unconfirmed for now.
- `ownerless`: workspaces with nobody in them and no org mapping that no task names, with `others`. This is what a
  deletion made in Notivelo itself leaves ("Deleted in Notivelo itself"). At most 200, oldest first
  (`ownerlessMore` says there are more). They are listed only: there is no task, and no route decides on them.

`POST /api/admin/account-deletions/kept` with `{ deletionId, target, decision }`:

- `not_theirs`: the workspace is not a record of the erased person. The entry is dropped and the workspace stays.
  **Only for an `unknown` entry that the task never showed to be the person's own** (no `owned:` for the org).
  Refused with 409 `shown_owned` for a `shared` entry, for every `ws:` entry and for an org the task records as
  owned: the task itself says the workspace is the person's, so "not theirs" would be untrue, and with the last
  entry gone the task would confirm to the core as `erased` with nothing retained while the person's pages are still
  here. Those tasks stay unconfirmed until it is decided what happens to other people's work. Not stopped by the
  hold: it deletes nothing. It changes no mark: such an entry never has the `personal_erased` mark from this task.
- `delete`: deletes the workspace and what is in it, the way the erasure would have, and adds the numbers to the
  task's counts (a task that held nothing else turns from `no_data` to `erased`). It is refused with 409 and a
  `code` unless all of this holds, checked in this order:
  - the entry is `unknown`, not `shared` (`shared_undecided` otherwise). What happens to other people's work in an
    erased person's workspace is an open product decision; until it is made, a workspace kept for other people is
    never deleted here, **also once those people's accounts are gone**: what they wrote is still in it. Every
    `ws:` workspace is kept as `shared`, so `delete` exists for org entries only. The core is not asked. **No
    decision is open for a `shared` entry**;
  - (a) held at the erasure (`not_shown_owned` otherwise: for such an `unknown` entry `not_theirs` is the only
    decision, and the core is not asked);
  - the erasure recorded that nobody else was in the workspace (`others_not_ruled_out` otherwise; "Was anyone else
    in it at the erasure" below);
  - the closed-org retention hold (`CLOSED_ORG_RETENTION_HOLD`) does not hold the org (`held`). Read as the job
    reads it: a value that can't be read (`*` included) or an id that matches no org holds every org. It is read
    here and once more inside the deleting transaction, so a hold set while the core is being asked still stops it;
  - a fresh `GET /v1/orgs/{id}`, outside any transaction, says personal and closed: `core_unreachable` (no answer,
    5xx, 401, 403, 429), `core_not_found` (404 never means closed), `core_not_personal`, `core_not_closed`;
  - nobody who still exists is in the workspace now, has a share in it or has work in it: `others_member`,
    `others_share`, `others_work`. Asked in full right before the deleting transaction and, for members and
    shares, again inside it. There is no override.
  `not_kept` (404): no unconfirmed task holds that entry. `changed`: the task's entries, or the workspace or its
  mapping, are no longer what was asked about.

With no entry left the task confirms on the next run, at once.

**Two decisions on one task at once.** A task's entries are one list in one row, changed by reading it and writing
the new list back. On Postgres the transaction of a decision (both kinds) first locks the task's row
(`SELECT ... FOR UPDATE`, `repo.lockDeletion`), and so does the review of kept tasks when it drops an entry whose
workspace is gone. A second decision on another workspace of the same task (another request, another replica) waits
for the first and then reads the task as it is: no entry comes back and no counts are lost. SQLite has one writer
at a time and takes no lock. `tests/kept-decision-race-pg.test.ts` runs it on separate sessions.

Which decision is open, by what the task recorded (`decisions` in the list; `decisionsFor`):

| entry | shown as the person's own | alone at the erasure | `delete` | `not_theirs` |
|---|---|---|---|---|
| `shared` (org or `ws:`) | yes | no | `shared_undecided` | `shown_owned` |
| `unknown` | yes (`owned:`) | yes (`alone:`) | open (then the hold, the core, other people) | `shown_owned` |
| `unknown` | yes (`owned:`) | no | `others_not_ruled_out` | `shown_owned` |
| `unknown` | no | either | `not_shown_owned` | open |

Codes of the `POST` (409 unless said): `not_kept` (404), `shown_owned`, `shared_undecided`, `not_shown_owned`,
`others_not_ruled_out`, `held`, `not_personal_here`, `core_unreachable`, `core_not_found`, `core_not_personal`,
`core_not_closed`, `others_member`, `others_share`, `others_work`, `changed`.

An `unknown` entry written because the core called an org `team` that is mapped here as `personal` is always "shown
as the person's own". While the core goes on saying `team`, `delete` is refused with `core_not_personal` and
`not_theirs` with `shown_owned`: no decision goes through, the task stays unconfirmed and alerts daily. It needs
someone to settle which record is right; once the core says `personal` and `closed` again, `delete` is open as in the
table.

A task with a `shared` entry therefore stays unconfirmed, and alerts daily, until the product decision about other
people's work is made (or its workspace is gone by another path, which drops the entry).

**Was anyone else in it at the erasure.** By the time an operator decides, the erased person's own work names the
"Deleted user" stand-in, and so does the work of anyone else whose account has gone since. The two can't be told
apart afterwards, so the question has to be answered at the erasure and written down:

- For a workspace it keeps as `unknown`, the erasure asks the full question (d) (members, shares, work; the
  stand-in counts as someone else, the sub's own accounts do not) **before any of the sub's accounts is deleted**,
  in the step that writes the `kept:` entry. If nobody else is found it adds `alone:<org>` to the task's `org_ids`.
  No migration: one more tagged entry.
- Like a `clear:`, a stored `alone:` is asked again on every later attempt of the task (a retry, a restart, a wait
  for the core) and taken back when someone else is found then, or when the workspace can't be found. Once one of
  the sub's accounts is deleted, the stand-in no longer counts in that re-check (it may be the person's own work);
  what was found before that deletion stands.
- `delete` needs the entry. Without it, others can't be ruled out and the answer is `others_not_ruled_out`. That
  holds for every task kept before this was recorded, too: for those no decision is open while the task shows the
  org as the person's own (`not_theirs` only where it never did).
- A `shared` entry needs no such record: it says by itself that someone else was there.

What the record does not cover: the milliseconds between the question and the erasure's transaction (the same
accepted limit as for `clear:`), and someone who came into the workspace after the erasure and deleted their
account before the operator decides. The owner is gone and the org is closed, so nobody is left to let them in;
people who still have an account are found by the last check.

Two limits of `delete`, accepted (review of the routes, N1 and N2):

- **A late writer whose account goes too.** Someone who writes in a kept `unknown` workspace after the erasure
  stops `delete` while their account exists (`others_work`). Once that account is deleted as well, their page names
  the stand-in, `alone:` is still on the task, and `delete` goes through. It needs somebody getting into a
  workspace with no members whose org is closed: by the database or by a route that does not exist today.
- **Work added between the checks and the transaction.** The full question (members, shares, work) is asked right
  before the deleting transaction; inside it only members and shares are asked again. A member let in during that
  window is found (`others_member`); work written in it by someone who is neither a member nor holds a share is
  not. The window is milliseconds wide, the same limit as for `clear:`.

The closed-org hold (`CLOSED_ORG_RETENTION_HOLD`) stops `delete` as it stops the retention job (`held`). It does not
stop `not_theirs`.

## Operating it

- `GET /api/admin/workspace-authority` shows `accountDeletions` (counts per status, no subs).
- `accountDeletionsKept` there, and the alert `core_deletion_kept`: a task that keeps a workspace and waits for a
  decision ("A task that keeps a workspace"). Do not reset its `next_attempt_at`. See what is kept with
  `GET /api/admin/account-deletions/kept` and decide with the `POST` ("The operator's decision").
- The webhook route accepts bodies up to 256 KB (this route only; about 3,300 keys in the map, the core has no cap).
  A larger event is refused with 413, one line is logged with the sizes only (`core webhook refused: body too
  large`), and the task arrives through the list within 15 min.
- `CORE_ACCOUNT_ERASURE=off` holds every task open (receipt and poll still record them) until it is unset.
- The scope `core:accounts.lifecycle` must be granted to `notivelo-core` at the core (granted on staging and prod,
  2026-12-15). Without it the token request fails, the confirm is retried and `core_deletion_scope_missing` /
  `core_service_token_refused` alerts fire; the directory token is not affected.
- Staging check: `core-admin accounts delete-request <synthetic sub> --now` at the core; the task should reach
  `confirmed` within seconds (or within 15 min via the poll).

## Deleted in Notivelo itself (no task at the core)

`DELETE /auth/account` for an account with no shared account, or for a linked one while `CORE_ACCOUNT_DELETE_APP` is
off (part of a core rollback), and the clean-up of unverified accounts all go through `deleteAccount` in
`server/accounts.ts`. A workspace that would be deleted with the account follows (d) there too: when someone else
has a share or work in it (nobody else is a member, or it would be handed over), the account is deleted and the
workspace stays with its content and nobody in it. The full question is asked before each attempt's transaction,
only members and shares inside it; a workspace to delete that the question before did not cover makes the attempt
start over. There is no task to hold, so one alert is raised per workspace: `account_deletion_workspace_kept` with
the workspace id and the reason (`share` or `work`), no name, email or account id. Such a workspace has no member
and no org mapping; nothing deletes it, and `GET /api/admin/account-deletions/kept` lists it as `ownerless`. The
dialog's preview (`GET /auth/account/deletion-preview`) asks the same
question and lists such a workspace among the ones the person leaves, not among the ones deleted.

## Not done here

- Notebook grants and page shares that ended with an `app_disabled` are not restored when the app is switched on
  again.
- The core sends no event and no task for a person it has no link to; an account here that was never linked is not
  reached by an erasure at the core.
- A closed **team** org's workspace is not part of any of this.
