# M7 in the Core API (uniffi): local-first sync for the apps

Status: **in nv-core on `rewrite/m7-uniffi` (additive; not merged).** Code: `crates/nv-core/src/feed.rs`
(+ small hooks in `client.rs`, `tasks.rs`, `tree_edit.rs`). Tests: `crates/nv-core/tests/feed.rs` (8, a fake
server with the change feed). Rust side: `docs/rewrite/status/notes/m7-client-core.md`; server:
`m7-server.md` on `feat/m7-change-log`.

Every call below is **new**. No existing signature, record or enum changed (no new `CoreError` variants,
no fields added to records the apps build). No new call has default arguments.

## What the apps do

1. **Sync on a schedule.** Call `syncWorkspace(id)` on launch, on foreground, when the network comes back,
   on pull-to-refresh, and every 30–60 s while in front (there is no push nudge yet). Run it off the main
   thread (it blocks on HTTP). Then, if `treeChanged` / `tasksChanged`, reload from the store with the
   existing `cachedTree(id)` / `cachedTasks(id)`.
2. **Offline is not an error.** The summary has `offline = true`; show an "offline / N waiting" badge from
   `isOffline()` and `pendingChanges().total`. Errors still thrown: `SignedOut` (sign in again), and
   `Network` for a local store failure.
3. **Tree writes that work offline:** use the `queue*` calls instead of `createPage`, `renamePage`,
   `movePage`, `deletePage` etc. They change the stored tree at once (draw from `cachedTree`), queue the
   change and send it straight away when online. Online they answer the server's id; offline a local
   UUID. (Copy/duplicate, colour, icon, visibility, Trash restore/purge stay online-only through the
   existing calls.)
