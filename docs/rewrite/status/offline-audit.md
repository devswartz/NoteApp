# Offline audit of the native apps (2026-12-07)

This is a read-only audit: I read the code and used git and gh, and I compiled and ran nothing. It covers origin/rewrite/native at 728a12da. Devon's report: offline, the iPhone (TestFlight **1.99.362**, built from 7a0c8528) "blocked him with a login page that did not load". He also mentioned Windows.

## 1. Is the offline work in the build? Yes

- The merges are in: `de25babc` (offline-apple), `9f0866bd` (offline-windows), `51899977` (M7 uniffi), `f6ba2564` (M7 client core).
- Offline cold start on Apple dates from `4582b21b` (2026-11-23). On Windows it dates from `fbbaafb0` (2026-11-28).
- `git diff 7a0c8528 origin/rewrite/native -- apps/apple crates` is empty. So 1.99.362 has exactly the code that is on the branch now.
- None of it has run on a device or on a network drop. Apple has **no test at all** for offline: `grep -ri offline apps/apple/UITests apps/apple/UnitTests` finds nothing. The Windows FlaUI tests fake it with `NOTIVELO_FORCE_OFFLINE=1`. The cold start is not covered on either platform.

## 2. The launch path (iPhone): what Devon saw

`NativeRoot.swift:13-18` shows `SignInScreen` whenever `phase != .signedIn`. That includes `.restoring`. While restoring, the screen is the sign-in card with no fields and only "Signing in…" (`Shell/SignInScreen.swift:54-55`). That card **is "a login page that did not load"**. The screen is native SwiftUI. It has no web view and loads no remote content.

The launch sequence:

1. `SessionModel.init` → `restore()` (`SessionModel.swift:130`). The app reads the keychain token. With no token you get the plain sign-in form.
2. `phase = .restoring` (:136). Then `core.restoreSession(token)` blocks on `POST /api/auth/refresh` (`nv-core client.rs:585`, `nv-api lib.rs:534-555`). This is **the only network call before the stored data can show**, and nothing local is shown until it returns.
   - The transport is ureq with `timeout_global(30 s)` (`nv-api lib.rs:229`). The POST is tried once (`lib.rs:468`).
   - In clean airplane mode, DNS fails at once.
   - On Wi-Fi without internet, a captive or plane network, or weak cellular, DNS/TCP/TLS stall. The card then stays on "Signing in…" for **up to 30 s**.
   - The app has an `NWPathMonitor` (:107) that already knows the path is down, but nothing uses it to skip or shorten the restore.
3. On failure (:148-162), the app opens from the store only if **all three** of these hold (:150):
   - (a) the error is `CoreError.Network`;
   - (b) `UserDefaults["lastUser <server>"]` exists (written by `rememberUser` :235, only for a verified user; deleted by every `endSession` :421);
   - (c) `core.cachedWorkspaces()` is non-empty.

   Otherwise the app shows **the sign-in form** with "Can't reach the server: …" and "Try again" (:154-161). Offline, that form is a dead end: signing in needs the network.
4. A non-network error goes down the same dead end. Worse, `tokenRejected` treats **any 401 or 403** as "signed out" (:470-476): the keychain token is deleted (:156) and the user must sign in again. A 403 from something other than our server (a proxy, a network filter, a Cloudflare challenge on `/api/auth/refresh`) therefore loses the sign-in for good. On Windows, `ErrorText.TokenRejected` is the same (`ErrorText.cs:35-40`).
5. After `openOffline` (:169) the rest is local-first and looks right:
   - `loadWorkspaces` draws `cachedWorkspaces` (:520-525).
   - `reload` draws `cachedTree` / `cachedTasks` (:611-614). It then runs `syncWorkspace`, which returns `offline=true` rather than throwing (`nv-core feed.rs:566-595`).
   - Non-local-first calls are refused while `offlineRestore` is set (:486-490).

The code cannot tell me which branch Devon hit. Both possible outcomes match his words: the 30 s "Signing in…" card, or the form after (a)/(b)/(c) failed. Either way, **the design makes showing the stored notes wait for a network answer**, and that is the root cause. The web app does the opposite: it shows local data first. The fix:

> **Fix (Apple, ~0.5 day):** if the keychain has a token **and** `lastUser` **and** `cachedWorkspaces` is non-empty, set `phase = .signedIn` at once from the store (as `openOffline` does today). Then run `restoreSession` in the background. On success, go online; on 401 (`SignedOut` only, not 403), end the session. Use `NWPathMonitor` to skip the attempt when there is no path. Show "Signing in…" only when nothing is stored. Treat only `CoreError.SignedOut` as rejection: refresh already maps a 401 to `SignedOut` (`nv-api lib.rs:556-566`), so the extra `Server 401/403` check only adds false sign-outs.

> **Same on Windows (~0.5 day):** `AppSession.Restore` (`AppSession.cs:72-96`) shows `SignInView`'s "Signing in…" (`SignInView.cs:81-89`) during the same blocking `RestoreSession`, then `TryOpenOfflineAsync` (:99-113). Windows is a little more lenient: it opens with an `Unknown` user when `LastUser` is missing (`OfflineStart.cs:27-32`). Same fix: open from the store first, restore in the background.

## 3. Ways an existing sign-in gets lost (then offline means locked out)

These end at the sign-in form even offline, because the keychain token is gone or stale:

- **The rotated refresh token is saved late.** The server rotates the refresh token on every refresh and revokes the whole family if an old token is reused after 60 s (`server/auth.ts:138-158`, `REUSE_GRACE_S = 60`, access TTL 15 min).
  - Live pages refresh on their own threads (`CoreSession::refresh`, `client.rs:314-318`).
  - The app saves the newest token to the keychain only after a `call` finishes (`SessionModel.swift:500`).
  - If iOS kills the app after a live page rotated the token but before the next `call`, the keychain keeps a used token. The next online launch more than 60 s later then revokes the sign-in ("You were signed out"), and from then on the app has no token: offline, only the sign-in form.
  - **Fix (core, ~0.5 day):** a token-changed callback, for example on `SyncListener`, or an `onTokenRotated` listener. The app writes the token to the keychain at once. Windows is the same (`AppSession.cs:314-316`).
- A `SignedOut` from any `call` deletes the keychain token and `lastUser` (:502-503, `endSession` :421). This is correct for a real 401, but combined with the item above it is how a working device ends up signed out.

## 4. Store contents (nv-store): filled during normal use? Mostly yes, with gaps

