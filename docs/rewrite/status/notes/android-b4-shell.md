# android-b4-shell (branch `rewrite/android-b4-shell`, cut from `rewrite/native`)

Shell and navigation for the native Android app. Compiled and covered by JVM tests; nothing was run on a device or an emulator by me (no local JDK or core on this PC, CI only).

## Built

One commit each (code in `apps/android-native/app/src/main/kotlin/com/notivelo/app/ui/palette/` unless said):

1. **Command palette with the web's commands** (`Commands.kt`, `PaletteModel.kt`, `ui/Search.kt`): the "Actions" group of `CommandPalette.tsx`, in the web's order and wording: Keyboard shortcuts, Send feedback, Toggle sidebar, Switch theme (light, dark, hybrid, system), New task, Go to Today / My Tasks / Upcoming / Team / All tasks / Calendar / Notes / Activity / Trash / Settings / Workspace settings. Recent pages (empty) or Pages, Tasks (typed), then Actions (every typed word must be in title, group or keywords), then "Create task". Up / Down move the highlight (wraps), Enter runs it, Escape closes. The right-hand hint is the chord where one exists, else the group. Not offered: New page, New notebook, Print page (the tree worker's and print's calls), Go to Activity / Trash open the workspace settings section.
2. **Shortcuts overlay and hardware shortcuts** (`ShellKeys.kt`, `ShortcutsOverlay.kt`, `MainActivity.dispatchKeyEvent`, `ui/tablet/TabletShell.kt`): Ctrl+K (and Ctrl+F) palette, Ctrl+/ (and Ctrl+?) overlay with a filter field (shell chords, then the editor's list from Settings), Ctrl+\ sidebar (tablet) or drawer (phone), Ctrl+F1 collapse ribbon, F6 / Shift+F6 cycle ribbon, rail, sidebar, content (a region that cannot take focus is skipped). Keys are taken in the activity before any view, so they work while a native text view has focus; Ctrl+K inside an edited box stays the link editor (as the web, where the editor answers first). Meta counts as Ctrl. Bare letters (`?`, `g t`, `q`) are not taken (a soft keyboard types them into a field).
3. **Resizable sidebar** (`ui/tablet/SidebarResize.kt`): drag the 8 dp strip on the sidebar's right edge, double tap resets to 217, Left / Right move by 16 while the strip has focus, 180 to 420 as the web, kept per device (`shell` preferences). Hide is the rail button and Ctrl+\ (existed).
4. **Deep links** (`DeepLink.kt`, `AndroidManifest.xml`, `MainActivity`): `notivelo://page/<id>`, `notivelo://w/<ws>/p/<page>`, the same paths on `https://app.notiveloapp.com/w/…` and `/page/…` (app links, `autoVerify`; needs the site's `assetlinks.json`, not in this branch), plus `/tasks/<list>`, `?task=<id>`, `/settings`, `/trash`, `/w/<ws>`. Waits for sign-in and the workspace's tree, switches workspace first (a workspace the user is not in: a toast), then opens the page, list, task or settings. `launchMode="singleTask"` so a link into a running app goes to `onNewIntent`. Not done: invites (`/invite/<token>`; needs `inviteInfo` / `acceptInvite` in `ShellActions`) and the share-target intent (it needs the tree worker's create page).
5. **Offline cold start with cached data and retry** (`data/AppViewModel.kt`, `data/AppState.kt` `offlineStart`, `OfflinePill.kt`): when the server cannot be reached at launch and the core has saved workspaces, the app opens from them (workspaces, tree, pages) instead of the sign-in card, keeps the token, retries every 15 s and on the pill's Retry; a rejected token still signs out. The pill (the web's offline pill: warm dot, 12 dp muted text) shows during that start. No saved workspaces: the sign-in card with the error, as before. User name and avatar are missing until the server answers (no cached profile call).
6. **Collapsible ribbon** (`ui/tablet/Ribbons.kt`, `ShellUi.kt`): the chevron and Ctrl+F1 collapse it to the 30 dp strip naming the groups with "Show ribbon" (a tap anywhere restores), per device.
7. **App lock with the device check** (`AppLock.kt`; `androidx.biometric` 1.1.0 and `fragment-ktx` 1.8.5 added to the catalog, `MainActivity` now extends `FragmentActivity`): when on, a cover asks for fingerprint, face or the screen lock (BiometricPrompt, BIOMETRIC_WEAK or DEVICE_CREDENTIAL) at launch and after more than a minute in the background; `FLAG_SECURE` hides the app in recents while on. Turning it on asks once. The switch is in the command palette ("Turn on app lock", "Lock app", "Turn off app lock", shown only when the device has something set up); **the Settings > Security > This device row is not built** (it is in `ui/settings`, outside my paths): it needs a switch calling `LocalShellUi.current.appLock.turn(on)` when `appLock.available`.
8. **Look states** (`look/LookData.kt`, `Shots.kt`): `palette-actions` (palette with nothing typed) and `offline-start`. Not compared with a reference (the web has none for them).

JVM tests (new): `PaletteTest`, `ShellKeysTest`, `SidebarWidthTest`, `DeepLinkTest`, `OfflineStartTest`, `AppLockTest`.

## Not done

- **Presence avatars, "On this page now", follow a collaborator, other people's carets**: the core calls exist (`announcePresence`, `setLocalCursor`, `remoteCursors`, `presence`) but they need the page handle and the editor view, which the editor worker owns (`edit/`, `ui/page`); I did not touch them.
- Notification badge on the launcher icon (needs a notification channel; the in-app bell badge exists).
- Push notifications (FCM), haptics (task rows are not in my paths), phone page bar, bottom tab bar change (the web's four tabs Notes, Tasks, Calendar, Search are what LOOK.md 3.2 shows; the PARITY row text "Notes, Today, +, My Tasks, Search" is older than that).
- Share-target intent (create page is the tree worker's), invite links.
- F6 on phones, Ctrl+F1 and F6 not tried on a keyboard.

## Risks

- Everything is unseen on a screen. Hardware keys go through `Activity.dispatchKeyEvent`; if a key is already used by the editor view or the system (Ctrl+F on ChromeOS), it is taken first.
- F6 relies on `FocusRequester.requestFocus()` on `focusGroup` boxes; a group with nothing focusable may take no focus without an error, then F6 stays on it.
- `MainActivity` is now a `FragmentActivity` (for BiometricPrompt); `autoVerify` app links stay unverified until the web host serves `assetlinks.json` (the link still opens the app through the chooser).
- Merge: `data/AppState.kt` conflicts with `rewrite/android-b4-tree` (both add fields and actions at the same place, keep both; mine are `offlineStart` after `account` and `retryConnection` before `signOut`). `Root.kt`, `TabletShell.kt`, `Ribbons.kt`, `TabletNotes.kt` and `AppViewModel.kt` auto-merge.

## Pulled

Nothing pulled. Runs that failed on the way were compile or test errors of mine, fixed in the next commit (focus import, Kotlin regex escape, JVM signature clash `setRibbonCollapsed`, a test fake without `goCalendar`), and one run that failed resolving the Paparazzi plugin from the network (re-run, green).

## CI run id

Build and JVM tests green: 46798307089 (re-run). Full run (shots and 16 emulator tests, started by hand on the branch head): **46799732355 green** (android app and emulator UI tests).

## PARITY rows to tick (Android column)

- Command palette ⌘K (search + commands) (§2)
- Keyboard shortcut overlay (?) (§2), via Ctrl+/ and the palette (half: no bare `?`)
- F6 region cycling (§2) (half: tablet only, not tried on a keyboard)
- Resize sidebar, hide sidebar (⌘\) (§2)
- Deep links (`notivelo://`, universal links `/w/…`) (§2) (half: no invite or share-target routes)
- Opens offline from a cold start (§12)
- OneNote-style ribbon: collapse with chevron / Ctrl+F1 (half: only the collapse part)
- App lock with Face ID / fingerprint (§11) (half: no Settings switch, palette commands only)
- Offline banner / pill (after 30 s) (§2) (half: shown at once for an offline start, no 30 s pill during a session)
