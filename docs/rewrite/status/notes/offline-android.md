# Offline editing on Android (M7 core wired in)

Branch `rewrite/offline-android` (from `rewrite/native`). Uses the M7 calls in `docs/rewrite/status/notes/m7-uniffi.md`.
PARITY.md not touched.

## PARITY cells to tick (Android column)

- **Opened pages editable offline, sync on reconnect** (section 12, data row 227): tick. Page edits were already kept on the device
  by the live page (`openLivePage` queues them in the outbox and sends them on reconnect). New: tree and task changes made offline
  are queued and sent, the app syncs on reconnect, and pages created offline can be edited offline (see below).
- **Offline banner / pill** (row 65): the Android note can drop "no 30 s pill in a session". The pill now also shows in a session
  when a sync finds the server unreachable, with "Offline. N changes waiting to sync." (web: "Offline. Changes sync when you reconnect.").
  It appears at the first sync that fails (within 45 s, or at once on foreground / network change), not after the web's 30 s delay.
- **Tasks offline: read-only** (row 173): unchanged here. Task writes already queued offline in the core; the Android task screens
  were not audited for "read-only offline" blocks in this branch.

## What was built

- `Backend` (shared, `data/Backend.kt`): `syncWorkspace`, `resyncWorkspace`, `isOffline`, `pendingChanges` (core
  `pendingChanges().total`), `isLocalNode`, `flushPageEdits` (15 s), `treeAfterWrite`, `setSyncListener`, and the app-side
  `SyncResult` (mapped from the core's `SyncSummary`; the app never builds core records except `NewNotebook` for an offline create,
  with its existing fields). Defaults keep `OfflineBackend`, the look backends and the fakes unchanged.
- Tree writes in `CoreBackend` go through the queue: create/rename/move/delete page and section, rename/delete notebook,
  `[[`-link page create, page rename from the title. A new notebook is made online first (the answer carries its General section);
  offline it is queued (`queueCreateNotebook`) and the tree shows it with no section until the next sync.
  Copy/duplicate, colour, icon, visibility, Trash, lock stay online-only (as the core note says).
- After a tree write the app draws the stored tree (`treeAfterWrite` = `cachedTree`, which holds queued changes) instead of
  the server's (which would hide offline nodes), and reads the waiting count.
- `AppViewModel` (section "Local-first sync"): syncs on launch, workspace switch, `MainActivity.onStart` (foreground), the default
  network coming back (`ConnectivityManager` callback), Retry in the pill, after unlocking/relocking locked pages
  (`resyncWorkspace`, m7 item 7), and every 45 s while in front; the waiting count is re-read every 5 s while offline or something
  waits. After a sync: ids made offline follow the server's (open page, section, notebook; also from the listener), the stored tree
  and tasks are drawn again when changed, an open page that was removed or locked (while locked pages are not unlocked) closes with
  a toast, refused changes are said ("A change could not be saved and was undone: reason"), queued edits of pages that are not
  open are flushed in the background, `forgotten` reloads the workspace list.
- Pages made offline (`isLocalNode`): opened live only while the core is offline (edits go to the outbox under the local id). Online,
  the page is not connected under its local id; a sync is started and it opens under the server's id after the remap. Before a
  sync that may reach the server (any trigger but the timer while still offline) the live connection of such a page is closed, then
  reopened under the new id (or the same one if still offline).
- UI: `OfflinePill` shows for an offline start (as before) or `syncOffline`; the page bar's save indicator says Offline (not
  Connecting) while the app knows it is offline, in LOOK's offline colour (warn 65 % into text; it was `--text-2`).
- Pure rules in `data/OfflineSync.kt`.

## Caveats

- **Nothing run on a device or against a server.** CI only (build, JVM tests, Paparazzi, emulator UI tests on the offline source).
  The feed server branch and the core's sync were only tested against the core's fake server.
- **Race on reconnect for a page created offline and open:** the live page reconnects on its own backoff. If it reaches the server
  before the app's network callback closes it, the server answers 4403 (unknown id) and the core's `Relay` calls `forget_page`,
  which drops the stored copy and the queued edits of that page. The app closes it first on the network callback, so the window is
  small, but it is not closed by construction. Suggest a core change: `open_live_page` should not connect while
  `is_local_node(page_id)` (or a 4403 on a local node should keep the outbox), then the app guard can go.
- A create whose answer is lost is duplicated on retry (core open question 1; server should accept client ids).
- Favourites (`ShellPrefs`) holding a local page id are not remapped.
- No emulator test: the offline test source (`OfflineBackend`) has no queue or server to sync with, and making it report offline
  would put the pill over the existing UI tests. JVM tests cover the wiring with the fake backend.
- No Paparazzi scene for the in-session pill or the offline indicator colour (no golden change: existing scenes show neither).
- No 30 s delay before the in-session pill (web has one); offline is only known after a sync fails.

## Tests

JVM `OfflineSyncTest` (14): remap, close rules, refused text, flush list, pill text, SaveState with app offline; view model: sync at
launch, offline pill + count and back online, removed open page closes, queued edits of closed pages flushed, refused change said,
a page made offline opens live only offline, follows its server id after a sync (closes and reopens), listener remap.
