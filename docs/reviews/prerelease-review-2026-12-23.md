# Pre-release review, 2026-12-23

Read-only review of what would ship in the next web release and the next native release.

## Verdict

| Release | Recommendation |
|---|---|
| Next **web** release (server, web app, AI connector; `targets=none`) | **GO.** Nothing user-facing is unreleased on `main`, and no defect was found in the changes since v1.5.117. Fix R2 first if the release is to run unattended. |
| Next **native** release (`targets=auto`, any store submission) | **NO-GO.** The Windows start-up crash fix is merged but has no green Windows run yet, the Apple release leg has not succeeded on a tag since four failures in a row, and three data-loss paths (D1–D3) are open. |
| Windows-only hotfix (`--targets windows`) | **GO once** the Windows native workflow is green on `f9151a9e` and a manual Windows BDD run passes on that commit. It is worth doing soon: the Store build crashes at start, and the hotfix also ships D1's fix. |

## Scope and method

| Base | Commit reviewed | Last release | Unreleased |
|---|---|---|---|
| `origin/main` | `f2162078` | v1.5.118 (live, `401ae055`); v1.5.117 is marked Latest | 4 commits, CI and tests only (#465, #466, #470, #471) |
| `origin/rewrite/native`, Windows | `20a6dc76`, plus `f9151a9e` (#473, merged during the review) | `native-windows-v1.5.117` (`42ef01cd`) | 9 commits |
| `origin/rewrite/native`, Apple | same | `native-apple-v1.5.88` (2026-12-14) | about 250 commits, 441 files |
| `origin/rewrite/native`, Android | same | `native-android-v1.5.88` (the retired wrapper) | native Android has no release path (R8) |

- Seven parallel reviewers read the code by area; the findings ranked in the top 10 were then re-checked against the code by a second read. Where a reviewer's claim did not hold it was corrected (see P1) or dropped.
- **Nothing was built or run.** There are no installed dependencies in the review checkout, so no unit tests were executed. Every finding is from reading code, workflow files and read-only CI history. "Confirmed" means the code path was read end to end; "plausible" means the structure is there but the trigger was not proven.
- `scripts/check-task-cases.mjs` exists only on the native branch and needs a git checkout of that branch. Its comparison was done by hand instead: `tests/contracts/task-views.json` is byte-identical (ignoring line endings) on `origin/main`, `origin/rewrite/native` and tag `v1.5.118`.
- Paths are repo-relative. `main:` and `native:` say which branch. Line numbers are as of the commits above.
- Findings about private data in the repo give file and kind only, never the value.

## Top 10

| # | Severity | Area | Finding | ID |
|---|---|---|---|---|
| 1 | blocker (native Windows) | Crash, release | The Store build of 1.5.117 crashes at start. The fix is merged but its Windows run had not finished, and the release builds Windows installers without any UI test gate. | C1, R1 |
| 2 | high | Data safety, native | Every released native build still deletes the offline database (with unsent edits) when it fails to open. The fix (#455) is in no released build. | D1 |
| 3 | high | Data safety, all clients | Sign-out deletes unsent offline edits with no warning, on web and all three native apps. On web a failed token refresh triggers the same wipe. | D2, D3 |
| 4 | high | Data safety, native core | Queued offline creates and changes are discarded when the server refuses them or answers with something unreadable; a create of a page, section or notebook can be sent twice. | D4, D5 |
| 5 | high | Release | Production is promoted before the tag is pushed. When the tag step fails, the native half of the release is dropped silently. This happened on v1.5.118; the fix (#471) has not run in a real release and only warns when it fails. | R2 |
| 6 | high | Release, Apple | The Apple release leg failed on four tags in a row and has not run on a tag since. Swift unit tests (including the task-view contract) run in no push or TestFlight job, and the iPad UI leg can pass without running a test. | R3, R4 |
| 7 | high | Release, Windows | A store release can never submit to the Microsoft Store: the Windows BDD result it waits for is always "skipped". It downgrades to installers only, with a warning. | R5 |
| 8 | medium (high if the precondition holds in production) | Security | An address in `ADMIN_EMAILS` that has no account can be registered by anyone and becomes instance admin without mailbox proof. Related: linking a core sign-in onto an unverified local account keeps the earlier password and sessions. | S1, S2 |
| 9 | medium | Locked pages, parity | Duplicating a task copies content off a locked page without an unlock. Web lists locked-page tasks (redacted) and counts them; native hides them. Read-only gating has gaps on Android and for comment/restore. | S3, P1–P3 |
| 10 | medium | Public repo, CI | Internal network layout, machine names and one runner's security posture are published in the public repo; one native workflow lets fork pull requests reach self-hosted runners; no third-party action is pinned by commit. | S4–S6 |

## 1. Correctness and crash risks

### C1. Windows start-up crash: fix merged, not yet proven or shipped — blocker for native Windows
- **Where:** `native: apps/windows/Notivelo.Windows/Views/PageView.cs` (five re-parenting sites), fix in `Controls/Ui.cs` (`Kept`), commit `f9151a9e` (#473).
- **State at review time:** #473 was merged into `rewrite/native` on 2026-12-23. The "Windows native" workflow for `f9151a9e` had started but not finished, so the fix has no green Windows run yet. By the PR's own account it was not tried in a signed-in or Store-packaged build, and why the crash started on every launch is not known.
- **Same-pattern hunt:** all twelve `ThemedControl` subclasses can be built twice in one frame (`Loaded` plus `ActualThemeChanged`, or a source change during build). No other crash-capable site was found.

  | Site | Verdict |
  |---|---|
  | `Views/PageView.cs` frames kept in `_frames` | The known crash; all five spots are covered by #473 |
  | `Views/TasksView.Across.cs:96-105` (`_calendar` kept across rebuilds) | Safe by reading: it clears its own remembered holder and does not use `.Parent`. It is the one other kept element; add it to `RebuildTwiceTests` |
  | `PageView` other fields, `TasksView`, `SidebarView`, `RibbonView`, `RailView`, `SettingsView*`, `TrashDialog`, dialogs and overlays, `MainWindow.ShowPhase` | Safe: created fresh in each build, or built once |
  | `Views/PageView.PictureBoxes.cs:193`, `Controls/TaskFlash.cs:92`, `Platform/Windows/TextPdf.Windows.cs:31,109` (`.Parent` checks) | No crash: the element is never re-added. Worst case is a leftover drag ghost or highlight, or a PDF export that silently does nothing before load |

- **Fix:** let the Windows run finish green on `f9151a9e`, run Windows BDD on it by hand, try one Store-packaged signed-in start, then ship (see R1).

### C2. Windows: an exception on the UI thread always ends the app — medium, older
- **Where:** `native: apps/windows/Notivelo.Windows/App.xaml.cs:23-27`; `MainWindow.xaml.cs:66-77`.
- **What:** the `UnhandledException` handler logs but never sets `e.Handled`. 57 `async void` methods have no try/catch (for example `Views/PageView.Print.cs:38`, `Views/CommentsPanel.cs:40`, `ShellView.xaml.cs:253`). The window subclass callback runs link, share, tray and end-session handlers with no guard, so an exception there escapes a reverse P/Invoke.
- **Scenario:** a COM error from a picker or print call, or a link arriving from a second launch while the session is ending, closes the app. In tray mode it just vanishes.
- **Confidence:** plausible; no specific throwing input was found. Most spot-checked methods return errors as values.
- **Fix:** route `async void` bodies through one helper that catches and toasts; wrap the subclass callback in try/catch.

### C3. Windows single-instance hand-off (#451, shipped in 1.5.117) — low
- `App.xaml.cs` `SendData`: the payload goes by plain `SendMessage(WM_COPYDATA)` after a one-off 2 s probe. If the first instance hangs in between, the second process blocks forever, invisibly. Use `SendMessageTimeout` with `SMTO_ABORTIFHUNG`.
- `App.xaml.cs` `IsFirstInstance`: `catch (Exception) { return true; }` starts a second full copy on the same store on any error.

### C4. Windows: error reports can end the session from a pool thread — medium/low, plausible
- **Where:** `native: apps/windows/Notivelo.Windows/Data/ErrorReporter.cs` (`Flush`), `Data/AppSession.cs:524-545`.
- **What:** a report sent through `CallAsync` on a pool thread that hits a revoked refresh token runs `EndSession` and the UI phase change on that thread. The exception is swallowed and the window stays on a dead shell.
- **Fix:** post to the UI dispatcher first, or report without the session-ending path.

### C5. Server: no process-level rejection handler; some async entry points unguarded — medium, older
- **Where:** `main: server/collab.ts:780` (`void onCollabConnection(conn, req)` with awaits and no try/catch); `main: server/index.ts` housekeeping (`pruneRefreshTokens`, `pruneEmailVerifications` outside any try/catch); no `unhandledRejection` handler under `server/`.
- **Scenario:** the database connection drops briefly while a socket connects or housekeeping runs. The rejection is unhandled, Node exits without `shutdownCollab()`, and edits inside the 1–5 s save debounce are lost for clients that had already closed.
- **Confidence:** code confirmed; the crash needs a database error at the wrong moment.
- **Fix:** try/catch around both, and an `unhandledRejection` handler that logs and runs the graceful shutdown.

### C6. Apple: duplicate ids trap `Dictionary(uniqueKeysWithValues:)` — low, plausible
- **Where:** `native: apps/apple/Sources/Shared/Shell/PageSelection.swift:95` (new), `Sources/Shared/SessionModel.swift:754,1209,1210`.
- **Scenario:** the same section or notebook appears under two workspaces after a cross-workspace move; a page drop or the `[[` menu crashes. Use `Dictionary(_:uniquingKeysWith:)`, as `TaskViewRules.swift` does.

### C7. Smaller items — low
- **Windows:** task counts rebuild every task row on the UI thread on each call since #467 (`Data/CoreNotesSource.cs`, `GetTaskCounts`, `GetTodayStats`); cache per task version. The update installer (up to 400 MB) is held in memory twice (`Data/UpdateService.cs`). `ShellView` never removes three event subscriptions, one of them on a static singleton, so each sign-out and sign-in keeps the old shell alive.
- **Apple:** a just-created unassigned task is missing from Today and My Tasks until the list is re-read (`Shell/TaskViewState.swift:21`, new with #468).
- **Rust core:** `.lock().unwrap()` throughout `crates/nv-api/src/lib.rs`: after one caught panic holding a lock, every later call panics.
- **Web:** the popover fit added in v1.5.111 measures only at open (`main: src/components/ui.tsx:44-83`), so a menu can run off screen after rotation (plausible).

## 2. Data safety

### D1. Released native builds delete the offline database when it cannot be opened — high, confirmed
- **Where:** `crates/nv-store/src/lib.rs:609-621` at tag `native-windows-v1.5.117` (`open_or_reset`), called from `crates/nv-core/src/client.rs:278`. The same code is in the v1.5.88 Apple and Android tags.
- **What:** on **any** open error the database and its `-wal` and `-shm` files are removed. The fix (`04cf874e`, #455) sets a damaged file aside instead, and is one of the commits after the Windows tag.
- **Scenario:** disk full, a busy file, or (at the next schema bump) a database written by a newer build. The offline copy and every unsent edit are deleted silently.
- **Fix:** ship #455 on every platform before any store schema bump. The Windows hotfix carries it.
- **Follow-up in the fix itself (low):** when the file cannot be opened the core now falls back to an in-memory store (`native: crates/nv-core/src/client.rs:275-283`). No app reads `StoreError()`, so edits look queued and are gone at exit. Show it once.

### D2. Sign-out deletes unsent edits without asking, on every client — high, confirmed, older
- **Native core:** `native: crates/nv-core/src/client.rs:674-682` (`sign_out` calls `s.clear()`), `crates/nv-store/src/lib.rs:1258-1272` (`DELETE FROM outbox; DELETE FROM task_ops; DELETE FROM tree_ops; …`).
- **Callers, none of which checks pending changes:** `apps/apple/Sources/Shared/SessionModel.swift:498-509`; `apps/windows/Notivelo.Windows/Data/AppSession.cs:450-455`; `apps/android-native/app/src/main/kotlin/com/notivelo/app/data/AppViewModel.kt:223-241`. The pending count exists (`crates/nv-core/src/feed.rs:760`) and is used only for the offline pill.
- **Web:** `main: src/lib/offlineCache.ts:60-70` (`clearLocalUserData` deletes every `noteapp-page-*` database), called from `main: src/store/session.ts` on sign-out and on a lost session.
- **Scenario:** edit offline, tap Sign out: everything unsent is gone.
- **Sound:** a server-forced sign-out on native keeps the queue for the same user; a different account signing in clears the previous account's store.
- **Fix:** when changes are pending, try a sync, then confirm ("N changes have not been sent and will be lost") before clearing.

### D3. Web: a failed token refresh is treated as signed out and wipes the local copy — high, narrow window, confirmed, older
- **Where:** `main: src/api.ts:480-481`: `if (retry && (await refreshSession().catch(() => null))) … ; onUnauthorized();`, with `main: src/App.tsx:44` wiring `onUnauthorized` to `signOut`.
- **What:** `refreshSession()` throws on a network error or a 5xx (`src/api.ts:296`); the `.catch(() => null)` turns that into "not signed in".
- **Scenario:** the access token expires, a request gets 401, and the refresh call lands during a deploy restart or a network blip. The user is signed out and D2's wipe runs.
- **Fix:** call `onUnauthorized()` only when the refresh itself answers 401; otherwise rethrow.

### D4. Native: queued offline tree and task changes are discarded on any non-retryable answer — high, confirmed, older
- **Where:** `native: crates/nv-core/src/feed.rs:43-63` (`feed_error`), `crates/nv-sync/src/feed.rs:430-447`, `crates/nv-api/src/lib.rs:722-744`.
- **What:** only network errors, 5xx and 429 keep the change queued. A 2xx whose body is not JSON becomes `Decode` then `Other`; 403, 409, 413 and a 401 after a good refresh become `Refused`. For all of these the change is unqueued, and for a create the local node is removed (`self.store.remove_node(q.kind, &q.node_id)`).
- **Scenario:** pages created offline, then a transient 403 or 409, or a proxy that answers 200 with HTML: each queued create is dropped together with its local page. Android shows a notice; nothing can be recovered.
- **Fix:** treat `Decode` and unknown errors as retryable; park refused changes where the user can get them back instead of deleting local data.

### D5. Native: offline creates of notebooks, sections and pages are not idempotent — high, confirmed, older
- **Where:** `native: crates/nv-core/src/feed.rs:223-245`; `main: server/routes/pages.ts:48-52`, `server/routes/tree.ts:43,51,118` (the server mints the id).
- **Scenario:** the server creates the page but the reply is lost or times out; the next sync creates it again. Task creates are safe because they carry a client id.
- **Fix:** send a client id or idempotency key; return the existing row on a repeat.

### D6. Native: server-side events silently delete queued page edits — medium, older
- **Where:** `native: crates/nv-core/src/client.rs:999-1008` (a collab close with 4403 calls `forget_page`); `crates/nv-store/src/lib.rs:504-519` (queue dropped for pages now locked) and `:837-884` (workspaces missing from the server list are purged with their queues); `crates/nv-sync/src/live.rs:27` (a viewer's edits are dropped by the server and the receipt still clears them).
- **Scenario:** the server uses 4403 for "email not verified" as well as for lost access (`main: server/collab.ts:814`), so a change in verification state can delete queued edits. That trigger is plausible, not traced end to end; the deletion paths are confirmed.
- **Fix:** forget a page only on a close reason that means access was revoked; keep discarded edits recoverable.

### D7. Native: one change that always fails with 5xx or 429 blocks the queue forever — medium, plausible
- **Where:** `native: crates/nv-sync/src/feed.rs:430-434,464-468,519-535`. No retry cap and no skip; `sync()` returns before pulling.
- **Fix:** after N failures on the same change, park it, continue, and still pull.

### D8. Windows: the sign-out wipe runs late, in the background, on the file the next session uses — medium, older
- **Where:** `native: apps/windows/Notivelo.Windows/Data/AppSession.cs:453-454`. The clear runs after two network calls in a fire-and-forget task; `EndSession` opens a new core on the same file straight away.
- **Scenarios:** (a) sign out on a dead network and quit: the store is never cleared and the account's notes stay on disk (confirmed by reading). (b) sign out and straight back in on a slow link: the old core's delayed clear wipes the new session's cache and queue (plausible).
- **Fix:** clear the store first and synchronously; do the network logout afterwards.

### D9. Web: "Download unsynced copy" exports an empty document — medium, plausible, older
- **Where:** `main: src/editor/collab.ts` (about lines 220 and 260), `main: shared/pageDoc.ts:4`.
- **What:** the export reads only the legacy `default` fragment, which is empty on canvas pages. "Discard and reload" then clears the local copy.
- **Scenario:** a very large paste, the socket closes with 1009, the user downloads the (empty) copy and discards.
- **Fix:** export from the canvas boxes or the raw update. Not re-verified in the second read.

### D10. Trash: batches and sweeps — medium to low, relayed from one reviewer, not re-verified
- A bulk-deleted task batch is authorised by its first task only (`main: server/data/tasks/trash.ts:204,300-309`; `server/data/trash/core.ts:220,458-461`). A member who can act on the first task can restore or delete forever the whole batch, including tasks in notebooks they cannot see.
- Rows whose batch root was purged through a cascade are never listed, restorable or purged (`server/data/trash/core.ts:396,472`).
- `purgeRoot` deletes tasks before its transaction opens (`:396-402` against `:434`); one failing root stops the whole expiry sweep (`:482-486`).

### D11. Durability and flushing — low
- **Windows:** quit, tray Exit, update restart and `WM_ENDSESSION` do no explicit flush (`MainWindow.xaml.cs`, `Quit`, `Cleanup`); a box nudge inside the quiet interval can be lost.
- **Apple:** sync runs only on `.active` and a 45 s timer (`Sources/Shared/OfflineSync.swift:186-199`); nothing is pushed on backgrounding, which widens D2.
- **Core:** no `PRAGMA synchronous` is set; edits are persisted by a 50 ms worker and at most once a second with errors ignored (`crates/nv-sync/src/live.rs:832-854`, `crates/nv-core/src/offline.rs`). Store write failures are only printed, and the outbox falls back to memory (`crates/nv-store/src/lib.rs:701-714`, `crates/nv-core/src/client.rs:342-352`).
- **Core:** feed entries that fail to decode are skipped while the cursor advances (`crates/nv-store/src/feed.rs:292,300,307,339,461`); unreadable queued changes are skipped forever and left out of the pending count (`crates/nv-store/src/lib.rs:1110-1135`).
- **Android:** one database file for every server address (`NotiveloApp.kt`), unlike Apple and Windows; switching servers drops the other server's queue.
- **Server:** version pruning thins manual and pre-restore snapshots like automatic ones (`main: server/data/versions/`).

### Migrations: sound
- No missing Postgres twin. Migrations 001–034 are covered by `main: server/migrations/pg/034-baseline.sql` and 035–046 each have a twin.
- The baseline has all 58 tables, 63 indexes and 43 triggers of the SQLite side (text-search indexes replace FTS5); `ON DELETE` actions match. Twins 035–046 differ only by type mapping.
- The runner uses one transaction per migration on both engines, an advisory lock on Postgres, and refuses to start when a twin is missing.
- Not checked: column-level types, defaults and `NOT NULL` in the baseline; the Postgres worker's behaviour when a connection drops inside a transaction (`main: server/platform/db/pg/worker.mjs`, plausible risk only).
- Low: `clearStoredPositionMigrations` scans every page blob on every start (`main: server/data/migrations/core.ts`); record a step marker.
- Native store: migrations run in one immediate transaction and a newer schema is refused after a read-only peek.

### Locked pages: mostly sound
- Server-side enforcement goes through `pageAccess` on page read, the collab socket, search, exports, feed, events, comments, notifications, reminders, public links, backlinks, templates, trash, webhooks, the AI connector and files. One hole: S3.
- Native: locked documents are not stored offline, locked tasks are redacted, search leaves them out, and locks close on background (iOS) and on sleep, screen lock and hide (Mac).
- Android: `FLAG_SECURE` is set only when app lock is on (`apps/android-native/…/ui/Root.kt:74-77`), so an unlocked locked page can appear in the recents thumbnail — medium.
- Apple: a normal sign-out leaves the previous account's cached pictures on disk, including pictures from locked pages (`Sources/Shared/SessionModel.swift:483-484` against `endSession`) — low.

## 3. Security

No blocker, and nothing new since v1.5.117. The one server change in that range, the saved-view path of `list_tasks` (`main: server/mcp/tools.ts`, `server/data/mcp/repo.ts`), is scoped correctly: a saved view or filter cannot reveal tasks from notebooks the caller cannot see, or another workspace's members, teams or tags.

### S1. An `ADMIN_EMAILS` address can be registered without mailbox proof — medium, high if production lists an unregistered address; confirmed, older
- **Where:** `main: server/verification.ts:73` (`startsVerified` returns true for a listed address), `main: server/routes/auth.ts:87` (sign-up allowed in invite mode), `main: server/admin.ts:17`.
- **Scenario:** a listed address has no account (never registered, deleted, or mistyped). Anyone who guesses it registers with a password of their own, starts verified and gets the admin pages, which can change the sign-in mode at runtime.
- **Preconditions:** password sign-up reachable, and a listed address without an account. Production values were not checked.
- **Fix:** drop the `adminEmails()` branch from `startsVerified` when mail is configured. Check today that every listed address has an account.

### S2. Linking a core sign-in onto an unverified local account keeps the earlier password and sessions — medium, confirmed, older
- **Where:** `main: server/identity/users.ts:54-62`, `main: server/data/identity/repo.ts:33-34`.
- **Scenario:** an attacker registers locally with the victim's address (a session is issued even when unverified). When the victim first signs in through the core, the row is linked and marked verified; the attacker's session and password still work.
- **Limits:** needs open sign-up or an invite for that address; unverified accounts are purged after 7 days by default.
- **Fix:** when linking onto a row that was never verified, reset the password hash and revoke its sessions and grants, or refuse.

### S3. Task duplicate copies content off a locked page without an unlock — medium, confirmed by reading, older (2026-12-08)
- **Where:** `main: server/data/tasks/placement.ts:252-257` (`mustSee` checks `taskVisible` only), used by `duplicateTasks` at `:682-687`; the line is read from the locked page's document at `:706`. Route `main: server/routes/tasks.ts:112-119`. `mustMoveFrom` at `:245` does check `pageAccess`.
- **Scenario:** on a signed-in session that has not unlocked the page, `POST /tasks/duplicate` with a `to` target copies the task, with title, description, notes, checklist and subtasks, to an unlocked place. Only the session owner's own locked pages are reachable. The AI connector path uses a no-locked check first.
- **Fix:** in `mustSee`, require `pageAccess(t.pageId, userId)` when the task is on a page.

### S4. Internal network layout is published in the public repo — medium, older
- **Kinds of datum:** private IPv4 addresses with ports of production-side hosts, container and VM ids, internal hostnames, self-hosted runner machine names, database and role names, on-host paths of key files, backup paths and schedules.
- **Where (main), addresses:** `deploy/README.md:118-128`; `docs/design/postgres-cutover-runbook.md:17,26,264,389`; `docs/design/core-auth-migration.md:265,781,811,825`; `docs/design/mcp-gateway.md:139-142,157,160,162,203,210`; `docs/design/mcp-gateway-e2e.md:38`; `scripts/core-import/core-client.ts:14`; `server/identity/config.ts:125`; `server/identity/core.ts:79`; `server/mcpGateway/config.ts:13`; `tests/mcp-gateway.test.ts:310-334`; `tests/mcp-gateway-files.test.ts:40`.
- **Where (main), names and ids:** workflow files `bdd`, `mobile`, `release`, `release-finish`, `desktop`, `rust`, `apple-checks`, `mac-app-store`; `docs/DEPLOY_CONTRACT.md:71`; `docs/HOMELAB_BRIEF.md:12,28`; `docs/LAUNCH_CHECKLIST.md:37`; `docs/STATUS.md:94`; `docs/ci/self-hosted-main.md:12-36,111,138-149`; `docs/ci/private-flip-go-no-go.md`; `docs/design/core-org-import.md:104-162`; `scripts/ci/rust-home.sh:2,6`; `scripts/ci/check-windows-runner.ps1:7-8`.
- **Where (native):** workflow files `windows`, `windows-core`, `android-core`, `android-native`, `bdd`, `linux`, `apple-core`, `store-screenshots`; `docs/ci/self-hosted-rewrite.md`; `docs/ci/apple-core-prebuilt.md:146-166`; `docs/ci/test-policy.md:31,86`; `scripts/ci/self-hosted-env.sh:2,34`; `scripts/ci/self-hosted-bootstrap.ps1:5`.
- **Also:** `docs/ci/mac-runner.md:49-51,58-59,71,90,147-149,188,196` (native) names a local account and states that the machine logs in automatically, that disk encryption is off, and that UI automation is granted to the runner user. `docs/design/mcp-gateway.md:203` documents an open weakness (bearer tokens over plain HTTP between hosts).
- **Personal identifiers (low):** home-directory paths containing a user name, and the owner's legal name with the store publisher id, at `main: docs/ci/self-hosted-main.md:137`, `scripts/ci/check-windows-runner.ps1:95`, `scripts/ci/rust-home.sh:6`, `docs/rewrite/status/notes/windows-store-identity.md:16-18,43,81`; `native: docs/ci/self-hosted-rewrite.md:191`, `scripts/ci/self-hosted-env.sh:47`, `docs/handoff-2026-12-01.md:56`, `apps/windows/Notivelo.Identity.props:13-17`. The publisher identity is partly unavoidable.
- **Sound:** no live credential, private key or signing file was found in either tree or in `main`'s history. No secret is echoed in a workflow.
- **Fix:** replace values with placeholders and move runbooks to a private place. Git history keeps the old values, so treat the layout as known.

### S5. Fork pull requests can reach self-hosted runners through one native workflow — medium
- **Where:** `native: .github/workflows/linux.yml:27` (`pull_request:`), jobs at `:63`, `:126`, `:170`, `:279`, with no same-repository guard. The other pull-request workflows have one.
- **What protects it today:** only the repository setting that requires approval for outside contributors (not verifiable from here). One approval click runs fork code on a machine on the internal network, which S4 maps.
- **Fix:** add the guard the other workflows use.

### S6. No third-party action is pinned by commit — medium
- **Where:** both trees; for example `main: .github/workflows/apple-release.yml:298` (an action on a branch ref), `release.yml` (a registry tool by tag), `mac-app-store.yml:87,92`. `desktop.yml` passes `secrets: inherit` with `contents: write`.
- **Consequence:** a moved upstream ref runs in jobs that hold signing and store secrets, on runners that are not thrown away afterwards.
- **Fix:** pin by commit, starting with the release, desktop and Apple release workflows.
- **Related (low):** `main: .github/workflows/release.yml:226` interpolates the token expression into a `run:` line; pass it through `env:`.

### S7. Windows updater: the rollback guard is a substring match — medium, direct-download builds only
- **Where:** `native: apps/windows/Notivelo.Windows/Data/UpdateRules.cs:196-198`: `Compare(offer.Version, current) > 0 && Verify(…) && comment.Contains(offer.Version, …)`. The version comes from the unsigned feed (`:78-98`).
- **Scenario:** whoever controls the feed or download host, but not the signing key, offers an old, genuinely signed installer under a version string that parses as newer and is a substring of the old file name. The app downgrades. The download may come from any https host.
- **Fix:** require an exact version token from the signed comment and pin the download host, as the Mac updater does.
- **Mac counterpart (medium, latent):** `native: apps/apple/Sources/macOS/SelfUpdater.swift:291` requires a `version:<v>` token that the signer, by the repo's own docs, does not write. A direct-download native Mac build would offer every update and then refuse it. It fails closed. No workflow on the native branch builds that archive yet; `docs/rewrite/status/apple.md:226` lists it as open.

### S8. AI connector and gateway — low
- The gateway accepts plain-HTTP upstreams in production (`main: server/mcpGateway/config.ts:77-84`); require https or loopback.
- Upstream error text is relayed verbatim to the AI client (`main: server/mcpGateway/tools.ts:390,403`): it leaks internals and is a prompt-injection channel.
- The rate limit is charged per HTTP request, not per tool call (`main: server/mcp/index.ts:648`); a batch of reads may get past it (plausible).
- Bodies up to 28 MB are buffered in memory with the gateway on (`main: server/mcp/index.ts:668-669`, `server/mcpGateway/proxy.ts:91-92`).
- **Sound:** every tool runs as the token's user; mutating tools are all classed as writes and the read/write decision fails closed; upstream tool names are prefixed; the client's bearer is never forwarded; upstream addresses come from configuration only; the gateway is off by default and needs several settings together; locked pages are excluded.

### S9. Other low findings (main, older, confirmed by reading unless marked)
- `deploy/.env.example:74` ships `SEED_DEMO=1` uncommented: a fresh instance copied from the example gets two verified demo accounts before the owner registers.
- The refresh grace window may mint a parallel token chain on a replay within 30 s (`server/oauth/store.ts:172-185`, plausible).
- A public share page resolves the title of any page id linked from it (`server/publicPage.ts:186-189`).
- Sign-up answers "already exists" before the sign-up-allowed check (`server/routes/auth.ts:119-120`), so it enumerates accounts in invite mode.
- Export archive names can be exactly `..` (`server/export.ts:58,120-127`, `server/userExport.ts:113-115`).
- A malformed upload tag gives a 500 (`server/routes/files.ts:207-208`).
- Mail logs carry recipient addresses (`server/mail.ts:105,112`).
- Native: the Android update prompt opens any https address from the unsigned feed (`…/data/AppUpdate.kt:36-46`); Windows writes unrotated diagnostics to fixed files in the temp folder (`Controls/BoxTextView.cs:889-893`, `App.xaml.cs:25`, `MainWindow.xaml.cs:258`; no note text or tokens seen); a loose colour check feeds a style attribute in the print view (`Text/PrintHtmlDoc.cs:187,205-207`, plausible).

### Checked and found sound
- **Sign-in:** uniform answers with a dummy hash compare; hashed, single-use, attempt-capped verification tokens; refresh rotation with family revocation; `__Host-` HttpOnly Secure session cookie with origin check and CSRF; no open redirects.
- **OAuth:** mandatory PKCE S256, exact redirect match, single-use bound codes, tokens hashed at rest, scope only narrows.
- **Authorisation:** every id-taking read checks that exact object; no mass assignment; socket events filtered per user; collab re-checks on access change.
- **Injection:** all SQL values bound; public page escaped with a no-script policy; imports sanitised; zip reader capped; webhook requests guarded at connect time; no `dangerouslySetInnerHTML` in the web client.
- **Test hooks:** need an explicit flag and a non-production mode, re-checked per request.
- **Native:** tokens in the OS keystore on every platform; no TLS overrides; Android backups off and only the main activity exported; no token or content logging found.

## 4. Cross-platform parity

**Task rules.** The shared cases are identical on both branches and every runner loads all 62. The headline result on the document model is good: the native schema (`native: tests/editor/schema.json`) matches the web's nodes, marks and attributes, and native writes are diffs, so no content type the web knows today is stripped on a native save.

### P1. Read-only gating on pages shared from outside the tree — medium
- **Web:** `canEdit` comes from the server (`main: src/pages/PageView.tsx:169-181`), and the server drops updates from read-only connections (`main: server/collab.ts:874`).
- **Windows (corrected from the first read):** text is read-only for a view-only shared page: `ReadOnly = page.Trashed || !page.CanEdit` (`native: apps/windows/Notivelo.Windows/Views/PageView.cs:670,676`), with `CanEdit` taken from the share at `Data/CoreNotesSource.cs:861`. The gap is narrower: `PageEditable` returns true when the page's notebook is not in the tree (`Data/CoreNotesSource.cs:509-516`), so box-level operations behind `CanEditBoxes` (move, add, import) are still offered.
- **Android:** `viewOnly()` returns false when the page is not in the tree (`native: apps/android-native/…/data/AppViewModel.kt:1761-1763`), and `canType` is decided from the notebook only (`ui/page/PageScreen.kt:198`). A view-only shared page is probably typeable, and the server discards the typing (plausible; the shared-page path was not traced further).
- **Apple:** correct (`Sources/Shared/Shell/TreeActions.swift:20-32`).
- **Fix:** gate on the page's server `canEdit` for pages outside the tree.

### P2. Tasks on locked pages: listed and counted on web, hidden on native — medium, confirmed
- **Web:** returned redacted (`main: server/data/locks/core.ts:318`) with no `locked` filter in `main: src/lib/taskViews.ts`.
- **Native:** filtered out at `apps/apple/Sources/Shared/Shell/TaskViewRules.swift:170`, `apps/windows/Notivelo.Windows/Data/CoreNotesSource.cs:944`, `apps/android-native/…/data/TaskModel.kt:97`.
- **Scenario:** Today shows 5 on web and 3 on the phone.
- **Contract gap:** no case sets `locked`; the Apple and Android runners hard-code `locked = false`.
- **Fix:** decide one rule and add a `locked` case.

### P3. Comment and version Restore are gated on workspace role only (Apple, Windows) — medium, confirmed for the buttons
- **Where:** `native: apps/windows/Notivelo.Windows/Data/CoreNotesSource.PageTools.cs:48,108`; `apps/apple/Sources/Shared/Shell/Comments.swift:265`, `Sheets.swift:837`. Web uses the page's `canEdit` (`main: src/pages/PageView.tsx:459`).
- **Scenario:** a member with a view-only notebook grant is offered Comment and Restore; the comment gets a 403.

### P4. A native re-insert of commented text collapses overlapping comment threads — medium, confirmed in code, not run
- **Where:** `native: crates/nv-editor/src/bind.rs:592` strips the hash from `comment--<hash>` on read and `:652` writes the bare name back, so two comment marks on one run map to one key. Web allows overlapping threads (`main: src/editor/collabComments.ts:31`).
- **Scenario:** two people comment on overlapping text; a native user presses Enter in that paragraph; one thread loses its anchor for everyone.
- **Fix:** keep the original key on the mark and write it back.
- **Latent relative (low):** unknown node kinds are dropped on read (`bind.rs:569`) but writes index the parent by the filtered position (`:680`). A web node type newer than the native schema would make native edits land in the wrong sibling. Keep unknown nodes as opaque placeholders.

### P5. Deleting a page with tasks — medium, confirmed
- Web offers "keep open tasks" (`main: src/lib/trash.ts:19-31`, `server/routes/pages.ts:367-369`). No native app sends it.
- Apple and Android tell the user the tasks stay in the task list (`apps/apple/Sources/Shared/Shell/TreeActions.swift:557`, `apps/android-native/…/ui/pages/TreeEdits.kt:242-244`); they go to the Trash with the page.

### P6. Enter in a task title that has visible notes — medium, confirmed
- Web starts a new first note line (`main: src/editor/TaskRef.tsx:530-531`); native always makes a new task as the first subtask (`native: crates/nv-editor/src/tasks.rs:389-394`). The same key makes a note on web and a real task on native.

### P7. The AI connector decides "today" in a stored zone that defaults to UTC — medium, confirmed
- **Where:** `main: server/mcp/tools.ts:588`; default at `main: server/data/reminders/core.ts:9`. The zone is written only when the notification settings panel is opened.
- **Scenario:** a user in a western zone asks for Today in the evening and gets tomorrow's tasks. `list_tasks` is not run end to end by the contract.
- **Fix:** store the zone at sign-in, or take it per call.

### P8. The contract tests are weaker than "everyone runs the same file" suggests — medium
- The server test compares only the set of ids, not order, groups, counts or `mine` (`main: tests/taskViewContract.test.ts`).
- The Windows test assembles the view itself (`native: apps/windows/Notivelo.Windows.Tests/TaskViewContractTests.cs:56-60`), so the app's own composition can drift.
- The Apple test runs only in the on-demand checks (R4).
- The rules exist five times (web, server, Swift, C#, Kotlin), not once in the Rust core.
- 61 of 62 cases use one US zone. None covers locked or trashed tasks, an empty assignee, or recurrence.

### P9. Smaller divergences — low, confirmed
- Windows sorts titles ignoring case (`Data/TaskViews.cs:417`); web uses `localeCompare`.
- Windows "done this week" uses calendar days (`Data/TaskViews.cs:542-551`); web uses a rolling 168 hours (`main: src/lib/taskViews.ts:456`).
- Android drops done tasks with no completion time (`ui/tasks/ViewContents.kt:49`); web keeps them.
- Tab on a paragraph under a list, and typing "3) " after a 1) 2) list, behave differently (`main: src/editor/smartLists.ts:153,181` against `native: crates/nv-editor/src/keymap.rs:114-130`, `rules.rs:116-122`).
- The two `features/` trees have drifted with no sync check: `images.feature` and `pages-multi-select.feature` exist only on native; `modules`, `move-notebook`, `page-selection` and `tag-editor` only on main.

### Parity table
● has it · ◐ partial · ○ missing. Rows marked (docs) come from the native status docs, not from code.

| Area | Web | iOS | Mac | Windows | Android |
|---|---|---|---|---|---|
| Content types drawn (tables, images, checklists, sub-bullets, files, links, mentions) | ● | ● | ● | ● | ● (by reading) |
| Round trip keeps content | ● | ◐ P4 | ◐ P4 | ◐ P4 | ◐ P4 |
| Picture boxes, click beside a picture | ● | ● | ◐ scenarios pending | ◐ scenarios pending | ● by code, no scenario |
| Read-only gating on shared pages | ● | ● | ● | ◐ P1 | ○ P1 |
| Comment / Restore gating | ● | ◐ P3 | ◐ P3 | ◐ P3 | not checked |
| Locked-page tasks in lists | redacted | hidden | hidden | hidden | hidden |
| Delete page: keep open tasks | ● | ○ | ○ | ○ | ○ |
| Fold task groups (v1.5.96) | ● | ● | ● | ○ | ○ |
| Tags on page task lines (v1.5.98) | ● | ● | ● | ● | ○ |
| Multi-select pages | ● | ● | ● | ○ | ○ |
| Move notebook to another workspace | ● | ● | ● | ● | ○ |
| Workspace and saved-view reorder, request access (docs) | ● | ○ | ○ | ○ | ○ |
| Docs, Sheets, Slides, Files, Flow, Evernote import | ● | ○ | ○ | ○ | ○ |
| Overall (docs) | — | 414/450 cells | same code | 151/163 rows | 24/142 rows |

## 5. Release readiness

### Why v1.5.118 looks unusual
- It is not marked Latest and has no installers or native tags **by design**: the plan chose no native targets and no store submission, and such a release is created with `--latest=false`.
- Its tag and release were made **by hand**. Promote and verify succeeded, then the tag push was refused for lack of permission, the hand-over was skipped, and the results workflow never ran (R2).
- There is no Apple native tag since v1.5.88 because the Apple leg failed on v1.5.106, .107, .108 and .110 at the certificate import step; later releases chose no targets or Windows only. v1.5.102 built but recorded no tag; that was not explained.
- There is no Android tag since v1.5.88 because the wrapper is retired and the plan always skips it.

### R1. Nothing gates the next Windows build — blocker together with C1
- **Where:** `main: .github/workflows/release-finish.yml:164-182` ("BDD reports, it doesn't gate"; "the Windows installers of $TAG are built without it"); `main: .github/workflows/desktop.yml:317-331`.
- **Consequence:** the next `targets=auto` release builds the native tip and publishes it as Latest to the auto-update feed with no UI test having run on it. Meanwhile the Store still serves the crashing build.
- **At review time** the Windows release-build runner was offline and no runner carried the Windows UI-test label, so a Windows release would queue.
- **Fix:** green Windows native run on `f9151a9e`, a manual Windows BDD run on it, then `--targets windows` and a Store submission by hand (R5).

### R2. Production is promoted before the tag; a failed tag step drops the native half — high, confirmed
- **Where:** `main: .github/workflows/release.yml:210-288` (promote), `:291` onward (tag), `:402` (hand-over needs the tag step), `:164-177` (hold branch from #471, failure is `|| echo ::warning`).
- **Consequence:** a repeat leaves production live with no tag, no release and no native builds. `docs/RELEASING.md:147` warns that pushing the tag by hand starts the tag workflows.
- **Fix:** make the hold-branch step fail the plan job, before promote, when the branch cannot be created.

### R3. The Apple release leg is unproven — high, confirmed from run history
- **Where:** `main: .github/workflows/apple-release.yml:227-253`. The manual-signing fix (#444) has succeeded only in a branch dispatch.
- **Consequence:** the next `auto` release plans Apple with about 250 commits of unreleased code. If it fails, production is already out and only the results workflow goes red.
- **Fix:** dry-run `apple-release.yml` on a branch against the native tip with upload off and UI tests on, before the release.

### R4. Apple tests that do not gate — medium, new with #468 and #472
- Swift unit tests, including `TaskViewContractTests`, run only inside the on-demand checks (`native: scripts/ci/apple-scroll-test.sh:32`; `.github/workflows/apple-native.yml:1-15`). The #472 commit message says the simulators currently start no tests. There is no evidence in the tree that the contract test has run in CI.
- On the Intel runner a timeout, no-start or kill of the iPad leg becomes a warning when shader-compiler crash reports exist and no UI test passed (`native: scripts/ci/apple-scroll-test.sh:210-217`). A real iPad-only launch crash looks the same.
- `continue-on-error: true` on the Mac TestFlight upload (`native: .github/workflows/apple-native.yml:437`) leaves the run green when the upload failed.
- **Fix:** run the unit tests as a fast step in the build job; make "iPad did not run" block store releases.

### R5. `--store` can never submit to the Microsoft Store — high, confirmed
- **Where:** `main: .github/workflows/release-finish.yml:172-180`. The Windows BDD job runs only on manual dispatch, so its result is always `skipped`, and then `store=false`.
- **Consequence:** a store release silently becomes installers only. The 1.5.117 Store submission was two hand dispatches with no gate and no `store-windows` tag.
- **Knock-on:** `store-windows` and `store-apple` tags are still at v1.5.88, so the next store release builds "What's New" from every changelog section since then unless `docs/store/whats-new.md` has a section for that version.
- **Fix:** run Windows BDD in the results workflow when a store submission is planned; record `store-windows-v1.5.117`.

### R6. The "newer main commit" check from #470 is inverted — medium, confirmed
- **Where:** `main: scripts/ci/verify-deploy.sh:54-58`: `compare/$full...main` followed by `behind|identical) return 0`. The comparison describes `main` relative to the served commit, so an ancestor of `main` answers `ahead`. The line above it (`compare/$WANT_SHA...$full` expecting `ahead`) uses the convention correctly; the two disagree. `scripts/ci/verify-deploy-test.sh` encodes the same mistake.
- **Consequence:** the false red that #470 set out to remove remains whenever the served commit is not `main`'s head, and a commit that sits ahead of `main` would be accepted.
- **Fix:** `ahead|identical`, and correct the test fake.
- **Related:** the release's own verify step still demands the exact commit (`main: .github/workflows/release.yml:387`).

### R7. A hand-pushed tag or an empty native ref builds the moving native tip — medium, confirmed
- **Where:** `main: .github/workflows/desktop.yml:317-331`, `apple-release.yml:110-111` (fallback to the branch name).
- **Fix:** fail when the native ref is empty on a tag run.

### R8. Native Android has no release path — medium, confirmed
- **Where:** `native: apps/android-native/app/build.gradle.kts:17-18` (`versionCode = 1`, `versionName = "0.1.0"`), no signing config, CI builds debug only (`.github/workflows/android-native.yml`). Release minification is off, so the keep rules for the core bindings have never been exercised.
- Status docs put Android at 24 of 142 parity rows and out of 2.0 scope. It should stay out of the next native release.

### R9. Release assets grow without bound — medium, confirmed
- **Where:** `main: scripts/release-finish.sh:150-165` copies every asset of the previous Latest forward. v1.5.117 already has about 260 assets; the limit per release is 1000, after which publishing fails.

### R10. CI at $0
- **Today:** free. The repo is public; no larger or paid runner label is used and there is no `pull_request_target` in either tree.
- **Would bill after a private flip:**
  - `main`: the e2e shards and status, web BDD and its summary run on GitHub-hosted Linux when called by a release (repo variable `NV_RELEASE_GATES_HOSTED=true`).
  - `native`: the three `linux-uno-spike-*` workflows (`-core.yml:32`, `-draw.yml:18`, `-ime.yml:21`), on push to their spike branches.
- **Fix before going private:** set the variable to false; delete or self-host the spike workflows.
- **Scheduled:** the storage janitor runs hourly on a self-hosted runner and is succeeding; cache use was 8.2 of 10 GB.

| Tree | Workflows | Runner |
|---|---|---|
| main | ci, publish, rust, site, flow-ci, desktop-linux, microsoft-store, store-submit, store-screenshots, janitor | self-hosted Linux |
| main | release, release-finish (own jobs) | self-hosted release runner |
| main | e2e shards and status, web BDD and summary, when called by a release | **GitHub-hosted Linux** |
| main | bdd windows / apple / android | self-hosted Windows / Mac / Linux |
| main | apple-release, apple-checks, mac-app-store, mobile (iOS), desktop | self-hosted Mac and Windows |
| native | everything except the spikes | self-hosted |
| native | linux-uno-spike-core, -draw, -ime | **GitHub-hosted Linux** |

### R11. Tests

| Pattern | main | native |
|---|---|---|
| JS/TS `.skip` / `fixme` | 11, all conditional | 2 |
| `XCTSkip` | 0 | 6 |
| Kotlin `Assume` | 0 | 1 |
| Rust `#[ignore]`, C# skipped facts | 0 | 0 |
| `@pending-mac` | 22 | 27 |
| `@pending-ipad` | 9 | 11 |
| `@pending-android` | 7 | 2 |
| `@pending-windows` | 1 | 3 |
| `@pending-web` | 1 | 1 |

- **Notable pending scenarios:** `main: features/tasks.feature:11` is a smoke scenario pending on Mac, iPad, Android and Windows; `features/ribbon.feature:65` is smoke and pending on web; `native: features/images.feature:22,37,61` are pending on Windows and Mac.
- **Gates that pass while skipped:** the pull-request e2e status is an instant-pass stub; docs-only pull requests skip the check job; Windows BDD is always skipped in releases; pending and flaky scenarios never fail BDD; one retry keeps a shard green.
- **No automated test for:** sign-out with unsent edits (any client); sign-out then immediate sign-in on Windows; quit and end-session flush; a refused offline change; `VerifyOffer` with a substring version; the release plan, results, store-submit and What's New scripts (`store-submit.mjs` cancels a version in review, untested); `list_tasks` end to end.
- **Covered:** Postgres twins are enforced at start-up and tested on the Postgres job; the gateway has end-client and core-auth tests; no Rust test is ignored.

### R12. Documentation and housekeeping — low
- `docs/RELEASING.md:110-111` says a failed BDD stops that platform's build and store submission; the workflow says it does not gate. `docs/RELEASING.md:174` and `docs/ci/test-policy.md:28-29,56` name a runner label and a runner split that no longer match.
- `scripts/release.sh` follows "the newest run that differs from before", which can be the wrong run.
- `release-finish.yml` uses `cancel-in-progress: true`; a re-dispatch cancels a run in mid-publish.
- `main: .github/workflows/mobile.yml:139,155` test for `v*` tags but the trigger is `mobile-v*`, so those steps never run.
- The nine native commits since `native-windows-v1.5.117` (#455, #457, #460, #463, #467–#469, #472, #473) have no changelog entry; the release pull request must write them.
- Versions are consistent: `main` is at 1.5.118 and the next release needs a bump; native version fields are placeholders that the release overrides from the tag and asserts in the built bundle.

### Open pull requests
- **#473:** merged during the review. Gates Windows (C1, R1).
- **#458** (Windows UI tests capture only the app's windows): merge before more Windows UI runs, because artifacts on a public repo can otherwise contain desktop captures. Does not gate the installer.
- **#295** (merge native into main, about 2,200 files, conflicting): must not land in the middle of a release.
- **#365, #297, #200, #390:** do not gate.

## 6. UX regressions against the web look

- **No regression was found by reading.** Native design tokens are hand-copied from `native: docs/rewrite/LOOK.md` and match the web's values today, with three exceptions: the Android sidebar default is 217 against 216; Apple has no accent-hover tokens (`apps/apple/Sources/…/Theme.swift:71-98` against `main: src/styles.css:111,115`); Android text is in `sp` inside fixed-height `dp` rows (`look/Theme.kt:71`, `ui/page/Blocks.kt:773`), so it may clip with a large system font.
- There is no automated check that the tokens stay in step.
- Wrong wording: P5 (page delete on Apple and Android).
- Web features since v1.5.89 that have no native equivalent are in the parity table.
- **Not done:** side-by-side comparison with the reference screenshots, and per-component spacing and shadows. That needs running apps; the look comparison steps in CI are `continue-on-error` (`apple-checks.yml:120,171,234`, `bdd.yml:332`), so they do not gate either.

## What to do, in order

1. **Windows hotfix.** Wait for the Windows native run on `f9151a9e`, run Windows BDD on it by hand, start a Store-packaged build signed in once, then release `--targets windows` and submit to the Store by hand. This ships C1 and D1.
2. **Before any unattended release:** make the hold-branch step fail hard (R2) and fix the inverted compare (R6).
3. **Before the next Apple build:** dry-run the Apple release leg (R3) and get one green run of the Swift unit tests (R4).
4. **Data-loss fixes, all clients:** confirm before sign-out with pending changes (D2), stop treating a failed refresh as signed out (D3), stop deleting refused offline changes (D4), make tree creates idempotent (D5).
5. **Security, small and quick:** check `ADMIN_EMAILS` against real accounts today and fix `startsVerified` (S1); reset credentials when linking an unverified account (S2); lock check in `mustSee` (S3); fork guard in `linux.yml` (S5).
6. **Decide and record:** the locked-page task rule (P2), Enter in a task title (P6), and the connector's time zone (P7); add contract cases for each.
7. **Public repo hygiene:** replace internal addresses and machine names with placeholders (S4), pin actions (S6).

## Not covered

- Anything that needs a running app or server: no build, no test run, no device.
- **Server:** a systematic SQL portability scan; column-level checks of the Postgres baseline; `server/accounts.ts`, `server/flow/`, the importers beyond sanitiser calls; multi-instance behaviour; actual production settings and GitHub repository settings.
- **Apple:** the editor and canvas diffs (`MacCanvas`, `PageCanvasView`, `BoxTextView`, picture boxes) were only pattern-searched; PDF export internals; iPad multi-window; extensions.
- **Windows:** FFI callback lifetimes, file pickers, share target, quick capture, the installer script, most `async void` bodies.
- **Android and core:** process death and state restoration, `nv-ink`, `nv-model`, two-device task conflicts.
- **Release:** `ms-store.py`, `publish-downloads.sh`, `asc-api.mjs` and `store-whats-new.mjs` were not read line by line.
- **Secrets scan:** image contents and the full history of the native branch.
