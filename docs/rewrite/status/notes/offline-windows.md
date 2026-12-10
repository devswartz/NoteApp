# Offline editing on Windows (M7 wired into the WinUI app)

Status: **on `rewrite/offline-windows` (from `rewrite/native`), compiled and tested by CI only (`windows.yml`); never run against a
server or on a real network drop.** Core side: `m7-uniffi.md`, `m7-client-core.md`.

## What the app does now

| Piece | Where | How |
|---|---|---|
| Local-first page editing | `CoreNotesSource.cs` (`StartOpen`, `Heard`, `OpenOffline`) | The open page uses `OpenLivePage` (returns at once, reconnects by itself, keeps edits in the store) instead of the blocking `OpenPage`. If it never synced this time and goes `Reconnecting`, the stored copy (`CachedPageDocument`) is applied to the live doc and the page becomes editable; edits queue in the outbox and go out when the page reconnects. A page never stored on this device (and with no queued edits) shows "This page isn't saved on this device yet…". `Ended NoAccess` on a locked page shows the lock screen (as before); otherwise "no access" / "signed out". |
| Sync on launch / activation / network / timer | `CoreNotesSource.Offline.cs` | `SyncWorkspace` when a workspace loads (draws from `CachedTree`/`CachedTasks` afterwards; the old `Tree`+`Tasks` fetch stays as the fallback), when the window is activated (`ShellView`), on `NetworkStatusChanged`, every 45 s while the window is in front (`MainWindow.InFront`), and when the core says it came back online. One sync at a time; calls during one fold into one more run. |
| Sync now / Refresh everything | palette (`Left9Rules`: `app.sync`, `app.resync`) | `SyncWorkspace` / `ResyncWorkspace`, result as a toast ("Synced.", "Offline. 3 changes waiting to sync.", the error). |
| Outbox / pending count / offline indicator | `ShellView` pill, `PageView` save status | `PendingChanges().Total` (read after each sync, each queued write and with the page bar's 2 s save poll). The offline pill (same look, after 30 s) says "Offline. N changes waiting to sync." when something waits; the save status ("Offline — changes kept" / "Saving…") gets a tooltip with the count. `IsOffline` now also follows the core's offline flag and a reconnecting page. |
| Offline tree writes | `CoreNotesSource.cs` / `.Shell.cs` (`Queue`) | Create notebook/section/page, rename, move (plain and with an index) and delete go through `QueueCreate*`, `QueueRename*`, `QueueMove*`, `QueueDelete*`; the sidebar redraws from `CachedTree` at once. The New page button still tries the section's default template (online-only) first and falls back to `QueueCreatePage`. Copy, colour, icon, visibility, Trash restore/purge, templates stay online-only (as the core says). |
| Id remaps | `SyncHook.OnIdsRemapped` + `SyncSummary.Remapped` | The open page / shown notebook / the shell's selection (`PageIdRemapped` event) follow `local → server`. A page made offline (`IsLocalNode`) is not opened live: it shows "This page was made offline. You can write in it once it has synced." and opens live under the server id after the remap. |
| Conflict / resync | `ApplySummary` | `Refused` → one toast ("A change made offline couldn't be saved. <reason>"), the stored tree is redrawn (the core refetched it); a refused `queue*` call (Server 4xx) also redraws. `LockedPages` containing the open page → closed to the lock screen; `RemovedPages` → toast, the shell drops it (no longer in the tree); `Forgotten` → toast, workspace list reloaded and another picked. `QueuedPages` not open → `FlushPageEdits(id, 15000)` in the background. Unlock / relock of locked notes → `ResyncWorkspace` (item 7). Conflict policy is the core's: last writer wins per record, local queued change shadows the feed until sent. |

## Tests

- Unit: `Notivelo.Windows.Tests/OfflineRulesTests.cs` (pill and tooltip words, sync toast, refusal toast, timer, remap, palette commands).
- FlaUI (`Notivelo.Windows.UiTests/OfflineTests.cs`, offline sample with `NOTIVELO_FORCE_OFFLINE=1`): the page's boxes stay editable offline; a new page counts as waiting in the pill and "Sync now" says so; online "Sync now" / "Refresh everything" answer "Synced.". The sample only pretends to queue (every logged change counts); the real queue, feed and remaps are tested in the core (`crates/nv-core/tests/feed.rs`).

## PARITY cells to tick (Windows column; for the manager, PARITY.md not edited here)

- §12 "Opened pages editable offline, sync on reconnect": Windows `● ✓` (note: native M7, `OpenLivePage` + stored copy; CI-only).
- §6 (tasks) "Tasks offline: read-only": Windows can note "M7: editable offline" — task calls already queued in the core; the app now syncs them with the feed. Tick only if you want the M7 target recorded.
- §2 "Offline banner / pill (after 30 s)" is already ticked; it now also shows the waiting count.

## Caveats

- **Not run against a real server or a real network drop**; the feed's server side (`feat/m7-change-log`) may not be deployed: then the core does a full refetch each sync (`legacy`).
- The uniffi C# signature of `SyncListener.OnIdsRemapped` is written as `IdRemap[]` (the app's bindings map Rust `Vec` to arrays); m7-uniffi.md says `List<IdRemap>`. CI decides.
- Seeding the offline page with the stored copy goes through `LivePage.ApplyUpdate`, so it is also queued in the outbox: harmless for the server (it already has those changes) but it is a whole-document update sent once on reconnect. If the page's ink/box undo manager already existed it could record the seed as an undoable step; it is created on first use, after the seed, so in practice not.
- A page opened while offline reconnects on the core's own backoff, not at once when the network returns (the feed sync does run at once).
- Offline page creation uses a plain page (no default template), and a page made offline can't be written in until the next online sync gives it an id.
- A create whose answer is lost is duplicated on retry (core open question 1, needs a server change).
- Pages made offline aren't blocked from Share / Lock menus; those online calls fail with the server's error until the page syncs.