- `workspaces()`, `tree()` and `tasks()` write to the store on every online read through `fetch` (`client.rs:493-516`, :617-662). The feed/legacy sync writes the tree and tasks too (`nv-sync feed.rs:391-399`). **Tree and tasks are stored on normal use**, so the store does not depend on `syncWorkspace` working.
- **Page documents are stored only for pages opened on this device**, and only at two moments: the first `Synced` of each connection (`client.rs:915-921`, `nv-sync live.rs:921-932`) and `LivePage.close()` (`client.rs:1240-1246`). Two consequences:
  - Pages never opened on the device show "This page hasn't been opened on this device yet" when offline. Nothing prefetches pages. For "good offline use" this is the biggest functional gap after launch.
  - Edits after the first sync (yours once confirmed, and other people's) reach `page_docs` only on close or reconnect. If iOS kills the app first, the stored copy is older than what was on screen. Your own unconfirmed edits are safe in the outbox.
- The core's live page starts from an empty document and does not load the stored one (`client.rs live_parts`). The apps paper over this by applying `cachedPageDocument` with `applyUpdate` (Apple `PageSource.swift:240-246`, :350-360; Windows `CoreNotesSource.cs:334`). As a result, the whole document is queued and re-sent once per offline open.
- **Fixes (core):**
  - (a) seed `LiveDoc` from `store.page_doc` in `live_parts`, without queueing it (~0.5 day);
  - (b) save the page doc on every applied remote/confirmed update, debounced (~0.5 day);
  - (c) `prefetchPages(workspaceId, limit)`: download and store the docs of all unlocked pages, run in the background after a sync (~1 day core, plus a few lines per app).

## 5. Server: PR #199 (M7 change feed) is not on production

- PR #199 (`feat/m7-change-log`) is **OPEN, not merged** into main.
- Production `GET /api/health` answers `{"ok":true,"version":"db3a046"}`, with no `features` array. So `has_feed` → false (`nv-core feed.rs:147-158`), and every sync takes the **legacy** path: a full `tree` plus `tasks` refetch, stored, `resynced=true` (`nv-sync feed.rs:391-399`).
- That path **works**. It does not throw or leave the store empty. Offline it returns `offline=true` with the stored copy kept.
- Cost: a full refetch every 45 s while the app is in front.
- What is lost without the feed: `lockedPages` / `removedPages` in the summary (a locked page's doc is still dropped by `put_tree`), and push nudges.
- **Nothing in the offline failure needs #199.** It is efficiency plus lock/remove signals. Also recommended there: the server should accept a client `id` on create, so that retries do not duplicate (m7-client-core open question 1).

## 6. Other things that hurt offline use

- **Every core call runs on one serial queue** (Apple `SessionModel.swift:85`; Windows `_gate`, `AppSession.cs:299-304`). Opening a page (`PageSource.swift:229`, `call(localFirst:)`) waits behind `syncWorkspace` + `tree` + `tasks`.
  - Each of those GETs is tried 3 times with 0.4 s / 1.2 s sleeps (`nv-api lib.rs:468-479`). On a stalling network that is 30 s per try.
  - On a dead-but-connected network, tapping a page can therefore show "Connecting…" for minutes.
  - **Fix:** run `openLivePage` / `cachedPageDocument` off the call queue (the open itself does not block on the network), and skip the sync while `NWPathMonitor` reports no path (Apple ~0.5 day; Windows the same with `NetworkInformation`).
- After `syncWorkspace` reports `offline`, `reload` still calls `core.tasks()`, which runs `send_queued_quietly` + `refresh_lock_knowledge` + a 3-try GET, when `cachedTasks` is nil (`SessionModel.swift:628`). This only adds delay.
- Pages made offline cannot be written in until synced ("Not synced yet"). That is a core rule (`client.rs:859`, :923).
- Online-only actions while `offlineRestore` is set (members, tags, lock status, share, copy, colour) fail quietly or say "offline". This is acceptable.

## Ranked root causes

1. **The launch blocks on the network before showing stored data** (iPhone and Windows): `restoreSession` runs first with a 30 s timeout, behind the sign-in card's "Signing in…" screen. The offline fallback runs only after that, and only if three conditions hold. When it does not run, the result is the sign-in form, which is a dead end offline. (§2)
2. **A sign-in can be lost** through the late keychain save of rotated tokens and through 403 counting as "token rejected". Once lost, offline means locked out. (§2.4, §3)
3. **Only pages opened on the device are available offline, and their stored copy can be stale.** There is no prefetch, the doc is saved only at first sync and on close, and the live doc is not seeded by the core. (§4)
4. **A single serial core queue** makes a page open wait behind network calls on bad networks. (§6)
5. Not a cause: M7 feed absence (§5).

## Fix list

| Where | Fix | Size |
|---|---|---|
| Apple | Open from the store at launch when token + `lastUser` + cached workspaces exist; restore in the background; use `NWPathMonitor` to skip/short-circuit; only `SignedOut` signs out | 0.5 d |
| Apple | Page open and stored-copy read off the serial queue; no sync/tasks fetch while the path is down | 0.5 d |
| Apple | Keychain write on a token-rotation callback; a UI test for the offline cold start (launch with a stubbed failing server) | 0.5 d |
| Windows | Same three items (`AppSession.Restore`, `_gate`, `NetworkInformation`, credential write on rotation) | 1–1.5 d |
| Core | Token-rotated callback (uniffi, additive) | 0.5 d |
| Core | Seed `LiveDoc` from the stored doc (not queued); save the page doc on every applied update (debounced) | 1 d |
| Core | `prefetchPages(workspaceId)` for all unlocked pages, after a sync | 1 d |
| Core | Optional: a shorter connect/resolve timeout (e.g. 8 s) for `/auth/refresh` and sync GETs; no 3× retry when the previous try was a transport error and the device has no path | 0.5 d |
| Server | Nothing needed for offline. #199 (feed) for efficiency and lock/remove signals; client-chosen ids on create | (existing PR) |

Needs **PR #199 on production**: nothing above. Without it, sync does a full refetch every 45 s. That works, but it is heavy, and the `lockedPages` / `removedPages` summary signals are missing.

## Status: fixed on rewrite/offline-first (2026-12-07)

Core (uniffi, additive; `crates/nv-core/src/offline.rs`):

- `TokenListener.onTokenRotated(refreshToken)` + `Core.setTokenListener` / `clearTokenListener`: told every new refresh token the moment it rotates (`nv-api Client::adopt`), on any thread, live pages included. (§3)
- `Core.resumeOffline(refreshToken, user)`: take the kept sign-in without the network. `Core.resumeSession(refreshToken) -> ResumeOutcome { restored, signedOut, offline, failed }`: only `signedOut` (401 on /auth/refresh) ends a sign-in; captive portals (non-JSON), 5xx/408/429 and transport errors are `offline`. (§2)
- `Core.setNetworkReachable(bool)`: while false, one try per request with an 8 s limit; no lock-knowledge fetch before opening a page. Always: 10 s resolve/connect, 15 s for /auth/refresh, no retry after a try that stalled over 5 s. (§2, §6)
- Live pages start from the stored copy in the core (`live_parts`, applied before the live doc observes the document: not queued, not sent) and the stored copy is saved on every change (debounced 1 s, `PageSaver`). (§4 a, b)
- `Core.prefetchPages(workspaceId, first, maxPages) -> PrefetchReport`: stores pages never opened on this device (first the given ids, then newest; ~48 MB a run; merges with a stored copy; skips locked, local and up-to-date pages). (§4 c)

Apple (`SessionModel`, `PageSource`, `OfflineSync`):

- Launch opens from the store at once when token + `lastUser` + cached workspaces exist; `resumeSession` runs in the background (also on path-up and every 30 s). Only `signedOut` / `CoreError.SignedOut` deletes the keychain token. Not reaching the server shows the offline pill. "Signing in…" only when nothing is stored.
- `TokenKeeper` writes every rotation to the keychain at once (one serial queue; always the core's newest token).
- `NWPathMonitor` → `setNetworkReachable`. Pages open on their own queue, not behind the serial core queue; the app-side `seedFromStore` is gone.
- After a sync that reached the server: `prefetchPages` in the background (recents + favourites first, 200 a run, every 10 min).

Windows: same core API; the app side is the Windows worker's.

## Status: R3/R4 hardening (2026-12-09, final-release step 3)

Re-checked against final-release-plan §6.1 R3/R4 on top of the core single-flight refresh (`0338a1d9`, kept):

- **Persist before use (core, `nv-api Client::adopt`).** The `TokenListener` used to be told *after* the new session was
  installed, so another thread could already send the new access token (and the app be killed) before the keychain had the
  new refresh token. Now the listener is told first, under the refresh lock; the session is installed when it returns.
- **Only a definitive rejection signs out (core).** `SignedOut` now comes only from our server's 401 on `/auth/refresh`
  (a JSON `error` body). A 401 page from a proxy or captive portal is `Failed`/`Http` (token kept). A 401 on an ordinary
  request after a refresh that worked (e.g. `device_revoked`) is no longer mapped to `SignedOut` in the sync
  (`feed_error`) or the live-page connect (`ConnectError::Refused(401)`).
- **Apple `TokenKeeper`** wrote asynchronously and re-read `core.refreshToken()`, which (with the new order) could still be
  the old token: it now writes the token it is given synchronously. **Apple and Windows**: while the keeper listens it is
  the only writer; the post-call catch-up (`store(latest)` / `Store(latest)`) could overwrite a newer token a live page had
  just rotated, and no longer writes.
- R4 (open from the store at once, resume in the background) was already in place on both platforms; core tests now cover it.
- Tests: `crates/nv-core/tests/offline.rs` (rotation kept before use, single thread and 8 in parallel, plus a deterministic
  check inside the listener; offline cold start makes no request and resumes later; network error, 5xx, 429, captive
  portal, proxy 401/403 keep the sign-in; only the server's JSON 401 signs out).
- **Android: not done.** It should get the same: a synchronous `TokenListener` write, the listener as the only writer,
  `resumeOffline` + background `resumeSession`, sign-out only on `ResumeOutcome.SignedOut` / `CoreException.SignedOut`.
