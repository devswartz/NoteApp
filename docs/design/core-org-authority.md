# The identity core as the authority for workspaces, memberships and roles (N0 + N3)

Status: **built, dark** (`WORKSPACE_AUTHORITY` defaults to `local`; production behaviour is unchanged until the flag is
flipped). N0 (reads, cache, sweep, inbox, cutover CLI): branch `feat/core-org-authority-n0`. N1 import tooling:
[core-org-import.md](core-org-import.md). **N3 (core-first writes, user-bound core token, accept-pending, personal
workspaces, `org.closed` retention, native fields): branch `feat/core-org-authority-n3`** (N0 + N1 merged in). N2 was
skipped on the owner's direction (direct cutover, no shadow soak); `shadow` with `CORE_WRITES=1` rehearses N2b on
staging. Source documents (Church Platform, shared folder `core/`): the Notivelo change spec
`notivelo-core-org-authority-change-spec.md` (§1–§4, §7, §8), the orgs contract `core-v18-orgs-contract.md` v0.5
(§3 reads, §6/§6.1/§6.2 webhooks, §14 as built in core-v1.9, §15 core-v1.10: auto-accept and accept-pending; §14/§15
win), ADR-080 (user-bound /v1 tokens, option A), ADR-081 (native clients write at the core) and
`core-service-tokens-contract.md`. Earlier identity work: [core-auth-migration.md](core-auth-migration.md).

Owner decisions applied (2026-12-12): role mapping owner→owner, admin→admin, member→member, guest→viewer, unknown→viewer
(logged once), Notivelo writes `roles: []`; **Q7** only owners promote to / demote from admin or owner (core mode; local
unchanged); **Q5** auto-accept of pending invites at sign-up is kept (seam below); **Q8** native apps keep membership
management (no `manage_on_web`); **Q12** auto-create workspaces for unmapped visible team orgs with Notivelo installed,
core mode only; rollback from `core` to `shadow`/`local` keeps working with the local tables intact.

## What is built (N0)

| Piece | Where |
|---|---|
| Migration **039** (SQLite + Postgres twin, identical shape): `org_workspaces` + `kind`, `org_version`, `org_status`, `mapped_by`, `synced_at`; `core_ignored_orgs`; `core_memberships.display_name` + index on `org_id`; `workspace_members` + `membership_version`, `synced_at`; `core_sync_state`; the inbox columns of `core_webhook_events` (`payload`, `org_id`, `subject`, `status`, `attempts`, `processed_at`, `error`, `next_attempt_at`); `core_write_log`; `core_invite_grants`; `workspace_authority_mismatches`; `workspace_members_pre_core` | `server/migrations/039-core-org-authority.sql`, `server/migrations/pg/039-…` |
| The flag `WORKSPACE_AUTHORITY=local\|shadow\|core` with a runtime override | `server/identity/authority.ts`, `GET/PUT /api/admin/workspace-authority` |
| The `notivelo-core` service token (`private_key_jwt`, ES256) | `server/identity/serviceToken.ts`, used by `core.ts` `coreApiRequest` |
| `/v1` reads: org, point lookup, member list, delta pages | `server/identity/coreDirectory.ts` |
| The sync module (the only writer of the core-fed caches): delta sweep, sign-in `?sub=` reconcile, point lookup with TTL, org updates, auto-create | `server/identity/orgSync.ts` |
| Webhook inbox at `POST /api/core/webhooks` and its worker | `server/identity/webhookInbox.ts`, `webhookSecrets.ts`, `routes.ts` |
| The one removal function `applyMembershipEnded` (the member route uses it, same local behaviour) | `server/identity/membershipEnded.ts` |
| Shadow compare and the request middleware (shadow: compare; core: suspended org 403, fresh membership) | `server/identity/shadow.ts`, mounted in `server/routes/index.ts` |
| Cutover helpers and the operator CLI (full diff, snapshot, rebuild check/apply, restore) | `server/identity/cutover.ts`, `server/identity/orgAuthorityCli.ts` |
| Key generator for the service client | `scripts/core-key-gen.mjs` |
| Tests (fast suite) and the mock core's `/v1` org API | `tests/core-org-authority*.test.ts`, `tests/fixtures/mockCoreDirectory.ts` |

N3 added the rest (sections below): the user-bound core token in the BFF, the core-first write path, accept-pending,
personal workspaces for new users, the `org.closed` retention job, the native fields and the cutover runbook.

### Migration numbering

039 because 038 is reserved for another change. Both runners skip by recorded number, not by "highest applied":
SQLite (`server/db.ts migrate`) checks each migration against `schema_migrations`; Postgres (`server/platform/db/pg/migrate.ts`)
does the same and only requires a twin per SQLite file. So 039 applying before 038, and 038 applying later on a database
that already has 039, both work (pinned in `tests/core-org-authority-migration.test.ts`). Neither depends on the other.

## Flag states

| State | Reads from the core | `workspace_members` | Webhooks (`/api/core/webhooks`) | Access checks |
|---|---|---|---|---|
| `local` (default; every local-only install) | none new (the old hourly per-sub sweep and sign-in projection as before, only when `CORE_API_URL` is on) | Notivelo's own, written by routes | old synchronous handler, unchanged | local |
| `shadow` (N2) | sign-in `?sub=`, delta sweep every 15 min (and at start), webhook inbox | unchanged (local truth) | inbox → cache only (`core_memberships`, org cache columns) | local; each workspace request also compares with the core's answer and logs to `workspace_authority_mismatches` (one open row per kind, workspace, user; resolved when they agree) |
| `core` (N3) | as shadow, plus a §3.5 point lookup when a row is older than the TTL, missing, or the request is a sensitive write | a cache built from `core_memberships ⨝ org_workspaces ⨝ users.external_sub`; members without an account listed by display name (`id: null`) | inbox → cache and access (role changes, removals via `applyMembershipEnded`, org rename → workspace name, closing/closed → viewer, suspended → 403, uninstalled → no access) | the cache |

- **Preconditions.** `shadow`/`core` need `AUTH_MODE=oidc`, `CORE_API_URL` set (not `off`) and the `notivelo-core` key file
  readable. A local-only install (AUTH_MODE `local`/`both`, no issuer, `CORE_API_URL` unset or off) is forced to `local`
  (logged once). A configured install that asks for shadow/core without a readable key refuses to start in production;
  `PUT /api/admin/workspace-authority` answers `409 authority_unavailable` with the reason (never key material).
- **Runtime override** exactly like `auth-mode`: file `<DATA_DIR>/workspace-authority` (`WORKSPACE_AUTHORITY_FILE`), one
  word; `PUT /api/admin/workspace-authority {"mode":"shadow"}` writes it, `{"mode":null}` deletes it (back to the env).
  `GET` shows mode, requested, runtime, env, problem, sweep status, inbox counts and open mismatch counts.
- **Rollback.** `core` → `shadow` or `local` at any time: `workspace_members` is current (it is what core mode served), the
  local write paths were never removed, and no local table is dropped before N4. `restore-snapshot` puts the
  pre-cutover copy back if ever needed (a drill tool, not part of a normal rollback).

### Role mapping

`owner → owner`, `admin → admin`, `member → member`, `guest → viewer`, anything else → `viewer` (logged once per value).
App roles are never read. A closing or closed org caps every role at `viewer` (read-only, Q10); a suspended org answers
`403 org_suspended`; a suspended membership removes only the access row (grants and teams stay until it is lifted).

### Reads (spec §3)

