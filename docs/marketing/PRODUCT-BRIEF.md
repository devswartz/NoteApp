# Notivelo — Product brief for marketing agents

Verified 2026-12-15 against `main` at `e88bdb12` (web v1.5.92), live checks of app.notiveloapp.com and the Apple iTunes lookup, and the `rewrite/native` branch (read only).

**How to read this document**

- **Shipped**: in code on `main` and, where noted, confirmed live.
- **Behind a flag**: in code, off by default. Don't promote it.
- **Planned**: decided or designed, not built. Don't promote it.
- **UNVERIFIED**: couldn't be confirmed from the code or from outside. Don't claim it.
- Section 9 is the "do not claim" list. Read it before writing any copy.

---

## 1. What it is

**One-line pitch:** Notivelo is a notebook where pages are free-form canvases, and tasks live right in your notes.

Notivelo is a notes and tasks app in the style of OneNote. Notebooks hold sections, sections hold pages, and each page is an open canvas. You place text boxes, pictures, and (on some platforms) ink wherever you like. Tasks are first-class: write a task in a note, give it sub-tasks and a checklist, and see it again in Today, Upcoming, Team and custom task views. Workspaces let people share notebooks and edit together live. It runs on the web, as native apps on iPhone, iPad and Mac, and as a Windows app. Notivelo has no AI of its own. It has a connector so the user's own AI (ChatGPT, Claude) can read and write their notes and tasks.

---

## 2. Features by area

### 2.1 Notes, pages and canvas

| What a user can do | Status |
|---|---|
| Open any page as a canvas and place several text boxes anywhere on it. (Pages are always canvases; there is no separate "document" page type.) | Shipped (web; native apps, TestFlight/App Store builds) |
| Rich text in each box (headings, lists, formatting). Web uses TipTap/Yjs; native apps use their own editor on a shared Rust core. | Shipped |
| Nest sections inside notebooks, keep private or shared notebooks, reorder, and start from templates. | Shipped (web) |
| Link pages with `[[page links]]` and see backlinks. Comments and @mentions. | Shipped (web, per `docs/USER_GUIDE.md`; native parity UNVERIFIED) |
| Pictures as floating picture boxes: drag them anywhere, click beside a picture to start a new text box. There is **no text wrap-around, by design**. | Shipped on web (v1.5.90, v1.5.92); in the native apps (not tested on real hardware) |
| Attach files to a page (25 MB each). | Shipped |
| Handwriting and drawing (pen, highlighter, erasers, lasso). | **Web: behind a flag** (`ink`, off by default, hidden on phone layout). Native: built on Windows (pen, highlighter, erasers, lasso) and iPad/Mac (display); no ink on iPhone. All native ink is untested on real hardware, so don't headline it. |
| Print a page to PDF. | Shipped |
| Version history: view and restore earlier versions of a page. | Shipped |

### 2.2 Tasks

Shipped on web; in the native apps (built and CI-covered, not hardware-tested).

