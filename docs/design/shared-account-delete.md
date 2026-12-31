# Delete account on the shared login: the whole account, at the core

Status: built for web (2026-12-28), not merged. Native apps not built yet (see "Native"). Server:
`server/identity/config.ts` (`coreAccountDeleteUrl`), `server/identity/accountDelete.ts`, `server/routes/auth.ts`.
Web: `src/components/DeleteAccount.tsx`. Tests: `tests/shared-account-delete.test.ts`,
`tests/e2e/78-delete-shared-account.spec.ts`.

## Decision

An account on the shared login (the Notivelo account, core, OIDC) is one account for every app that uses it. Delete
account in Notivelo therefore deletes the whole account, in all those apps, and it is done on the core's own page.
Notivelo does not delete such an account itself any more.

## Rule: the server picks the confirmation per account

| Account | Setup | `deleteConfirm` |
|---|---|---|
| any | `AUTH_MODE=local`, or OIDC not configured | `password` (unchanged) |
| not linked to a core account (`users.external_sub` empty) | `both` | `password` (unchanged) |
| linked to a core account, however it was made | `both` or `oidc` | **`shared`** |
| any | `oidc`, account not linked yet | `reauth` (unchanged, [account-deletion-reauth.md](account-deletion-reauth.md)) |
| any | `CORE_ACCOUNT_DELETE_APP=off` | as before this change (`password` or `reauth`) |

Changed for existing users: a password account that was later linked to a core account (`AUTH_MODE=both`) used to
delete with its password. It is `shared` now, because its sign-in is the shared account.

`shared`:

* `GET /auth/account/deletion-preview` returns `deleteConfirm: "shared"` and `sharedDeleteUrl`.
* `DELETE /auth/account` answers `409` with code `delete_at_core`, plus `deleteConfirm` and `sharedDeleteUrl`, whatever
  the body holds (password, fresh sign-in, client flag). Nothing is deleted.
* The web card says, before the person leaves Notivelo, that the whole account goes in every app that uses it, how the
  core's page works, and when it refuses. The dialog's button is a full-page navigation to `sharedDeleteUrl`.

## The core's page

`<CORE_ISSUER>/account/delete?app=<app id>&return_to=<url>`

| Setting | Default | Meaning |
|---|---|---|
| `CORE_ACCOUNT_DELETE_APP` | `notivelo` | The app id the core knows us by. `off`, `none` or `-`: no shared deletion, the behaviour before this change |
| `CORE_ACCOUNT_DELETE_RETURN_TO` | `PUBLIC_URL` + `/` | Where the core's page links back to. `off`, `none` or `-`: no `return_to` |

Values confirmed by the core's operators on 2026-12-28 (computed from source and live config, not exercised):
`app=notivelo` on staging and production, for web and native. Registered `return_to` origins are the web app's https
origin on each. Any path and query is accepted, at most 2000 characters. Custom schemes, localhost and loopback are
dropped silently, and so is any unregistered origin. The way back is a link on the core's page, not a redirect.

Our side sends `return_to` only when it is an absolute https URI (http for localhost in development) of at most 2000
characters. Neither setting needs to be set on staging or production: the defaults are the confirmed values.

The core's flow, from its code: a sign-in at most 5 minutes old, typing DELETE, then a 30-day grace period with a
cancel link by mail. It refuses the sole owner of an organisation that has other active members.

## How Notivelo's own data goes

By the core's events, [core-account-erasure.md](core-account-erasure.md) (`server/identity/accountErasure.ts`):

* The `account.deleted` webhook (every authority mode), plus a poll of `GET /v1/deletions?status=open` at start-up and
  every 15 minutes. Access is revoked on receipt; then the data is erased and the erasure confirmed to the core.