- **Sign-in:** `GET /v1/memberships?sub=` → the cache rows of that sub (rows not listed as active with Notivelo
  enabled end) → core mode rebuilds the user's memberships and auto-creates workspaces for unmapped team orgs. A `404`
  there means the core API is off: alert `core_api_off`, nothing changes (existing access stays, ADR-063).
- **Delta sweep:** `GET /v1/memberships?changed_since=<token>` every 15 minutes (`CORE_SWEEP_INTERVAL_MS`), 2 s after
  start, and after `app.installed` or a failed webhook. Each page is one transaction; the token is stored only with
  the last page, in the same transaction. Versions at or below the stored one are ignored (a repeat only refreshes
  `synced_at`). `410` or `400` on the token → full read from `s_0`; after a full read, live cache rows it did not list
  end. `orgs_complete: false` (or 1000 entries from an older core) → every mapped org is re-read with
  `GET /v1/orgs/{id}`. Two missed sweeps in a row raise `core_sweep_missed`.
- **Point lookup (core mode):** a `workspace_members` row older than the positive TTL (60 s, or 5 min once a webhook
  secret is installed; `CORE_MEMBERSHIP_TTL_S` overrides), a missing row (not in the 60 s negative cache), or a
  sensitive request (non-GET on `/workspaces/:id/members|invites|notebook-access|export` or a `/share` path) triggers one
  `GET /v1/orgs/{org}/members/{sub}` per (org, sub), shared by concurrent callers. `404` → the membership ends now and is
  negative-cached 60 s. A core outage keeps the current state (nothing new is granted).
- **Service token:** client `notivelo-core`, `client_credentials` with a `private_key_jwt` assertion (ES256, header kid,
  `iss = sub = notivelo-core`, `aud` = the token endpoint, fresh `jti`, `exp` = now + 60 s), `resource` = `CORE_API_URL`,
  scope `core:orgs.read core:members.read` (+ `core:orgs.write` with `CORE_ORGS_WRITE=1`). Reused until 30 s before
  `exp`; concurrent callers share one request. A `401` from `/v1` gets one new token and one retry; a second `401`
  fails closed and raises `core_api_unauthorized`. A refused token request raises `core_service_token_refused`.
  Without a readable key file the old `client_secret_basic` token is used (today's behaviour for `local`).
  `CORE_SERVICE_AUTH=private_key_jwt` uses the notivelo-core token for every `/v1` call in **every** mode, `local`
  included, with no fallback: for a core that refuses `client_credentials` on the web client (core-v1.13, e.g. the
  staging core). Without it, `local` there cannot link a core-only account at its first `/mcp` call
  (`GET /v1/accounts/{sub}`) and the `?sub=` sign-in sync fails (logged, sign-in still works).

### Webhooks (spec §3, contract §6.1, §14.2)

In shadow/core: verify (`Core-Signature: t=…,v1=…`, any `v1` against any secret, ±300 s, raw body) → insert into
`core_webhook_events` (`status received`; the id is the dedupe key, kept 72 h) → `202` (`200` for a duplicate) → the
worker applies in arrival order: `membership.added|role_changed` → point lookup (skipped when the version is not newer);
`membership.removed` → ends at once, no fetch; `org.updated` → `GET /v1/orgs/{id}`; `org.closed` → read-only;
`app.installed` → org re-read + sweep (+ auto-create in core mode); `app.uninstalled` → every membership of the org
ends; `account.suspended` → revoke sign-ins (as before); `entitlement.changed` → as before; `app.webhook_test` and
unknown types → ignored. A failed apply is retried after 1, 2, 4 … 60 min; after 8 attempts it is `failed`, alert
`core_webhook_failed`, and a sweep runs. In `local` the old synchronous handler runs, unchanged.
`account.deleted` (every mode) bypasses the inbox: it becomes an erasure task, see
[core-account-erasure.md](core-account-erasure.md).

### Shadow compare and the full diff

- Every request with `/workspaces/<id>` in its path compares the caller's local role with the core's answer from the
  cache (at most once a minute per pair). Kinds: `local_only`, `core_only`, `role`, `unmapped_workspace` (the workspace has
  no org), plus from the tools `user_not_linked`, `core_only_no_account`, `workspace_id_taken`.
- `diff` (CLI) compares every workspace's `workspace_members` with the core's member list (`GET /v1/orgs/{org}/members`,
  live; org = the mapped org, else the workspace id, as the kept-id import made them). Usable before the N1 import and
  before cutover. Counts and workspace ids only; `--log` also records each difference.

### Cutover (N3) with the CLI

Run in the app container (same env as the server):
`node --import tsx server/identity/orgAuthorityCli.ts <command>`

| Command | Does |
|---|---|
| `status` | mode, problem, sweep, inbox and mismatch counts |
| `diff [--log]` | local vs core, live (counts + workspace ids) |
| `sweep` | one delta sweep now (shadow/core) |
| `snapshot [--replace]` | copy `workspace_members` to `workspace_members_pre_core` (refuses to overwrite without `--replace`) |
| `rebuild-check` | rebuild from the cache in a transaction, diff with the snapshot (counts: same, roleDiff, onlyInSnapshot, onlyInRebuild, unmappedWorkspaces, unlinkedUsers, differing workspace ids) |
| `rebuild --apply` | bring `workspace_members` of every mapped workspace in line with the rebuild, as a diff (rows the same stay; only real joins, leaves and role changes reach the change feed; a cache rebuild: grants, teams, shares untouched). Before 2026-12-15 this deleted and re-inserted every row, which told each member's native apps they had left and joined again (see migration 043) |
| `restore-snapshot --yes` | `workspace_members` := the snapshot (drill) |

Order at N3: `shadow` running with 0 unexplained mismatches → `sweep` → `snapshot` → `rebuild-check` (expect only
explained differences) → flag `core` → `rebuild --apply` → `rebuild-check` again.

### Accept-pending and invitation extras (Q5, contract §15)

The core auto-accepts a pending invitation for a verified email at its own sign-in (core-v1.10, always on). After every
web sign-in in core-writes mode Notivelo also calls `POST /v1/invitations/accept-pending` with the new session's user
token (`server/identity/routes.ts afterCoreSignIn`; logged in `core_write_log` as `accept_pending`), re-runs the
`?sub=` reconcile when it joined anything, then hands out the invitation extras: `core_invite_grants` rows (teams and
notebooks named when inviting, Q4) whose `email_hash` (SHA-256 of the normalized local `users.email`) matches, for
workspaces the user now belongs to; expired rows are pruned. The same extras step runs after every core-mode `?sub=`
reconcile (also the native link). A failure never blocks the sign-in. Local invites (`workspace_invites`), their mailer
and their auto-accept at sign-up are off while writes go to the core; single-page invites stay local.

## N3: core-first writes

### Flag states and writes

| State | Membership and workspace writes | Local invites + mailer | Sign-in asks for |
|---|---|---|---|
| `local` | local, as before | on | the app API only |
| `shadow` | local, as before (reads compared) | on | the app API only |
| `shadow` + `CORE_WRITES=1` (staging rehearsal of N2b) | **core first**, then written through to the local tables (local stays the truth) | off (the core sends invitations) | both resources + `core:orgs.manage` |
| `core` | **core first**, then the sync module updates the caches (`core_memberships`, `workspace_members`, `workspaces.name`, `org_workspaces`) from the core's answer | off | both resources + `core:orgs.manage` |

### User-bound core token (ADR-080 option A; `server/identity/sessions.ts`)

- **Sign-in** (`beginLogin`): with core writes on, `scope` gains `core:orgs.manage` and the request carries **two**
  `resource` parameters: the app API (`OIDC_AUDIENCE`) and `CORE_API_URL`. The code exchange takes the app API (as
  before).
- **Core token**: `coreUserToken(sessionId)` refreshes with `resource=<CORE_API_URL>` and caches the access token in
  memory per web session until `exp − 30 s`. The rotated refresh token is stored first. Never logged, never stored.
- **Single flight**: `withSessionRefreshLock(sessionId)` serialises **every** refresh of a session (the app-API
  refresh in `ensureFresh` and the core refresh), and concurrent callers of either share one request. Web clients have
  no refresh-reuse grace at the core, so two at once would revoke the grant.
- **Old sessions**: a session authorised without the core resource gets `invalid_target` (or a token without
  `core:orgs.manage`) → `401 {"code":"reauth_required"}`. The web app (`src/api.ts`) then navigates once (at most once a
  minute) to `/api/auth/oidc/login?silent=1&return=<this page>`: `prompt=none`; when the core needs an interaction
  (`login_required`, `consent_required`, …) or returns no refresh token, the server falls back to the normal sign-in for
  the same page. The new session replaces the browser's old one (the old row is revoked locally only; the core grant is
  not revoked). Back on the page the members panel says "please make that change once more".
