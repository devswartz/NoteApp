# The identity core as the authority for workspaces, memberships and roles (N0)

Status: **built, dark** (`WORKSPACE_AUTHORITY` defaults to `local`; production behaviour is unchanged). Branch
`feat/core-org-authority-n0`. Source documents (Church Platform, shared folder `core/`): the Notivelo change spec
`notivelo-core-org-authority-change-spec.md` (§1–§4, §7, §8), the orgs contract `core-v18-orgs-contract.md` v0.4.1
(§3 reads, §6/§6.1/§6.2 webhooks, §14 as built in core-v1.9; §14 wins) and `core-service-tokens-contract.md`.
Earlier identity work: [core-auth-migration.md](core-auth-migration.md).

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

Left for later (another change): the core-first write path for routes (create, rename, invite, role, remove, leave),
the user-bound core token (BFF), wiring of accept-pending, N1 import tooling, personal workspaces for new users (id =
the core personal org id) and the `org.closed` retention clock.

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

### Webhooks (spec §3, contract §6.1, §14.2)

In shadow/core: verify (`Core-Signature: t=…,v1=…`, any `v1` against any secret, ±300 s, raw body) → insert into
`core_webhook_events` (`status received`; the id is the dedupe key, kept 72 h) → `202` (`200` for a duplicate) → the
worker applies in arrival order: `membership.added|role_changed` → point lookup (skipped when the version is not newer);
`membership.removed` → ends at once, no fetch; `org.updated` → `GET /v1/orgs/{id}`; `org.closed` → read-only;
`app.installed` → org re-read + sweep (+ auto-create in core mode); `app.uninstalled` → every membership of the org
ends; `account.suspended` → revoke sign-ins (as before); `entitlement.changed` → as before; `app.webhook_test` and
unknown types → ignored. A failed apply is retried after 1, 2, 4 … 60 min; after 8 attempts it is `failed`, alert
`core_webhook_failed`, and a sweep runs. In `local` the old synchronous handler runs, unchanged.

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
| `rebuild --apply` | truncate and rebuild `workspace_members` of every mapped workspace (a cache rebuild: grants, teams, shares untouched) |
| `restore-snapshot --yes` | `workspace_members` := the snapshot (drill) |

Order at N3: `shadow` running with 0 unexplained mismatches → `sweep` → `snapshot` → `rebuild-check` (expect only
explained differences) → flag `core` → `rebuild --apply` → `rebuild-check` again.

### Seam for accept-pending (Q5)

`orgSync.ts acceptPendingInvitationsSeam(userId, sub)` runs after every core-mode sign-in reconcile and does nothing in
N0. Core-v1.10 adds `POST /v1/invitations/accept-pending` (user token); the change that brings the user-bound token
calls it there, re-runs the `?sub=` reconcile and applies `core_invite_grants`. Until then local invites keep being
auto-accepted at sign-up (`server/verification.ts acceptPendingInvites`), unchanged.

## Ops: what to provision (names and paths only)

| What | Name / default path | Notes |
|---|---|---|
| Flag | `WORKSPACE_AUTHORITY` (`local` default), runtime file `<DATA_DIR>/workspace-authority` (`WORKSPACE_AUTHORITY_FILE`) | flip with `PUT /api/admin/workspace-authority` |
| Core API resource | `CORE_API_URL` (e.g. the core's `/v1` resource, no trailing slash) | must be set explicitly for shadow/core |
| Auth mode | `AUTH_MODE=oidc` | required for shadow/core |
| Service client private key | `CORE_SERVICE_KEY_FILE`, default `/etc/notivelo/notivelo-core.key` (PKCS#8 PEM, EC P-256, readable by uid 1000) | made by `scripts/core-key-gen.mjs`; never logged |
| Key id | `CORE_SERVICE_KEY_ID`, default `notivelo-core-2026-12` | the `kid` registered in the core's `appKeys` |
| Client id | `CORE_SERVICE_KEY_CLIENT_ID`, default `notivelo-core` | |
| Scopes | `CORE_SERVICE_SCOPES` (default `core:orgs.read core:members.read`), `CORE_ORGS_WRITE=1` adds `core:orgs.write` | ask for write only once UPB granted it |
| Webhook secret | `CORE_WEBHOOK_SECRET_FILE`, default `/etc/notivelo/core_webhook_secret`; also read: the same path + `.next` and + `_previous` | 64 lower-case hex characters, uid 1000, mode 0600; re-read within 5 s. `CORE_WEBHOOK_SECRET` (env) still accepted (legacy) |
| Webhook URL (at the core) | `https://<app origin>/api/core/webhooks` | |
| Tuning | `CORE_SWEEP_INTERVAL_MS` (15 min), `CORE_MEMBERSHIP_TTL_S` (60 s / 300 s) | optional |
| Alerts (log lines `{"type":"alert","code":…}`) | `core_api_unauthorized`, `core_service_token_refused`, `core_api_off`, `core_sweep_missed`, `core_webhook_failed` | |

**Key generation** (on the Notivelo host; Node.js ≥ 16, no packages; the script is not in the app image):

```sh
node core-key-gen.mjs /etc/notivelo/notivelo-core.key            # writes the key (0600, refuses to overwrite), prints the public JWK
node core-key-gen.mjs /etc/notivelo/notivelo-core.key --print-public   # print the JWK again
node core-key-gen.mjs <path> --kid notivelo-core-2027-06 --force # a rotation: new kid, new key
```

Only the printed public JWK goes to UPB (core `clients.json` `appKeys`, client `notivelo-core`, `private_key_jwt`,
`clientCredentials: true`, resource `<core>/v1`, `serviceScopes` `core:orgs.read`, `core:members.read`). Then give uid
1000 read access to the key file.

## What the core side must still provide

- UPB: the `notivelo-core` client and its public JWK (kid `notivelo-core-2026-12`); `core:orgs.write` on it when N2b needs
  `POST /v1/orgs`.
- The webhook registration for app `notivelo` (`webhook.url` = `/api/core/webhooks`, `secretFile`), and the secret file on
  the Notivelo host.
- N1 import (kept-id team orgs, personal maps, memberships, invitations) before `shadow` is meaningful; until then the
  full diff shows personal workspaces as not visible.
- core-v1.10: `POST /v1/invitations/accept-pending` (Q5) and the user-bound token flow for writes.
