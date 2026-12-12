# Offline rescue: the old apps' unsynced page edits (R2)

Final-release-plan §6.1 R2 and §6.2 (2.0 step 5c). Branch `rewrite/rescue-offline-edits`.

## What it does

The old apps (Capacitor on iOS, Tauri on Mac and Windows) kept every page they had open as Yjs updates in IndexedDB
(y-indexeddb: database `noteapp-page-<pageId>`, object store `updates`, one row per update). Edits made offline that never
reconnected before the update to the native app are only there. Once per launch, after a sync that reached the server, the
native app reads those databases and hands each page's updates to the core. It keeps doing this on later launches until every
page found is settled, or for 20 launches at most.

- **Core:** `Core::apply_rescued_updates(page_id, updates) -> RescueOutcome` (`crates/nv-core/src/rescue.rs`).
  - The updates are merged and queued in the store's outbox, like a normal offline edit.
  - `flush_page_edits` (or opening the page) sends them. Yjs merges, so content the server already has is a no-op.
  - Outcomes:
    - `Queued`
    - `AlreadySynced`: this device's stored copy already contains it.
    - `Gone`: in the Trash, made locally, or the server answers 403/404.
    - `Locked`
    - `Invalid`: not Yjs.
    - `RetryLater`: offline, or the server has the page but no stored tree shows it yet.
- **Apple** (`LegacyIDB.swift`, `LegacyEditRescue.swift`):
  - A hidden `WKWebView` on the default website data store uses a scheme handler to serve a tiny page under the old origin:
    `capacitor://localhost` on iOS and iPadOS, `tauri://localhost` on the Mac. Because the origin is the same, WebKit should
    give the page the old app's IndexedDB.
  - The scripts run through `callAsyncJavaScript`.
  - A database is deleted only after the core has settled it: stored in the outbox, already present, or skipped for good.
    `RetryLater` pages stay.
  - Hook: `SessionModel.showSynced` → `rescueLegacyEdits()`. It runs after any online sync in a signed-in session, so it also
    covers the sign-in import (`rewrite/apple-signin-import`, not merged yet) and a manual sign-in.
- **Windows** (`TauriRescueRules.cs`, `Views/TauriRescue.cs`):
  - Copies `%LOCALAPPDATA%\com.devswartz.notivelo\EBWebView\Local State` and `...\Default\IndexedDB\**` into
    `%LOCALAPPDATA%\Notivelo\TauriRescue`.
  - The copy opens the files for shared reading and leaves out leveldb `LOCK` files. The Tauri folder is never written.
  - A hidden WebView2 (a `CoreWebView2Controller` on the main window, not visible) is created on the copy. It serves the
    page at `http://tauri.localhost` through `WebResourceRequested` and returns results with `postMessage`.
  - The copy is deleted afterwards.
  - Hook: `CoreNotesSource` after an online sync → `RescueTauriEdits()`. Queued pages are flushed.
- **Logs:** counts only (queued, already synced, gone, locked, invalid, later, unreadable). Never ids or content.
  - Apple: `os.Logger`, subsystem `com.devswartz.notivelo`, category `rescue`.
  - Windows: the app's text log (`BoxTextView.LogText`, "tauri rescue").

## Verified

- **Core:** `cargo test -p nv-core --test rescue`, 4 tests, against the stand-in collab server.
  - Planted y-indexeddb-style updates (the synced page plus an offline edit) are queued, flushed and reach the server.
  - A second run is a no-op.
  - Updates the device already has are `AlreadySynced`.
  - Locked, trashed, 403 and 404 pages are skipped. Unknown pages and offline give `RetryLater`. Garbage is `Invalid`.
- **Windows:**
  - `TauriRescueRulesTests`: where the data is, origin parsing, a copy that leaves the source byte-identical while a
    "running" app holds `LOCK`, page ids, when it runs, and the tally.
  - The app builds (x64 Release).
  - On a real PC with Tauri 1.5.x installed, read-only and counting names only: the data is at
    `%LOCALAPPDATA%\com.devswartz.notivelo\EBWebView\Default\IndexedDB\http_tauri.localhost_0.indexeddb.leveldb`, and it
    holds `noteapp-page-*` databases.
- **Apple:** `LegacyIDBTests` (unit tests, iPhone simulator). Databases planted the way y-indexeddb writes them, under
  `capacitor://localhost` and through the same scheme handler, are listed, read byte for byte (including a 70 KB row) and
  deleted. Looking at a missing database does not create it.

## Device-only: test steps for Devon

The behaviour that needs a real device: whether WebKit gives our page the same storage partition as the old app; whether the
Windows WebView2 copy opens; and the end-to-end flow.

**iPhone/iPad (Capacitor 1.5.13 → native):**
1. Install App Store 1.5.13 (or the last Capacitor TestFlight build) and sign in.
2. Open a page online, then turn on Airplane mode and type "rescue test 1" on that page.
3. Force-quit while still offline.
4. Install the native RC over it (TestFlight), keeping Airplane mode on during the install.
5. Turn the network on and open the app (signed in through the import, or sign in by hand).
6. Within a minute the page on the web shows "rescue test 1".
7. Console.app (device, subsystem `com.devswartz.notivelo`, category `rescue`) shows a line like "1 old page databases;
   rescue: queued 1, …".
8. A second launch logs nothing (done).

If it logs nothing on the first launch, the storage partition differs. Tell the core stream: Capacitor may use a
non-default data store, or WebKit may partition custom schemes differently.

**Mac (Tauri Mac App Store 1.5.13 → native):** the same steps, with Wi-Fi off. The origin is `tauri://localhost`, and the
data store is the default one in the sandbox container (`~/Library/Containers/com.devswartz.notivelo/Data/Library/WebKit`).
Check that this folder holds `WebsiteData/Default/*/*/IndexedDB` before and after the update.

**Windows (Tauri 1.5.x → native):**
1. In the Tauri app, go offline (Wi-Fi off), type "rescue test W" on a page and close the app.
2. Turn the network on. Do not open Tauri: it would sync the edit itself.
3. Open the native app signed in.
4. The web shows "rescue test W".
5. The native app's log has "tauri rescue: N old page databases; rescue: queued 1, …".
6. `%LOCALAPPDATA%\com.devswartz.notivelo` is unchanged: same file times. `%LOCALAPPDATA%\Notivelo\TauriRescue` is gone.
7. Repeat once with the Tauri app still running in the background: the result should be the same. If a file is busy, it says
   "unreadable 1" and tries again next launch.

## Known limits

- **A different account:** if the person signs in to the native app with a different account from the one used in the old
  app, the old pages come back `Gone` and the old copies are deleted (Apple).
- **Pages the device hasn't synced:** a page must be in a stored tree (after the first online sync) to be queued; until then it is `RetryLater`.
- **Open pages:** a page that is open live while its rescued update is queued gets it the next time it is opened (the open
  page's own outbox only confirms its own edits).
- **Mac direct download:** non-sandboxed builds use `~/Library/WebKit/com.devswartz.notivelo`. A native build with the same
  bundle id reads the same place, so it should work the same; this is unverified.