- Write a task on a page; it keeps its place in the note. Tasks can also stand alone.
- Each task can have **sub-bullets**, **sub-tasks** (real tasks) and **checklists** (lightweight lines in the task's notes).
- Quick-add syntax for dates, assignees etc. (see `docs/USER_GUIDE.md`).
- Views: Today, My Tasks, Upcoming, Team, All, Completed, plus a calendar, plus **saved views** the user builds.
- Reminders by push, email, a calendar feed and a digest.
- Move, duplicate, or detach a task from its page. Turn sub-tasks back into plain note lines.
- Deleted tasks go to the Trash for 60 days and can be restored.
- A task API (`/v1`) and webhooks exist for developers (web server). Public developer docs: UNVERIFIED.

### 2.3 Locked pages

- Shipped (web v0.5.0; native: Face ID/Touch ID/fingerprint code exists, untested on real devices).
- Lock a page behind one password (minimum 6 characters, hashed). Attempts are throttled: 8 tries, then one per 2 minutes.
- On iOS/Mac/Android native apps, unlock with Face ID, Touch ID or fingerprint (**untested on real devices**).
- Locked pages are hidden from search and **never visible to the AI connector**.
- **Honest wording matters: locked pages are *locked*, not *encrypted*.** The server can technically read the content; it just refuses to serve it until the owner unlocks. Never say "end-to-end encrypted" or "even we can't read it".

### 2.4 Flow (architecture maps)

- Shipped on web at `/flow` (and flow.notiveloapp.com redirects to it). Not behind a flag.
- Draw graphs of software architecture: nodes (apps, services, databases, modules, processes, data entities, custom) with typed relationships, auto layout, history and restore.
- Fully reachable by the AI connector (17 Flow tools, see section 4).
- **Web only.** No native app has Flow. I found no sidebar link to it in the code, so how users discover it is UNVERIFIED. Treat it as a niche feature for developers.

### 2.5 Search

- Shipped. Search finds pages and tasks by title and content within the user's workspaces.
- Locked pages' bodies are not searchable. A command palette (⌘K) jumps to pages and actions.
- One central search across Notes + Files + Docs etc. is **Planned** (combined app, section 10).

### 2.6 Files

- **Behind a flag; the module is only a placeholder.** The Files entry on the web is a stub (`src/modules/stub/FilesStub.tsx`), flag `files`, off by default, hidden in the desktop and mobile shells. **Do not market a Files product.**
- Attaching files to pages (25 MB) is shipped and is separate from this.

### 2.7 Everything else found

- Themes: Light, Dark, Hybrid, System with 8 accents (per user guide).
- Offline use and sync: see section 5.
- Teams, access requests (ask to open a notebook), "catch up" and notifications, activity log.
- Public read-only share links (`/s/<token>`).
- Quick capture on desktop (web/Tauri desktop shell).
- Widgets on iOS and Android native (untested on real devices). No Windows widget (deliberately dropped).
- Languages: only `en.json` was found. Treat as English only; other languages UNVERIFIED.

---

## 3. Platforms

Two release lanes exist, which confuses version numbers. Keep them apart in copy.

- **Store/web lane (1.5.x)**: since 2026-12-08 the App Store builds are the native app built at the repo release version, so the store builds are **1.5.88**, not 2.x.
- **Prototype lane (1.99.x)**: native TestFlight builds from the `rewrite/native` branch. This is where "2.x" work is tested. Do not call anything "2.0" in public yet.

| Platform | Version | Status | Notes |
|---|---|---|---|
| **Web** (app.notiveloapp.com) | 1.5.92 (live; `/api/health` reports build `e88bdb1`) | Shipped, free, open sign-up | Full feature set. Works in modern browsers; installable and offline-capable (see section 5). |
| **iPhone and iPad** (App Store) | 1.5.88, released 2026-12-15 (first released 2026-11-13) | Live, free, iOS 17+ | Categories Productivity and Business. The listing's release notes describe a "new, faster Notivelo app, built natively for iPhone, iPad, Mac and Windows". |
| **Mac** (Mac App Store) | 1.5.88 | **Live** (approved by Apple per the project manager, 2026-12-15; the iTunes lookup API lists Notivelo, id 6831184261, version 1.5.88, under both iOS and Mac software, and the App Store listing says it supports Mac) | OK to say "available on the Mac App Store". A direct Mac download from GitHub Releases exists (updater package; installer story UNVERIFIED). |
| **Native apps 2.x / TestFlight** | 1.99.x (newest seen 1.99.615 on Mac, 2026-12-12) | Testing only (TestFlight) | Invite-only prototype lane. Don't advertise as a product. |
| **Windows** | 1.5.88 installers (x64 and arm64) on GitHub Releases; Microsoft Store listing exists (ID 9P4N50QX0D51) | Direct download shipped; Store version UNVERIFIED | WinUI 3 app. Windows has pen ink code but no Windows Hello and no widget. |
| **Android** | Old Capacitor wrapper (`apps/mobile`, application ID `com.devswartz.notivelo`); native Compose app at 0.1.0 | **No store release.** A Play Store lookup for the app ID returned 404. Native Android is "out of scope for 2.0". | Don't claim Android. The README mentions an APK download; whether a current APK is published is UNVERIFIED. |
| **Linux** | none | **No app exists.** | Only the web app works on Linux. |

Differences to be aware of: ink (web flag off; Windows best; none on iPhone), Face ID/Touch ID (Apple/Android only), widgets (iOS/Android only), Flow (web only), AI connector setup (web settings only).

---

## 4. AI connector (MCP)

**Notivelo runs no AI model. Users bring their own** (ChatGPT, Claude, any MCP client). There is no AI cost per request on Notivelo's side and no AI add-on charge. Their AI provider's own plan and rules apply.

- **Status:** Shipped and live. Endpoint `https://app.notiveloapp.com/mcp` (verified: unauthenticated POST returns 401; OAuth discovery documents are served). It works in ChatGPT (developer mode / custom connector) per project history.
- **Directory listings (ChatGPT app directory, Claude directory): NOT submitted/published.** Setup is by adding the connector URL manually. A Claude plugin exists in the repo (`plugins/notivelo`); its marketplace status is UNVERIFIED.
- **Clients:** any MCP client that supports remote servers and OAuth 2.1; tested with ChatGPT and Claude.

### Setup (user steps)
1. In the AI app, add a custom connector / MCP server with the URL `https://app.notiveloapp.com/mcp`.
2. Sign in to Notivelo and approve the access screen.
3. Ask the AI things like "what's on my plate today?" or "save these action items as tasks".
4. Review or revoke it any time in **Settings → Connected apps**.

### Auth
OAuth 2.1 with dynamic client registration and client-ID metadata documents, PKCE (S256) only. Scopes `notes:read` and `notes:write` (`notivelo:read/write` are aliases). Access tokens last 1 hour, refresh tokens 30 days (rotating; reuse revokes).

### Tools (37)
**Notes and tasks (20):** `list_workspaces`, `list_sections`, `list_pages`, `search_pages`, `read_page`, `list_tasks`, `list_task_views`, `get_task`, `create_page`, `append_box`, `replace_box_content`, `create_task`, `update_task`, `delete_task`, `restore_task`, `turn_into_note`, `move_task`, `detach_task`, `duplicate_task`, `update_tasks`.

**Flow (17):** `flow_list_graphs`, `flow_get_graph`, `flow_snapshot`, `flow_search`, `flow_node_relationships`, `flow_traverse`, `flow_create_graph`, `flow_create_node`, `flow_update_node`, `flow_delete_node`, `flow_create_relationship`, `flow_update_relationship`, `flow_delete_relationship`, `flow_batch`, `flow_arrange`, `flow_history`, `flow_restore`.

### Rules and limits
- Edits are made as the signed-in user, appear live, show in Activity as "via <app>", and a version is kept before each change so they can be undone.
- The connector **can't delete pages, sections, notebooks or Flow graphs**. It can delete tasks (to Trash, 60 days) and Flow nodes/relationships; the connector instructions tell the AI to ask the user first.
- Locked pages are invisible to it.
- Writes up to 100,000 characters; reads default 50,000 (max 200,000); lists up to 200 per call; search up to 50. Markdown or HTML in; `- [ ]` lines become tasks; images are not supported.
- Rate limits: 120 requests/min per user, 60/min per token, writes about 20/min (burst 30).
- Privacy: whatever the AI reads or writes goes to that AI's maker, per their terms (stated in `legal/privacy.md`).

---

## 5. Accounts, sync, offline, sharing and collaboration

- **Accounts:** open sign-up (verified: `signupMode: open`), email and password, plus Notivelo ID (id.notiveloapp.com, OIDC). Unconfirmed accounts are deleted after 7 days. Two-factor authentication: none found in code, so don't claim it.
- **Workspaces:** a workspace holds notebooks, tasks and members. Unlimited workspaces and members in the feature registry (no enforced limit).
- **Roles:** Owner, Admin, Member, Viewer. Notebooks are private or shared with chosen people, not with the whole workspace automatically.
- **Live editing:** several people edit the same page at once, with changes appearing live (Yjs on web; native apps speak the same sync protocol). Comments and @mentions.
- **Sharing:** invite people to a notebook; request access; public read-only link per page (`/s/<token>`).
- **Offline:** shipped on web (works offline, syncs on return) and in the native apps via a local database with an outbox (CI-tested; real-device offline UNVERIFIED).
- **History and undo:** undo in the editor; per-page version history. Retention (privacy policy): all versions for 24 hours, then hourly for a week, then daily, up to 200 per page. Trash keeps deleted tasks 60 days.
- **Conflict handling:** merges automatically (CRDT). Don't promise more than that.

---

## 6. Data: import, export, storage, security, privacy

### Import and export
- **Export a workspace:** a zip with `workspace.json` (full state), every page as Markdown, and the files. Importing it creates a new workspace. Limits: 100 MB; export 6/hour, import 3/hour.
- **Export my data:** 3 per day.
- **Print/PDF** of a page.
- **OneNote import** (Microsoft Graph): Microsoft credentials (`MS_CLIENT_ID`, `MS_CLIENT_SECRET`) **are configured on prod and staging** (checked 2026-12-15 from outside: the import routes answer 400/401 instead of the 404 they give when the feature is off). It has **not** been run end to end against a real Microsoft sign-in, because that needs the owner to sign in. Per the user guide it brings over notebooks, sections, pages, headings and text formatting, links, lists, tables, images, attached files and OneNote to-dos (as real tasks); free-form layout becomes top-to-bottom, ink comes across only as images when OneNote supplies them, and password-protected sections are skipped. Say "import from OneNote" only after the owner has done one real test import.
- Other import formats: none found.

### Where data lives
- **Server database:** prod runs Postgres (since 2026-12-09, per deploy docs; can't be confirmed from outside). Staging uses SQLite.
- **Uploaded files:** local disk by default; optional S3-compatible storage (Cloudflare R2) since v1.5.91. **Whether prod uses R2 is UNVERIFIED.**
- Hosted on the owner's own hardware behind Cloudflare.

### Security
- **In transit:** HTTPS. True.
- **At rest:** **UNVERIFIED.** No application-level encryption of note content exists in code (locked pages are *not* encrypted). Disk or database encryption on the host was not verified. Say only: "passwords are hashed; sessions are hashed; file links are signed and expire".
- Passwords and sessions are hashed; sessions last 30 days.

### Backups
- Daily database and file backups (about 14 daily and 8 weekly copies) plus nightly whole-server copies, kept on the owner's own hardware (per privacy policy and deploy docs). The policy says backups are never kept with an outside storage provider, which would conflict if R2 is used for files. Flag this to the owner before using the claim.

### Privacy
- No ads, no AI training on content (Notivelo has no model). Third parties named in the privacy policy: Cloudflare (proxy), AWS SES (email), Apple/Google (push), Microsoft (OneNote import only), GitHub (desktop updates).
- **The privacy policy still has a pending lawyer-review item.** Don't present it as legally reviewed.

---

## 7. Limits and pricing

- **Pricing: none defined.** The app is free today. The store listing wording is "Free for now; paid plans may come later", so never promise "free forever".
- A plan system exists in code (`shared/features.ts`, `server/identity/entitlements.ts`) but is **not enforced** (`ENTITLEMENTS_ENFORCE` off) and every feature is granted on the free plan.
- Limits that exist: upload 25 MB per file; workspace export/import 100 MB; trash 60 days; MCP write sizes and rate limits (section 4); export 6/hour, data export 3/day, import 3/hour; lock attempts throttled.
- Storage quota: **none defined.** Workspace, member count: unlimited.

---

## 8. Differentiators and honest competitor comparison

**What genuinely sets Notivelo apart**
- OneNote-style free canvas **plus** real tasks inside the notes, with sub-tasks, checklists and views.
- Bring-your-own-AI via an open connector (MCP), with edits that are attributed, versioned and undoable. No AI subscription from Notivelo.
- Native apps on Apple and Windows on a shared engine; live collaboration; free today.
- Flow, for mapping architecture (niche).

**Honest comparison**

| vs | Where Notivelo is stronger | Where it is weaker (don't hide it) |
|---|---|---|
| **OneNote** | Tasks and reminders built in; AI connector; live editing; modern web | OneNote is mature, has deep ink and handwriting, Office integration, and a huge install base. Notivelo ink on web is flagged off. No Android or Linux app. OneNote import is set up but not yet tested with a real account. |
| **Notion** | Free canvas feel; native apps; tasks tied to notes | Notion has databases, wikis, templates, many integrations, and a big ecosystem. Notivelo has no databases and no Docs/Sheets yet (planned). |
| **Apple Notes** | Cross-platform (web + Windows), workspaces, roles, tasks, AI connector | Apple Notes is built into every Apple device, free, with iCloud and very tight OS integration. |
| **GoodNotes** | Collaboration, tasks, web access | GoodNotes is the leader for handwriting, PDF annotation and the iPad pen. Notivelo ink is early and untested on devices. |
| **Obsidian** | Real-time collaboration, hosted sync, native apps without setup | Obsidian is local-first Markdown files with a vast plugin ecosystem; Notivelo is not file-based and not self-hostable by users. |

---

## 9. Do not claim

- Files as a product (placeholder only, flagged off). Docs, Sheets, Slides, a combined suite, one central search or one central AI connector: **Planned**.
- Handwriting/ink on web (flag off), ink on iPhone, or ink as a headline feature anywhere (untested on hardware).
- Flow on any native app, or Flow as a prominent feature (no sidebar link found).
- "2.0", "version 2" or 1.99.x as public releases.
- Android, Linux, Google Play, or an APK download.
- ChatGPT or Claude directory/store listings (not published).
- End-to-end encryption, zero-knowledge, "encrypted at rest" or "encrypted locked pages". Locked pages are locked, not encrypted.
- Two-factor authentication, SSO for teams (workspace sign-in via Notivelo ID exists, but no claim of enterprise SSO), Windows Hello.
- Real-device Face ID, Touch ID, offline and sync claims for the native apps (CI-tested only).
- OneNote import until the owner has run one real import (set up on prod, never tested with a real Microsoft account), and any other importer.
- Prices, plans, "free forever", storage quotas, "unlimited" as a promise (it is just not enforced today).
- Languages other than English.
- Legal assurance (policy awaiting lawyer review), SOC 2/ISO/GDPR certifications (none found), uptime guarantees.
- Text wrap-around for pictures (by design absent).
- Wording from `docs/store/app-store-listing.md` or the README without checking: they are dated (v0.4.4 / old Android and "coming soon" lines).

---

## 10. Naming and brand

- **Product name:** Notivelo (one word, capital N). Bundle/app ID `com.devswartz.notivelo`. Publisher shown as Devon Swartz's developer account in the stores (check store listing before using).
- **Domains:** `notiveloapp.com` (marketing site, in development), `app.notiveloapp.com` (the production web app and `/mcp` connector), `staging.notiveloapp.com` (staging), `id.notiveloapp.com` (Notivelo ID sign-in), `flow.notiveloapp.com` (redirects to `/flow`). Old hostnames still answer API calls but shouldn't be used in copy.
- **Combined app (decided 2026-12-14, planned, not shipped):** one product, one name (Notivelo), one domain, one login. The suite apps become parts of Notivelo in one sidebar: Notes, Tasks, Files, Docs, Sheets, Slides. Files first (about 4 weeks after the core-authority change), then Docs/Sheets/Slides. Lists is retired. Files lives at `files.notiveloapp.com` and later under `/w/:wsId/files`. Later phases bring one central search, one bell, and one central connector with prefixed tool names (`notes_`, `tasks_`, `flow_`, `files_`…). Phase 3 is native. **All of this is Planned; copy must not present it as available.** I read the plan only to line 470 of 571.
- Product areas called: Notes, Tasks, Flow, (Files).
- Tone (from the store listing): calm, plain, no hype.

---

## 11. Screenshot and demo checklist

Capture from the live web app (1.5.92) and the App Store build. Use a clean demo workspace, light and dark.

1. Canvas page with two text boxes, a picture box and a task line (hero shot).
2. Page with a task expanded: sub-tasks and a checklist.
3. Today / Upcoming task view and the calendar.
4. A saved task view.
5. Notebook sidebar with nested sections, private vs shared.
6. Two cursors in one page (live editing), plus comments and an @mention.
7. Lock a page and the unlock screen (web; Face ID prompt only if verified on a device).
8. Version history with restore.
9. Settings → Connected apps; the connector approval screen.
10. ChatGPT or Claude using the connector: "save these action items as tasks", and the tasks appearing in Notivelo. Record as a 60–90 s screen demo.
11. Export workspace (zip contents) and the Markdown output.
12. iPhone, iPad, Mac and Windows screenshots from the store builds. Check the App Store listing screenshots are current.
13. Flow graph (only if Flow is to be shown; keep niche).
14. Dark mode and accent colours.
15. Do not capture: the Files stub, ink on web, anything labelled 1.99.x, or Android.

Open items for the owner: prod R2 usage, one real OneNote import test, Windows Store version, privacy-policy review, pricing decision.
