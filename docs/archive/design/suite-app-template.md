# Suite app template, extracted from Notivelo (planning)

Status: **planning only.** Building starts after the Postgres migration (`docs/design/postgres-migration.md`).
Date: 2026-12-08.

**Goal:** the next productivity apps (Documents, Spreadsheets, Presentations, Files & custom lists) start from a
template that already has login, tenancy, sync, offline, native shells, release, licences and i18n. They don't copy
Notivelo and strip it down.

**Rule:** the template sits **on top of** the core packages (`@core/*`, Church-Platform) and the suite UI packages
of ADR-076 (`@suite/shell`, `@suite/design-tokens`, `@suite/ui`). It never re-implements them. If something belongs
to every app on the core (church apps too), it goes into `@core/*`, not the template.

---

## 1. Layers

```
┌──────────────────────────────────────────────┐
│ App (Documents, Sheets, Slides, Files)        │  schema, editor, views, app routes
├──────────────────────────────────────────────┤
│ Suite app template  (@suite/app-*, suite-*)   │  this doc
├──────────────────────────────────────────────┤
│ Suite UI (ADR-076): shell, tokens, ui         │
├──────────────────────────────────────────────┤
│ Core packages: kernel, db, tenancy-pg,        │
│ platform (events, outbox relay, jobs,         │
│ capability, migrate), storage, auth-rp,       │
│ app-sdk                                       │
├──────────────────────────────────────────────┤
│ Core service: identity, orgs, entitlements,   │
│ installations, webhooks, interest registry    │
└──────────────────────────────────────────────┘
```

| Concern | Owned by | Template's part |
|---|---|---|
| Ids, objref | `@core/kernel` | Uses them; adds nothing |
| DB pool, tenancy, RLS context | `@core/db`, `@core/tenancy-pg` | Repository conventions, test lanes, baseline skeleton |
| Events, outbox relay, jobs, migrations | `@core/platform` | Outbox table in the baseline, event names per app |
| Files | `@core/storage` (ADR-070) | File routes and access checks |
| OIDC relying party | `@core/auth-rp` | The BFF session, native linking, membership projection |
| Entitlements | Core service + `app-sdk` | The feature registry and the coverage test |
| Analytics, i18n runtime | `app-sdk` (ADR-074/075) | Catalog layout, the lint, event lists |
| Shell, tokens, components | `@suite/shell`, `@suite/design-tokens`, `@suite/ui` | The app frame that hosts them |

Some core packages (`storage`, `outbox`, `auth-rp`, `app-sdk`) **don't exist yet**. The Postgres migration builds
them in Notivelo against the ADR shapes and upstreams them (migration doc Q6). The template depends on the upstream
versions.

---

## 2. Inventory

Key: **R** = reusable as-is · **G** = needs generalising · **N** = Notivelo-specific (stays in Notivelo).

### 2.1 Web

| Piece | Today in Notivelo | Mark | Template form |
|---|---|---|---|
| App shell (frame, sidebar slot, top bar, account menu, settings frame, offline/status banner) | `src/App.tsx`, `src/components`, `src/platform` | **G** | `@suite/app-web`: React frame that embeds `@suite/shell` and exposes slots (nav, toolbar, main, panels) |
| Notebook / section / page tree | `src/components`, `server/tree.ts` | **N** | Files & lists may reuse the *pattern* (a generic ordered tree) as `@suite/tree` later |
| Design tokens | `src/styles/colors.css`, `accents.css` | **G** | Map to `@suite/design-tokens` names; Notivelo keeps its look via a theme file (native look must stay identical) |
| Components (menus, dialogs, toasts, ribbon, pickers) | `src/components` | **G** | Generic ones go to `@suite/ui` (ADR-076 step 2). The ribbon becomes a generic `Ribbon` with app-supplied groups |
| Editor (Tiptap OSS + ProseMirror + Yjs) | `src/editor`, `shared/pageDoc.ts` | **G** | `@suite/editor-web`: Tiptap setup, collaboration, caret, paste sanitising, Markdown. The canvas, boxes, task lines, printouts stay **N** |
| Ink | `src/ink`, `crates/nv-ink` | **N** | Possibly reused by Presentations later |
| Flow (architecture graphs) | `src/flow`, `server/flow` | **N** | |
| Service worker, update toast | `src/sw` | **R** | `@suite/app-web/sw` |
| Print / PDF printout | `src/print`, `src/printout` | **G** | Generic "print this view" helper; printouts are **N** |

