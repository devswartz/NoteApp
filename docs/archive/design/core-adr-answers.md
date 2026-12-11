# Notivelo's answers to the core ADRs 068–078

Date: 2026-12-08. For: the Universal Core team (Church Platform manager).
ADRs read at Church-Platform `origin/int/v2.2` (`668a1f18`). Notivelo facts checked against `origin/main` (`b7197b1e`,
v1.5.46), `origin/rewrite/native`, `origin/design/postgres-and-template` (`docs/design/postgres-migration.md`),
`origin/feat/core-auth`, and the Phase 0 branch `casa/f5b5372d-phase0-web` (not merged yet).

**⚠ = would break Notivelo as written.** Everything not marked is agreed.

## ⚠ Summary of what would break Notivelo

| # | ADR | Problem | What we ask for |
|---|---|---|---|
| 1 | 068 §3 | "No context sees zero rows" plus "writes need exactly one org" breaks the **pre-auth token lookups** (login by email, refresh, `/s/<token>` share pages, invite, ICS feed, snooze, email verify, OAuth/MCP tokens) and **cross-workspace task moves** (two orgs in one write) | Allow narrow `SECURITY DEFINER` lookup functions owned by `productivity_owner`, and either an owner-app org switch inside one transaction or a two-transaction saga (our Q4) |
| 2 | 068 §5 | Today **every deploy restarts the one container** (sockets drop with 1012, a gap of seconds). By the ADR's definition, "app unreachable" is a hard outage | Count a deploy restart under 30 s with automatic reconnect as allowed, until ADR-069 relays allow rolling deploys |
| 3 | 069 §2 | Addressing with `#body`/`#ink` subdocs. A Notivelo page is **one** Y.Doc (boxes, ink, printouts). A split is a stored-doc migration and breaks shipped native clients | Notivelo pages use one subdoc (`#page`) until we choose to split |
| 4 | 069 §3 | Adopting `suite-sync.v1` must not stop the server echoing `noteapp.v1`. A browser drops the socket if the echoed subprotocol wasn't offered | Additive: offer and echo `suite-sync.v1` only when the client offers it |
| 5 | 069 §6 | `LISTEN/NOTIFY` payloads are capped at 8,000 bytes. Our sync messages go up to 4 MiB and awareness up to 64 KiB | NOTIFY carries `(doc, seq)` only; peers read the update from `doc_updates` |
| 6 | 072 §1–2 | A strict objref parser that wants UUIDs rejects legacy ids: files are **32-hex**, and Flow and task ids can be caller-supplied strings | The parser accepts legacy id forms per kind (`notivelo.file`: 32-hex) |
| 7 | 072 §1 | "No numeric ids": `flow_revisions.id` is the **integer `revision_id`** in the MCP tools and REST (ChatGPT and Claude connectors use it) | Keep the same numbers as `revision_no`; the UUIDv7 row id stays internal |
| 8 | 072 §2 | Stored in-doc links (`pageLink.pageId`, `taskRef.taskId`, `mention.id`, `/uploads/<hex>`) carry no org. Rewriting them to `objref://` would touch every doc and native client | In-app links keep their shapes; objref is used only across apps and at export |
| 9 | 074 §1 | The **marketing site loads Cloudflare Web Analytics** (`site/nginx.conf:96`). Android needs **Firebase** for push (FCM) | We remove Cloudflare analytics before promotion. Push transports (FCM, APNs, WNS, Web Push) are named as allowed |
| 10 | 076 §1 | One suite registrable domain. Notivelo lives on `notiveloapp.com`. Moving it changes the MCP connector URL, OAuth redirects, the service-worker origin (offline cache) and the app links (`/w/*`) | Notivelo stays on its own domain (ADR-065, own product) with redirects. It joins suite passkeys only through `id.{domain}` sign-in |
| 11 | 076 §3 | Taking suite token *values* would change Notivelo's look. The native apps must match today's app exactly | We map suite token *names* onto our values, and override the brand accent |
| 12 | 078 §2 | The ADR's allow-list is narrower than ours. MIT-0, 0BSD, Zlib (pako), CC0 and Unlicense are in our shipped tree today | Confirm the proposed lead additions, or record them as exceptions |
| 13 | 070 §2 | The key puts each object in one org, but Notivelo lets an image or PDF be **embedded across workspaces** (paste keeps the same `/uploads/<id>`; read access = "referenced in a page you can open") | We add copy-on-cross-org-embed before the S3 move. Metadata keeps `org_id NOT NULL` with a "detached" status |
| 14 | 070 §5 | Browser redirects to pre-signed SeaweedFS URLs would break images in docs, the SW cache, PDF printouts (CORS/Range) and the `/s/` share-page CSP | `/uploads/<id><ext>` stays the public URL and the app proxies; pre-signed URLs are server to SeaweedFS only |
| 15 | 070 §6 | Per-**org** envelope keys on `exports` don't fit `/me/export`, which is per account and spans orgs | An account-level key, or one export object per org; encrypt in the app |