- A `401 invalid_token` from `/v1` gets one fresh core token and one retry, then `reauth_required`.
- Native and password tokens have no user-bound core token on the server: a membership write from them answers
  `409 {"code":"manage_at_core","error":"<a full sentence>"}` (the native contract: the apps switch to the core directly
  on this code, older builds show the sentence). Native apps write at the core
  themselves (ADR-081, Q8); there is **no** `manage_on_web`.

### Routes (`server/routes/workspacesCore.ts`; dispatched first thing in `server/routes/workspaces.ts`)

| Route | Core call | Token | Afterwards (sync module, `server/identity/writeThrough.ts`) |
|---|---|---|---|
| `POST /workspaces` | `POST /v1/orgs {kind:"team", name, owner_sub}` | service (`core:orgs.write`, `CORE_ORGS_WRITE=1`) | workspace with **id = org id**, seeded, `org_workspaces(mapped_by created)`; icon/colour local. A retry with the same key gets the same org (core replay) and finds the workspace |
| `POST /workspaces/import` | `POST /v1/orgs` once the archive is valid | service | the import uses the org id; mapped after it commits |
| `PATCH /workspaces/:id` (`name`) | `PATCH /v1/orgs/{org}` `If-Match: "<org_version>"` | user | org cache + `workspaces.name` (shadow: also the local name). Icon and colour: local, no core call |
| `DELETE /workspaces/:id` | none | — | `409 {"code":"manage_at_core","url":"<core origin>/orgs/{org}"}` (Q9); the web app offers to open the page. Data follows `org.closed` (Q10) |
| `POST /workspaces/:id/members` | `POST /v1/orgs/{org}/invitations {email, org_role, roles:[], return_to:"<PUBLIC_URL>/w/<ws>"}` | user | extras → `core_invite_grants` under the invitation id. Personal workspace: `409 personal_org`. Role `owner`: `400` (invite as admin, then promote); `admin` only by owners (Q7) |
| `GET /workspaces/:id/members` → `invites` | `GET /v1/orgs/{org}/invitations` (owners/admins, not cached) | user | no web session or a core failure: `invites: []`, `invitesUnavailable: true` |
| `POST …/invites/:email/resend` | `DELETE …/invitations/{inv}` then `POST …/invitations` (Q3) | user | extras move to the new invitation id |
| `DELETE …/invites/:email` | `DELETE /v1/orgs/{org}/invitations/{inv}` | user | extras dropped |
| `PATCH …/members/:userId {role}` | `PATCH /v1/orgs/{org}/members/{sub} {org_role, roles:[]}` `If-Match: "<membership_version>"` | user | the answer's member (version) → cache → `workspace_members` |
| `DELETE …/members/:userId` (other / self) | `DELETE …/members/{sub}` / `…/members/me`, `If-Match` | user | `endNow` → `applyMembershipEnded` (the one removal) |
| `POST /workspaces/:id/transfer-ownership {userId, keepAs}` (new; 404 unless core writes) | `POST /v1/orgs/{org}/transfer-ownership {to_sub, keep_as}` | user | both memberships re-read and applied. Several owners: `PATCH … {role:"owner"}` |
| `GET /invites/:token`, `POST /invites/:token/accept` (a workspace invite) | none | — | `410 {"code":"invite_moved"}` "check your email for the new invitation". Page invites unchanged |

`:userId` may be `sub:<sub>` for a core member who never signed in to Notivelo (listed with `id: null`, `sub`).
Order of checks: the local role first (cheap 403/404, Q7 matrix), then the core decides.

### Service token writes (guard; Church Platform's condition for `core:orgs.write`)

