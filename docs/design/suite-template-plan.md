# Suite app template: status, plan and asks

Date: 2026-12-09. Status: **plan only; nothing of the template is built.** Ownership moves to the Suite manager
(Unified Platform side). Notivelo consults; see §5 (handoff).

Design this builds on: `docs/design/suite-app-template.md` and `docs/design/postgres-migration.md`, both on branch
`design/postgres-and-template` (commit 51674a5, never merged). Related, on main: `core-auth-migration.md`,
`core-contract-review.md`, `postgres-migration-progress.md`; on branch `design/core-adr-answers`: `core-adr-answers.md`.

**Agreed design (Unified Platform manager):** the template is built **from Notivelo**, clean on core OIDC and Postgres.
Shared suite packages live in a new **`suite`** repo; `@core/auth-rp`, `@core/app-sdk` and `@core/tenancy-pg` stay in
the core repo (`church-platform`). The template is the starter for Documents, Spreadsheets, Presentations and Files &
lists. It reuses shell/nav, workspaces/sharing, sync/Yjs, the presentation-engine seam, billing hooks, the MCP connector
pattern, desktop/mobile shells, CI and deploy. It builds against the **core-v1.3** contract (Church Platform freezes it).

Notivelo today: prod on Postgres (the database host, schema `notivelo`, role `<app-role>`, TLS verify-full) and on core OIDC
(`AUTH_MODE=both`, issuer `https://id.notiveloapp.com`, clients `notivelo-web` confidential and `notivelo-native`
public PKCE).

---

## 1. What is already done (from the paused work)

Plainly: **the design doc and the groundwork inside Notivelo. No template code, no suite repo, no template branch.**