### 2.2 Server

| Piece | Today | Mark | Template form |
|---|---|---|---|
| Express app setup, request log, rate limit, security headers, health | `server/app.ts`, `http.ts`, `ratelimit.ts`, `security.ts`, `log.ts` | **R** | `@suite/app-server`: `createAppServer({routes, features})` |
| Auth: BFF session, native token check, `AUTH_MODE` | `feat/core-auth` `server/identity/*` | **G** | Thin layer on `@core/auth-rp`: session cookie, back-channel logout, WebSocket re-validation |
| Membership projection (orgs → workspaces) + webhooks + hourly sweep | `feat/core-auth` | **G** | `@suite/app-server/membership`. The app maps orgs to its own container (workspace, drive, team) |
| Access rules (grants, shares, locks) | `server/access.ts` | **N** pattern, **G** helpers | `canRead/canWrite(ref, user)` callback contract (ADR-069 item 4); a grants-table helper for "share with people" |
| Kysely repositories, `Tx`, two test lanes | built in the migration | **R** | Conventions + `@suite/app-server/data` test harness (`embedded-postgres`) |
| Postgres baseline skeleton (org_id, version, outbox, RLS policy classes) | built in the migration | **R** | `templates/db/0001_baseline.sql` with placeholders |
| Feature registry + `requireEntitlement` + coverage test | built in the migration | **R** | `@suite/app-server/features` |
| `/v1` API conventions (RFC 9457, cursors, `Idempotency-Key`, snake_case) | built in the migration | **R** | `@suite/api-kit`: error helpers, cursor paging, idempotency middleware, OpenAPI generation |
| Outgoing webhooks (`object.changed`) | outbox relay | **R** | Configured from the outbox; uses `@core/platform` relay |
| MCP server + OAuth resource metadata | `server/mcp`, `server/wellKnown.ts` | **G** | `@suite/mcp-kit`: transport, auth on core tokens, `/.well-known/oauth-protected-resource`, tool registry with scopes `{app}:{resource}:{read\|write}`. Tools are **N** |
| Account change feed | `server/feed.ts` + triggers (034) | **G** | `@suite/feed`: trigger generator from a table spec + cursor reader with the safe horizon |
| Live events socket | `server/events.ts` | **G** | Replay from the outbox, fan-out via `LISTEN/NOTIFY` (migration doc §9) |
| Yjs collab server | `server/collab.ts` | **G** | `@suite/sync-server` (ADR-069): rooms, `suite-sync.v1`, update log + compaction, advisory-lock owner, NOTIFY fan-out, `canRead/canWrite` callback. Schema checks and derived data (tasks, text) are app hooks |
| Files | `server/routes/files.ts` | **G** | Routes over `@core/storage` with the access callback |
| Export | `server/userExport.ts`, `server/export.ts` | **G** | `@suite/app-server/export`: zip builder driven by the `data_owner` registry; the app supplies renderers (Markdown, DOCX, XLSX…) |
| Account deletion | `server/accounts.ts` | **G** | Handler for `account.deletion_requested` + the FK-decision table + its test, generic; decisions per table are the app's |
| Version history ladder | `server/versions.ts` | **G** | Snapshot retention policy per kind (ADR-069 item 5) |
| Trash with 60-day restore | `server/trash.ts`, `taskTrash.ts` | **G** | Soft-delete columns + purge job pattern |
| Reminders, push, email digest | `server/reminders`, `mail.ts` | **G** | `@suite/notify`: device tokens, APNs/FCM/WNS push, email, quiet hours. Reminder rules are **N** |
| Comments, mentions, notifications inbox | `server/routes/comments.ts`, `notifications.ts` | **G** | Feeds the `@suite/shell` inbox (ADR-076) |
| OneNote import, templates, tasks, locked pages | various | **N** | |

### 2.3 Rust core and native shells