The `notivelo-core` **service** token writes **only** `POST /v1/orgs` (new team workspaces made without a web session
and the workspace import), and always with `owner_sub` = the acting user's sub. One guard in the core client
(`server/identity/core.ts assertServiceTokenRequest`, called by `coreApiRequest` and first thing in `coreWrite` with the
actor's `users.external_sub`) throws before anything is sent for any other write method or path with the service token,
for `POST /v1/orgs` without `owner_sub`, and for an `owner_sub` that is not the actor's: `500 service_write_refused`,
alert `core_service_write_refused`, no `core_write_log` row. Reads (`GET`) are unaffected. Tests:
`tests/core-org-authority-units.test.ts` (the guard) and `tests/core-org-writes.test.ts` (refused role, removal, invite
and foreign-owner creates reach neither the core nor the log; the route's create passes the actor). **Temporary:**
kept for as long as native creates and the import use the service token (see the 2026-12-13 note below; the former
target of 2026-12-19 for removing it is withdrawn).

**Update 2026-12-13 (service token, 2026-12-19 core change).**

1. The core removes the `notivelo-web` `client_credentials` grant on **2026-12-19**. `CORE_SERVICE_AUTH=private_key_jwt`
   is therefore required on every environment (prod and staging have it; it must be in the persistent env file, not
   just the shell). The legacy `serviceToken` path (web client secret) is dead after that day and can be removed later.
2. `core:orgs.write` **stays** on `notivelo-core` (it was dropped from the 12-19 change): team-workspace create and the
   import still use the service token, so `CORE_ORGS_WRITE=1` stays required in core mode.
3. The core now also supports **user-token create**: `POST /v1/orgs` with the web user's token (aud `<issuer>/v1`, scope
   `core:orgs.manage`, client `notivelo-web`; `owner_sub` omitted or equal to the user; the app is auto-installed; core
   contract §14.3). Planned for later, after the store release and the flip: web creates move to the user token; native
   creates and the import keep the service token for now.
4. Fallback: if the core answers the token request with `invalid_scope` (400) and `core:orgs.write` was asked for,
   `serviceKeyToken` retries **once** without it, raises the alert `core_service_scope_dropped` and caches that token like
   any other. Reads keep working; creates that need `orgs.write` then fail with the core's 403. If the retry fails too, or
   for any other error, nothing changes: alert `core_service_token_refused`.

### Idempotency, versions, errors (`server/identity/coreWrites.ts`)

- **Idempotency-Key** on every core write (POST, PATCH, DELETE; §14.3 requires it): the client's `Idempotency-Key`
  header (the web app sends one per user action and reuses it on its own retry), prefixed `notivelo:`, else
  `notivelo:<uuid>`; one action making two calls (resend) suffixes `:revoke` / `:invite`. The key is written to
  `core_write_log` (action, workspace, actor, target sub, request hash; no emails) **before** the call and updated
  with the core's status and request id after it; the same key with another request: `422 idempotency_key_reused`;
  older than 24 h: `422 idempotency_key_expired`.
- **If-Match**: the cached `org_version` / `membership_version` (a point lookup when the cache has none). `412` →
  re-read with the service token; when the wanted state already holds it counts as done, else `412 version_conflict`
  "changed by someone else, reload".
- **Error map** (spec §4): `400/422` → `400` (+ `field`); `401` → one new token, then `401 reauth_required`;
  `403 insufficient_scope` → `401 reauth_required`; `403 forbidden_role` → `403` "ask an owner"; `404` → `404` and the
  actor's/target's cached membership is re-read (a 404 ends it); `409 last_owner|already_member|personal_org|
  invitation_used|org_not_active` → `409` with the code and a sentence; `410` → `410`; `412` as above; `428` → `500` +
  alert `core_write_precondition_missing`; `429`/`5xx`/timeout/unreachable → `503 core_unavailable` with
  `Retry-After`, **nothing written locally** (the next sweep or point lookup settles an unknown outcome).
- **Local writes only after a 2xx**, from the answer, through the sync module. Routes never write `workspace_members`,
  `workspace_invites` or `workspaces.name` themselves: `tests/core-org-writes-static.test.ts` (code search) pins it,
  `tests/core-org-writes.test.ts` checks each action leaves a `core_write_log` row.

### Personal workspaces for new core users (spec §1)

At a core-mode sign-in, the `?sub=` answer's `org_kind: personal` org (the user its owner) with no `org_workspaces` row
and not in `core_ignored_orgs` → a workspace **with id = the org id**, personal seed content,
`org_workspaces(kind personal, mapped_by personal_new)`. This holds whatever else the user owns (a user whose solo
workspace was imported as a team by an N1 override still gets one for the minted personal org). Single-flight per
user; an id already taken by an unmapped workspace is skipped and logged as a mismatch. In core mode a new account no
longer gets a random-id personal workspace at creation.

### Account deletion with core writes (`server/accounts.ts`)

`core`, or `shadow` + `CORE_WRITES=1`: deleting a Notivelo account makes no membership write of its own. The core
allows no member write with a service token (§14.3), so an owned, mapped workspace with no other owner and someone
else still in it (an admin who would have been promoted, or members who would lose it) **refuses** the deletion:
`409 core_owned_workspaces` with the workspaces (`workspaces: [{id, name}]`), and the deletion preview lists them as
`blockedWorkspaces` ("make another member an owner, or ask the others to leave, then delete"). An owned mapped
workspace where the user is the only member is deleted as before (the org stays at the core; its content is gone).
Unmapped workspaces follow the local rules. `workspace_invites` (the frozen rollback copy) is left alone: rows the
user sent are re-pointed to the stand-in user; single-page invites to their address are deleted as before. Their
`workspace_members` rows go with the user row (cascade); the core's own memberships of the account are untouched (the
core account is not deleted). `local` and `shadow` without `CORE_WRITES`: unchanged.

How the deletion is confirmed (password, or a recent re-authentication at the core for accounts created there and for
everyone in `AUTH_MODE=oidc`): [account-deletion-reauth.md](account-deletion-reauth.md). The 409 above applies after it.

### Closed orgs (Q10; `server/identity/orgRetention.ts`, migration 040)

`org.closed` (and an org read as `closed`) makes the workspace read-only at once (every role capped at viewer) and
stores `org_workspaces.closed_at` (the event's or the read's `closed_at`, else the time first seen; a time in the
future is stored as the time it was seen). An hourly job
(core mode only) deletes a workspace whose org closed more than **30 days** ago through the same code as the old
delete route (rows cascade; uploads and template files removed) and records a team org in `core_ignored_orgs`
(`closed_content_deleted`) so it is never re-created. No schema change came with the rules below.

**The clock follows the status.** `closed_at` is set only while the stored status is `closed`:

- any change of the status away from `closed` clears it, so a later closing counts its own 30 days. The core does
  not reopen a closed org today; this is protection for a repair on its side, not a described flow;
- a repeated `org.closed`, or a read that says `closed` again, keeps the clock that runs;
- an `org.closed` whose `org_version` is lower than the stored one is ignored, and a read with a lower version than
  the stored one does not change the status: a late event or answer cannot close an org again that a newer one
  reopened, nor restart the clock. Our own markers without a version (`uninstalled`, `not_visible`) are still
  replaced by the core's answer;
- a 404 on a refresh and `app.uninstalled` no longer overwrite `closed` (they used to, and the row then left this
  job for good with its content kept and nobody told). Rows overwritten that way before this change cannot be told
  from really uninstalled orgs and are not repaired;
- a row that is `closed` without a `closed_at` (from before these rules) gets a clock from the job, after a read at
  the core (`closed` or a 404 starts it; another status is applied instead; no usable answer: no clock in that run,
  counted as `clockFailed`). The clock **always starts at the time of that run**, never at the core's older
  `closed_at`: such a row was never due before, so its content gets 30 days from the moment the job first sees it.
  At most 50 such rows per run, the ones tried longest ago first;
- an older `closed_at` from the core never moves a running clock earlier, and a `closed_at` in the future (a fault
  at the core) counts as the time of the run, on the event and on the re-read. On the re-read that moves the clock
  to "now" each time the org comes due while the core keeps answering so: the content stays, and the alert
  `closed_org_future_closed_at` says why.

**Nothing is deleted on the stored row alone.** For each due org the job goes through this, in this order:

1. The operator's hold (below): a held org is skipped, the core is not asked.
2. The org is read again at the core (`GET /v1/orgs/{id}`, outside any transaction):

   | The core answers | What the job does |
   |---|---|
   | 200, `closed` | goes on. A `closed_at` later than ours moves our clock later (never earlier, never past the time of the run); if the org is then no longer due, it waits |
   | 200, `active`, `suspended` or `closing` | not deleted; the status is applied (the clock is cleared with it). With a version **below** the stored one nothing is applied: the content is kept, counted as `keptStaleVersion`, and an alert is logged (`closed_org_stale_version`). An older answer must not reopen the row, and a row that stays closed with an answer nobody can apply needs a person |
   | 200, a status outside those four | no usable answer: not deleted, nothing applied, asked again on the next run |
   | 404 | not deleted, and **never read as closed**: for the core, 404 means the org is alive but the app is not installed there, or the id is unknown. The row stays `closed`, so it is seen again on every run. See "Kept orgs" below |
   | no answer, an error, 200 without a `status` or with another org's id | not deleted; the next hourly run asks again |

   The status is compared trimmed and in lower case (`Closed` is `closed`), and is stored that way.
   The core answers 200 `closed` for an org this app was ever installed in, also after its own purge (a short form:
   id, kind, status, closed_at); core v1.18.0 sends no `closed_at` in the full read of a closed org. Both are handled.
