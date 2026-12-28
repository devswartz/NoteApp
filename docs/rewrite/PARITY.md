# Feature parity: what the native apps must match

Every feature of today's app (v1.5.13, 2026-11-21), one row each, with what each platform has **today**. The native rewrite is at parity on a platform when every row that platform has today is done natively (or deliberately dropped, with Devon's OK, noted in the row).

Derived from `docs/USER_GUIDE.md`, `CHANGELOG.md`, `src/` (components, editor, pages, platform), `server/routes/`, `apps/mobile` (Capacitor + native iOS/Android code) and `apps/desktop` (Tauri). Where the guide and the code disagree, the code wins. Rows marked *(verify)* were inferred and need a check in the running app.

**2.0 parity pass (2026-12-09, `origin/rewrite/native` at `0338a1d9` against the web at v1.5.66/v1.5.67 on `origin/main`).** Every web feature shipped after the fork (v1.5.14–v1.5.67) was checked in the Apple (iPad, iPhone, Mac) and Windows code itself, not the docs. Android is out of scope for 2.0 and was not re-checked. The results are in section 17, each gap marked **blocker for 2.0** (users lose something they use today) or **accepted gap** (rare, admin-only or done on the web); rows 1–16 that the pass changed say "2.0 pass". The blocker list is `docs/rewrite/2.0-blockers.md`. Ticks are still "compiled and CI-tested", not run on a device.

## How to read it

Today's apps: **iPad / iPhone** = Capacitor app (`apps/mobile`, iPad gets the wide layout with the ribbon, iPhone the phone layout); **Mac** = Tauri app (`apps/desktop`, direct download and Mac App Store); **Windows** = Tauri app; **Android** = Capacitor app; **Web** = the browser app (PWA).

| Mark | Today |
|---|---|
| ● | has it |
| ◐ | partly, or a different form (see note) |
| ○ | doesn't have it |
| — | doesn't apply to that platform |

Native progress: when a row is done in a native app, append **✓** to that platform's cell (e.g. `● ✓`). A row dropped on purpose gets `✗` and a note. **Mac ✓ (2026-11-22, rewrite/apple-mac) means it builds in the native Mac app (compiled only, never run on a Mac).** M5 is done when every ●/◐ in the iPad column has a ✓ or ✗.

**Windows ✓ (2026-11-24, rewrite/windows-audit): built in the native Windows app, compiled and covered by CI UI tests in offline sample mode where noted; not run against a server unless said.** Unticked Windows rows are listed, with what is missing, in `docs/rewrite/status/windows.md` ("Parity left").

**Android ✓ (2026-11-24, rewrite/android-media): built in the native Android app (`apps/android-native/`), compiled and covered by JVM tests, Paparazzi shots and, where noted, emulator UI tests in offline mode; never run on a device or against a server unless said.** Unticked Android rows are listed, with what is missing, in `docs/rewrite/status/android.md` ("Parity left").

Wide/phone layout: iPad, Mac, Windows and wide web windows use the **wide layout** (rail, panels, ribbon). iPhone, Android and narrow web (≤760 px) use the **phone layout** (bottom tab bar, full-screen editor, floating toolbar).

## 1. Account and sign-in

