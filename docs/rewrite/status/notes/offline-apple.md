# Offline editing in the Apple app (M7, iPad / iPhone / Mac)

Branch `rewrite/offline-apple`, cut from `rewrite/native` 3f6d1d6 (M7 uniffi and ink core merged). App only (`apps/apple`);
no core change. Calls used are the ones in `m7-uniffi.md`. **Compiled in CI only; nothing run on a device or against a
server** (the server's change feed branch is not known to be deployed: without it `syncWorkspace` does a full refetch each
time, which works but costs more).

## What was built

- **Pages local first** (`Shared/PageSource.swift`): `LivePageModel` opens with `openLivePage` (answers at once, also offline,
  reconnects by itself, keeps edits in the store and sends them on the next sync, even after a restart) instead of the blocking
  `openPage`. `LiveStatus` drives the page bar: Synced → "Saved", Connecting (first try) → "Connecting…", Reconnecting /
  Connecting with attempt > 0 → "Offline" (others' avatars and carets go), Ended NoAccess → "page not found" screen, Ended
  SignedOut → ended. Editing works in every state but Ended.
- **Stored copy while offline**: the core's live page starts from an empty document plus the queued edits; it does not load
  the stored document. The app therefore applies `cachedPageDocument(pageId)` once with `LivePage.applyUpdate` when the page
  goes offline before its first sync (or 4 s after opening without a sync). Not undoable (no tracked origin). Side effect: the
  whole stored document is queued with the edits and sent on reconnect; the server already has it, so the merge is a no-op,
  but it is extra traffic once per offline open. **Better fix (core):** seed `LiveDoc` from `store.page_doc` in `live_parts`
  (not queued). Pages never opened on the device show "Offline — This page hasn’t been opened on this device yet."
- **Pages made offline** (`isLocalNode`): not opened live (the server would refuse the local id and the core would drop its
  edits); the page shows "Not synced yet — This page was made offline. You can write on it once it has synced." and opens
  under its server id after the remap.
- **Sync** (`Shared/OfflineSync.swift`, `SessionModel.reload`): `syncWorkspace` on launch / workspace switch, network back,
  pull-to-refresh (all through `reload`), app to the front and every 45 s while in front (`OfflineSyncDriver` on `AppShell`),
  and when the core reports it is online again (`onOfflineChanged(false)`). Off the main thread on the core queue; one at a
  time. Afterwards tree (and tasks; offline or after a sync) come from `cachedTree` / `cachedTasks`. While locked pages are
  unlocked, tasks come from the server (the store has them redacted). If the sync throws (not SignedOut), the old
  `tree()`/`tasks()` path runs.
- **Summary handling**: `remapped` / `onIdsRemapped` → stored tree reloaded, then the shell's route (page, section), notebook,
  expanded rows, recents and favourites follow the new ids; `removedPages` → an open page closes ("This page was deleted or
  you no longer have access to it."); `lockedPages` → an open page closes ("This page was locked.") unless this device has
  the locked pages unlocked; `forgotten` → the workspace is dropped and the next one opens; `refused` → toast "A change made
  offline couldn’t be saved: <server's reason>"; `queuedPages` not open → `flushPageEdits(id, 15000)` one at a time on a
  separate queue (only when the sync was online).
- **Resync**: `resyncWorkspace` after unlock and after Lock now (replaces the plain task refresh there).
- **Tree writes** (`Shell/TreeActions.swift`, `Shell/TreeDrop.swift`, `SessionExtras.changeTree`): rename (page, section,
  notebook), Move to… and Mac drag moves → `queueRename*` / `queueMove*` always; new section → `queueCreateSection`. New page,
  new notebook and delete keep the online calls (template pages, the notebook's starting structure, "its N tasks stay" + Undo)
  when online with nothing queued (`canWriteDirect`), and use `queueCreatePage` / `queueCreateNotebook` / `queueDelete*`
  otherwise or on `Network`. Offline delete: "Page moved to Trash when you’re back online." (no Undo). Offline new notebook:
  only the notebook ("Its sections arrive when it has synced."). A refused write shows the server's message and the stored
  tree is shown again. Copy, colour, icon, Trash restore stay online only.
- **Offline cold start**: `restoreSession` keeps the refresh token in the core when the network fails, so the local-first
  calls (`call(localFirst:)`: sync, page open, tree writes, tick a task) now run while the app opened offline; they queue
  and send once the network is back. `retryOfflineRestore` resumes with `core.refreshToken()` (the token may have rotated
  meanwhile). Other calls stay refused until the sign-in is resumed, as before.
- **Indicator**: the offline pill (web wording, after 30 s) now follows `!online || coreOffline` and appends "N waiting."
  when `pendingChanges().total > 0` (native addition; with nothing waiting it is the web's pill exactly, so the
  `offline-banner` look state is unchanged). The page bar shows "Offline" as before.

## PARITY cells to tick (manager)

- §12 "Opened pages editable offline, sync on reconnect": **iPad ✓, iPhone ✓, Mac ✓** (built, CI-compiled; note "native: M7
  core, stored copy seeded by the app; pages made offline open after sync").
- §8 "Tasks offline: read-only": the note "native target M7: editable offline" can say built for Apple (ticking a task and
  task edits queue offline through the core; now also after an offline cold start). Leave the cells as they are if the row
  is meant as the web's behaviour.

## Caveats / not verified

- Nothing run: no device, no server, no airplane-mode test. The feed server (`feat/m7-change-log`) may not be deployed;
  the legacy full-refetch path is what production would exercise.
- Stored-document seeding sends the whole document once per offline open (see above); a core fix is cleaner.
- Pages created offline can't be written on until synced (by the core's rule).
- Offline new notebook doesn't get the template's sections or first page.
- The 45 s timer runs on iPad, iPhone and Mac while in front; no push nudge yet (server step 4).
- `scenePhase` on the Mac is coarse (active while a window is key), so the foreground sync there is approximate.
- Task sheets opened offline still show "Another member" / no tag names (members, tags, teams are online only; known).

## Testing by hand (Devon, TestFlight build when there is one)

1. Open a page, turn on airplane mode, type in a box: the bar says "Offline", typing works. Force-quit, reopen offline:
   the app opens on your notes, the page shows what you typed. Turn the network on: the bar goes "Saved" and the web
   shows the text.
2. Offline: rename a page, move a page to another section, make a section, delete a page: the sidebar changes at once; the
   pill (after 30 s) says "… N waiting."; back online the web shows all four.
3. Offline: New page → "Not synced yet"; back online it opens as a normal page under its new id.
4. Lock a page on the web while the app has it open: within 45 s the app leaves it ("This page was locked.").