| Piece | Today (`rewrite/native`) | Mark | Template form |
|---|---|---|---|
| `nv-api` (REST client, token refresh single-flight) | crate | **G** | `suite-api`: HTTP, auth, refresh rules from the contract review (R1), `/v1` errors. App endpoints generated from OpenAPI |
| `nv-sync` (yrs sync, op feed, cursors) | crate | **G** | `suite-sync`: `suite-sync.v1` client, feed cursor, `epoch` resync |
| `nv-store` (SQLite offline store, op queue) | crate | **G** | `suite-store`: queue with idempotency keys, UUIDv7 device ids, write-pause handling. App tables via migrations it supplies |
| `nv-model` | crate | **N** | Each app has its own model crate |
| `nv-editor` (own editor) | crate | **G** later | Documents can share the rich-text core; Sheets uses Univer (ADR-069), Slides its own |
| `nv-core` (uniffi facade) | crate | **G** | `suite-core-ffi` macros + a pattern; each app has a thin `{app}-core` crate |
| `nv-ink` | crate | **N** | |
| Apple app (SwiftUI/UIKit) | `apps/apple` | **G** shell, **N** views | `SuiteKit` Swift package: sign-in (ASWebAuthenticationSession), keychain, status strip, settings, licences screen, update/new-version toast |
| Windows app (WinUI 3) | `apps/windows` | **G** shell, **N** views | `Suite.WinUI` NuGet: loopback sign-in, credential vault, shell frame, licences page |
| Android app (Compose) | `apps/android-native` | **G** shell, **N** views | `suite-android` Gradle module: Custom Tabs sign-in, Keystore, shell, licences screen |

### 2.4 Cross-cutting

| Piece | Today | Mark | Template form |
|---|---|---|---|
| i18n catalog (ICU) + literal-text lint | built in the migration | **R** | `@suite/i18n` tooling (catalog layout, extraction, lint). Runtime from `app-sdk`. Native: the same catalog compiled to `.xcstrings`, `.resw`, `strings.xml` |
| Analytics `track()` + event list | built in the migration | **R** | Event list file per app (`{app}.{area}.{action}`), checked by a test; opt-out setting in `@suite/app-web` |
| Third-party notices | built in the migration | **R** | `suite-notices` generator (npm + cargo + Swift PM + NuGet + Gradle) → one JSON consumed by every licences screen |
| Licence CI | built in the migration | **R** | Shared `deny.toml`, npm check config, reusable GitHub workflow |
| Release pipeline (tag → staging/prod images, Apple/Microsoft/Play, store-submit, `whats-new.md`) | `.github/workflows/*` | **G** | Reusable workflows (`workflow_call`) with app name, bundle ids and secrets as inputs |
| Tests: node test lanes, Playwright e2e, golden responses, RLS isolation, deletion FK test | `tests/` | **G** | `@suite/testkit`: fixtures, mock core (`tests/fixtures/mockCore.ts`), RLS "zero rows without context" test, export/deletion coverage tests |
| Deploy (Dockerfile, compose, homelab update timer) | `Dockerfile`, `deploy/` | **G** | Template Dockerfile + compose with `APP_NAME`; homelab brief template |

**Rough share (estimate, not measured):** about 40–50% of Notivelo's non-UI server code and most of the release and Rust plumbing are R or G.
The editor surface, canvas, tasks, Flow and ink are N.

---

## 3. Packaging

| Ecosystem | Packages | Distribution |
|---|---|---|
| npm (workspaces) | `@suite/app-server`, `@suite/api-kit`, `@suite/mcp-kit`, `@suite/sync-server`, `@suite/feed`, `@suite/notify`, `@suite/app-web`, `@suite/editor-web`, `@suite/i18n`, `@suite/testkit` | One `suite-kit` repo, npm workspaces, published to a private registry (GitHub Packages). Semver; Changesets for release notes |
| Cargo (workspace) | `suite-api`, `suite-sync`, `suite-store`, `suite-core-ffi` | Same repo, git tag dependencies until a private registry is worth it |
| Swift PM | `SuiteKit` (with an XCFramework of the Rust core per app) | Git tag |
| NuGet | `Suite.WinUI` | GitHub Packages |
| Gradle | `suite-android` | GitHub Packages (Maven) |
| GitHub Actions | `release-web.yml`, `release-apple.yml`, `release-windows.yml`, `release-android.yml`, `licences.yml` | Reusable workflows in `suite-kit` |
| Scaffolder | `create-suite-app` | Generates a new app repo: names, bundle ids, a schema `{app}` in `productivity`, baseline, empty feature registry, catalogs, CI calling the reusable workflows |

**Licences:** the kit's own licence is Devon's call (T6). Every dependency must pass the allow-list
(MIT/BSD/ISC/Apache-2.0/MPL-2.0, unmodified). The licence workflow runs in `suite-kit` and in every app.

**Order of dependency:** `@core/*` → `@suite/design-tokens`, `@suite/ui`, `@suite/shell` → `suite-kit` packages →
app. `suite-kit` never imports an app. Notivelo becomes the first consumer, so it switches from its in-repo code to
the packages in the same step.