| Feature | iPad | iPhone | Mac | Windows | Android | Web | Notes |
|---|---|---|---|---|---|---|---|
| Sign in (email + password) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `POST /auth/login`, refresh tokens (`/auth/refresh`) |
| Create account (open sign-up) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `/auth/register`; `/login?mode=register&email=…` prefill (web) |
| Create account at the Notivelo account (first screen, accounts at the core only) | ● | ● | ● | ● | ● | ● | secondary "Create account" under "Sign in with …"; core `sign_in_options().core_signup` (off, direct, explain, invite) and `begin_core_sign_up` (`prompt=create` only while the server's `/auth/config` says `signupDirect` and the core lists it; not again after the core refused it); invite-only shows a sentence instead |
| Email confirmation screen (Check your email, Resend, I've verified, Sign out) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `CheckEmail.tsx`, `VerifyEmail.tsx`; unconfirmed accounts deleted after 7 days; native Resend has a 60 s countdown (round 34) |
| Forgot / reset password | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | email link opens web `ResetPassword`; Android (b5-accounts): half, opens the web reset form in the browser (no core call for forgot) |
| Sign-in kept securely | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ◐ | mobile: secure storage plugin (Keychain/Keystore); desktop: system keychain (`secure.rs`); web: browser storage |
| Release builds locked to app.notiveloapp.com; internal builds have hidden "Change server…" | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | — | `src/platform/serverUrl.ts`, desktop `config.rs` |
| Profile: name, avatar colour | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | Settings → Profile |
| Change password | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `POST /me/password` |
| Delete account (preview of consequences, password) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `GET /auth/account/deletion-preview`, `DELETE /auth/account`; required by App Review |
| Export my data | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `GET /me/export` |
| Privacy, Terms, Support links | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | sign-in screen and Settings → About |
| Sign out | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | |
| Invite link: open, accept, join workspace | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `/invites/:token`; universal links on iOS; Android (b5-accounts): half, paste link or token in Join dialog; no deep link |

## 2. Navigation and shell

| Feature | iPad | iPhone | Mac | Windows | Android | Web | Notes |
|---|---|---|---|---|---|---|---|
| Rail: Notes, Tasks, Calendar | ● ✓ | — | ● ✓ | ● ✓ | — | ● | `Rail.tsx`; phones use the tab bar; Windows (2026-12-12, `rewrite/tasks-ws-windows`): Calendar inside Tasks, no Calendar rail entry (Ctrl+6 / G C toggle List | Calendar)Apple (2026-12-12, `rewrite/tasks-ws-apple`, compiled only): Calendar inside Tasks, no Calendar rail entry or iPhone tab (tabs Notes · Tasks · Search), no ⌘6; ⇧⌘C / G C toggle List | Calendar |
| Bottom tab bar (Notes, Today, +, My Tasks, Search) | — | ● ✓ | — | — | ● ✓ | ◐ | `MobileChrome.tsx`; web on narrow screens; Android (2026-12-12, `rewrite/tasks-ws-android`): Calendar tab removed (Notes · Tasks · Search), Calendar inside Tasks |
| Workspace switcher (top of sidebar) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | Apple (unified workspaces, 2026-12-07): removed; notebook list grouped by workspace and Settings → Workspaces replace it; Windows (2026-12-07): removed the same way |
| Unified workspaces: notebook list grouped by workspace (one tree from `sync_all`), "New notebook" per workspace, only-me lock | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `docs/design/unified-workspaces.md`; Apple: `rewrite/unified-workspaces-apple`, CI build only; Android (2026-12-07): built, CI green (run 47963484848), not tried on a device; Windows (2026-12-07): built against `sync_all`, owners/admins see other notebooks greyed, CI green; Windows (2026-12-08, `rewrite/select-mode-polish-windows`): "Manage workspaces…" under a separator at the bottom opens Settings → Workspaces |
| Unified workspaces: Settings → Workspaces (list, default, People, Teams, Tags, Notebooks for admins, General, Activity, Trash) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | Apple: `SettingsWorkspaces.swift`; Android (2026-12-07): built, CI green (run 47963484848), not tried on a device; Windows (2026-12-07): `SettingsView.Workspaces.cs`, CI green (FlaUI in sample mode) |
| Unified workspaces: notebook Share dialog (person / Team / Everyone, View / Edit / Manage), opens after notebook create | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | Apple: `NotebookShareCard`, core grants calls; Android (2026-12-07): built, CI green (run 47963484848), not tried on a device; Windows (2026-12-07): `NotebookShareDialog.cs`, core grants calls, CI green (FlaUI in sample mode) |
| Unified workspaces: one task list with workspace chips; search with workspace chips | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | Apple: `WorkspaceChips`; Android (2026-12-07): built, CI green (run 47963484848), not tried on a device; Windows (2026-12-07): `WorkspaceChips.cs`, CI green; Windows (2026-12-12, `rewrite/tasks-ws-windows`): filters, pickers, group-by, quick add, bulk (skips view only) across the selected workspacesAndroid (2026-12-12, `rewrite/tasks-ws-android`): filters, pickers, group-by, counts, quick add ("Add to"), bulk (skips view only, "Not in X") across the selected workspaces; no bulk tag / team on AndroidApple tasks across workspaces (2026-12-12, `rewrite/tasks-ws-apple`, compiled only): pickers, groups, counts and badges over the selected workspaces, tags/teams merged by name, rights per task, quick add asks Add to, bulk skips counted ("N not changed: view only"), iPhone Workspaces menu above 3 workspaces |
| Unified workspaces: standalone task audience (me + assignee default, Team, Everyone) on create and in the task sheet | ● ✓ | ● ✓ | ● ✓ | ◐ ✓ | ● ✓ | ● | Apple: quick add chips, task sheet "Who sees it"; Android (2026-12-07): built, CI green (run 47963484848), not tried on a device; Windows (2026-12-07): on create only (quick add workspace + audience chips); task sheet audience not built |
| Create workspace | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `POST /workspaces` |
| Notes panel: notebook picker, section tree, pages list | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `NotesPanel.tsx`; separate sections/pages panels from 1200 pt wide. Apple: the pages panel and its Appearance switch came in 2026-12-11 (Mac audit 17; the earlier tick was wrong), iPad and Mac from 1200 pt |
| Notebook dropdown: "Manage workspaces…" at its foot (Settings → Workspaces) | ○ ✓ | ○ ✓ | ○ ✓ | ○ ✓ | ○ | ● | web v1.5.66; Apple 2026-12-08 `rewrite/select-mode-polish-apple`; 2.0 pass: Windows has it (`SidebarView.cs`, opens Settings › Workspaces) |
| Section ribbons / colour tabs | ● ✓ | ◐ ✓ | ● ✓ | ● ✓ | ◐ ✓ | ● | `SectionRibbons.tsx` *(verify phone form)*; iPhone (left18, checked): the web phone has no section ribbon (AppShell renders AppRibbon only when not mobile), only the colour tab on section rows and the section header, which the iPhone draws (PhoneShell, 4 x 22 pt bar) |
| Favourites and Recent | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | Android (b4-tree): device-local, FAVOURITES above RECENT in drawer and sidebar |
| Resize sidebar, hide sidebar (⌘\) | ● ✓ | — | ● ✓ | ● ✓ | ● ✓ | ● | native: drag, double-tap reset, Left/Right arrows by 16 on the focused edge (as the web), Cmd+\ hides (iPad keyboard, Mac View menu); compiled only |
| Notes home overview | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `NotesHome.tsx` |
| Reopen where you left off (per device): Notes → last notebook / section / page, Tasks → last view with filters, search, group, sort; relaunch → last area; each notebook → its last page; Settings → Opening ("When opening a notebook": Last page / Notebook overview / First page) | ○ ✓ | ○ ✓ | ○ ✓ | ○ ✓ | ○ | ◐ | 2.0 pass: Windows has it (`ShellView.Opening.cs`, `SettingsView.Opening.cs`), see rows 185–187; Devon 2026-12-09 (web gets the same; web today: `sidebarState.ts` lastLoc / lastPage); Apple (`rewrite/apple-tasks-inline-persist`, compiled only): UserDefaults, no server prefs (schema freeze), `NavMemory.swift` |
| OneNote-style ribbon (Text, Lists, Insert, Page, View; Table group; changes per section: Tasks, Calendar) | ● ✓ | ○ ✗ | ● ✓ | ● ✓ | ◐ ✗ | ● | collapse with chevron / Ctrl+F1 (Mac: chevron and ⌥⌘R only, Ctrl+F1 not bound, Mac audit 46); native Insert group: Link to page and Divider work (round 37), Clear formatting still says not yet (no engine command); Clear formatting works (round 39); phones keep floating toolbar Android: collapse part only (chevron, Ctrl+F1; no formatting groups on phone) Android: dropped on purpose (Devon, 2026-12-06): phones keep the floating toolbar, no ribbon; collapse only stays.; iPhone (Devon, 2026-12-06): keeps the floating toolbar, no ribbon on phones, on purpose |
| Floating formatting toolbar (phones) | — | ● ✓ | — | — | ● ✓ | ◐ | |
| Undo/Redo buttons in note top bar (phones) | — | ● ✓ | — | — | ● ✓ | ◐ | v1.5.13, screens ≤760 px |
| Command palette ⌘K (search + commands) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `CommandPalette.tsx`, `shell/commands.tsx` |
| Keyboard shortcut overlay (?) | ● ✓ | ◐ ✗ | ● ✓ | ● ✓ | ◐ ✗ | ● | phones only with a keyboard; native "?" key on iPad and Mac (round 34); iPhone unticked; Android: Settings > Keyboard shortcuts, Ctrl+/ and the palette (no bare ?) Android: dropped on purpose (Devon, 2026-12-06): no phone shortcut overlay; Settings > Keyboard shortcuts, Ctrl+/ and the palette stay.; iPhone (Devon, 2026-12-06): no shortcut overlay on phones, on purpose |
| F6 region cycling | ● ✓ | — | ● ✓ | ● ✓ | ◐ ✓ | ● | `useF6Regions.ts`; native: ribbon, rail, sidebar, main; main focuses its container, not the caret; iPadOS delivery of F6 unverified Android: tablet only, not tried on a keyboard |
| Swipe actions on rows | ● ✓ | ● ✓ | — | — | ● ✓ | ◐ | `SwipeRow.tsx` *(verify which rows)*; Android: task rows only (pages / sections not done) |
| Toasts with Undo | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | Android: bulk writes and task complete (not restore from trash / page undo) |
| Offline banner / pill (after 30 s) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | Android (android-gaps): shown at once for an offline start; in a session it shows after 30 s offline (`OfflineSync.PILL_AFTER_MS`, JVM-tested) |
| "New version available, reload" prompt | ◐ ✓ | ◐ ✓ | ◐ ✓ | ◐ ✓ | ◐ ✓ | ● | service worker; bundled apps update via store/updater; Windows left18: dialog "Notivelo X is available" outside the Store (compiled only; offered once the feed has a native entry); bundled apps update via store/updater; native (left16, compiled only): App Store and TestFlight builds show a sticky "A new version is available" toast with Update (opens the store page) and a close that remembers the version, from the iTunes lookup Android (android-gaps): sticky "A new version is available" toast with Update and a close that remembers the version; reads the `android-native` entry of latest.json (JVM-tested with a fake feed and version); the release workflow must add that entry once the Play listing exists. |
| Deep links (`notivelo://`, universal links `/w/…`) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | — | `DeepLinks.tsx`, `platform/deepLinks.ts`; Windows (left12): `notivelo://` only (protocol in the package, single-instance hand-over); `/w/…` web addresses are read but the app does not claim them yet (no app-link association) Android (android-gaps): `/invite/<token>`, `notivelo://invite/<token>` and `/shared/<page>` routes and intent filters built (JVM-tested); app links open the browser until assetlinks.json is on the domain (Devon) |
| Themes: Light, Dark, Hybrid (default), System | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | native window theme on desktop (`theme.rs`) |
| Accent colour (8, per device) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | Settings → Appearance |
| Get the apps page | — | — | — | — | — | ● | Settings → Get the apps (browser only) |
| Send feedback (≤4000 chars, 5/hour) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `POST /feedback` |
| Error reporting | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `POST /client-errors`; native (left14): MetricKit crash diagnostics of the last run are kept on the device and sent by core `reportClientError` after sign-in (`ErrorReports.swift`); no JavaScript-style uncaught-error hook exists in Swift, so only crashes are reported; Windows (left16): unhandled .NET exceptions go through core `reportClientError` after sign-in (throttled like the web, five kept, nothing from the sample); Android (b5-accounts): crashes kept in files/crash-reports and sent by core reportClientError after sign-in |

## 3. Notebooks, sections, pages (tree)

| Feature | iPad | iPhone | Mac | Windows | Android | Web | Notes |
|---|---|---|---|---|---|---|---|
| Create notebook (dialog, notebook templates) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `NewNotebookDialog.tsx`, `notebookTemplates.ts` |
| Create section; subsections up to 3 levels | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | |
| Create page (N, + , ribbon) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `POST /sections/:id/pages` |
| Rename notebook / section / page | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | |
| Page icon | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `IconPicker.tsx` |
| Drag to reorder / move in the tree | ● ✓ | ◐ ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `treeDnd.ts`; phones *(verify)*; Android (android-gaps): long press and drag (before / after, onto a section), same core move calls as the Move dialog; drop rules JVM-tested, gesture not tried on a device; iPhone (2026-12-06, rewrite/iphone-gaps): long press then drag a page or section, same core move as the Mac/iPad drag, Move dialog kept; compiled, CI checks green, drag not tried on a device |
| Move dialog; copy page / section | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `MoveDialog.tsx`, `/pages/:id/move`, `/copy` |
| Notebook shared vs private, share with people | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `PUT /notebooks/:id/shares`; Android (b4-tree): Make private / Share with workspace; no Share with people |
| Delete to Trash (60 days) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | |
| Trash: list, restore, delete forever, empty | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `TrashView.tsx`, `/trash` routes; 2.0 pass: since v1.5.26 the web's Trash also lists deleted **tasks**; Apple (`TrashKind`) and Windows (`TreeKind`) list only notebooks, sections and pages (section 17, blocker) |
| Tasks of a page in Trash stay usable; page opens read-only with Restore | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | v1.5.12 |
| Print section / notebook (All pages, Contents only) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | native print dialog; native: section menu and notebook options, merged PDF for All pages (round 35; big notebooks print in memory, Mac unverified) |

## 4. Page canvas and editor

| Feature | iPad | iPhone | Mac | Windows | Android | Web | Notes |
|---|---|---|---|---|---|---|---|
| Canvas page: click anywhere for a text box; move box by top edge, resize by right edge | ● ✓ | ◐ ✓ | ● ✓ | ● ✓ | ◐ ✓ | ● | phones stack boxes one under another with "Add a text box"; iPhone (left18): stacked boxes with "Add a text box" under them (a new box 24 px under the lowest, opened for typing) |
| See-through boxes (only active box opaque) | ● ✓ | — | ● ✓ | ● ✓ | — | ● | |
| Select boxes; cut/copy/paste/duplicate/delete boxes; context menu | ● ✓ | ◐ ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `boxSelection.ts`, `boxClipboard.ts` Android (android-gaps): copy also writes the boxes' text and the clip to the system clipboard; paste prefers it (JVM-tested with a fake clipboard). |
| Live collaboration: edits, cursors, presence | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | Yjs over y-websocket, `collab*.ts` |
| Follow a collaborator | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `collabFollow.ts` *(verify phone)*; Windows (left16): pick a person in "On this page now"; the page keeps their caret in view until you scroll, click, type or Esc |
| Save state indicator (Saved / Saving / Connecting / Offline) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | phone hides ✓ when saved |
| Page title | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | title change refused unless current title known |
| Undo/redo across typing and box moves (⌘Z, ⌘⇧Z, Ctrl+Y) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `canvasUndo.ts`, `pageUndo.ts`, `undoTasks.ts` |
| Marks: bold, italic, underline, strikethrough, code, text colour, highlight | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | |
| Links: ⌘K, editor with Text + Address | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `LinkEditor.tsx` |
| Headings 1–3 | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `#`, Ctrl+Alt+1/2/3 |
| Bulleted lists (Ctrl+.) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | |
| Word-style numbered outlines (1 → a → i; `1.`, `a.`, `i.`, `1)`) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | Tab / Shift+Tab |
| Plain checklist | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | |
| Tables: insert/delete rows and columns, header row, merge/split | ● ✓ | ◐ ✓ | ● ✓ | ● ✓ | ● ✓ | ● | Table ribbon group on wide layout; column width drag: core `setColumnWidth` (Windows left16; Apple left15: stored widths drawn, drag a column edge on iPad, iPhone, Mac, compiled only); no header column (the web has none) |
| Callout, toggle, quote, code block (highlighting), divider | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ◐ ✓ | ● | `blocks.tsx`, `codeHighlight.ts`; code language select: core `setCodeLanguage`, Windows menu on the block header (left16); Apple left15: ribbon button (iPad, Mac) and toolbar "Language" button (iPad, iPhone) open the web's list, the block bar names the language (compiled only) Android: callout shows its emoji, tap opens an emoji picker (`setCalloutEmoji`); every code header names its language (`ViewLine.codeLanguage`), tap opens the language list (compiled only, CI). |
| Backspace/Enter leave a block (Word-outline style) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `blockExit.ts` |
| Images (insert, resize by corner) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `upload.ts`, `POST /uploads` |
| File attachments (≤25 MB, type rules, signed short-lived links) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `/files/:id`, `/files/key` |
| Slash menu (/) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `SlashMenu.tsx`; native-only (Devon 2026-12-06): "Indent" and "Outdent" rows (core `suggest.rs`, so every platform; the same op as Tab / Shift+Tab, offered only where valid: a list item with one before it or a line below a task; a list item or a line in a task's notes) so phones can nest without a Tab key; not checked on device |
| Markdown input rules (#, -, *, 1., >, ```) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | |
| Page links `[[`, create page from link | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `PageLink.tsx` |
| Linked from (backlinks) panel | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `GET /pages/:id/backlinks` |
| Drag handle: move a block with its nested lines, drop anywhere; keeps numbering | ● ✓ | ◐ ✓ | ● ✓ | ● ✓ | ◐ ✓ | ● | native (round 37, compiled only): the handle drops into another box (take then insert; Apple left17: one undo step, picks of several boxes drop together); Windows (left19): the drop is one undo step (`linkUndoSteps`); `blockMove.ts`, `listDrop.ts`, `handleReach.ts`; drag-lines (2026-12-08): inside its own box a line drops by the web v1.5.28 rules (docs/design/drag-drop-rules.md) from the core (`nv-editor` `line_drop.rs`, `EditorSession.lineDrop*`): height picks the gap across the box and gutter, x snaps among the valid levels, one indicator with a ring and hint, a task mid-list goes under the list line above, a drop in a task's notes sets its parent as Tab does; Mac, iPad, Windows (compiled only, not tried by hand); between boxes and for picks the old block drop stays; iPhone (left18, checked): the web phone has no block handle (`@media (hover: none)` hides it) and no move-block menu; the iPhone hides the handle on stacked pages, as the web |
| Word-style multi-selection (Ctrl/⌘ + click/drag/double-click lines) | ● ✓ | — | ● ✓ | ● ✓ | — | ● | native (round 37, compiled only): Cmd-click (iPad hardware keyboard, Mac), Cmd-drag, double and triple click on the Mac, Delete, Cut, Copy, Tab, Option-Shift-Up/Down, handle drag, Escape; left17 (Apple): iPad "Select lines" (page menu toggle and a bar of pick actions, native-only: the web has no touch form); `linePicks*.ts`; Windows (left19): the handle drag takes the picks of every box (`mergeBlockSlices`) |
| Copy keeps formatting; paste rich text and Markdown | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `clipboardOut.ts`, `markdownUtils.ts` |
| Outline / table of contents beside long pages | ● ✓ | ○ ✗ | ● ✓ | ● ✓ | ○ ✓ | ● | `Outline.tsx` *(verify phone)*; phone (left18, checked): the web hides the outline on phones (`PageView.tsx`, `!isMobile`), as the iPhone does; nothing to build; Android (b4-editor, tablets only): outline rail beside long pages; iPhone (Devon, 2026-12-06): no outline on phones, on purpose (as the web) |
| Full width option | ● ✓ | — | ● ✓ | ● ✓ | — | ● | native-only, Devon 2026-12-01 (a per-device View setting kept in local settings: off is today's look, on lets the canvas use the window width; Windows: left17, ribbon View group and Settings > Appearance; Apple/Mac/iPad in the Apple batch) / native-only, Devon 2026-12-01: a per-device View setting (UserDefaults, no server): off keeps boxes at their own width, on runs every box to the window edge (Mac View menu; iPad ribbon, page menu and Settings > Appearance) |
| Page colour | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | syncs, in templates and versions; native: ribbon Page group menus (iPad, Mac); iPhone has no ribbon, so not ticked (round 34); iPhone (left18, checked): the web phone has no page colour control either (ribbon only) but shows the colour; the iPhone shows it (PageScreen tints the page) |
| Rule lines / grid with snapping | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `ruleGrid.ts`; native: ribbon Page group menus (iPad, Mac); iPhone not ticked; boxes snap to the lines when dragged (round 39); Windows (left16): text and blocks sit on the 28 pt lines inside boxes (pitch, headings two units, blocks padded to whole units); iPhone (left18, checked): the web phone has no rule-line control either (ribbon only) but draws them; the iPhone draws them (stacked pages too) |
| Spellcheck | ● | ● | ● ✓ | ◐ ✓ | ● ✓ | ● | Mac app: native spelling (`spelling.rs`); else system/browser; Windows (left22): spelling marks and suggestions in page boxes (Windows spell checker) |
| Print page, print selection; Save as PDF | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `print/`, `PrintSelectionMenu.tsx`; iOS via native `print` plugin method; native (round 40, compiled only): Print with text or lines selected asks "selection or whole page", the selection prints as HTML under the page title; Windows (left17): Export as PDF makes a real text PDF (the job as HTML printed by WebView2 `PrintToPdf`; handwriting pages and a machine without the WebView2 runtime stay picture PDFs); the print dialog still prints pictures; iOS via native `print` plugin method; native (round 40, compiled only): Print with text or lines selected asks "selection or whole page", the selection prints as HTML under the page title; left16 (compiled only): the PDF keeps the page text as text (iPad, iPhone: checked after rendering and redrawn view by view when a bitmap came out; Mac: the print operation draws the views) |
| Export page (Markdown / PDF) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `exportPage.ts`, `collabExport.ts`; left16: same text PDF as Save as PDF; native (left17, compiled only): page menu "Import Markdown…" (iPad, iPhone, Mac), core `importMarkdownFile`; the Notes ribbon Import is not wired Android (android-gaps): Export as PDF next to Export as Markdown (page options and row menu), text PDF through `PdfDocument`; paragraph layout JVM-tested, the file not opened on a device. |
| Version history: list, preview, restore (undoable) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `VersionHistory.tsx`, `/pages/:id/versions` |
| Share a page with people (view / edit, outside the workspace) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `PageShareDialog.tsx`, `/pages/:id/shares`; Android (b4-tree): from the page menu; the page top bar Share button is not wired yet |
| Share link "Anyone with the link can view" (public read-only page) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `/pages/:id/link`, `server/publicPage.ts`; Android (b4-tree): switch and Copy link in the Share dialog |
| Shared with me | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `SharedWithMe.tsx`, `/shared-pages`, `/shared-tasks` |
| Handwriting / ink | ○ | ○ | ○ | ◐ ✓ | ◐ ✓ | ○ | behind the `ink` flag, off for everyone; native goal is ink on every page (beyond parity); Windows (rewrite/ink-windows, merged 2026-12-06): pen, highlighter, whole and partial eraser, lasso Select with move/resize/rotate/recolour/duplicate/order/delete, undo, all driven by FlaUI with the mouse in CI; real pen pressure/tilt/eraser end/palm rejection and touch unverified (`status/notes/ink-windows.md`); Android (rewrite/ink-android, merged 2026-12-06): pen, highlighter, erasers, draw with finger, Select tool with move/resize/rotate/recolour/duplicate/order/delete, undo, drawn from the shared ink model; JVM tests, Paparazzi shots and emulator tests green, but the emulator source has no ink so draw/select through the real core is compiled only; stylus, palm rejection and Select gestures on a device unverified (`status/notes/ink-android.md`); Apple (rewrite/ink-apple, merged 2026-12-05): built on iPad (Pencil, finger option), Mac (mouse/trackpad) and iPhone: pen, highlighter, erasers, Select with move/resize/rotate/recolour/duplicate/order, undo; compiled in CI only, so left unticked until the device checks in `status/notes/ink-apple.md` pass; **2.0 pass (R7):** iPad and Mac (`InkController`, `MacInk`, via `PageSource` → `live.inkStrokes()`) and Windows (`CoreNotesSource.cs` → `InkStrokes()`, `InkLayer`) draw a page's existing strokes, web ones included, and the Draw button has no flag; the iPhone stacked layout shows no ink, as the web phone (`CanvasEditor.tsx`: "Ink isn't shown in the stacked phone layout"); Windows shows no ink on a page opened from the offline copy. Native saves keep the `ink` and `printouts` maps byte for byte: `crates/nv-core/tests/ink_roundtrip.rs`. The web draws ink only on pages with a PDF printout (or with the flag), so production ink sits on printout pages |

## 5. Templates

| Feature | iPad | iPhone | Mac | Windows | Android | Web | Notes |
|---|---|---|---|---|---|---|---|
| Start with a template on an empty page (built-in: meeting, project, journal) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `TemplatePicker.tsx`, `defaultTemplates.ts` |
| Save as template (workspace or private; per section) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `TemplateDialog.tsx`, `POST /pages/:id/templates`; native: "Available in" section list in Save as template and "Available in…" on a saved template (round 37, compiled only); Android (b4-tree): open page, Save as template |
| Tasks in a template become new tasks; attachments copied | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `POST /templates/:id/use` |
| Rename / delete template (creator or admin) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | |
| `{date}`, `{time}` placeholders | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | native: filled in the name and text of built-in templates (`insertTemplateContent` with date and time) and by the server for saved ones; the Save as template dialog says so (left9, ticked left14) |
| Default template per section (inherited by subsections) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `PUT /sections/:id/default-template`; Android (b4-tree): picker only; New page does not use it yet |
| New page from template (ribbon, section menu) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | |

## 6. Tasks

| Feature | iPad | iPhone | Mac | Windows | Android | Web | Notes |
|---|---|---|---|---|---|---|---|
| Task in a note is the real task (one task everywhere) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `TaskRef.tsx`, `taskRefIds.ts` |
| Insert task: /task, ⌘↵, Ctrl+1, ribbon Task button | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | |
| Task chips in notes (date, priority flag, assignee) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | phone shows icon-only checklist button |
| Deleting a task line deletes the task (undoable); cut keeps it; deleted page → standalone tasks | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `taskGate.ts`, v1.5.9 |
| Notes under a task (bullets, numbers, paragraphs, checklists, subtasks) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `taskChildren.ts`, v0.5.0; native: the engine keeps the notes inside the task item, the renderer draws them under the title with the guide line and the fold arrow (compiled and screenshotted, not tried by hand on a device) |
| Subtasks (one level, progress 2/5) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | |
| Task model: cut (Excel-style, faded until pasted, paste = server move), copy = duplicate, Copy link chip | ○ ✓ | ○ ✓ | ○ ✓ | ○ ✓ | ○ | ◐ | 2.0 pass, Windows: cut fades until pasted, copy duplicates (`BoxTextView.TaskModel.cs`, `TasksView.TaskModel.cs`); docs/design/task-model.md §3; web phase 3 on `feat/task-model-p3`; native: core `task_clipboard` / `paste_task_clip` (`docs/rewrite/status/notes/task-model-native.md`); Apple (2026-12-08, `rewrite/task-model-native`, compiled only): Cmd+X/C/V in notes and on task rows, line menu, Mac Edit menu; link chips are `taskLink` atoms drawn with the task's tick and title |
| Task model: line ⋯ menu (Cut, Copy, Copy link, Select, Break free, Promote, Make checklist item, Delete) and Add subtask | ○ ✓ | ○ ✓ | ○ ✓ | ○ ✓ | ○ | ◐ | 2.0 pass, Windows: line ⋯ menu with Promote (`PageView.TaskModel.cs`); `TaskRef.tsx` (phase 3); Apple: ⋯ and list-tree chips on the task row, the menu in the web's menu style (phone: bottom sheet) |
| Task model: bulk select task lines in a note, with a bar (Complete, Move…, Break free, Cut, Copy, Delete) | ○ ✓ | ○ ✓ | ○ ✓ | ○ ✓ | ○ | ◐ | 2.0 pass, Windows: picked lines and the bar; `NoteBulkBar.tsx`; Apple: Cmd/Shift-click a circle (Mac), Select in the line menu (phone: selection mode, tap the circles); no margin drag-select or ⇧⌘A yet |
| Notes ribbon Task menu (arrow beside Task; phone: page ⋯ menu): Make/New task, Plain checkbox, Select tasks (sticky mode) / Select all, Add subtask / checklist, Cut / Copy / Paste / Copy link, Break free / Move to page, Show completed (per page), Open in Tasks (Page filter) | ○ ✓ | ○ ✓ | ○ ✓ | ○ ✓ | ○ | ◐ | 2.0 pass, Windows: every item (`PageView.TaskMenu.cs`); web v1.5.37 `TaskMenu.tsx`, spec `docs/design/notes-task-dropdown.md` (main); Apple (2026-12-08, `rewrite/native-task-dropdown`, compiled only): ribbon arrow, iPhone floating toolbar arrow (bottom sheet) and the top of the phone's page ⋯ menu; select boxes replace the tick in selection mode (iPad/Mac: square, in place of the circle, not in the margin); 2026-12-08 `rewrite/select-mode-polish-apple`: titles unselected and not editable in the mode, arrow cursor on task lines (Mac), Shift-click range from the line toggled last; Windows select-mode polish (2026-12-08, compiled only): hand pointer over task lines, a press anywhere toggles, titles never selected or edited while selecting |
| Task model: task list bulk Move to page, Break free, Cut, Copy; one delete to Trash with Undo; Complete with one Undo | ○ ✓ | ○ ✓ | ○ ✓ | ○ ✓ | ○ | ◐ | 2.0 pass, Windows: bulk Move…, Cut, Copy (`TaskBulkBar.cs`), Trash with Undo (`TrashTasks`); server phase 1/2 (`/tasks/batch`, `/trash/task/:id/restore`); Apple: older servers keep the per-task loop |
| Task model: undated subtasks fold under their parent; dated ones also in their date group with "↳ Parent" | ○ ✓ | ○ ✓ | ○ ✓ | ○ ✓ | ○ | ◐ | 2.0 pass, Windows: fold and "↳ Parent" (`TasksView.cs`); design §2; Apple: `TaskBlocksView` |
| Checklist under a task (not tasks) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | |
| Tasks on this page panel | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `GET /pages/:id/tasks` |
| Task detail: title, description, due date/time, priority, assignee, tags, team, assigned-by, reminders, recurrence, From the note | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `TaskDetail.tsx`, `GET /tasks/:id/notes`. Native: every field editable (apple-wire); "From the note" not yet; Android: reminders and new tags in; no notes list (`taskNotes`) or fixed-time reminders |
| Quick add (Q) with natural language (dates, times, p1–p4, repeats, @assignee) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `QuickAdd.tsx`; phone via + tab |
| Views: Today (progress strip, streak, 7 days), My Tasks, Upcoming, Team, All tasks (status Open/Completed/All) | ● ✓ | ◐ ✓ | ● ✓ | ● ✓ | ◐ ✓ | ● | phones: Today and My Tasks tabs, rest via Notes/Tasks menu *(verify)*; 2.0 pass: v1.5.45 view contents (Upcoming 14 days with a day strip, My Tasks by workspace › notebook › page) are in Apple; Windows Upcoming is 7 days with no strip and My Tasks is grouped by date (section 17, blocker) |
| Calendar: month / week, drag to reschedule or onto No date, double-click to add, Mine / Everyone | ● ✓ | ◐ ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `CalendarView.tsx`, `CalendarPanel.tsx`, `MiniCalendar.tsx`; Android (android-gaps): "Calendar feed" button in the header opens Settings > Notifications, where the link lives; Windows (2026-12-12, `rewrite/tasks-ws-windows`): Calendar inside Tasks (header List | Calendar, ribbon Go to today / Previous / Next / Week | Month), same filters as the list; Mine / Everyone are the views (My Tasks / All tasks)Android (2026-12-12, `rewrite/tasks-ws-android`): Calendar inside Tasks (top bar List | Calendar, ribbon Today / Previous / Next / Week | Month), same set and filters as the list; Mine / Everyone are the viewsApple: Calendar inside Tasks (2026-12-12, `rewrite/tasks-ws-apple`, compiled only): List | Calendar toggle beside the title (iPhone: icon), same filtered tasks, ribbon Navigate + Week/Month, mini month in the Tasks panel; Mine / Everyone are the list filters (Me, Assignee) |
| Sidebar counts (Today, My Tasks, Upcoming) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | |
| Filters (tag, team, assignee, section, status…), sort, group; filter bar with Clear | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `FilterChips.tsx`, `ViewFilterBar.tsx`; native (round 41): Is / Is not on Assignee, Assigned by (left15, in More filters, saved views), Team, Priority, Source, Notebook, Section (red crosses), Without tags, web-style phone chips; not done: Assigned by (core's task has no assigned-by); Assigned by (core Task.assignedBy; Windows left16, More filters) |
| Assignee menus grouped by team (subteams nested) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `assigneeGroups.ts`; native: the picker, and since round 38 the Tasks ribbon's Assignee filter (a team heading ticks its people, a dash when some) |
| Saved views (server, optionally shared) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `/workspaces/:id/task-views`; 2.0 pass: "modified" with Save / Reset / Save as new is in Apple, not Windows (blocker); reordering views is in neither (accepted), section 17; Windows (2026-12-12, `rewrite/tasks-ws-windows`): user-level views above workspaces (core `saved_views`), list | calendar kept, "Shared in X" only while X is in the filter, gone-workspaces view asks to pick againAndroid (2026-12-12, `rewrite/tasks-ws-android`): user-level views above workspaces (core `saved_views`), My views / Shared in X (only while X is in the filter), list | calendar kept, gone-workspaces view asks to pick again; share only at SaveApple (2026-12-12, `rewrite/tasks-ws-apple`, compiled only): views above workspaces (`/saved-views` via core, per-workspace fallback), My views + Shared in <Workspace> (listed while selected), remembers workspaces and list/calendar + week/month, scope-gone asks to pick, share narrows with a confirmation, live reload (events socket) |
| Tasks lists: manual order (drag grip, Option+↑/↓, Move up / down; Sort "Manual"; saved views keep `order` in the query, built-in lists on the device) | ○ ✓ | ○ ✓ | ○ ✓ | ○ ✓ | ○ | ● | web (same release, main); Apple 2026-12-08 `rewrite/select-mode-polish-apple` (`TaskOrder.swift`, compiled only): not on Team's by-person cards; Windows 2026-12-08 `rewrite/select-mode-polish-windows` (`TasksView.Order.cs`, `Text/TaskOrderRules.cs`, compiled only) |
| Keyboard: J/K, X/Space, D, A, 1–4, R/F2, ↵, S, ⌘A, Esc | ● ✓ | ◐ ✗ | ● ✓ | ● ✓ | ◐ ✗ | ● | with a hardware keyboard; native R / F2 on task rows done (round 34, F2 on iPad unverified); X, Space, 1-4, S, Return on a focused row (round 37); J/K and the arrows (grouped lists only), D and A (a date / assignee choice list), ⌘A and Esc on a focused row (round 38, `TaskRowNav.swift`); iPhone unticked (no keyboard rows) Android: dropped on purpose (Devon, 2026-12-06): no keyboard task-row keys on the phone.; iPhone (Devon, 2026-12-06): no keyboard task-row keys on phones, on purpose |
| Bulk select and bulk bar (complete, reschedule, assign, priority, delete; one Undo) | ● ✓ | ◐ ✓ | ● ✓ | ● ✓ | ◐ ✓ | ● | `BulkBar.tsx`, `selection.ts`; iPhone (left18, checked): the web phone starts a selection only with a modifier click or the S key, then shows the bulk bar above the tab bar; the iPhone has long-press to select and the phone-width BulkBar |
| Inline rename, complete with Undo | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | Android: inline rename since 2026-12-09 (a tap on a row's title, `rewrite/android-tasks-inline-persist`) |
| Task rows act in place: tick, due / priority / assignee menus, tag picker, page link, title edit; only empty row space or the row's open button opens the sheet | ○ ✓ | ○ ✓ | ○ ✓ | ○ ✓ | ○ ✓ | ● | Devon 2026-12-09, web v1.5.64 (PR #285); Apple `TaskRowInline.swift` (panel pickers in the menu layer, phone: bottom sheet; no scroll to the task on the page yet); Windows `Views/TasksView.Inline.cs`; Android `ui/tasks/TaskRow.kt` (unset fields add nothing on the row). Natives compiled + unit tests + look shots only |
| "Select tasks" on the Tasks screen (ribbon New group / phone ⋯): sticky mode, the note's select bar (hint, Select all, Done; then count, All, actions, Done), actions keep the mode | ○ ✓ | ○ ✓ | ○ ✓ | ○ ✓ | ○ ✓ | ● | Devon 2026-12-09; Apple `Bulk.swift` (`BulkSelection.sticky`); Windows `Views/TaskBulkBar.cs` (`TaskSelection.Sticky`); Android one `TaskSelectBar` |
| Tasks reopens the last view (list or saved view, filters, search, group, sort) on switch-back and relaunch, per device | ○ ✓ | ○ ✓ | ○ ✓ | ○ ✓ | ○ ✓ | ● | Devon 2026-12-09 (`navState.ts`); no server prefs store (schema freeze); Apple UserDefaults; Windows `ShellView.Opening.cs`; Android `data/NavMemory.kt` |
| Notes reopens the last notebook / section / page; relaunch reopens the last main area | ○ ✓ | ○ ✓ | ○ ✓ | ○ ✓ | ○ ✓ | ● | Devon 2026-12-09; Notes pressed while on Notes still goes to the overview (Android) |
| Each notebook reopens its last page; Settings "When opening a notebook: Last page / Notebook overview / First page" (per device) | ○ ✓ | ○ ✓ | ○ ✓ | ○ ✓ | ○ ✓ | ● | Devon 2026-12-09 (`sidebarState.ts`, Settings › Opening); Android: Settings › Appearance |
| Recurrence (every N days/weeks on days, monthly by date or nth weekday, last, until, count, after completion) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `RecurrencePicker.tsx`; same task moves to next date |
| Print task view (⌘P) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | native: Tasks ribbon Print and Mac Cmd-P give a text PDF of the open tasks in Today, My Tasks, Upcoming, All tasks (not Team, not Completed); no iPhone ribbon |
| Tags: create, rename, colour, delete | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `Labels.tsx`, `/tags` |
| Tag editor in Settings → Workspaces → Tags: list with task counts, New tag (members), rename / recolour / delete (owners, admins), duplicate check, delete confirm with count | ○ ✓ | ○ ✓ | ○ ✓ | ○ | ○ | ● | Web PR #377, spec `docs/design/tag-editor.md`. Apple `WorkspaceSettings.swift` + `TagEditor.swift`, Windows `SettingsView.Workspace.cs` + `Text/TagEditorRules.cs` (Linux shares it); core `tag_editor.rs`; Android not done. Compiled + unit tests only (2026-12-16); needs the server's `taskCount` (web #377) for the counts |
| Teams and subteams, members | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `TeamsSettings.tsx`, `/teams` |
| Tasks offline: read-only | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | native target M7: editable offline |

## 7. Reminders and notifications

| Feature | iPad | iPhone | Mac | Windows | Android | Web | Notes |
|---|---|---|---|---|---|---|---|
| Reminders: fixed time or N minutes before; default time for date-only tasks | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `ReminderPicker.tsx`, `/tasks/:id/reminders`; Android (b5-system): half, local alarms for reminders set elsewhere; no push or server snooze |
| Push reminders with snooze actions (10 min, 1 h, tomorrow) | ● ✓ | ● ✓ | ◐ | ◐ ✗ | ● | ● | iOS APNs, Android FCM (`SnoozeReceiver`), web push; desktop *(verify: webview notifications)*; Windows left18: WNS channel through the Windows App SDK, registered every launch, unregistered on sign-out and deletion, snooze and open from the toast (compiled only; off until the Entra object id is set and Microsoft maps the PFN); Windows deferred by Devon decision 2026-12-06: WNS code is built and wired, needs the Microsoft PFN link and server credentials, parked |
| Local notifications | ● | ● | ○ | ○ ✓ | ● ✓ | — | `@capacitor/local-notifications`; Windows left20: scheduled toasts for task reminders (ReminderToasts, built in left14/left18), beyond today's Tauri app; Android (b5-system): AlarmManager, Snooze 10 min / 1 hour / Tomorrow |
| App icon badge: due today | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ○ | Mac Dock badge; Windows tray count and, in the packaged app, the taskbar badge (left21); Android (b5-system): quiet Due-today notification carries the count |
| Notification inbox (bell): mentions, replies, assignments; read / read all | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `NotificationBell.tsx`, `/notifications`; 2.0 pass: v1.5.65 Catch up tab is in Apple and Windows; v1.5.67 clearing (read hidden, × per row, Show read / Hide read): Windows since `de4f71a5`, Apple not yet (section 17, blocker) |
| Settings → Notifications: time zone, default reminder time, email reminders, daily digest, quiet hours per workspace, calendar feed link, test notification | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `NotificationSettingsPanel.tsx` |
| Activity feed (workspace) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `ActivityFeed.tsx`, `/workspaces/:id/activity` |

## 8. Comments and mentions

| Feature | iPad | iPhone | Mac | Windows | Android | Web | Notes |
|---|---|---|---|---|---|---|---|
| Comment on selected text (thread anchored in the doc) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `collabComments.ts` |
| Comments panel: reply, edit, delete, resolve, reopen | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `collabCommentsPanel.tsx`, `/comment-threads` |
| @mentions in comments (and pages) with notifications | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `collabMentions.ts` |

## 9. Workspace, members and roles

| Feature | iPad | iPhone | Mac | Windows | Android | Web | Notes |
|---|---|---|---|---|---|---|---|
| Workspace settings: General, Members, Teams, Tags, Activity, Trash | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | separate from personal settings (v0.4.10) |
| Rename / delete workspace (owner) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | |
| Invite by email; copy, resend, revoke pending invites; invite link shown | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `MembersPanel.tsx`, `InvitePage.tsx` |
| Roles: owner, admin, member, viewer; change role, remove member | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | |
| Access changes take effect immediately (open pages too) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | server-driven; Android (b5-accounts): half, role change and removal re-read the list; open page shows no access |
| Admin stats (server admins) | ○ ✓ | ○ ✓ | ○ ✓ | ○ ✓ | ○ ✓ | ● | `/admin/me`, `/admin/stats` *(verify where shown)* |

## 10. Search

| Feature | iPad | iPhone | Mac | Windows | Android | Web | Notes |
|---|---|---|---|---|---|---|---|
| Search page titles, text, tasks (best first) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `GET /workspaces/:id/search`; phone Search tab |

## 11. Locked pages

| Feature | iPad | iPhone | Mac | Windows | Android | Web | Notes |
|---|---|---|---|---|---|---|---|
| Lock / unlock a private page (locked, not encrypted) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `LockedNotes.tsx`, `/pages/:id/lock`; Android (b4-tree): lock, remove lock, unlock from the tree menu; opening a locked page is not built |
| One password unlocks all locked pages on the device; keepalive / auto-lock | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `/locked-notes/unlock`, `/keepalive`; Android (b5-accounts): half, view only, keepalive and lock on background; no editing, no biometrics |
| Face ID / Touch ID / fingerprint unlock (device registration) | ● ✓ | ● ✓ | ○ ✓ | ○ ✗ | ● ✓ | ○ | `/locked-notes/devices`; Face ID untested on device; Mac (left18, native only): "Use Touch ID for locked notes" in Settings > Security and a Touch ID button on the locked-page prompt; the device secret sits in the data protection keychain behind .biometryCurrentSet Android (android-gaps): Settings > Security switch "Unlock with fingerprint" and "Use fingerprint" on the lock screen (BiometricPrompt behind a fake-able `BiometricCheck`; JVM-tested, not tried on a device).; Windows ✗ (Devon, 2026-12-06): not built, Windows Hello unlock is skipped |
| Settings → Security → Locked notes: create / change password, biometrics on/off, reset with sign-in password + code | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | reset by emailed code and the biometric devices list built (round 39); Android: password create / change and reset only, biometrics on/off not done |
| App lock with Face ID / fingerprint | ● ✓ | ● ✓ | ○ ✓ | ○ ✗ | ● ✓ | ○ | `AppLockSettings.tsx`, ⌘K → Lock app; Mac (left18, native only, beyond today's Tauri app): Settings > Security > This device "Lock with Touch ID" (LocalAuthentication, Touch ID or the Mac password); asks at launch, locks at once on sleep / screen lock / user switch, and after the app was hidden over a minute Android (android-gaps): palette commands and a Settings > Security > This device switch; Windows ✗ (Devon, 2026-12-06): not built, no app lock with Windows Hello |

## 12. Offline and caching

| Feature | iPad | iPhone | Mac | Windows | Android | Web | Notes |
|---|---|---|---|---|---|---|---|
| Opens offline from a cold start | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | bundled web app; service worker on web |
| Opened pages editable offline, sync on reconnect | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `pageCache.ts`, `offlineCache.ts`; Android (offline-android): tree and task changes queue offline and send on reconnect, pages made offline stay editable (CI only); Apple (offline-apple): built, CI-compiled; core M7 sync, stored copy seeded by the app, pages made offline open after their first sync; Windows (offline-windows): OpenLivePage + stored copy, 45 s sync timer, queued tree writes (CI only) |
| Tree and tasks cached for offline reading | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `store/cache.ts` |

## 13. Import and export

| Feature | iPad | iPhone | Mac | Windows | Android | Web | Notes |
|---|---|---|---|---|---|---|---|
| Export workspace (.zip: Markdown, tasks, attachments, templates, backup) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | owners/admins, 6/hour; native (left14): Settings > Workspace > Backup and import, core `exportWorkspace`, share sheet or save panel; Windows (left16): Settings > Workspace > General > Workspace data, core `exportWorkspace` |
| Import from export → new workspace | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | 100 MB, 3/hour; native (left14): same card, `fileImporter` for a .zip, core `importWorkspace`, then the new workspace opens; Windows (left16): same card, file picker for a .zip, core `importWorkspace`, then the new workspace opens |
| Import from OneNote (Microsoft sign-in, pick notebooks, progress, cancel) | ◐ ✓ | ◐ ✓ | ◐ ✓ | ◐ ✓ | ◐ ✓ | ● | "start it from the web app": sign-in finishes in the browser; Apple (left18): Notes ribbon Import > "From OneNote…" opens the web workspace settings (the importer) in the browser, iPad and Mac; the iPhone has no ribbon, so no entry point there; Windows (2026-12-06): the web link-out is the design (Devon); Notes ribbon Import > "From OneNote…" opens the same web importer link as Settings (workspace settings in the browser); built, CI-verified only by compile and the existing UI tests (no FlaUI test clicks it, it launches the browser); iPhone (2026-12-06, rewrite/iphone-gaps): "Import from OneNote…" in Settings > Workspace, the notebook menu and the page menu, opens the web importer in the browser; compiled, CI green, not tried on a device
| Import Markdown files (page menu; Notes ribbon Import) | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ○ ✓ | ● | core `importMarkdownFile` per file, one new box under the others, the first file's `# Title` names an untitled page, toast "Imported <file>"; Windows (left19): file picker for .md, .markdown, .txt (several); Apple (left17/left18): page menu "Import Markdown…" (iPad, iPhone, Mac) and the Notes ribbon Import > "Markdown files…" (iPad, Mac: pick, new untitled page, open, import) |

## 14. Connected apps (AI connector)

| Feature | iPad | iPhone | Mac | Windows | Android | Web | Notes |
|---|---|---|---|---|---|---|---|
| OAuth consent page for AI apps | — | — | — | — | — | ● | `OAuthConsent.tsx`, `server/oauth` |
| Settings → Connected apps: list, revoke | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● ✓ | ● | `ConnectedApps.tsx` |
| MCP connector at `/mcp` | — | — | — | — | — | — | server only; unchanged by the rewrite |

## 15. Platform integrations

| Feature | iPad | iPhone | Mac | Windows | Android | Web | Notes |
|---|---|---|---|---|---|---|---|
| Share sheet / share target: Add as task, Save as note (Inbox section) | ● ✓ | ● ✓ | ○ | ○ ✓ | ● ✓ | ○ | iOS ShareExtension + App Group `group.com.devswartz.notivelo`; Android SEND intent; Windows: built in left21, pulled (its UI tests failed twice in CI), see windows.md; Windows (left22): retry built and green in CI (run 46738886793); Android (b5-system): ACTION_SEND text, Add as task / Save as note |
| Home-screen Today widget | ● ✓ | ● ✓ | ○ | ○ ✗ | ● ✓ | — | iOS TodayWidget (WidgetKit), Android `TodayWidgetProvider`; Android (b5-system): RemoteViews TodayWidget; Windows ✗ (Devon, 2026-12-06): not built, no Windows Today widget
| Haptics | ● ✓ | ● ✓ | — | — | ● | — | native: haptic on task toggles in the task sheet and on a page's task circle (round 35); circle hit area unverified on device |
| Keyboard-aware layout | ● ✓ | ● ✓ | — | — | ● | ◐ | `keyboardInset.ts` |
| Menu bar / tray icon with due-today count and quick actions | — | — | ● ✓ | ● ✓ | — | — | `tray.rs` |
| Close window keeps app running in tray | — | — | ● ✓ | ● ✓ | — | — | `MacAppDelegate` keeps running; compiled only, round 37 |
| Global quick capture ⌥⌘N / Ctrl+Alt+N (task or note, Tab switches) | — | — | ● ✓ | ● ✓ | — | — | `quick.rs` |
| App menu shortcuts (⌘N, ⇧⌘T, ⌘1–8, ⌘,) | — | — | ● ✓ | ● ✓ | — | — | `menu.rs` |
| Self-updater (asks before restart) | — | — | ◐ ✓ | ◐ ✓ | — | — | direct-download Mac only; Mac App Store build updates via the store; Windows left18: direct-download build only (not the Store package): feed latest.json, minisign check with the Tauri key, runs the installer (compiled only; needs native feed entries); Mac App Store build updates via the store; native (left16, compiled only): reads the Tauri `latest.json` feed, verifies the minisign signature with the Tauri updater key, swaps the app; inactive in store builds and in builds not signed by a team; the native direct-download build and its published `.app.tar.gz` do not exist yet |
| Native window theme | — | — | ● ✓ | ● ✓ | — | — | `theme.rs` |
| Install as PWA | — | — | — | — | — | ● | |
| Universal links / app links for `/w/…` | ● ✓ | ● ✓ | ○ | ● ✓ | ● | — | associated domains app.notiveloapp.com, staging; Windows left18: uap3:AppUriHandler for app and staging hosts, /w/... routed like notivelo:// (compiled only; server file needs the package family name) |

## 16. Store and compliance (Apple)

| Item | Notes |
|---|---|
| Bundle ID `com.devswartz.notivelo` (iOS and Mac App Store) | same App Store Connect records; native builds go to TestFlight as **1.99.x** until Devon approves a release |
| Entitlements today (iOS) | push (`aps-environment`), associated domains, App Group `group.com.devswartz.notivelo` (app, ShareExtension, TodayWidget) |
| Extensions today (iOS) | `com.devswartz.notivelo.ShareExtension`, `com.devswartz.notivelo.TodayWidget` |
| Privacy manifest | `apps/mobile/ios/App/App/PrivacyInfo.xcprivacy`; App Store privacy answers in `docs/app-store-privacy.md` |
| Account deletion in app, sign-up/sign-in, export compliance (`ITSAppUsesNonExemptEncryption`) | must carry over |

## 17. Web features since the fork (v1.5.14–v1.5.67): the 2.0 pass

Checked 2026-12-09 in the code (Apple: `apps/apple/Sources`, one code base for iPad, iPhone and Mac unless said; Windows: `apps/windows/Notivelo.Windows`). **B** = blocker for 2.0, **A** = accepted gap, **—** = no gap. Server-only changes (Postgres, OIDC groundwork, search parity, bell access rules, completing a task completes its subtasks, admin client stats) need nothing in the apps. Flow (v1.5.15–v1.5.24) stays web only (accepted: "on the web" in the notes).

| Feature (web version) | Apple | Windows | 2.0 | Notes |
|---|---|---|---|---|
| Clear notifications: For you hides read, × per row, Mark all read, Show read (N) / Hide read (v1.5.67) | ◐ | ● | **B** Apple | Apple has Mark all read and mark-read-on-open only; For you lists read ones, no ×, no Show/Hide read (`Inbox.swift`; only the strings are in so far). Windows: done in `de4f71a5` (`rewrite/windows-clear-notifs`, `Views/Inbox.cs`), merged while this pass ran |
| Catch up: tabs, feed, mark read, Follow ▸, 8 h return summary, Settings → Notifications → Catch up, page seen (v1.5.65) | ● | ● | — | `CatchUp.swift`, `CatchUpPanel.swift`; `Views/CatchUp.cs`, `SettingsView.CatchUp.cs`; core `catchUp*` |
| Manual task order: grip, Alt/Option+↑/↓, Move up/down, Sort Manual, saved in the view / on the device (v1.5.66) | ● | ◐ | **A** | Apple `TaskOrder.swift` (Team too); Windows `TasksView.Order.cs`, not on Team (`CanOrder`) |
| "Manage workspaces…" in the notebook dropdown (v1.5.66) | ● | ● | — | |
| Task rows act in place (v1.5.64) | ● | ● | — | `TaskRowInline.swift`; `TasksView.Inline.cs` |
| Select tasks (sticky mode) on the Tasks screen (v1.5.64) | ● | ● | — | `Bulk.startSelectMode`; `TaskBulkBar.cs` |
| Reopen where you left off; Settings → Opening (v1.5.64) | ● | ● | — | per device (UserDefaults / local settings), as the web |
| Missed-mention notice; push for @mentions opens the page / thread (v1.5.49) | ◐ | ● | **A** | Apple: notice built (`catchUpReturnSummary`); a mention push opens the page, not the comment thread (`DeepLink.parse`). Windows WNS needs the Store identity (row in §7) |
| Settings → About → Third-party notices (v1.5.47) | ○ | ● | **B** Apple | Apple bundles `third-party-notices.json` (scripts/notices.mjs) but no screen shows it (strings exist in `L10n`); open-source licences need the notices shown. Windows `Views/ThirdPartyNotices.cs` |
| Today / Upcoming / My Tasks each show their own tasks (Upcoming 14 days + day strip; My Tasks by workspace › notebook › page, Standalone; Me locked) (v1.5.45, v1.5.30) | ● | ◐ | **B** Windows | Windows: Upcoming is the next **7** days with no strip (`CoreNotesSource.cs` `AddDays(7)`), My Tasks grouped Overdue / Today / Later / No date, no locked Me chip. Today and "only days with tasks" match. Apple folded groups not remembered (A) |
| Tab picks in / [[ @ menus; Tab / Shift+Tab / Backspace at a task's start (v1.5.44) | ● | ● | — | core `nv-editor` `keymap.rs`, `tasks.rs` |
| PDF printouts: shown on the page under boxes and ink (v1.5.39) | ● | ○ | **B** Windows | Apple `PrintoutLayer.swift` (iPad/Mac on the canvas, iPhone stacked). Windows draws printouts only when printing (`CoreNotesSource.Print.cs`): on screen a signed form shows the ink and text boxes over blank space |
| PDF printouts: Insert PDF (ribbon, /PDF printout, drop, paste), Import → PDF…, unlock / move / remove; Settings → Printing → Page titles (v1.5.39, v1.5.42) | ◐ | ○ | **A** | Apple (mac-audit-rest, compiled only): Import PDF… in the page and section menus makes a page with the PDF as a printout (PDFKit render, core `LivePage.insert_printout`); the ribbon/slash/drop/paste inserts, unlock, move and remove are not wired yet (core has `insert_printout`, `move_printout`, `remove_printout`, `set_printout_locked`). Windows: none yet. Apple's chip opens the original; Export as PDF includes printouts on both |
| Request access to a notebook; owner approves View / Edit / Manage or declines (v1.5.40) | ○ | ○ | **A** | no core call; Windows says "Ask {owner} to share it". Ask and approve on the web |
| Workspace icons and colour; notebooks drawn as binders (v1.5.40) | ○ | ○ | **A** | core `Workspace` has no icon / colour field; letter tiles. Look only |
| Workspace order: drag, Move up/down; kept with the account (v1.5.36, v1.5.40) | ○ | ○ | **A** | apps show the server's order; reorder on the web |
| Notes Task menu (arrow beside Task) (v1.5.37) | ● | ● | — | `TaskMenu.swift`; `PageView.TaskMenu.cs` |
| Task model: cut / copy / paste tasks, picked lines + bar, Break free / Place on page, fold of undated subtasks (v1.5.34) | ● | ● | — | rows 163–168 |
| Task model: "↳ 1/3" subtask count on a task line (checklists "☑ 2/5") (v1.5.34) | ○ | ○ | **A** | both draw only the checklist count; subtasks show under the task |
| Tasks ribbon Clipboard / Place group (Paste, Cut, Copy, Copy link, Move to page, Detach, Workspace, Make subtask of…, Promote) (v1.5.34) | ◐ | ○ | **A** | Apple has all but Workspace (`Ribbon.swift`); Windows has the keys, the line menu and the bulk bar, not the ribbon group |
| Tasks filter bar (workspace chips, search, Me, chips, + Filter, "9 of 21 · Reset") and ribbon View group (Group, Sort, Completed, Compact) (v1.5.31) | ● | ◐ | **B** Windows | Windows: chips, search and Clear are there; filters only in ribbon menus, no Completed toggle (Completed section only in All), no Me / Reset buttons, no Compact. Blocker part: the Completed toggle and Reset; Compact and "+ Filter" chips are A |
| Saved view "modified" with Save / Reset / Save as new (v1.5.31) | ● | ○ | **B** Windows | Windows can save a new view but not update or reset one it changed (`ViewChip`) |
| Team = All tasks by person with open / overdue / done numbers; Today progress line + 7 days (v1.5.31) | ● | ● | — | |
| Group header select box, Shift+G, Shift+↑/↓ (v1.5.31) | ● | ◐ | **A** | Windows has Shift+↑/↓ only |
| Saved views reorder (drag, Move up/down) (v1.5.30) | ○ | ○ | **A** | `updateTaskView` position never set; order follows the server (reorder on the web shows everywhere) |
| One link editor for web and page links (Cmd/Ctrl+K) (v1.5.29) | ◐ | ◐ | **A** | both: Text + Address only; page links through `[[` and "Link to page" |
| Line drag drops where you point (v1.5.28) | ● | ● | — | row 125 |
| Subsections show once, in the section tree; the page list has only the section's own pages (reverses v1.5.27, Devon 2026-12-14) | ● | ● | — | branch `rewrite/sidebar-subsections-once`: the pages panel (iPad, Mac, Windows, Android tablet) and the phone section screens (iPhone, Android) no longer list subsections' pages; phones keep the subsection rows that drill in |
| Deleted tasks go to Trash; Trash lists tasks, Restore (v1.5.26) | ◐ | ◐ | **B** both | delete goes to Trash (server) with Undo on both, but neither Trash lists tasks, so a task deleted earlier can't be restored in the app; Windows' task sheet still says "deleted for good" (`TaskSheet.cs`) |
| Deleting a page with open tasks offers "keep them in your task list" (v1.5.26) | ○ | ○ | **A** | Apple says afterwards "Its N tasks stay" |
| Unified workspaces: grouped notebook list, Share (person / Team / Everyone, View / Edit / Manage), take over, Settings → Workspaces, default workspace (v1.5.25) | ● | ● | — | rows 50–55 |
| Unified workspaces: invites that include Teams and notebooks; iPhone Notes home grouped by workspace; Windows task sheet audience | ◐ | ◐ | **A** | Apple invites are email + role; iPhone home is a flat list (the drawer is grouped); Windows sets audience on create only |
| Ink on pages (web: printout pages, or the flag) | ● | ● | — | R7: shown on iPad, Mac, Windows; not on phones, as the web; saves keep it (row 139) |

Core note (rewrite/core-engine): Markdown import and one-step cross-box block moves are available in the core (`docs/rewrite/status/notes/core-engine-left.md`); the apps tick the rows.