* `account.deletion_requested` and `account.deletion_cancelled` are not acted on: by default the webhook answers 202
  and nothing changes; with `SHARED_SPACE_WARNING=record` they are stored and nothing else happens (*Deletion requests
  on record*, below). During the wait Notivelo erases nothing, so there is nothing to undo on a cancel. Nothing counts
  days here: the core's `final_at` is 30 days by default, it can be brought forward down to "now" without an event, and
  it can lie in the past while the account still reads `deleting` (a legal hold, an erasure that failed), so only the
  `account.deleted` event (or an open entry in `/v1/deletions`) starts the erasure.
* During the wait the core sets the organisations the person is alone in, the personal one included, to `closing`
  (`org.updated`); a cancel sets them back to `active`. In local authority these events are stored and not applied. In
  core authority `closing` caps every role in that workspace at viewer (`roleForCached`, `server/identity/orgSync.ts`),
  so it is read-only for as long as it lasts; `active` gives the roles back. `closing` deletes nothing and does not
  start the closed-organisation retention: `closed_at` is set only by status `closed`, and the retention job takes only
  closed organisations (`server/identity/orgRetention.ts`). `GET /v1/accounts/{sub}` says `deleting` meanwhile; it is
  read only to link an unknown subject, and anything but `active` links nothing. Tests: `tests/core-org-closing.test.ts`.
* Sign-out happens at the confirm, by the core (core-v1.17.0, `core/service/src/accounts/lifecycle.ts`
  `requestDeletion` calls `revokeAll`; `oidc/revoke.ts`): every core session, grant and refresh token ends, and one
  back-channel logout per app is queued. Notivelo's `/api/auth/oidc/backchannel-logout` ends its web sessions and
  sockets on delivery. An access token already issued lasts until it expires (5 minutes on the web, 15 in the native
  apps). A cancel does not restore sessions.
* Workspaces. In shared mode the card's preview (`deletionPreview` with `coreErasure`, `server/accounts.ts`) and the
  erasure (`deleteAccountWith` with `coreErasure`) use one rule, `coreErasurePlan`. A workspace not mapped to a core
  organisation follows the local plan (`planOwned`, `server/data/accounts/repo.ts`) with one difference: another
  owner = stays; else the longest-standing admin = handed over; else, with other people still in it, the
  longest-standing member = handed over (viewers are never promoted; with only viewers left it stays without an owner,
  the card lists it under "You leave", and one log line with the workspace id tells the operator to assign an owner);
  with nobody else in it = deleted. So an erasure never deletes a workspace anyone else is still in, viewers included
  (`tests/core-erasure-shared-workspaces.test.ts`). A mapped team workspace always stays and is never handed over locally: with other
  people in it and the person as its only owner, the core refuses the deletion at the confirm (admin or not), and the
  card names it under "Refused"; with nobody else in it, its organisation closes with the account and the card lists
  it as closed. A mapped personal workspace is deleted only when nobody else is in it. If an organisation is left
  without an owner at `final_at`, the core promotes the longest-standing admin, else member. Local (password and reauth) deletion follows the
  same rule through `planOwned`: admin, else longest-standing member, else (viewers only) the workspace stays
  without an owner and one log line names its id; only a workspace of one is deleted, listed as "deleted with your
  account" (`hasOthers` is always false in the preview).
* `CORE_ACCOUNT_ERASURE=off`: tasks are still recorded and access is still revoked on receipt, but erasing and
  confirming wait. No overdue alert is raised while it is off.

Notes, reported and not changed here:

1. Core v1.17.0 and v1.17.1 create `account.deleted` and the `/v1/deletions` entry only at `final_at`, never after a
   cancel (compared in code by the core's owners). v1.16.4 was not checked, so this must not reach production before
   core v1.17.0 does.
2. Erasure by the core's event is not the same as the local delete: it does not apply the "core owns this workspace"
   block, and it removes more (the core subject's rows: grants, feed and metrics rows).
3. The app shows no "deletion pending" notice during the wait, and raises no alert when a deletion is overdue while
   `CORE_ACCOUNT_ERASURE=off`.

## Deletion requests on record

`server/identity/deletionRequests.ts`, table `core_deletion_requests` (migration 051, SQLite and Postgres),
`tests/core-deletion-requests.test.ts`. It only remembers the request. A shared workspace carries on with its remaining
members when someone deletes their account; the handover is the account service's and is not part of this. It deletes
nothing, shows nothing and sends nothing, and nothing reads the rows yet.

**Switch.** `SHARED_SPACE_WARNING=record` stores. Unset, `off` or any other value is off (the default): the two events
are answered `202 {ok, ignored}` exactly as before, no account is read, and nothing is written. The variable is read on
every use.

**What is stored.** One row per request, keyed by the core's `deletion_id`: the person (`sub`), `account_version`,
`requested_at`, the planned day (`final_at`), a status, where it came from (`webhook` or `poll`) and when it was last
checked. The events are taken in every authority mode. What the core does is described here per core 1.18.1 code; it
has not been tested against a core.

**The three statuses.**

* `pending`: the request stands. One person never has two pending rows (a unique index refuses a second one).
* `cancelled`: the person's own cancel event arrived. Nothing makes the row pending again: a new request has a new id,
  and a cancelled id is not used again.
* `ended`: this server's own conclusion that the request is over: a newer request arrived, or an account read named
  another request or said none is open. Because it is a conclusion, it can be corrected: an account read that names
  the row makes it pending again, and its cancel event makes it `cancelled`.

That is how the two are told apart when a read names a closed row: `cancelled` came from the person and stays;
`ended` came from us and gives way to the read.

| Case | Result |
|---|---|
| Request for a new id, with a version above every stored one | stored `pending`; the person's pending row with a lower version becomes `ended` |
| The same event again | nothing changes |
| Cancel, with or without a version | its own id becomes `cancelled`, in either order: a cancel that arrives first leaves a `cancelled` row and the late request changes nothing |
| Request with an `account_version` at or below the highest stored for the person | an old event: ignored |
| New request after a cancel (new id, higher version) | stored `pending` |
| Request without a usable `account_version` (missing, not a whole number, negative, too large), or while the person's pending row has no version | not ordered: the account is read, and only what the read says is stored (below) |
| Either event once an erasure task exists for the person (`account.deleted` was received) | ignored |
| Nobody here has that `sub`, or the event has no usable `deletion_id` | 202, nothing stored |
| The id is another person's row | ignored, the row is not changed |

`account_version` is compared only between one person's account events, never with organisation or membership
events. A moved `final_at` and a hold do not raise it and send no event, so the planned day is never decided by the
version.

**A request that cannot be ordered.** The core always sends a version, so this is a guard. Such an event triggers
`GET /v1/accounts/{sub}`. If the read names this request, the row is stored (or confirmed) with the event's dates. If
it names another one or none, nothing is stored from the event and it is answered 202. So too when `/v1/accounts`
itself refuses the read of this account (403, 404). Every other failed read answers 503 and the core sends the event
again: a 401, any refusal by the token endpoint (also `invalid_client` and `invalid_scope`), 408, 429, 5xx, no answer.
When something of the person was stored or closed during the read, the account is read once more; if that happens
during the second read too, the webhook answers 503.

**The answer.** 202 with `recorded: true` when a row was written or changed, else `ignored: true`. 503 on a database
failure or when a needed account read could not be made or applied, so the core retries. Neither the log line of such
a failure nor an alert holds the person's id.

**The account read.** While the switch is on, the 6-hourly housekeeping reads `GET /v1/accounts/{sub}` for people with
a pending row (up to 50 a pass, the longest unchecked first; every read writes `checked_at`, whatever it found). The
read is taken by its status, never by a missing request alone:

| The read says | Result |
|---|---|
| `deleting` and a request that is pending here | the planned day becomes the one read, also at the same version, earlier or in the past. A day in the past changes nothing else: an account on hold reads like this |
| `deleting` and a request that is not on record | stored `pending` (`poll`, with the read's version); the person's other pending row becomes `ended` |
| `deleting` and a request that is `ended` here | pending again; the other pending row becomes `ended` |
| `deleting` and a request that is `cancelled` here | nothing changes |
| `active` or `suspended`, and no request | nothing is open: the pending row becomes `ended` and takes the read's version when that is higher (this is also how a cancel that was missed, for example while the switch was off, is caught up) |
| `deleting` or `deleted` with no request, no status, an unknown status | no status changes. `deleted` with no request means the final erasure has begun; it is not a cancel |
| 404, an error, no answer | written on the row (`check_error`), nothing else. A 404 is not proof of an erasure or of a cancel |
| a version below one already stored for the person | the read is from an earlier time: ignored |
| a row of the person was stored or closed after the read was begun | the read may be from before that change: ignored. For an event that is waiting for it the account is read once more; housekeeping reads again on a later pass |

Reading the account needs `core:accounts.read` in `CORE_SERVICE_SCOPES`. It is not in the default and must not be
added before the core's owners confirmed the grant for that environment: an ungranted scope fails the whole
service-token request (`invalid_scope`), which stops every core read, not just this one. Without it the events that
carry a version are still stored and the planned day stays as the request event said.

**Several processes.** Every transaction that changes a person's requests first locks that person's account rows
(`lockPerson`; on Postgres a row lock, SQLite has one writer). Two events, an event and a read, or an event and the
deletion of the account then run one after the other, and the second sees what the first wrote. Without it a cancel
could run while the request's row was not yet committed, write nothing and be lost
(`tests/core-deletion-requests-pg.test.ts`, two real connections).

**Personal data.** The row holds the person's id at the core. The erasure removes every row of the person (`purgeSub`,
counted in the confirmation as part of `core_records_deleted`), and so does deleting the account here
(`server/accounts.ts`), pending rows too. `cancelled` and `ended` rows are deleted 90 days after they closed, and rows
of any status whose person has no account here are deleted by the same housekeeping, switch on or off. A `pending`
row of a person who is still here is never pruned, however old its planned day.

**Known gap.** 90 days after a cancel nothing here remembers it. If the core then replays the request event, it is
stored as pending again, until the next account read (`active`, no request) ends it. Without `core:accounts.read` it
would stay pending. Nothing acts on the rows yet; a later change that does must not rely on a row older than the
last successful read.

**Switched off after rows were stored.** No account is read and no event or read changes a row. The rows stay as they
were (a cancel sent meanwhile is not stored; the first read after the switch is on again catches it up). The prune,
the erasure and the deletion of an account here still remove rows.

**Requests that are never found later.** A request made while the switch was off, or while an older version was
running, is answered 202 and not stored, and nothing finds it afterwards: only people who already have a pending row are
read. So the rows are not a complete list of open requests. Before anything relies on them, a catch-up is needed (a
one-time read of the accounts here, or a list from the account service).

**Rollback.** Migration 051 only adds a table; an older version starts and runs with it. An older version does not
remove request rows at an erasure, so if rows were stored (the switch was on), empty the table before running the older
version for any length of time. Events received by an older version are answered 202 and are not stored, and need the
catch-up above.

## Native

Not built. Until the native apps handle `shared`, Delete account in them gets the 409 above, whose message sends the
person to the web app. Apple requires working in-app deletion, so production should get this together with the native
change, or with `CORE_ACCOUNT_DELETE_APP=off` until then. What native needs:

* Read `deleteConfirm: "shared"` and `sharedDeleteUrl` from the preview; show the same card and dialog text (same i18n
  keys under `account.delete.*`); no password field and no "Confirm with your Notivelo account" step.
* Open `sharedDeleteUrl` in the system browser. `return_to` stays the web app's https origin: the core drops custom
  schemes and loopback.
* Handle `409 delete_at_core` from `DELETE /auth/account` the same way.
* When the account is gone (401 on refresh, or `/me`), sign out and clear local data as for any ended session.