---

## 4. Per app: what each adds on top

| App | Reuses (beyond the common kit) | Adds |
|---|---|---|
| Documents | `@suite/editor-web`, `suite-sync`, version ladder, export (DOCX/PDF) | Document schema, page layout, comments anchored to ranges |
| Spreadsheets | Sync addressing, auth and storage rules (ADR-069); export (XLSX/CSV) | Univer integration; whether its collab runs over `suite-sync.v1` is the Sheets ADR's call |
| Presentations | Editor text core, files, possibly ink | Slide model, presentation engine, live mode (productivity domain, ADR-068 item 7) |
| Files & custom lists | Files over `@core/storage`, the tree pattern, the feed, Trash | Typed list columns, views, sharing per item |

Each app gets its own schema and runtime role in `productivity` (ADR-068 item 2), and its own objref app name.

---

## 5. Extraction plan (after the migration)

| Step | Work | Est. |
|---|---|---|
| E1 | Create `suite-kit`; move R pieces with no changes (server setup, api-kit, testkit, i18n, licences, notices, reusable workflows) | 1 wk |
| E2 | Generalise sync-server, feed, membership, export/deletion, notify; Notivelo switches to them | 2 wks |
| E3 | Rust crates `suite-*` from `nv-api/sync/store`; native shell packages | 2 wks |
| E4 | `create-suite-app`; generate a "hello list" app and run it through CI, staging and TestFlight as the proof | 1 wk |

About 6 weeks. The proof is that Notivelo and the generated app both pass CI on the same kit version.

---

## 6. Choices to make now, in the Postgres/auth work, to ease extraction

| # | Choice | Why it helps |
|---|---|---|
| 1 | Put new generic code under `server/platform/` (storage port, outbox writer, feature registry, api-kit helpers, feed trigger generator) with **no imports from Notivelo domains** (dependency-cruiser rule) | Becomes `suite-kit` by moving a folder |
| 2 | Repositories in `server/data/<domain>/`; generic test harness (`embedded-postgres`, RLS zero-rows test) separate from Notivelo tests | Harness becomes `@suite/testkit` |
| 3 | Name things by role, not product: `app_name` from config (`notivelo`) in objref, event names, schema, MCP scopes; no literal `'notivelo'` outside config | The scaffolder fills one value |
| 4 | Collab server behind the ADR-069 shape now: `suite-sync.v1` token, `canRead/canWrite` callback, schema checks and derived data as hooks | `@suite/sync-server` is a move, not a rewrite |
| 5 | Feed triggers generated from a table spec (also used for CDC triggers) | Same generator serves every app |
| 6 | Export and deletion driven by a `data_owner` table registry + the FK-decision test | Generic; apps only fill the registry |
| 7 | Feature registry as data (`features.ts`) with the coverage test | Same file shape for every app |
| 8 | Auth on `feat/core-auth`: keep `server/identity/*` free of workspace logic; the org → container mapping behind one interface | Membership projection becomes generic |
| 9 | `/v1` routes and OpenAPI from day one for new endpoints | Rust `suite-api` client generated per app |
| 10 | One i18n catalog format for web, server and native (ICU source → per-platform outputs) | One tool for all apps |
| 11 | Notices generator and licence CI written as a reusable workflow from the start | Drops into `suite-kit` unchanged |
| 12 | Rust: keep `nv-api`, `nv-sync`, `nv-store` free of `nv-model` types where possible (generic over an app model trait) | Crates rename to `suite-*` |

Cost of these now: about 2–3 worker-sessions inside the migration estimate (mostly naming and folder discipline).

---

## 7. Open questions

| # | Question |
|---|---|
| T1 | Does `@suite/*` live in Church-Platform (next to `@core/*`) or in its own `suite-kit` repo? (Proposed: its own repo; the core stays app-agnostic) |
| T2 | Who owns `@suite/shell` for a Notivelo-only organization (ADR-076 OQ-m)? |
| T3 | Private registry: GitHub Packages for npm/NuGet/Maven, or a self-hosted one on the homelab? |
| T4 | Does Spreadsheets' Univer collaboration use `suite-sync.v1` or its own transport? (Sheets ADR) |
| T5 | Does Documents share Notivelo's own native editor (`nv-editor`) or start on a new one? |
| T6 | The kit's own licence: private, or open source under an allowed licence? |