3. A **personal** org is **never deleted by this job**, whatever is on record (`org.closed` alone never deletes a
   personal workspace, and neither does this job with an `account.deleted` on record). The `account.deleted`
   erasure decides on it, by its full rule: ownership, a fresh read at the core that says personal and closed, and
   nobody else in the workspace ([core-account-erasure.md](core-account-erasure.md)). What the erasure keeps, an
   operator decides on (`GET`/`POST /admin/account-deletions/kept`). The job only reports a personal org whose 30
   days have passed, at most once a day, with what it found (the cases follow).
   The org counts as personal when **either** the mapping row or the core's answer says so (a row written without a
   kind says `team`, the column's default); the mapping is read once more inside the deleting transaction, and one
   that says personal by then is left alone (`changedMeanwhile`).

   Why not delete on a task that names the owner, as the job did until this rule: the job cannot ask what the
   erasure asks. It has no map of the person's former orgs, it runs after accounts may be gone (work then names the
   "Deleted user" stand-in), and a second place that deletes personal workspaces by a weaker rule is a second place
   to get it wrong. A task that is still open will delete the workspace itself when its rule holds.

   **A task on record.** A task "names the owner" when an `account.deleted` task still holds the account
   (`core_account_deletions.sub`: open, erased or failed) for an owner of the org (`org_role` owner in the mirror,
   any letter case), or for the account that made a workspace Notivelo itself created for the org
   (`mapped_by = 'personal_new'`). In practice that is a task whose erasure has not run yet (recorded, switched off
   or retrying): the erasure purges the sub's mirror rows and turns the creator into the "Deleted user" stand-in.
   Such an org is kept and alerted: `closed_personal_org_left_to_erasure` (counter `keptPersonal`) when nobody else
   is in the workspace, `closed_personal_org_shared` (counter `keptShared`, with the reason) when someone is.

   **The erasure's mark keeps.** When the `account.deleted` erasure keeps a personal workspace of the erased owner
   because someone else is in it, has a share in it or has work in it, it writes
   `org_workspaces.mapped_by = 'personal_erased'` in the same transaction that marks the task erased
   ([core-account-erasure.md](core-account-erasure.md)). The mark names nobody and outlives the task's `sub` and
   `org_ids` and the purge of the mirror. It says the owner's account was deleted, and it also says the workspace
   was kept for other people. Whether those people are still there cannot be told later: once they delete their
   accounts, what they wrote names the "Deleted user" stand-in, like the erased owner's own work. So a marked
   workspace is reported as one the erasure kept, whoever is left in it and whatever a task says: counter
   `keptByErasure`, alert `closed_personal_org_kept_at_erasure`. The mark is asked before the tasks. A live account that is still tied to an owner of the org in the mirror makes
   it "no evidence" instead (`keptPersonal`); kept either way. (Until this rule the mark counted as evidence to
   delete on once nobody with a living account was left; that deleted the work of people who had left Notivelo.)

   **Kept by the erasure.** A personal org whose workspace an `account.deleted` task kept and is not confirmed for
   (a `kept:` entry on the task, `shared` or `unknown`; [core-account-erasure.md](core-account-erasure.md) "A task
   that keeps a workspace") is left alone by this job as long as that entry exists, whatever the job itself would
   find: counter `keptByErasure`, alert `closed_personal_org_kept_by_erasure`. The erasure asked its question before
   the owner's account was deleted and could see what this job no longer can (work that now names the "Deleted
   user" stand-in, an owner nothing names).

   **No record.** Nothing on record about the owner's deletion (counter `keptPersonal`, alert
   `closed_personal_org_kept`): no task that names the owner, a deleted creator
   (the "Deleted user" stand-in), a mapping row of kind `team` for an org the core calls personal. In particular:
   - an account deleted only in Notivelo, with no `account.deleted` from the core, leaves no task and no mark (the
     person may still sign in at the core and come back);
   - a workspace that an erasure kept **before the mark existed** has no mark and is kept;
   - a workspace an operator decided is not the erased person's (`not_theirs`: only possible for one the erasure
     never showed to be theirs, which never had the mark) is kept;
   - `scripts/core-import/load-mapping.ts` (the one-time cutover import) rewrites `kind` and `mapped_by`: a re-run
     would remove a mark, which again means kept.

   Such content is kept and reported (below); a person decides. It is **not** on the operator's kept list (that
   lists what a task holds): it is seen through the counter, the daily alert with the org and workspace ids, and
   the run's summary line. The mark is a value of an existing column
   (`mapped_by` is plain text without a constraint, written only when a row is inserted, and read only here), so no
   migration came with it. The mark is about one workspace: when `POST /admin/core-links` points the org at another
   workspace, `mapped_by`, `org_status` and `closed_at` are cleared (`upsertOrgWorkspace`); the status comes back with
   the next read at the core, with a clock from then, and without the mark. `kind` and `org_version` are not
   cleared: they describe the org, not the workspace. The stored version therefore still counts: a read that carries
   a lower version than the stored one is ignored as old, as for any org. The erasure on `account.deleted` itself does not wait for any of this. It leaves
   a personal workspace that is shown to be someone else's to this job: the erasure of a member or guest does not
   delete it ([core-account-erasure.md](core-account-erasure.md) "Personal orgs that are someone else's"). The job's
   reading of a task follows the same rule: a deletion task on record for a sub the erasure would leave this org alone for
   (the mirror names another sub as owner, or another living account created the workspace) is not a record of the
   owner's deletion, so a guest's task that is still waiting is not reported as the owner's.

   **Other people in the workspace.** What happens to other people's work in an erased person's personal
   workspace is an open product decision; until it is made, nothing deletes such a workspace: not the erasure, not
   a local account deletion, not an operator's `delete`. This job, which deletes no personal workspace anyway, asks
   the same question for its alert when a task names the owner (counter `keptShared`, alert
   `closed_personal_org_shared` with the first reason found: `member`, `share` or `work`). Someone else is in the
   workspace when they
   - is a member of it (`workspace_members`); or
   - has a page or a notebook of it shared with them (`page_shares`, `notebook_shares`, a `notebook_grants` row for
     a user); or
   - has work in it: a notebook made, a page made or last edited, a page version, a task made or completed, a
     comment thread or a comment, a file (also one that a page elsewhere still shows, `files.from_workspace_id`), a
     template (private or workspace-wide: it holds written content), a Flow graph, node, edge or revision, or an
     edit that the collaboration path recorded for them (`page_clients`). Entries in the Trash count: they are
     still stored.

   "Someone else" is an account that still exists and has no `account.deleted` task that names it
   (`accountsWithDeletionTask`: an account on its way out is not a reason to keep the workspace; its own erasure
   decides about its data; the set is asked as a sub-query, so its size is not bound by a statement's parameter
   limit). One query per source, each for this one workspace (`othersInWorkspace` in
   `server/data/accountDeletions/repo.ts`), the sources that find the workspace by an index first.

   Cost. A hit stops at the first row. A workspace with nothing of anyone else is the slow case, and it is not all
   index reads: members, tasks, files, templates and Flow graphs are found by an index on the workspace, but
   notebooks, comment threads, `page_clients` and everything reached through pages (pages, page versions, page
   shares) have no index that leads from the workspace, so those queries read their tables of the whole instance.
   In this job that happens once per run for each personal org past its time that has a task on record and nobody
   else in it, outside any transaction, for as long as the org stays. Accepted for now: such orgs are rare and the
   job runs hourly; an index would need a migration.

   Limits, on purpose and by nature:
   - Work left by an account that is **already deleted** does not count here. It names the "Deleted user" stand-in
     (or nobody: versions and Flow rows lose their author), and so does the erased owner's own work once their
     account is gone; counting it would keep every such workspace for good. So a former member whose account was
     deleted before the job runs is not named as a reason in the job's alert. This is about a workspace whose
     owner's erasure has not run yet. Once it runs, it asks the question with the stand-in counted (before the
     owner's accounts are deleted), and a workspace it keeps carries the mark and stays.
   - Not read: who a task is assigned to, the activity log, tags, a saved task view someone shares with the
     workspace (a stored query, deleted with the workspace), who resolved a comment thread, who locked a page, who
     put something in the Trash, reminders, public links and webhook subscriptions someone made, invitations not
     yet accepted.
   - Only partly visible: who typed which part of a page. The creator, the last editor and the versions name
     people. Beyond those, `page_clients` records whose editor wrote into a page, but only while that person's
     catch-up setting is on, and its rows are pruned; an edit with neither a version nor such a row left is not
     seen.
   - The suite apps (Docs, Sheets, Slides, Files) keep their data in their own databases and get `org.closed`
     themselves; this check does not read them.
   - False keeps are accepted: a notebook made by an administrator or an import in the owner's workspace names
     that account and keeps the workspace while the account exists.

   **Writing without being a member.** The question's sources of work are author columns, so work is seen however
   it got in. What matters is where only members and shares are looked at: inside the deleting transaction of an
   account erasure or a local account deletion, which follows the full question of the same attempt by
   milliseconds. Ways to save work with neither a `workspace_members` row nor a share row of one's own, from the
   code:
   - Public page links are read-only. Notebook grants exist for a user, a team or the workspace; a team's members
     must be members of the workspace, and a grant alone gives a non-member nothing. There is no group or role that
     reaches a workspace from outside.
   - The AI connector (`/mcp`) and the task API act as the signed-in user and pass the same
     checks; the suite gateway has no path into Notes content. No webhook or mail brings content in. Instance
     admin routes write no content.
   - **Imports (OneNote, Evernote)** check membership when they start and then write for up to 30 or 60 minutes.
     Someone removed meanwhile keeps writing. What they wrote names them (`notebooks.created_by`,
     `pages.created_by`), so the full question sees it; and each notebook they made gives them a `notebook_grants`
     row that leaving does not remove, which the look for shares inside the transaction sees too.
   - **An open page connection** is closed when membership or a share ends; on the paths that remove a member row
     without that signal (the authority cutover) it can accept edits for up to about 30 seconds more, and edits
     accepted before the close are saved a few seconds after it. They name the person (`pages.updated_by`, then
     the version), so the full question sees them once saved.
   - A request that passed its access check just before the person was removed can still commit.
   - Rows can come to name someone who is not in the workspace without that person writing: a version made later
     copies the page's last editor; a notebook moved in from another workspace brings its authors. The full
     question counts them, which can only keep more.

   So what the transaction's shorter look can miss is a write by someone removed moments before (a running
   import that has not made a notebook yet, a page connection in its last seconds, a request already under way)
   that is saved in the milliseconds between the full question and the transaction of the same attempt. Closing
   that would need the full question inside the transaction (it reads tables of the whole instance while the
   transaction holds its locks) or a lock that the ordinary write paths would have to take as well. The closed-org
   job has no such gap for a personal org: it deletes none.

   None of this applies to a **team** org: a closed team org is deleted when due, whoever is in it.