---

## 1. ADR-068: Notivelo on Postgres

### 1a. Research §C item 7: confirmed and corrected

| Ask | Answer |
|---|---|
| Production DB and doc sizes, write rate | **Not measured yet.** This is P0 of our plan. There are about 9 real accounts, so the data is small. Admin metrics track update size and the largest saved page at runtime only (`CHANGELOG.md:329`); there is no doc cap other than the 4 MiB per message |
| Does a backup job run? | **No backup job in the repo:** no Litestream and no script. `deploy/compose.yaml:52-54` and `docs/DEPLOY_CONTRACT.md:67-68` only document `.backup`/Litestream. **Correction to "unknown": treat it as missing.** P0 adds Litestream plus a restore test before anything else |
| How do deploys behave? | One container, `restart: unless-stopped`, `stop_grace_period: 15s`, healthcheck `/api/health` every 30 s. A systemd timer pulls every minute and recreates the container when the image changes. On SIGTERM the server flushes collab saves, closes sockets with **1012**, and hard-exits after 8 s (`server/index.ts:58-83`). **Every deploy drops all sockets and the in-memory event buffer.** Clients reconnect; the new `BOOT` id forces a resync. See ⚠2 |
| Incremental Kysely port and the lint | **Agreed and started.** The Kysely foundation over the existing SQLite connection is on `main` (PR #246, `5e614ded`, released in v1.5.46). The lint against new raw `prepare` is planned but held back until more domains are ported (`docs/design/postgres-migration-progress.md:66`) |
| `guest` ↔ `viewer` | **Notivelo has no `guest` role.** Workspace roles are `owner`, `admin`, `member` and `viewer` (`shared/types.ts:4`). Notebook grants are `view`, `edit` and `manage`. Proposal: core `guest` → workspace `viewer`. Page shares and public links stay Notivelo-only and never become core memberships |
| When will `rewrite/native` track `/api/changes`? | **Not yet.** Native still pulls `GET /api/workspaces/:id/changes` (`crates/nv-sync/src/feed.rs:105`), which main doesn't serve, so native falls back to full refetches. This must be fixed **before the cutover**, because the cutover's `epoch` bump relies on native handling `epoch_changed` on `/api/changes`. It is owned by the native workstream |
| Order | We asked for **DB-first** (`postgres-migration.md` §3). The ADR now allows it with conditions (a)–(e). We meet (a), (b) and (e), and need (d) from the core team |

### 1b. §2–§6

| Item | Position |
|---|---|
| §2 one schema per app, `platform` schema, `notivelo_rt` NOBYPASSRLS, `productivity_owner`, temporary `productivity_migrator`, `ops_ro` | **Agree.** Same as our design §6 |
| §3 `org_id` on every row, three policy classes | **Agree, with ⚠1.** Places that read or write with no single org context: (a) pre-auth lookups by token or email: login, refresh, `/s/<token>` (`publicPage.ts`), workspace and page invites, the ICS feed, snooze, email verify, OAuth/MCP bearer tokens. These need definer functions (we already plan `notivelo.public_page(token)`). (b) Cross-workspace task moves write two orgs. Personal workspaces become orgs of kind `personal` |
| §5 ~1% shadow reads | **Agree.** We also shadow 100% of a fixed list (`/api/me`, `/tree`, `/tasks`, `/changes`, search). Diffs are logged as ids only |
| §6 two preprod rehearsals plus one dress rehearsal | **Agree.** Synthetic data on `pg-preprod`; real snapshot into a scratch DB on `pg-prod`, dropped after |
| §6 two-week rollback window | **Agree.** Sessions and refresh tokens must replicate exactly in both directions, or people are signed out (a hard outage). They are in CDC and the checksums |
| §6 90-day encrypted SQLite archive | **Agree.** Account deletions made during those 90 days age out with the archive (ADR-073 "backups age out") |
| §5 write pause up to 10 min | **Agree.** Target under 1 min; abort and unflip at 10. During the pause: web shows a banner and REST writes wait for a bounded time; the collab saver holds dirty docs (rooms keep relaying); native apps queue offline. **MCP writes return a retryable error** (a "try again shortly" message). ⚠2 covers deploy restarts |

## 2. ADR-069: collaboration engine

### 2a. The protocol we actually run

| Aspect | Fact (`origin/main` unless noted) |
|---|---|
| Library | `yjs ^13.6.33`, `y-protocols ^1.0.7`, `y-websocket ^3.1.0` (web); `ws` plus `y-protocols/sync` on the server (`server/collab.ts`) |
| Update format | **v1 only** (`encodeStateAsUpdate`/`applyUpdate`). Native yrs uses `encode_v1`/`decode_v1` (`nv-sync/src/protocol.rs:127-195`). **v2 would break native.** The ADR should name v1 as the wire format of `suite-sync.v1` |
| Messages | Outer `0` sync (step1, step2, update) and `1` awareness. The server sends step1 and then all awareness states on connect. The server ignores query-awareness (3); yrs answers it. No in-band auth message |
| Auth | `Sec-WebSocket-Protocol: noteapp.v1, bearer.<jwt>`. The JWT is HS256 `{sub, typ:'access', sid}`, TTL 15 min (1–60 in prod). The server echoes `noteapp.v1`, never the token (`server/auth.ts:262-278`). `?token=` works outside production only. No cookies. It requires a verified email and `pageAccess` |
| Re-auth | Access is re-checked every 30 s, and the socket closes when the token expires. Close codes: **4401** (expired or unauthorized; native refreshes and reconnects), **4403** (no access or revoked; native stops), **1009** (too big), **1012** (restart) |
| Addressing | `/collab/<pageId>`, with a UUID v4 page id. One Y.Doc per page; roots `default`, `box:<id>`, `ink` (Y.Map, max 512 KiB per stroke) and `printouts` |
| Awareness | `{user: {id, name, color, canEdit}}`; max 64 KiB per message; memory only |
| Read-only | Any message from a viewer other than step1 is silently dropped. The socket stays open |
| Native client | `nv-sync`: yrs 0.28, blocking tungstenite 0.30, rustls 0.23 with the platform verifier. Same URL and subprotocol auth |
| Feed (non-CRDT) | `GET /api/changes?since=<epoch16hex>.<seq>`, with `410 cursor_too_old` and `epoch_changed`; pages of 1,000 |

### 2b. Limits and constants

| Constant | Value | Where |
|---|---|---|
| `MAX_SYNC_MESSAGE_BYTES` | 4 MiB (ws `maxPayload` 4 MiB + 1 KiB) | `collab.ts:38`, `app.ts:71` |
| `MAX_AWARENESS_MESSAGE_BYTES` | 64 KiB | `collab.ts:40` |
| Save debounce / max wait / retry | 1 s / 5 s / 5 s | `collab.ts:30-42` |
| `MAX_NODE_DEPTH` | 64 | `collab.ts:80` |
| Versions: min gap / sweep / cap | 10 min / 5 min / **200 per page**; ladder: all under 24 h, hourly to 7 d, then daily | `versions.ts:8-15` |
| Event replay buffer | 2,000 entries, keyed by `BOOT` | `events.ts:23-24` |
| Doc size | **No cap.** Real sizes are unmeasured (P0) | — |

### 2c. Positions on the proposal

| Item | Position |
|---|---|
| `suite-sync.v1` token | **Agree, additive (⚠4).** Clients without the token, or offering `noteapp.v1`, are `v1`. Proposed close code for "update required": **4426** (clear of our 4401, 4403, 1009 and 1012) |
| Addressing `objref://notivelo/{org}/page/{id}#…` | **Agree** as the engine's internal id. `/collab/<pageId>` stays as the legacy route; the server resolves the org itself. **⚠3:** one subdoc per page |
| 4 MiB / 64 KiB limits | **Agree** as the v1 values. Add "no v2 encoding in v1" |
| `access_changed` | **Agree.** Today a revoked user is closed with 4403 within 30 s. The message would make that immediate |
| `doc_updates` / `doc_snapshots` | **Agree, after the cutover** (full-state saves at the cutover, as ADR-068 says). Compaction runs the derived-data step (text, `search_tsv`, task sync, mentions) that `persistNow` runs today. Keep **compaction snapshots separate from version history** (`page_versions`), which keeps its own ladder |
| 200-snapshot cap | **Agree** as the version-history cap for `notivelo.page`, with the ladder above |
| `LISTEN/NOTIFY` fan-out | **Agree with ⚠5:** NOTIFY only signals; payloads are read from the table. LISTEN needs a session-mode connection (relevant when PgBouncer arrives at Tier 1) |
| Op feed and resync | **Agree.** Same as ours |

## 3. ADR-072: identifiers and stored links

Generators: `newId = crypto.randomUUID()` (v4, `server/db.ts:18`). Phase 0 switches `newId` to `uuidv7()`
(`shared/uuid.ts`, on `casa/f5b5372d-phase0-web`). Only two `AUTOINCREMENT` tables: `activity` and `flow_revisions`.

| Object | Exposed in | Shape | Kind |
|---|---|---|---|
| User | API, MCP `assignee_id` (also `"me"`), `mention.id` in docs | uuid (plus literal `deleted-user`) | **UUID** |
| Workspace | API, URL `/w/:wsId`, MCP `workspace_id` | uuid | **UUID** |
| Notebook, section | API, MCP `section_id` | uuid | **UUID** |
| Page | API, URLs `/w/:ws/p/:page` and `/shared/:page`, deep links `notivelo://page/<id>`, MCP `page_id`, `pageLink.pageId` in docs | uuid | **UUID** |
| Task | API, MCP `task_id`/`parent_task_id`/`after_task_id`, `taskRef`/`taskLink.taskId` in docs | uuid; **callers may supply their own id** | **UUID** (not enforced ⚠6) |
| Canvas box | MCP `box_id`, Yjs root `box:<id>` | 16 base-36 (web), 16 hex (server), or literal `first` | **other** (sub-doc anchor) |
| Ink stroke | inside the doc | 12 base-36 | other |
| File / upload | API `/files/:id`, stored in docs as `/uploads/<id><ext>` (image `src`, attachment `url`) | 32 hex | **hex-32** |
| Signed file link | URL only, never stored | `/uploads/<hex><ext>?u=&e=&s=<hex32>` | hex HMAC |
| Template, page version, comment, thread, notification, team, tag, task view, access request, reminder, push/device row, OAuth client, OneNote job | API | uuid | **UUID** |
| Activity entry | API `/workspaces/:id/activity` | `1234` | **int** (AUTOINCREMENT) |
| Flow graph, node, relationship | API, URL `/flow/g/:graphId`, MCP `graph_id`/`node_id`/`relationship_id` | uuid; **callers may supply any string ≤ 80 chars** | **UUID** (not enforced ⚠6) |
| Flow revision | REST `/history/:rid/restore`, MCP `revision_id` (`flow_history`, `flow_restore`, the `flow_arrange` undo point) | `57` | **int** (AUTOINCREMENT) ⚠7 |
| Flow `version`, `layout_version` | MCP `expected_version` | int | int position |
| Feed cursor | `/api/changes?since=` | `<epoch 16-hex>.<seq>` | position |
| Share link | `/s/<token>` | 32 chars, stored raw as the PK | **token** (base64url 24 B) |
| Workspace / page invite | `/invite/<token>` | 32 chars, hash stored | token |
| Calendar feed | `/api/calendar/<token>.ics` | 32 chars, hash stored | token |
| Snooze, OAuth consent request | push payload / consent URL | 32 chars | token |
| Email verify, refresh token | `/verify-email?token=`, API | 43 chars | token (base64url 32 B) |
| Password reset, access token | `/reset?token=`, bearer | JWT | token |
| OAuth (MCP) access / refresh | bearer | `nvo_at_…` / `nvo_rt_…` | token |
| Locked-notes device secret / install id | API / client | 43 chars / 32 hex | token / hex |

**Stored link shapes inside documents:** `pageLink {pageId}` (HTML `<a data-type="page-link" data-page-id>`),
`taskRef {taskId}` (block), `taskLink {taskId}` (inline), `mention {id, label}`, `image.src` and
`fileAttachment.url` = `/uploads/<hex32><ext>` (unsigned; signatures are stripped on paste). Links may also use
`notivelo:` and in-app `/…` hrefs (`shared/urls.ts:28`). There are **no in-doc links to Flow** and no link previews.
Native `nv-editor` reads the same attributes and the `/uploads/<32hex>.<ext>` form. Workspace import gives every
object a new id and remaps the links (`server/export.ts:232`).

**Positions:**
- **Agree:** UUIDv7 for new rows, legacy v4 and hex kept, integer positions kept, `version` and outbox in the baseline.
- **Tokens are not ids:** they stay random secrets and never become UUIDv7, which carries a timestamp.
- **⚠6:** the objref parser must accept `notivelo.file` 32-hex ids. We will start validating Flow and task ids as UUIDs at the API now. Any legacy non-UUID rows found at the P0 measure are reported.
- **⚠7:** `flow_revisions` gets a UUIDv7 `id` plus `revision_no` = today's number, still global and unique. MCP and REST keep `revision_id` as an int (it means `revision_no`). `activity` gets a UUIDv7 and its int becomes a position.
- **⚠8:** in-doc links stay as they are. `/o/{org}/notivelo/{kind}/{id}` is added beside `/w/…`, `/shared/…`, `/s/…` and `/flow/g/…`, which stay forever: they are in emails, bookmarks and pasted notes, and app links cover `/w/*`.

## 4. ADR-074: telemetry, analytics, crash SDKs

| Surface | What exists | Action |
|---|---|---|
| Web app | **No analytics SDK.** Its own error reporter posts to `POST /api/client-errors` (`src/lib/errorReporting.ts`); the server rate-limits it, caps it at 16 KB, and logs one line without storing it | Keep (self-hosted, no content) |
| Server | Custom JSON-line logs to stdout (`server/log.ts`); access log with **query strings stripped** (`server/requests.ts:41`); in-process request counters | Keep |
| Native | Same `/api/client-errors` endpoint from the Rust core, Windows, Android and Apple. **Apple uses MetricKit** (`source: "metrickit"`) | Keep. The App Privacy sheet declares crash data as **linked to the user**. To meet ADR-074 §3 we drop the user link, or class these reports as ops logs rather than analytics |
| Android | **Firebase Cloud Messaging**, for push only; no Analytics or Crashlytics | ⚠9: name push transports as allowed |
| Marketing site | **Cloudflare Web Analytics** (`site/nginx.conf:96` CSP allows `cloudflareinsights.com`) | ⚠9: **remove before promotion** (owner OK needed) |
| Store consoles | No use of App Store or Partner Center crash reports in code | — |

## 5. ADR-075: i18n

| Aspect | Notivelo (Phase 0, `casa/f5b5372d-phase0-web`, not merged yet) |
|---|---|
| Library | **None: our own small helper**: `src/i18n/index.ts` `t(key, vars)`, typed keys (`MessageKey`), `setLocale`/`getLocale`, English fallback. `main` has no i18n at all |
| Catalog format | Flat JSON with dotted keys (`about.thirdPartyCount`) and `{name}` placeholders. **This is a subset of ICU MessageFormat, with no plural or select yet.** When we need plurals, we parse with an ICU library (for example `intl-messageformat`) and the catalogs stay valid |
| Lint | `scripts/i18n.mjs check` runs in CI. It is a **per-file ratchet** against `src/i18n/baseline.json` and counts JSX text plus literal `title`/`placeholder`/`aria-label`/`alt`/`label`/`description`/`hint`. New files are allowed 0. It also fails on unknown keys and on `TODO` texts |
| Coverage | **Web: 18 keys**, used by Settings → About and Third-party notices. **Baseline: 1,152 literal strings in 108 of 122 `.tsx` files** (largest: `SectionRibbons.tsx` 79, `PageView.tsx` 47). Server text (emails, MCP tool text): not yet |
| Native | Designed in `docs/i18n.md`: one shared `apps/i18n/en.json`, generated by `scripts/i18n-native.mjs` into Apple `Localizable.xcstrings`, Windows `Resources.resw` and Android `strings_catalog.xml`, with a native ratchet lint. **None of these files is on a branch I can see yet** (not on `rewrite/native`), so native coverage today is about 0 |
| Fit with ADR-075 | **Agree** with §2's "another ICU-compatible library". Ask: allow **generated platform catalogs** (xcstrings, resw, strings.xml) as long as the source catalog is ICU. Time zones: IANA id on reminders and recurrence is in our cheap-now list |

## 6. ADR-076: shell, design system, origins

| Aspect | Notivelo |
|---|---|
| Styling | Hand-written CSS with **custom properties**: 136 `--vars` in `src/styles.css`, plus `src/styles/{accents,colors,canvas,editor,ink,print,printout,tasks,toolbar}.css`. Themes via `<html data-theme="light\|dark\|hybrid">`; "system" is resolved in `public/theme-init.js` |
| Components | **No component library.** Own components on Tiptap/ProseMirror; `@xyflow/react` for Flow |
| Icons | **lucide-react** (ISC) |
| Fonts | System stacks only. DejaVu is used only server-side for Flow PNG snapshots |
| Native | SwiftUI (`Look/Theme.swift`), WinUI (`Themes/Tokens.xaml`), Compose Material3 (`look/Theme.kt`). Tokens are copied by hand from `docs/rewrite/LOOK.md`; no shared token file. ⚠11 |
| Origins | `app.notiveloapp.com` (prod), `staging.notiveloapp.com`, `flow.notiveloapp.com` and `flow-staging.…` (302 to `/flow` on the app origin), `notiveloapp.com`/`www` (marketing), old `noteapp.app` hosts (301 via `REDIRECT_HOSTS`) |
| Auth and CORS | Bearer tokens, no auth cookies. `/api`, `/mcp`, `/oauth` and `/.well-known` send `ACAO: *`. The only cookie is the OneNote-import one, scoped to that path. CSP `script-src 'self' 'wasm-unsafe-eval'` |
| PWA / service worker | The manifest is generated by Vite (`start_url /`, standalone). A custom `sw.js` with scope **`/`** precaches the shell, caches `/uploads/*` cache-first, and never caches the API or WebSockets. Updates wait for a Reload prompt. Push is handled by `sw-push.js`. **The SW needs the app at the origin root** and assumes stable `/uploads/<id>` URLs |
| App links | `apple-app-site-association` (applinks `/w/*`, **no `webcredentials`**), `assetlinks.json`, `windows-app-web-link`, OAuth metadata, all served by `server/wellKnown.ts` |
| Passkeys | **None, and no plan** beyond "a later option" (`PLAN.md:65`). With core auth, passkeys belong to `id.{domain}`. Native apps then need `webcredentials` for that domain |
| Positions | Shell link-out and tokens-first: **agree**, with ⚠10 (keep our domain), ⚠11 (map names, keep values) and our editor UI staying our own. If Notivelo ever moves to a suite subdomain: path-scoped apps (`{domain}/notes`) would break our root-scoped SW, so we would need a **subdomain** |

## 7. ADR-077: entitlement keys (proposal)

**No plan, quota or billing code exists today.** Sign-up is only `SIGNUP_MODE`. Agree with all of §1–§7. Free = granted
on every plan. "Gated later" = a candidate when pricing arrives; until then the free plan grants it (§4).

| Key | What | Proposal |
|---|---|---|
| `entitlement: none` | sign-in, account, export (`/me/export`, workspace zip), account deletion, trash restore, notifications settings | never gated |
| `notivelo.notes` | workspaces, notebooks, sections, pages, canvas, search, page links, sync across devices | free |
| `notivelo.tasks` | tasks, subtasks, checklists, Tasks views, tags | free |
| `notivelo.reminders` | reminders, recurrence, snooze, digest, push and email | free |
| `notivelo.collab` | live co-editing, comments, mentions, activity | free |
| `notivelo.sharing` | page shares, public links `/s/`, page invites, access requests | free |
| `notivelo.ink` | ink and handwriting | free |
| `notivelo.import` | workspace zip import | free |
| `notivelo.locked_pages` | locked pages and biometrics | free |
| `notivelo.calendar_feed` | private ICS feed | free |
| `notivelo.templates` | templates | free |
| `notivelo.printouts` | PDF printouts and print | free |
| `notivelo.import.onenote` | OneNote import | gated later |
| `notivelo.version_history` | version history and restore | gated later (depth) |
| `notivelo.teams` | teams, notebook grants by team | gated later |
| `notivelo.flow` | Flow graphs, history, snapshots | gated later |
| `notivelo.ai` | MCP / AI connector (all tools) | gated later |
| `notivelo.storage.gb` | file storage per org | limit (free tier TBD) |
| `notivelo.upload.mb` | max upload size | limit (today 25) |
| `notivelo.members.seats` | workspace members | limit |
| `notivelo.ai.calls` | MCP tool calls per month | limit (counter starts now) |
| `notivelo.flow.graphs` | Flow graphs per org | limit |
| `notivelo.versions.days` | version history kept | limit |
| `notivelo.import.onenote.pages` | pages per OneNote job | limit (today 5,000) |

Which keys are gated, and the price, are Devon's decisions. This table is only the key set for the manifest.

## 8. ADR-070: file storage

| Today (`main`) | Fact |
|---|---|
| Upload | `POST /api/workspaces/:id/files?pageId=` and the legacy `POST /api/uploads`. Max **25 MiB**. The MIME type comes from the extension. Images png, jpg, gif, webp and avif inline (no SVG); a safe list for PDF, Office and media; anything else is served as octet-stream |
| Storage | `$DATA_DIR/files/<hex32><ext>`, metadata in `files`. The volume is `/data` |
| Serving | `/uploads/<id><ext>?u=<user>&e=<unix>[&l=<lockTag>]&s=<hmac32>`: HMAC from the JWT secret, 6 h buckets, max 12 h. `canReadFile` is checked. `nosniff`, sandbox CSP, `attachment` |
| In docs | Unsigned `/uploads/<hex><ext>` in `image.src` / `fileAttachment.url`. PDF printouts are uploads too. Native reads the same form |

`@core/storage` (worker a75261fd): branch `casa/a75261fd-build-core-storage-adr-0` holds **one docs commit
`e57a2cd6`** (`docs/design/core-storage-adoption.md`). It is **local only**: not on `origin/main` or any remote yet.
The package code is built on Church-Platform `feat/notivelo-storage`. Plan: adopt **after** the DB rollback window;
bucket `productivity-files`; key `{workspace_id}/notivelo/{file id}` (legacy hex kept, new files UUIDv7); a
`FileStore` seam → LocalDisk → re-runnable copy with SHA-256 → orphan report → S3 behind a flag → retire disk.

**Today, who may read a file** (`server/routes/files.ts:190` `canReadFile`): the file's own row is visible, **or the
file id appears in any page (or saved version) the reader can open**, in any workspace. That second rule is a byte
scan of `pages.ydoc` and `page_versions.ydoc`. So **one stored object can be embedded in pages of several workspaces**:
copy and paste of an image between workspaces keeps the same `/uploads/<id>`, and nothing is copied. Templates
(`templates.ts:176`) and workspace import (`export.ts:248`) do copy bytes to a new id. Page and section moves
between workspaces are refused. When a page is deleted, its files get `workspace_id = NULL` and stay at their URL
(`server/tree.ts:36-41`). Exports (`/me/export`, workspace zip) are built in memory and streamed; **none is stored**.

**Core owner decisions (2026-12-08), as relayed:** SeaweedFS as the S3 server; **object lock in governance mode on
`exports`**; **per-org envelope encryption** for `files-restricted` and `exports`; **no SeaweedFS Enterprise features**.

| ADR item / decision | Position |
|---|---|
| Key `{org_id}/{app}/{object_id}` | **Agree with the shape, with ⚠13.** An object has one org in its key, but **Notivelo lets an image or PDF be embedded across orgs** (see above). If org A's workspace is deleted, erased, moved to another cell or exported, org B's page loses the image or carries it out with it. Fix on our side: **copy on cross-org embed**. When a doc gains a `/uploads/<id>` whose file belongs to another org, the server copies the object to a new id in the doc's org and rewrites the attribute (the same thing template apply does). The `referencedInVisiblePage` rule then stays within one org. It must ship before the S3 move. Also: legacy uploads with **NULL `workspace_id`** need an owning org: we use the uploader's personal workspace. The metadata row keeps `org_id NOT NULL` and uses a separate "detached" status instead of NULL. The key lint must accept legacy 32-hex ids |
| Buckets per trust domain | **Agree.** Notivelo uses `productivity-files` only. Our exports are not stored, so we write nothing to `exports` today |
| No cross-org dedup | **Agree.** We don't dedup. The copy-on-embed above is the same rule seen from the other side |
| Signed URLs from the owning app | **Agree, with ⚠14: `/uploads/<id><ext>` stays the public URL and the app proxies the bytes. No redirect to a pre-signed SeaweedFS URL for browsers.** The reasons: (a) **images in page docs** store the unsigned path, and web and native (`nv-editor/src/media.rs`) build signed app links from it. (b) The **service worker** caches `/uploads/*` cache-first on our origin. (c) **PDF printouts** are fetched by pdf.js and pdf-lib, so a redirect needs CORS (and Range) on the bucket. (d) **Share links** `/s/<token>` render with a strict CSP (`publicPage.ts:301`, "images from this server (signed uploads)") and sign images for the link's creator on every view. A SeaweedFS host would have to enter `img-src`, and the link would outlive a revoked share. Pre-signed GETs are fine **between our server and SeaweedFS**. Our logs already strip query strings |
| SeaweedFS | **No objection.** It is on the allow-list (Apache-2.0). Our a75261fd tests passed, except that **the stock container refuses the per-request SSE header**: use bucket-default SSE for `productivity-files`. We need only basic S3 (put, get, delete, list, multipart, presign, versioning), so **no Enterprise feature is needed** by us. That versioning and governance-mode object lock work in the open-source build is *not verified by us* |
| Object lock (governance) on `exports` | **No conflict today** (Notivelo stores no exports). If we later store exports there: ADR-073 erasure and the "delete my account" flow must be able to remove a locked export, so the erasure job needs governance bypass, or exports get a retention shorter than the erasure deadline |
| Per-org envelope encryption (`files-restricted`, `exports`) | **No conflict for files:** Notivelo has no restricted classes, and `productivity-files` uses at-rest SSE only. **⚠15 for exports:** `/me/export` is **per account and spans several orgs**, so "per-org key" doesn't fit. It needs an account-level key, or one object per org. Encrypt in the app (envelope) rather than per-request SSE, which the stock SeaweedFS refuses |
| Lifecycle (60-day trash), versioning, orphan sweep | **Agree.** The orphan sweep must count references from page docs **and versions** (the same scan as `canReadFile`). Otherwise files still in version history are reported as orphans |

## 9. ADR-078: licences

| Item | State |
|---|---|
| Register | `scripts/licences.mjs` (`check`, `notices`, `report`), run in CI, plus `docs/licences.md` and `scripts/licence-policy.json`, on `casa/f5b5372d-phase0-web` (not merged yet). Shipped notices appear in Settings → About |
| Shipped npm packages | **311** (53 are optional per-platform builds): MIT 257, ISC 18, **MPL-2.0 14** (web-push, @resvg/resvg-js and 12 platform builds; unmodified), BSD-3 7, MIT/Apache-2.0 dual 6 (@tauri-apps), Apache-2.0 2, **0BSD 2**, BSD-2 1, **MIT-0 1**, **MIT AND Zlib 1** (pako), **EPL-2.0 1**, **DejaVu 1**. No GPL, LGPL, CC or OFL |
| **Approved exceptions (Devon, 2026-12-08)** | **elkjs** (EPL-2.0; Flow auto-layout on web and server; unmodified, treated like MPL; fallback @dagrejs/dagre, MIT). **dejavu-fonts-ttf** (Bitstream Vera plus public domain; server-side Flow PNGs; unmodified, notice shown) |
| **Pending Devon** | **unicode-ident** (`(MIT OR Apache-2.0) AND Unicode-3.0`; build-time proc-macros only, so not shipped under §1). **webpki-root-certs** (CDLA-Permissive-2.0; TLS roots in the Rust core on Android and Linux). Also pending: Windows platform SDKs (WindowsAppSDK, WebView2, Win2D; Microsoft terms; Win2D could move to Vortice, MIT) |
| Rust | `Cargo.lock` on `rewrite/native` has 204 crates. **No `deny.toml` is committed yet** (`docs/licences.md` describes it). The cargo-deny check is still to land on `rewrite/native` |
| Positions | ⚠12: our allow-list already has MIT-0, 0BSD, Unlicense, CC0-1.0 and Zlib (the ADR's proposed lead additions). Please confirm them, or we record them as exceptions. Add CDLA-Permissive-2.0 and Unicode-3.0 as permissive **data** licences. We answer Q12 with one register per repo in the same format |
