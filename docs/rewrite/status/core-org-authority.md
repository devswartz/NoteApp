# Status: core org authority (native)

Stream: native apps and the Rust core for the move of workspace/membership authority to the
identity core (Notivelo change spec §4–§5, core orgs contract v0.5 §14.3/§15.3, ADR-081). Newest
entry first.

## 2026-12-12: branch `rewrite/core-org-authority`

**Owner decision (Q8):** the native apps keep membership management (invite, resend, revoke,
change role, remove, leave, rename) and write to the core directly (ADR-081 "D"), not through our
server.

### Base
- `rewrite/core-auth-native` (native "Sign in with <core>", OIDC code + PKCE; never merged before)
  is merged into this branch (commit "Merge rewrite/core-auth-native …"). Conflicts were only
  "both sides added": rewrite/native's invite-link sign-up, `register_invited`, `/auth/fork` and
  i18n strings kept; the core sign-in's button, strings, `send_form` and core refresh added. One
  real choice: in `nv-api` `refresh_locked` a 401 signs out only with our server's JSON error
  (rewrite/native's rule), now through core-auth-native's `forget_if_current`. The i18n files were
  regenerated (`node scripts/i18n-native.mjs sync`).
- Password sign-in is unchanged.

### Built
- **nv-api `core_orgs`** (`crates/nv-api/src/core_orgs.rs`)
  - `/v1` token: a refresh with `resource=<core>/v1` (single flight with every other refresh of
    the session: one rotating refresh token serves both resources), held in memory until
    `exp − 30 s`; the rotated refresh token goes to `on_rotated` (keychain) before use.
  - `invalid_target`/`invalid_scope` (a grant from before) → `core_reauth_required`, session
    kept; a password session → `core_sign_in_required` with a sentence; sign-out revokes the
    refresh token at the core and drops the `/v1` token.
  - Writes: `PATCH /v1/orgs/{org}` (`If-Match` org version), invitations `POST`/`GET`/`DELETE`
    (resend = `DELETE` + `POST`, `return_to` = `<server>/w/<workspace id>`),
    `PATCH`/`DELETE …/members/{sub}` and `DELETE …/members/me` (`If-Match` membership version),
    `POST …/transfer-ownership`. `Idempotency-Key: notivelo-native:<uuid>` on every write; the key
    is kept while the outcome is unknown (network error, 429, 5xx) and reused when the same
    action is sent again (1 h), so a retry is replayed by the core, not applied twice.
  - Errors → sentences with the core's code: 403 `forbidden_role` ("Ask an owner"), 409
    `last_owner`/`already_member`/`personal_org`/`invitation_used`/`org_not_active`, 410, 412
    (`version_conflict`, "reload"), 429/503 (with `Retry-After`), 404, 400/422, 428.
  - Sign-in: when the server advertises `oidc.coreApi`, the authorize request names both
    resources and adds `core:orgs.manage`; the code is still exchanged for our API only.
- **Members without a Notivelo account**: `Member.id`/`email` accept `null` (read as ""), name
  from `name` or `displayName` (fallback "Member"). `members()` (assignees, shares) leaves them
  out; `workspace_people` lists them with `email == ""` and `id` = their core `sub`.
- **nv-core routing** (`crates/nv-core/src/memberships.rs`): the existing calls keep their
  signatures. They go to our server first (no extra request on today's servers) and switch to the
  core when our server answers `409` with `manage_on_web`/`manage_at_core`/
  `membership_authority_core`/`core_authority`, or when `/api/auth/config` (read by
  `membership_policy`, cached 5 min) says `membershipAuthority: "core"`. A password session then
  gets `core_sign_in_required` with a sentence. New calls: `membership_policy(workspace_id)`
  (authority, my role, personal, `can_invite`, `assignable_roles` with Q7, `can_leave`,
  `can_rename`, `blocked_reason`), `take_removed_workspaces()`,
  `transfer_workspace_ownership(workspace_id, member_id, keep_as)`.
- **Offline purge** (spec §5): verified first. `put_workspaces` already dropped nodes, tasks,
  task/tree ops, feed cursor, extras and page docs of unlisted workspaces but **kept their queued
  page edits** (`outbox`, no workspace column). Now every purge path (`put_workspaces`, the
  account feed's workspace removal, `forget_workspace`) runs `forget_in`, which also drops the
  outbox rows and records a notice (name, dropped change count) that
  `take_removed_workspaces` returns once. Leaving or deleting from this device dismisses it.
- **Apps**: Q7 role menus (admins: member/viewer only; owners everything), invite hidden in
  personal workspaces (with a note), Leave hidden where it can't be done, members without an
  account shown with "No Notivelo account yet", the password-session sentence, "Sign in again"
  for `core_reauth_required`, and a notice for removed workspaces (Apple, Windows, Android).
- **Tests**: `crates/nv-api/tests/core_orgs.rs` (mock core: token flow, single flight, rotation,
  `invalid_target`, expiry, 401 retry, idempotency key reuse, versions incl. 412 fallback,
  contract bodies/headers, error sentences, revoke at sign-out, member shapes),
  `crates/nv-core/tests/core_org_authority.rs` (routing, policy/Q7/personal, password session,
  local server unchanged), `nv-store` purge test.

### Server dependencies (not in this branch)
| What the apps need | Where | Fallback until then |
|---|---|---|
| `GET /api/auth/config` → `membershipAuthority: "core"` when `WORKSPACE_AUTHORITY=core` (or shadow after N2b) | server | apps use the server routes |
| `GET /api/auth/config` → `oidc.coreApi` = the core `/v1` resource (`CORE_API_URL`) | server | no core path: "managed in the web app" sentence |
| Local membership routes answer `409` with code `manage_at_core` (or `manage_on_web`) in core mode | server | apps learn the path only from `membership_policy` |
| `GET /workspaces` → `orgId`, `orgVersion`, `kind` (`personal`/`team`) | server | org id = workspace id (TODO in `WorkspaceOrg::org_id`; wrong for personal orgs); no version → `If-Match "0"`, then the 412's `current_version`; personal not known (core answers 409 `personal_org`) |
| `GET /workspaces/:id/members` → per member `sub`, `membershipVersion`; core-only members with `id: null` and a `sub` | server | sub = user id (true for imported accounts); no version → 412 fallback; a core-only member without `sub` can't be changed from the app |

### Core configuration (UPB)
`notivelo-native` lists `https://id.notiveloapp.com/v1` in its `resources` (no `serviceScopes`),
the core resource has user scope `core:orgs.manage`, core-v1.10 deployed (300 s native `/v1`
tokens, refresh replay grace for native clients). `return_to` origins: the server's public URL
(`https://app.notiveloapp.com`) must be a registered origin.