| Item | State |
|---|---|
| `suite-app-template.md` (inventory R/G/N, packaging, per-app adds, extraction plan E1–E4, 12 "choices now", open questions T1–T6) | Written, on `design/postgres-and-template`, **not merged** |
| `suite` / `suite-kit` repo | **Does not exist** (`gh repo list devswartz` on 2026-12-09: no such repo) |
| Template branches | **None.** `git branch -r` matches only `design/postgres-and-template` (docs) |
| Notivelo "choices now" (§6 of the design) that did land | Generic DB code under `server/platform/db/` with no app imports (Kysely handle, scopes, raw SQL helpers, dual-mode runner, Postgres compat layer, migrator); repositories in `server/data/<domain>/`; `APP_NAME` from `shared/config.ts`; the identity layer in `server/identity/*` (OIDC BFF, native token check, membership projection, entitlements gate) |
| "Choices now" that did **not** land | `suite-sync.v1` subprotocol and `canRead/canWrite` callback in the collab server; feed trigger generator; `data_owner` registry for export/deletion; `/v1` + OpenAPI for new routes; the typed Postgres schema with `org_id` + forced RLS (Notivelo's pg schema keeps SQLite types and has no RLS yet); one i18n catalog for web+native; licence CI as a reusable workflow; Rust crates generic over an app model |
| Core packages | In `church-platform` at tag `core-v1.3`: `@core/kernel`, `@core/db`, `@core/platform`, `@core/client`, `@core/tenancy-pg` (with `migrations/0001_tenancy.sql`), all `"private": true`, version `0.0.0`, **not published**. **`@core/auth-rp` and `@core/app-sdk` do not exist yet** (no path, no branch). |

So the template work starts at zero code; the realistic head start is Notivelo's working, prod-proven pieces to copy
from (§5c), not packages to install.

---

## 2. Remaining work packages

Sizes in worker-hours (wh), one worker, including tests and review; ±50%. "suite" = the new repo; "core" = `church-platform`.

| WP | Scope | Repo | Depends on | Size |
|---|---|---|---|---|
| WP0 | Repo bootstrap: npm workspaces (`packages/*`, `apps/*`), TS config, lint, node test runner, CI (check, licence policy from `scripts/licences.mjs` + `licence-policy.json`), branch protection, Changesets | suite | repo created (ask A1) | 4 |
| WP1 | Publish consumable core packages at core-v1.3: `@core/auth-rp`, `@core/app-sdk`, `@core/tenancy-pg` (+ `@core/kernel`, `@core/db` they import) | core | Church Platform | CP's estimate (ask A5) |
| WP2 | `@suite/app-server`: Express app factory, security headers, rate limit, request log, health, config loader (`*_FILE` secrets), graceful stop | suite | WP0 | 8 |
| WP3 | `@suite/data`: Kysely on `pg` (async, pooled; **no** SQLite compat), scopes (`withOrgScope`/`withAccountScope`/`withSystemScope`) mapped onto `@core/tenancy-pg` `SET LOCAL`, migrator, baseline skeleton (uuid, timestamptz, jsonb, `org_id` + forced RLS, outbox), `@suite/testkit` (embedded or throwaway-schema Postgres, "zero rows without context" RLS test) | suite | WP0, WP1 (tenancy-pg) | 14 |
| WP4 | `@suite/auth`: BFF login/callback/logout, cookie session, native bearer check, back-channel logout, socket re-validation; thin over `@core/auth-rp`. Interim: port `server/identity/{config,core,routes,sessions,authenticate}.ts` if auth-rp is late (+10 wh, thrown away later) | suite | WP1 (auth-rp), WP2, WP3 | 12 (+10) |
| WP5 | `@suite/workspaces`: org → workspace projection (memberships, webhooks, hourly sweep), members, roles, invites, access requests, grants ("share with people") | suite | WP3, WP4, WP1 (app-sdk for `/v1/memberships`) | 24 |
| WP6 | `@suite/app-web`: frame (rail, sidebar slot, top bar, account menu, settings frame, offline/status banner, update toast, service worker), workspace switcher, sharing dialogs, i18n runtime, theme mapped to suite token names | suite | WP0; ADR-076 `@suite/ui`/tokens if ready, else local | 30 |
| WP7 | `@suite/sync-server` + web client: Yjs rooms, `suite-sync.v1` (v1 update format), update log + compaction, one-save-in-flight latch, LISTEN/NOTIFY fan-out, `canRead/canWrite` + schema/derived-data hooks | suite | WP3, WP4 | 30 |
| WP8 | Presentation-engine seam: **no code exists**. Define the interface (doc model → render targets: screen canvas, print/PDF, later slide/live mode) from Notivelo's print pipeline; decided with the Presentations ADR | suite (design first) | WP7 | 10 (design + stub) |
| WP9 | Billing hooks: feature registry as data, `requireEntitlement` middleware, coverage test, entitlement cache + `entitlement.changed` webhook; values from `@core/app-sdk` | suite | WP1 (app-sdk), WP2 | 6 |
| WP10 | `@suite/mcp-kit`: Streamable HTTP transport, core-JWT auth (`aud=<app>/mcp`), `/.well-known/oauth-protected-resource`, tool registry with `{app}:{resource}:{read\|write}` scopes and Notivelo's scope rules | suite | WP4 | 12 |
| WP11 | CI/deploy kit: Dockerfile, compose (`APP_NAME`, `BIND_ADDR`), GHCR publish, verify-deploy job, update timer unit, reusable `workflow_call` release workflows, notices generator | suite | WP0 | 12 |
| WP12 | Rust `suite-api` / `suite-sync` / `suite-store` / `suite-core-ffi` from `nv-*` (generic over an app model) | suite | WP7 | 60 |
| WP13 | Native shells: `SuiteKit` (Swift), `Suite.WinUI`, `suite-android`; Tauri desktop shell | suite | WP12 | 80 |
| WP14 | `create-suite-app` scaffolder (names, bundle ids, schema, client ids, catalogs, CI) | suite | WP2–WP6, WP11 | 10 |
| WP15 | Notivelo adopts the suite packages (optional, later; one package at a time) | NoteApp | each WP | per package |

Web-and-server core of the template (WP0–WP11, excluding WP1): about **160 wh**. With Rust and native shells: **~300 wh**.

---

## 3. First demoable milestone: "hello app"

**Goal:** `https://hello.notiveloapp.com` (proposed): sign in via `id.notiveloapp.com`, its own schema on the database host, a
workspace switcher (workspaces = the account's core orgs where the hello app is installed), and one page ("Hello,
{name}, you are in {workspace}" plus a per-workspace note that saves to Postgres). Web only; no sync, no native.

| # | Step | Uses | wh |
|---|---|---|---|
| H1 | WP0 bootstrap (repo, workspaces, CI) | – | 4 |
| H2 | `@suite/app-server` minimal (factory, health, security, log, config) | WP2 subset | 5 |
| H3 | `@suite/data` minimal: pg pool (TLS verify-full, `DATABASE_URL_FILE`), migrator, `withOrgScope`/`withAccountScope` on tenancy-pg, baseline `0001` (`accounts`, `workspaces`, `workspace_members`, `notes`, RLS forced) | WP3 subset | 7 |
| H4 | Auth: BFF login/callback/logout + session table, on `@core/auth-rp`; interim port of Notivelo's identity layer if auth-rp is not published by then | WP4 subset | 6 (+6) |
| H5 | Membership projection: `/v1/memberships` on sign-in → `workspaces`/`workspace_members` (no webhooks/sweep yet) | WP5 subset | 4 |
| H6 | Web: frame + workspace switcher + the one page (React, Vite) | WP6 subset | 6 |
| H7 | Dockerfile, compose, GHCR publish workflow, `/api/health` reporting build | WP11 subset | 3 |
| H8 | Provision (asks A2–A4) via the homelab executor; deploy; smoke test (sign in, switch, save, sign out, back-channel logout) | – | 2 + external lead time |
| | **Total** | | **≈ 37 wh** (≈ 43 with the interim auth port) |

ETA: about one worker-week of focused time once A1–A5 are answered; the critical path is Church Platform publishing
`@core/auth-rp` and `@core/app-sdk` (WP1) and the homelab provisioning. H1–H3 and H6–H7 can start without WP1.

---

## 4. Exact asks

### A1. GitHub repo
- `devswartz/suite`, **private**, default branch `main`, branch protection like NoteApp (required check `check`).
- GitHub Packages (npm scope `@suite`) for publishing later; until then the hello app lives in `suite/apps/hello` and
  consumes packages by workspace path.
- Image: `ghcr.io/devswartz/suite-hello` (private). The homelab pull credentials need read access to it.

### A2. Database role and schema (mirrors Notivelo's `notivelo` / `<app-role>`)
| Object | Name | Grants / settings |
|---|---|---|
| Schema | `suite_hello` | Owned by `suite_hello_owner` |
| Migrator/owner role | `suite_hello_owner` | `LOGIN`, `NOBYPASSRLS`, `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`; `CREATE`, `USAGE` on `suite_hello`; used only by the migrate step at start-up (or a one-shot job) |
| Runtime role | `suite_hello_rt` | `LOGIN`, `NOBYPASSRLS`, `NOSUPERUSER`; `USAGE` on `suite_hello` (no `CREATE`); `ALTER DEFAULT PRIVILEGES FOR ROLE suite_hello_owner IN SCHEMA suite_hello GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO suite_hello_rt` and `GRANT USAGE, SELECT ON SEQUENCES`; `EXECUTE` on the tenancy functions; `search_path = suite_hello`; `connection limit 20` |
| Shared | – | No access to `notivelo` or any other schema. `citext`/`unaccent` already in `public` (created by Notivelo); `pgcrypto` only if needed |
| Connection | `hostssl` only, `sslmode=verify-full`, CA as for Notivelo | Secrets as files: `/etc/suite-hello/database-url` (rt), `/etc/suite-hello/database-url-owner`, 0400 |

Whether `@core/tenancy-pg`'s `0001_tenancy.sql` objects live in each app schema or a shared one is a Church Platform
answer (A5).

### A3. Core client registration (on `id.notiveloapp.com`)
| Field | Value |
|---|---|
| Client id | `suite-hello-web` |
| Type | confidential, `client_secret_basic`, code + PKCE S256 |
| Redirect URIs | `https://hello.notiveloapp.com/auth/callback`; dev: `http://127.0.0.1/auth/callback` (any port, RFC 8252 loopback) |
| Post-logout redirect | `https://hello.notiveloapp.com/` |
| Back-channel logout | `https://hello.notiveloapp.com/api/auth/oidc/backchannel-logout`, `backchannel_logout_session_required=true` |
| Audience (resource) | `https://hello.notiveloapp.com/api` (absolute URI, RFC 8707) |
| Scopes | `openid email profile offline_access` |
| Service access | `client_credentials` for `/v1/memberships`, `/v1/accounts/{sub}`, `/v1/entitlements` (`aud = <issuer>/v1`) |
| Installation | An app record `suite-hello` installable per org, so memberships return orgs where it is installed; install it in Devon's test org |
| Webhooks (later) | `membership.*`, `entitlement.changed` to `https://hello.notiveloapp.com/api/core/webhooks` |
| Secret delivery | file `/etc/suite-hello/oidc-client-secret`, 0400 |

No native client for the milestone (later: `suite-hello-native`, public, PKCE, loopback + `com.devswartz.suitehello:/oauth/callback`).

### A4. DNS, hostname, container slot
- Hostname `hello.notiveloapp.com` (proposed; if the suite gets its own registrable domain under ADR-076, use that
  instead and re-register A3). Cloudflare tunnel route on the tunnel container (cloudflared) → the app container.
- Container on **the app container** next to Notivelo: compose project `suite-hello-prod`, image `ghcr.io/devswartz/suite-hello:prod`,
  container port 3001 published as **host port 3101** (`BIND_ADDR` 0.0.0.0 + the DOCKER-USER iptables rule, as Notivelo's
  prod). Port to be confirmed free by the homelab executor. Read-only mount `/etc/suite-hello`, no data volume needed
  (state is in Postgres). Update timer `suite-update@prod.timer` (copy of `noteapp-update@`).
- No staging for the milestone; add `suite-hello-staging` (host port 3102) when a second app exists.

### A5. What Church Platform must provide
| Package | Need | Version |
|---|---|---|
| `@core/auth-rp` | Does not exist yet. OIDC RP for a BFF: discovery/JWKS cache, code+PKCE, token/refresh/revoke with `client_secret_basic`, access-token validation (iss, absolute `aud`, ES256, RFC 9068 `typ`), back-channel logout token validation, `client_credentials` service token. Notivelo's `server/identity/core.ts` is a working reference | `1.3.x` |
| `@core/app-sdk` | Does not exist yet. Typed `/v1` client: memberships, accounts, entitlements, installations, webhook signature check; ADR-074/075 runtime hooks later | `1.3.x` |
| `@core/tenancy-pg` | Exists at `core-v1.3` (private, `0.0.0`). Needs a version and a statement of where its SQL objects live per app schema, and how an app role gets `EXECUTE` | `1.3.x` |
| `@core/kernel`, `@core/db` | Transitive deps of the above, same terms | `1.3.x` |

**How to consume:** publish to GitHub Packages under `@core` from `church-platform` on tags `core-v1.3.*`, semver, with
a read token the suite CI can use (`NODE_AUTH_TOKEN`, `read:packages`). Fallback if publishing is not ready: a git tag
dependency on a built `dist/` (not source; the suite must not need the core's build toolchain). The contract freeze
should include a changelog per patch and a mock (Notivelo's `tests/fixtures/mockCore.ts` pattern) so suite tests
don't need a live core.

---

## 5. Handoff to the Suite manager

Notivelo now **consults only**: questions about the sources below can go to the Notivelo manager. Nothing in Notivelo
changes for the template; extraction is by copy into `suite`, not by moving code out of NoteApp.

### 5a. Documents
- This plan: `docs/design/suite-template-plan.md` on NoteApp `main` (merge commit in the PR that added it).
- Design: `docs/design/suite-app-template.md`, `docs/design/postgres-migration.md` on branch `design/postgres-and-template`.
- Auth: `docs/design/core-auth-migration.md`, `core-contract-review.md` (main); ADR answers: `core-adr-answers.md`
  (branch `design/core-adr-answers`). Postgres port log and gotchas: `docs/design/postgres-migration-progress.md`, cutover:
  `docs/design/postgres-cutover-runbook.md` (main).

### 5b. Branches or work already started
None for the template. Only the two unmerged design branches above. No `suite` repo, no scaffolder, no packages.

### 5c. Best extraction sources in Notivelo (NoteApp `main` unless noted)
| Area | Files |
|---|---|
| Shell / nav (web) | `src/components/AppShell.tsx`, `src/components/shell/` (`Rail.tsx`, `MobileChrome.tsx`, `navState.ts`, `navRules.ts`, `sidebarState.ts`, `useF6Regions.ts`, `commands.tsx`, `dialogs.tsx`, `AppearanceSettings.tsx`), `src/components/{CommandPalette,AppUpdates,ErrorBoundary,ui,WorkspaceIcon}.tsx`, `src/pages/settings/{Workspaces,WorkspacesNav}.tsx`, `src/lib/{offlineCache,flags,errorReporting}.ts`, `src/i18n/` |
| Workspaces / sharing | Server: `server/workspaces.ts`, `server/grants.ts`, `server/routes/{workspaces,teams,accessRequests,unified}.ts`, `server/access.ts` + `server/data/access/` (async twins), `server/data/{workspaces,grants,teams,accessRequests}/`. Web: `src/components/sharing/` (`ShareDialog`, `MembersPanel`, `GrantsEditor`, `InvitePage`, `RequestAccess`, `NotificationBell`) |
| Sync / Yjs | `server/collab.ts`, `server/events.ts`, `server/feed.ts` + `server/data/{pages,versions,feed,events}/`, `shared/pageDoc.ts`; Rust (branch `rewrite/native`): `crates/nv-sync` (protocol v1 in `src/protocol.rs`), `crates/nv-store` (offline queue) |
| Presentation-engine seam | No engine. Nearest seams: `src/print/` (`printDoc.ts`, `printLayout.ts`, `printoutSheets.ts`), `shared/printout.ts`, `src/printout/PrintoutLayer.tsx`, `docs/design/pdf-printout.md`; native `crates/nv-editor`, `crates/nv-core/src/printouts.rs` (`rewrite/native`) |
| Billing hooks | `server/identity/entitlements.ts` (feature → key map, `ENTITLEMENTS_ENFORCE`, 403 `entitlement_required`), `server/data/identity/` (`core_entitlements`), ADR-077 answers. No plan/quota/payment code exists |
| MCP connector | `server/mcp/index.ts` (transport), `server/mcp/tools.ts`/`content.ts` (tool shape; tools are Notivelo-only), `server/identity/mcpResource.ts` (core JWT on `/mcp`), `server/wellKnown.ts`, `server/oauth/` (own AS: kept for reference of scope rules and CIMD/DCR quirks, not to copy) |
| Desktop / mobile shells | Tauri desktop: `apps/desktop/src-tauri/` (updater, tray, secure storage, menu). Native (branch `rewrite/native`): `apps/apple/Sources/Shared/` (`SignInView`, `SessionModel`, `Keychain`, `CoreBridge`, `OfflineSync`, `Push`, `Shell/`), `apps/windows/`, `apps/android-native/`, `crates/nv-core` (uniffi), `crates/nv-api` |
| CI / deploy | `.github/workflows/{ci,release,release-finish,publish,desktop,mobile,apple-release,store-submit,rust}.yml`, `Dockerfile`, `deploy/{compose.yaml,.env.example,systemd/noteapp-update@.*}`, `scripts/{release-prep.mjs,release.sh,licences.mjs,licence-policy.json}`, `docs/{DEPLOY_CONTRACT,HOMELAB_BRIEF,RELEASING}.md` |
| PG layer | `server/platform/db/` (`index.ts`, `scope.ts`, `raw.ts`, `dual.ts`), `server/platform/db/pg/{migrate,index}.ts`, `server/data/db.ts` (scope binding), `server/config.ts` (`DB_DRIVER`, `DATABASE_URL_FILE`, `PG_SCHEMA`), `server/migrations/pg/` |
| OIDC RP | `server/identity/` (`config.ts`, `core.ts` discovery/JWKS/token/JWT, `routes.ts` BFF login/callback/back-channel, `sessions.ts`, `authenticate.ts`, `users.ts` linking, `memberships.ts` projection), `server/routes/webhooks.ts`, `tests/fixtures/mockCore.ts`; native PKCE in `crates/nv-api` / `crates/nv-core` (`rewrite/native`, `core-auth-migration.md` §6) |

### 5d. Gotchas
1. **Notivelo's Postgres is a compatibility layer, not a clean PG app.** `server/platform/db/pg/compat.ts` runs a
   synchronous better-sqlite3-shaped API over one `pg` connection in a worker thread (`worker.mjs`, `Atomics.wait`),
   `translate.ts` rewrites SQLite SQL at run time, and `migrations/pg/000-sqlite-compat.sql` adds `sqlite_*` function
   twins. The pg schema keeps SQLite types (text ids, ISO text times, 0/1 flags, text JSON) and has **no forced RLS
   yet**. Copy none of it. Copy the Kysely/scope *shape*, on an async pool with native types and RLS from day one.
2. **The sync compat layer.** `runSync` dual-mode generators (`server/platform/db/dual.ts`) and the `// sync-in-tx`
   calls exist only to keep unported synchronous code working. A template has no sync callers: write plain async.
3. **Scopes are advisory on Notivelo today.** On SQLite they only report themselves; under compat they don't set RLS.
   The template must make them real (`SET LOCAL` via tenancy-pg) and test "zero rows without context".
4. **Collab persistence is synchronous** (`collab.ts`: one save per page guaranteed by being one sync run). An async
   sync server needs an explicit one-save-in-flight latch per room. The event hub (`events.ts`) numbers and delivers
   synchronously and `holdEvents` is a global; use the outbox + LISTEN/NOTIFY instead.
5. **Yjs wire format is v1** (native yrs uses v1; v2 breaks native). Keep echoing the offered subprotocol (`noteapp.v1`
   vs `suite-sync.v1`); close code 4426 proposed for "update required".
6. **Auth modes.** `AUTH_MODE` local/both/oidc plus a runtime override file (`/data/auth-mode`) exist for Notivelo's
   migration window. The template is **OIDC only**: no passwords, no sign-up, no reset, no `server/auth.ts`, no own
   OAuth AS (`server/oauth/`). Core tokens carry **no** org/role/ent/email: memberships, entitlements and emails come
   from `/v1` with a service token; keep the projection + sweep.
7. **Workspaces ≠ orgs one-to-one in Notivelo.** Notivelo maps orgs onto pre-existing local workspaces
   (`org_workspaces`) and keeps personal workspaces. The template should make the org the workspace (or a container
   owned by one org) and skip the mapping table.
8. **Access rules look generic but aren't.** `server/access.ts` predicates are SQL text tied to Notivelo tables and
   aliases (`n`, `pg`, `t`) and to locked pages/notebook grants. Take the `canRead/canWrite(ref, user)` contract, not
   the predicates.
9. **Shell components are entangled with notes.** `AppShell`, `Rail`, `NotesPanel`, `TasksPanel`, `navState` know about
   notebooks/sections/tasks; `src/api.ts` is one big Notivelo client. Extract the frame and slots, not the panels.
   Notivelo's look must stay identical (native look rule): map suite token names onto Notivelo values, never the reverse.
10. **Native core coupling.** `nv-core` exposes one uniffi facade mixing account, editor, ink, boxes, tasks;
    `nv-api`/`nv-sync`/`nv-store` use `nv-model` types. Generalising them (WP12) is real work, not a rename. Native work
    is on `rewrite/native`, not `main`.
11. **Domain.** Notivelo stays on `notiveloapp.com` (ADR-076 answer ⚠10): connector URL, OAuth redirects, service-worker
    origin and app links depend on it. A suite domain is a separate decision; changing it later means re-registering
    clients (A3).
12. **Homelab access.** Agents have no shell access to the Notivelo host; provisioning (A2, A4) goes through the
    homelab's own Claude session with a written brief that Devon forwards.
13. **CI quirks** copied from NoteApp: docs-only PRs skip check/e2e by a `changes` filter; push to main publishes
    `:staging`; release tags are pushed by `release.yml` with `GITHUB_TOKEN` (starts no workflow). Two rate-limit timing
    tests fail on the development PC only.
14. **Licences.** Allow-list MIT/BSD/ISC/Apache-2.0/MPL-2.0; the kit's own licence is open (T6). Tiptap Pro and Univer
    Pro are out.