4. The deleting transaction first claims the row: still `closed`, the same `closed_at`, still due, and not personal by the
   mapping read there (team orgs only get this far). An org
   reopened, or closed anew, since step 2 is left alone. No transaction is open during the read at the core.

What the re-read cannot do: an app cannot tell an org the core closed by mistake from one it closed rightly; the
core answers `closed` for both. Protection against that case is the core's own fix, the 30 days, and the hold.

**Kept orgs.** Orgs whose 30 days have passed and whose content stays are counted on every run and shown to an
instance admin at `GET /admin/workspace-authority` → `closedOrgRetention.lastRun` (counts only, no ids):
`keptHeld`, `keptNotVisible` (404), `keptPersonal` (a personal org with no record of its owner's deletion, or with a task on record and nobody else in it), `keptShared` (a personal org with other people in its workspace), `keptByErasure` (a personal org an account erasure kept: its task holds it, or its mapping carries the erasure's mark), `keptStaleVersion`, `keptCoreUnavailable`, with
`notClosedAtCore`, `waiting`, `changedMeanwhile`, `clocksStarted`, `clockFailed`, `deleted`, `failed`. Each run that
kept something logs one summary line: at `warn` (`closed org retention: content kept past its 30 days, needs a
look`) when something was kept for a 404, as a personal org (any of its reasons) or for
a stale version, else at `info`.
When an org is kept for one of those reasons (or its `closed_at` lies in the future), an alert is logged with
the org and workspace ids and no personal data (`core alert`, code `closed_org_not_visible`,
`closed_personal_org_kept`, `closed_personal_org_left_to_erasure`, `closed_personal_org_shared`, `closed_personal_org_kept_by_erasure`,
`closed_personal_org_kept_at_erasure`, `closed_org_stale_version`, `closed_org_future_closed_at`), and again **at most once a
day** per org and code for as long as it lasts. The memory of what was already said is the process's: a restart
says it again. Such a workspace stays read-only until someone decides: nothing deletes it by itself.

**Operator hold** (`CLOSED_ORG_RETENTION_HOLD`, `server/identity/retentionHold.ts`). Stops the deletion of named
orgs by hand, without a schema change.