4. **Ids made offline change.** Register a `SyncListener` (`setSyncListener`). `onIdsRemapped` gives
   `(localId → serverId)` pairs: switch the open page / selection / navigation path. The same pairs are in
   `SyncSummary.remapped`. While `isLocalNode(id)` is true, don't open that page live, share it, or lock
   it (the server doesn't know it yet); queued tasks and renames on it are fine.
5. **Locked / removed pages.** Close an open page whose id is in `SyncSummary.lockedPages` (its stored
   document was dropped) or `removedPages`. `forgotten = true`: the workspace is gone or the account was
   removed from it; everything stored for it was deleted — switch workspace.
6. **Page edits made offline** to pages that are **not open**: for each id in `SyncSummary.queuedPages`
   that isn't open, call `flushPageEdits(id, 15000)` on a background thread (open pages send their own).
7. After unlocking or relocking locked pages, call `resyncWorkspace(id)` (the task list changes without a
   feed entry).
8. Task calls are unchanged: `createTask`, `setTaskDone`, `sendTaskChanges`, ... already queue offline.
   They now send queued tree changes first (a task on a page made offline waits for that page), and the
   sync sends task changes too: one sender, one order.

## Records, enums, callback (all returned by the core; apps never construct them)

`SyncSummary`: `treeChanged: bool`, `tasksChanged: bool`, `pages: [String]`, `lockedPages: [String]`,
`removedPages: [String]`, `resynced: bool`, `forgotten: bool`, `legacy: bool` (server has no feed: full
refetch), `offline: bool`, `sent: u32`, `waiting: u32`, `refused: [String]` ("kind id: reason"),
`remapped: [IdRemap]`, `queuedPages: [String]`.

`IdRemap`: `localId: String`, `serverId: String`.

`PendingChanges`: `treeChanges: u32`, `taskChanges: u32`, `pagesWithEdits: [String]`, `total: u32`.

`QueuedTreeChange`: `seq: i64`, `workspaceId: String`, `kind: String` (notebook|section|page),
`nodeId: String`, `op: String` (create|update|move|delete).

`RefusedChange`: `seq: i64`, `workspaceId: String`, `kind: String` (notebook|section|page|task, or `edits`:
a page's unsent text edits, `recordId` the page, `op` "update"), `recordId: String`, `op: String`,
`reason: String` (the server's), `title: String` ("" when unknown).

`SyncListener` (foreign trait; called on the core's calling thread, keep it short, hop to the UI thread):
`onIdsRemapped(remaps: [IdRemap])`, `onOfflineChanged(offline: bool)`.

## Calls on `Core`, per platform

Errors are the existing `CoreError` (Swift `throws`), `CoreException` (Kotlin, C#).

### Swift

```swift
func syncWorkspace(workspaceId: String) throws -> SyncSummary
func pullWorkspace(workspaceId: String) throws -> SyncSummary
func resyncWorkspace(workspaceId: String) throws -> SyncSummary
func pushChanges() throws -> SyncSummary
func isOffline() -> Bool
func pendingChanges() -> PendingChanges
func queuedTreeChanges() -> [QueuedTreeChange]
func refusedChanges() -> [RefusedChange]
func retryRefusedChanges() throws -> SyncSummary
func discardRefusedChange(kind: String, seq: Int64) throws -> Bool
func isLocalNode(nodeId: String) -> Bool
func lastSyncedAt(workspaceId: String) -> Int64?          // Unix ms
func syncError() -> String?
func setSyncListener(listener: SyncListener)
func clearSyncListener()
func recheckServerFeatures()
func flushPageEdits(pageId: String, timeoutMs: UInt32) throws -> Bool
func queueCreateNotebook(workspaceId: String, name: String, color: String, visibility: String) throws -> String
func queueCreateSection(notebookId: String, parentId: String?, name: String, color: String) throws -> String
func queueCreatePage(sectionId: String, title: String) throws -> String
func queueRenameNotebook(notebookId: String, name: String) throws
func queueRenameSection(sectionId: String, name: String) throws
func queueRenamePage(pageId: String, title: String) throws
func queueMoveNotebook(notebookId: String, index: UInt32?) throws
func queueMoveSection(sectionId: String, notebookId: String, parentId: String?, index: UInt32?) throws
func queueMovePage(pageId: String, sectionId: String?, index: UInt32?) throws
func queueDeleteNotebook(notebookId: String) throws
func queueDeleteSection(sectionId: String) throws
func queueDeletePage(pageId: String) throws
// protocol SyncListener: AnyObject, Sendable {
//   func onIdsRemapped(remaps: [IdRemap]); func onOfflineChanged(offline: Bool) }
```

### Kotlin

```kotlin
fun syncWorkspace(workspaceId: String): SyncSummary
fun pullWorkspace(workspaceId: String): SyncSummary
fun resyncWorkspace(workspaceId: String): SyncSummary
fun pushChanges(): SyncSummary
fun isOffline(): Boolean
fun pendingChanges(): PendingChanges
fun queuedTreeChanges(): List<QueuedTreeChange>
fun refusedChanges(): List<RefusedChange>
fun retryRefusedChanges(): SyncSummary
fun discardRefusedChange(kind: String, seq: Long): Boolean
fun isLocalNode(nodeId: String): Boolean
fun lastSyncedAt(workspaceId: String): Long?
fun syncError(): String?
fun setSyncListener(listener: SyncListener)
fun clearSyncListener()
fun recheckServerFeatures()
fun flushPageEdits(pageId: String, timeoutMs: UInt): Boolean
fun queueCreateNotebook(workspaceId: String, name: String, color: String, visibility: String): String
fun queueCreateSection(notebookId: String, parentId: String?, name: String, color: String): String
fun queueCreatePage(sectionId: String, title: String): String
fun queueRenameNotebook(notebookId: String, name: String)
fun queueRenameSection(sectionId: String, name: String)
fun queueRenamePage(pageId: String, title: String)
fun queueMoveNotebook(notebookId: String, index: UInt?)
fun queueMoveSection(sectionId: String, notebookId: String, parentId: String?, index: UInt?)
fun queueMovePage(pageId: String, sectionId: String?, index: UInt?)
fun queueDeleteNotebook(notebookId: String)
fun queueDeleteSection(sectionId: String)
fun queueDeletePage(pageId: String)
// interface SyncListener { fun onIdsRemapped(remaps: List<IdRemap>); fun onOfflineChanged(offline: Boolean) }
// Records: u32 fields are UInt, seq is Long.
```

### C# (uniffi-bindgen-cs)

```csharp
SyncSummary SyncWorkspace(string workspaceId);
SyncSummary PullWorkspace(string workspaceId);
SyncSummary ResyncWorkspace(string workspaceId);
SyncSummary PushChanges();
bool IsOffline();
PendingChanges PendingChanges();
List<QueuedTreeChange> QueuedTreeChanges();
List<RefusedChange> RefusedChanges();
SyncSummary RetryRefusedChanges();
bool DiscardRefusedChange(string kind, long seq);
bool IsLocalNode(string nodeId);
long? LastSyncedAt(string workspaceId);
string? SyncError();
void SetSyncListener(SyncListener listener);
void ClearSyncListener();
void RecheckServerFeatures();
bool FlushPageEdits(string pageId, uint timeoutMs);
string QueueCreateNotebook(string workspaceId, string name, string color, string visibility);
string QueueCreateSection(string notebookId, string? parentId, string name, string color);
string QueueCreatePage(string sectionId, string title);
void QueueRenameNotebook(string notebookId, string name);
void QueueRenameSection(string sectionId, string name);
void QueueRenamePage(string pageId, string title);
void QueueMoveNotebook(string notebookId, uint? index);
void QueueMoveSection(string sectionId, string notebookId, string? parentId, uint? index);
void QueueMovePage(string pageId, string? sectionId, uint? index);
void QueueDeleteNotebook(string notebookId);
void QueueDeleteSection(string sectionId);
void QueueDeletePage(string pageId);
// interface SyncListener { void OnIdsRemapped(List<IdRemap> remaps); void OnOfflineChanged(bool offline); }
// Records: PascalCase properties (TreeChanged, Remapped, LocalId, ...); u32 is uint, seq is long.
```

## Behaviour details

- `queueCreateNotebook`: `color` "" lets the server pick; `visibility` "" is shared. The server's
  "General" section arrives with the next `syncWorkspace`, not in the answer.
- `queueCreateSection` / `queueCreatePage` need the parent in a stored tree to work offline; a parent no
  stored tree has (and every `queue*` call on a Core without a store) goes straight to the server and
  throws `Network` offline, like the online-only calls.
- A change the server refuses (4xx) at once, while the user makes it, is not kept: the `queue*` call throws
  `Server` (status 400, the server's message) and the workspace is refetched so the stored tree is right again.
- A change queued earlier that the server refuses is **kept** (since 2026-12-23): it comes back in
  `SyncSummary.refused` (and `syncError()`) and stays in `refusedChanges()`, still counted in
  `pendingChanges()` but not in `SyncSummary.waiting`. What a refused create made (page, text, tasks) stays on
  the device, over refetches and restarts, and changes that need it wait with it; of a refused rename or move
  the server's record is shown. It is sent again by `retryRefusedChanges()`, by `resyncWorkspace` /
  `resyncAll`, after a new edit of it, and, creates only, when the app starts. `discardRefusedChange` gives it
  up, with everything that exists only because of it: ask the user first.
- **Page edits the server refuses are kept too** (since 2026-12-24, pre-release review D6). When a page's
  socket closes with 4403 (access ended, the page was deleted or moved out of reach, the e-mail isn't
  verified) while edits made on this device never reached the server, the page still ends with `.noAccess`
  and its stored copy is deleted, but the unsent edits stay on the device. They are a `RefusedChange` of kind
  `edits`, are counted in `pendingChanges()` (`pagesWithEdits`, so sign-out asks and keeps them for the
  account), and are announced once in `SyncSummary.refused` ("edits <pageId>: <reason>. Your edits to “<title>”
  are kept on this device."). They leave `SyncSummary.queuedPages` and `unsentPages()`, and
  `flushPageEdits` answers false for them without connecting, so nothing is retried on every sync. They are
  sent again when the app starts, after sign-in, by `retryRefusedChanges()` and by `resyncWorkspace` /
  `resyncAll` (flush the `queuedPages` of the next summary as usual). `discardRefusedChange("edits", seq)`
  deletes them: ask the user first. Nothing changes in the apps' calls.
  Still deleted, on purpose: unsent edits of a page that got **locked** (a locked page's text has to leave the
  device), and everything of a workspace the account was removed from (counted in the removed-workspace
  notice).
- An answer that can't be read is not a refusal: the change waits and is sent again, and `syncError()` says so.
- Creates carry the local id as `id`. A server with `"clientIds"` in its `/health` `features` makes the node
  under it and answers a repeat with the same node. On an older server a create whose answer couldn't be read
  is kept as refused instead of being repeated at once, since the repeat could make a second one.
- A change to a page the stored tree shows locked is refused locally: `Server` 403, code `page_locked`.
- Positions shown offline are local guesses (`positionAt`); the server's arrive with the next sync.
- `tree()` and the online-only tree calls no longer overwrite the stored tree while tree changes are
  queued for that workspace (that would wipe the offline nodes); `syncWorkspace` merges instead.
- `pushChanges()` sends all workspaces' queues; `pullWorkspace` pulls without sending (rarely needed).
- `flushPageEdits` returns false (and drops nothing) for a page made offline that the server doesn't
  have yet; true at once when nothing is queued for the page.
- `signOut` resets the offline flag and `syncError`.

## Open (for the manager / later)

- A create whose answer is lost is duplicated on retry (server picks tree ids): see m7-client-core.md
  open question 1; recommend the server accept a client `id` on POST notebook/section/page.
- Unlock/relock does not trigger `resyncWorkspace` by itself; apps call it (item 7 above).
- Not verified against the real server's feed (only the fake in tests); the server branch isn't merged.