- *Set:* put the org ids (the core's org id, `org_workspaces.org_id`) in the server's environment, separated by
  commas or white space, e.g. `CLOSED_ORG_RETENTION_HOLD=<org id>,<org id>`, and restart the server. The value is
  read on every run. Ids are compared without regard to letter case.
- *What it stops:* the retention job skips a held org, and the daily 60-day Trash expiry skips the Trash of its
  workspace. It does not stop the erasure of an account on `account.deleted`, and it gives nobody access (the
  workspace stays read-only).
- *Confirm it is active:* the log line `closed-org retention hold active` with `orgIds` (written when the value is
  first read and whenever it changes), and `closedOrgRetention.hold` (`orgIds`, `malformed`, `unknownIds`) in
  `GET /admin/workspace-authority`; after a run with a held, due org, `lastRun.keptHeld` counts it.
- *A value that cannot be read* (anything that is not a list of ids: quotes, `;`, `*`, …) holds **every** closed
  org and the Trash of every closed org, and logs the error `closed-org retention hold: value not readable, every
  closed org is held` (`hold.malformed: true`). Fix the value to get back to named orgs.
- *An id that matches no org* (no `org_workspaces` row: a slip, a word such as `all`) is treated the same way:
  **every** closed org and its Trash are held, the error `closed-org retention hold: an id matches no org, every
  closed org is held` is logged with `unknownIds` (again once a day while it lasts), and the status page shows
  `hold.malformed: true` with `hold.unknownIds`. A hold that silently protects nothing is worse than one that
  protects too much.
- *Side effect to know:* a held org can still be erased by `account.deleted` (the hold does not stop that). Its
  mapping row goes with the workspace, so its id, still in the list, then matches no org and **holds everything**
  until it is taken out of the list. The error line and the status page say which id. So **after an erasure, check
  the hold list**: when an `account.deleted` was carried out (log line `core account erased`), look at
  `closedOrgRetention.hold.unknownIds` in `GET /admin/workspace-authority` and take out any id listed there.
- *Remove:* take the id out of the variable (or unset it) and restart.
- *After removal when the 30 days have already passed:* the hold does not move the clock. The next hourly run
  treats the org like any other due org: it is read again at the core and deleted if the answer is `closed` (and,
  for a personal org, the evidence is there and nobody else is in the workspace or has work in it). Its Trash entries older than 60 days go at the next daily expiry.
  There is no extra grace period: lift the hold only when the content may go.

Tests: `tests/closed-org-retention.test.ts`; the reopening against the job's claim on two Postgres sessions:
`tests/closed-org-retention-race-pg.test.ts`.

Files of pages that left the Trash earlier. A page that is removed for good while its files stay stored (the daily
60-day expiry; "Delete forever" with the file deletion switched off or after a failed search) takes the workspace link
off its files, and the job above finds a workspace's files by that link: those files used to stay stored with nothing
left to find them. Such a file now records the workspace it came from (`files.from_workspace_id`, migration 049,
`ON DELETE SET NULL`), and the job decides it together with the workspace's other files: deleted unless a page in a
workspace that stays still shows it; kept when that search cannot be completed
(`server/data/files/workspaceFiles.ts`, `docs/design/delete-forever-files.md` §7 "A whole workspace goes"). The Trash
of a closing or closed org expires on time like any other (except under the operator hold above), and nothing changes
for an org that is reopened: the column gives nobody access and is only read when the workspace is deleted. Tests:
`tests/closed-org-trash-expiry.test.ts`.

### For native apps (ADR-081; additive fields, old clients unaffected)

| Where | Field | Meaning |
|---|---|---|
| `GET /workspaces` (each workspace, when mapped) | `orgId`, `orgVersion` (number or null), `kind` (`team`\|`personal`) | the core org behind the workspace; `orgVersion` for `If-Match` on a rename |
| `GET /workspaces/:id/members` (each member) | `sub` (string or null), `membershipVersion` (number or null) | the core account and the membership version for `If-Match`; core-only members also carry them |
| `GET /workspaces/:id/members` (top level, when mapped) | `orgId`, `kind`, `coreWrites`, `invitesUnavailable?` | |
| `GET /api/auth/config` (always) and `GET /.well-known/notivelo-auth` (when OIDC is on) | **`membershipAuthority`** (`core` when `WORKSPACE_AUTHORITY=core`, or `shadow` with `CORE_WRITES=1`; else `local`) | the native contract (ADR-081): `core` = manage members, invitations and renames at the core with the app's own user token |
| `GET /api/auth/config` → `oidc` | **`oidc.coreApi`** | the core /v1 resource URI (`CORE_API_URL`), the second `resource` of the native sign-in |
| membership, invite and rename routes without a web (BFF) session in core-writes mode | `409 {"code":"manage_at_core","error":…}` | the app switches to the core; delete answers the same code with `url` |
| core-only members in `GET /workspaces/:id/members` | `id: null`, `email: null`, `sub`, `name` (display name or "Member"), `displayName` (or null), `membershipVersion`, `coreOnly: true` | shown as "No Notivelo account yet" (web and native alike) |
| `GET /api/auth/config` (when AUTH_MODE is not `local`) and `GET /.well-known/notivelo-auth` (when OIDC is on) | `workspaceAuthority` (`local`\|`shadow`\|`core`), `coreApiUrl` (the core `/v1` resource, null in `local`), `coreWrites` (bool) | the capability: with `core`, manage memberships at `coreApiUrl` with the app's own user token. Absent on a local-only install (= `local`) |

A native write at the core reaches the server through the webhook inbox and the sweep like any other core change.

## Ops: what to provision (names and paths only)

| What | Name / default path | Notes |
|---|---|---|
| Flag | `WORKSPACE_AUTHORITY` (`local` default), runtime file `<DATA_DIR>/workspace-authority` (`WORKSPACE_AUTHORITY_FILE`) | flip with `PUT /api/admin/workspace-authority` |
| Core API resource | `CORE_API_URL` (e.g. the core's `/v1` resource, no trailing slash) | must be set explicitly for shadow/core |
| Auth mode | `AUTH_MODE=oidc` | required for shadow/core |
| Service client private key | `CORE_SERVICE_KEY_FILE`, default `/etc/notivelo/notivelo-core.key` (PKCS#8 PEM, EC P-256, readable by uid 1000) | made by `scripts/core-key-gen.mjs`; never logged |
| Key id | `CORE_SERVICE_KEY_ID`, default `notivelo-core-2026-12` | the `kid` registered in the core's `appKeys` |
| Client id | `CORE_SERVICE_KEY_CLIENT_ID`, default `notivelo-core` | |
| Service auth switch | `CORE_SERVICE_AUTH`: unset/`auto` (key in shadow/core, legacy web-client token in local) or `private_key_jwt` (key in every mode) | with `private_key_jwt` and `CORE_API_URL` on, an unreadable key refuses start-up in production |
| Scopes | `CORE_SERVICE_SCOPES` (default `core:orgs.read core:members.read`), `CORE_ORGS_WRITE=1` adds `core:orgs.write` | ask for write only once UPB granted it. For `GET /v1/accounts/{sub}` (core patch v1.13.x; returns `{sub, display_name, status, email, email_verified}`, email only with `core:members.email`; 404 without a membership or grant) **add `core:accounts.read` to `CORE_SERVICE_SCOPES` after UPB grants it**; not in the default, as an ungranted scope fails the whole token request with `invalid_scope`. The same read returns `deletion: {id, final_at}` while an account is `deleting`; `SHARED_SPACE_WARNING=record` uses it to keep the planned day of a deletion request current (`shared-account-delete.md`, *Deletion requests on record*), so that also needs this scope |
| Webhook secret | `CORE_WEBHOOK_SECRET_FILE`, default `/etc/notivelo/core_webhook_secret`; also read: the same path + `.next` and + `_previous` | 64 lower-case hex characters, uid 1000, mode 0600; re-read within 5 s. `CORE_WEBHOOK_SECRET` (env) still accepted (legacy) |
| Webhook URL (at the core) | `https://<app origin>/api/core/webhooks` | |
| Tuning | `CORE_SWEEP_INTERVAL_MS` (15 min), `CORE_MEMBERSHIP_TTL_S` (60 s / 300 s) | optional |
| Core writes on staging in shadow (N3) | `CORE_WRITES=1` | only with `WORKSPACE_AUTHORITY=shadow`; `core` always writes core-first |
| Core page origin (N3, optional) | `CORE_PUBLIC_ORIGIN` | the `manage_at_core` link; default: the origin of `CORE_API_URL` |
| Public URL (N3) | `PUBLIC_URL` (`https://app.notiveloapp.com`) | invitations' `return_to` = `<PUBLIC_URL>/w/<workspace>`; its origin must be a redirect-URI origin of `notivelo-web` at the core |
| Web client scope (N3) | `OIDC_SCOPES` unchanged; the server adds `core:orgs.manage` and the second `resource` itself when core writes are on | |
| Alerts (log lines `{"type":"alert","code":…}`) | `core_api_unauthorized`, `core_service_token_refused`, `core_api_off`, `core_sweep_missed`, `core_webhook_failed`, `core_write_precondition_missing` (N3), `core_service_write_refused` | |

**Key generation** (on the Notivelo host, or in the app container: since N3 the image ships it as
`/app/scripts/core-key-gen.mjs`, and the import tool as `/app/scripts/core-import/`; Node.js ≥ 16, no packages):

```sh
node scripts/core-key-gen.mjs /etc/notivelo/notivelo-core.key            # writes the key (0600, refuses to overwrite), prints the public JWK
node scripts/core-key-gen.mjs /etc/notivelo/notivelo-core.key --print-public   # print the JWK again
node scripts/core-key-gen.mjs <path> --kid notivelo-core-2027-06 --force # a rotation: new kid, new key
```

Only the printed public JWK goes to UPB (core `clients.json` `appKeys`, client `notivelo-core`, `private_key_jwt`,
`clientCredentials: true`, resource `<core>/v1`, `serviceScopes` `core:orgs.read`, `core:members.read`). Then give uid
1000 read access to the key file.

## What the core side must provide (UPB / ops, names only)

- `notivelo-core` client with Notivelo's public JWK (kid `notivelo-core-2026-12`), `serviceScopes` `core:orgs.read`,
  `core:members.read` **and `core:orgs.write`** (N3: `POST /v1/orgs` for new team workspaces and imports).
- The core resource `<core>/v1` with user `scopes: ["core:orgs.manage"]`; `notivelo-web` lists `<core>/v1` in its
  `resources` (ADR-080 option A). Without it every core-mode sign-in fails with `invalid_target` at the core: **set it
  before the flag goes to `core`** (or `shadow` + `CORE_WRITES=1`).
- `notivelo-web` redirect URIs include `https://app.notiveloapp.com/…` (the origin of the invitations' `return_to`).
- The webhook registration for app `notivelo` (`webhook.url` = `https://app.notiveloapp.com/api/core/webhooks`,
  `secretFile`) and the same secret in `CORE_WEBHOOK_SECRET_FILE` on the Notivelo host.
- core-v1.10 on core-prod (accept-pending, auto-accept), the N1 import done, and the batch release of imported
  invitations (`core-admin orgs release`) at cutover, so old invite links' recipients get the core's email.

## Cutover runbook (N3: `local` → `core`, direct, no shadow soak)

Run on the Notivelo host / in the app container (`docker exec` into it; the CLIs use the server's env). Steps 1–5 are
[core-org-import.md](core-org-import.md); every command prints counts and ids only.

1. **Backups**: `pg_dump` of Notivelo's database and of the core's database (the core server), kept until N4. Note the times.
2. **Deploy this release with the flag `local`** (`WORKSPACE_AUTHORITY` unset or `local`). Migrations 039 and 040 apply
   (additive) and the image carries the import tool and the key generator. Nothing changes for users. (This comes
   before the import because `load-mapping` needs migration 039 and the tool runs from the image.)
3. **N1 real import** (core-org-import.md steps 1b–5: account top-up, export, owner review, dry run, real import).
4. **Load the mapping**: `node --import tsx scripts/core-import/cli.ts load-mapping --plan … --receipt … --backup-dir …`.
5. **Full diff = 0**: `node --import tsx scripts/core-import/cli.ts diff` (exit 0) and/or
   `node --import tsx server/identity/orgAuthorityCli.ts diff`.
6. **Set the env** (restart once): `CORE_API_URL`, `CORE_SERVICE_KEY_FILE` (+ `CORE_SERVICE_KEY_ID`), `CORE_ORGS_WRITE=1`,
   `CORE_WEBHOOK_SECRET_FILE`, `AUTH_MODE=oidc`, `PUBLIC_URL`. Check `GET /api/admin/workspace-authority`: `problem: null`.
   Confirm with UPB that the web client's core resource and `core:orgs.write` are live (above).
7. **Sweep**: `PUT /api/admin/workspace-authority {"mode":"shadow"}`, then `orgAuthorityCli.ts sweep` (fills the cache);
   `status`: sweep ok, inbox empty or applied.
8. **Snapshot**: `orgAuthorityCli.ts snapshot` (`workspace_members_pre_core`).
9. **Rebuild check**: `orgAuthorityCli.ts rebuild-check`: only explained differences (unlinked users who never signed in,
   core-only members).
10. **Flag `core`**: `PUT /api/admin/workspace-authority {"mode":"core"}` (runtime file; no restart).
11. **Rebuild**: `orgAuthorityCli.ts rebuild --apply`, then `rebuild-check` again.
12. **Batch release** at the core (`core-admin orgs release`): imported pending invitations get the core's email.
13. **Smoke checks** (a test account, web): sign in (both resources at the core's consent, if shown); the workspace list
    shows `orgId`/`kind`; create a team workspace (id = a new org id at the core); rename it; invite a second test
    address (the core's email arrives; `core_write_log` rows with `core_status` 2xx); accept as that account (joined at
    sign-in); change its role, remove it; `DELETE` answers `manage_at_core` with the core page; `GET /api/auth/config`
    says `workspaceAuthority: core`. Watch the log for the alert codes above.
14. **Rollback** (any time): `PUT /api/admin/workspace-authority {"mode":"shadow"}` (or `local`): `workspace_members`
    is current (it is what core mode served), local writes resume at once, the sign-in stops asking for the core
    resource. Pending invitations made during core mode live at the core: list them (`GET /v1/orgs/{org}/invitations`)
    and re-create them locally or tell their inviters. `restore-snapshot --yes` only if the cache itself is wrong.
    In `local` mode the sign-in sync and the hourly sweep rewrite a person's mirror rows from what the core lists, so
    **ended mirror rows are gone after running in `local`** (`shadow` and `core` only end rows). An account erasure
    then no longer sees from the mirror who owned a personal org that was closed: see
    [core-account-erasure.md](core-account-erasure.md), "Personal orgs that are someone else's".
    Local tables (`workspace_members_pre_core`, `workspace_invites`) are kept for 7 days after the flip at least; **N4**
    (drop them, `via_org`, `core_membership_syncs`, the local write paths) at cutover + 30 days with no rollback.

### Restore prerequisites (tested 2026-12: Notivelo 74/74 tables, core 38/38)

A restore of the step-1 backups into fresh databases needs, before `pg_restore`:

- **Notivelo (productivity) database:** the extensions `unaccent`, `citext` and `pg_trgm`
  (`CREATE EXTENSION IF NOT EXISTS …` as a superuser in the target database).
- **Core database:** the roles `app_rt_core` and `app_owner` (created before the restore, so ownership and grants
  apply).

### After the deploy: webhook replay

Ask UPB to run `core-admin webhooks replay --app notivelo` once the release with the receiver is live: the core's test
delivery got `401` before the receiver was deployed, and a replay re-sends it (and anything else queued) with a fresh
signature. Check `GET /api/admin/workspace-authority`: the inbox counts move, no `core_webhook_failed`.

**Slow suites before the flip** (docs/ci/test-policy.md: on demand only): `gh workflow run ci.yml --ref <branch>`
(check, check (postgres), docker **and** the Playwright e2e suite, 4 shards), or the e2e suite alone with
`gh workflow run e2e.yml --ref <branch>`. Both must be green on the commit that is deployed.

### Tests

- `tests/core-org-writes.test.ts` (fast suite): sign-in resources and scope per flag, the personal workspace of a new
  user, every write route against the mock core (create with replayed Idempotency-Key, rename with If-Match, delete
  `manage_at_core`, invite/resend/revoke with `core_invite_grants`, accept-pending at the invitee's sign-in, role with
  Q7, 412 (reload / already done), 503 with `Retry-After` and nothing local, transfer, leave, remove, `last_owner`,
  core-only members as `sub:<sub>`), legacy invite links `410`, native tokens `409 manage_at_cored`, a session from
  before core writes (`invalid_target` → `reauth_required` → silent re-authorisation → the write works), single-flight
  refreshes (both tokens due at once, concurrent calls, the grant survives), the `org.closed` retention job, and the
  rollback drill core → shadow (+ `CORE_WRITES`) → local.
- `tests/core-org-writes-static.test.ts`: the code search for local writes outside the sync module.
- `tests/core-org-authority*.test.ts` (N0) and `tests/core-import.test.ts` (N1) unchanged in scope.
