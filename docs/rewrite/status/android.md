# android stream status

Progress, requests and handover for the **android** workstream (`apps/android-native/`, `.github/workflows/android-native.yml`). `apps/mobile/android` is today's Capacitor app and is not touched.

## Now

- **Merged `rewrite/android-b5-system` into rewrite/native (2026-12-02)**: tasks cached for offline reading and shown at once, local task reminders (AlarmManager, Snooze 10 min / 1 hour / Tomorrow), home-screen Today widget, due-today badge (quiet notification), share target (Add as task / Save as note). Full CI run 46814931870 green. Not tried on a device (alarm timing under Doze, launcher badge, widget). Details in `status/notes/android-b5-system.md`.

- **Merged `rewrite/android-b5-accounts` into rewrite/native (2026-12-02)**: Create account, Check your email (Resend, I've verified), Forgot password (browser hand-off), release lock / hidden Change server, error reporting (crashes), roles and remove member, Join with invite link (paste), Shared with me, locked-page gate (view only, keepalive). Merge commit 902ad9db, no conflicts. Full CI run 46813436331 green (build, JVM tests, shots, emulator tests); nothing run on a device. PARITY Android column ticked on 12 rows (Create account, Email confirmation, Forgot / reset (half), Release lock, Invite link (half), Create workspace, Error reporting (half), Shared with me, Rename / delete workspace, Roles, Access changes (half), One password (half)). Not done: in-app forgot form (needs core call), invite deep links, editing locked pages, biometrics. Details: `docs/rewrite/status/notes/android-b5-accounts.md`.

- **Merged `rewrite/android-b4-tree` into rewrite/native (2026-12-02)**: create notebook / section / subsection / page, row menus (Notebook, Section, Page options), rename, duplicate, Move / Copy dialog, delete to Trash, Favourites and Recent, page Share dialog (people, link), Version history, lock from the tree, Markdown export, Save as template, per-section default template, notebook colour and Make private / Share with workspace. Merge commit d98cd57f (one conflict, AppState, kept both; Backend then had duplicate `pageVersions` / `restoreVersion` from b4-editor, b4-tree's copies dropped). Full CI run 46805695266 green (build, JVM tests, shots, emulator tests; the first run 46804314966 failed on those duplicates); nothing run on a device. PARITY Android column ticked on 14 rows (Favourites and Recent, Create notebook, Create section, Create page, Rename, Drag to reorder (half: Move dialog only), Move dialog / copy, Notebook shared vs private (half: no Share with people), Delete to Trash, Share a page, Share link, Save as template, Default template per section, Lock / unlock a private page); now 104 done, 38 not done. Parity left by blocker class: buildable, no new core call: tree drag gesture, notebook Share with people, Copy link / Print / Sort on page rows, version preview, template rename / delete and New page from the section default, page top bar Share and `...` buttons (editor files), opening a locked page, Trash banner with Restore, section / page swipe actions; needs a renderer: PDF export, Print; needs Devon or the platform: push notifications, invite and share-target links, biometrics, assetlinks for app links; needs core: presence avatars and remote carets, offline live page, callout emoji and table cell position on `ViewLine`. Details: `docs/rewrite/status/notes/android-b4-tree.md`.

- **Merged `rewrite/android-b4-editor` into rewrite/native (2026-12-02)**: task lines in pages (tick, type the title), comments panel with @mentions, Tasks on this page, spellcheck, `[[` create, phone table tools, version history, Markdown export, code highlighting, block drag, outline rail, merged table cells. Merge commit 411a09e4, no conflicts. Full CI run 46802693232 green (build, JVM tests, shots, emulator tests); nothing run on a device. PARITY Android column ticked on 12 rows (Task in a note, Insert task, Deleting a task line, Tasks on this page, Comment on selected text, Comments panel, @mentions, Spellcheck, Page links, Version history, Export page (half: Markdown only), Drag handle (half: tablets)), Outline ticked on tablets (the cell stays ○, the web hides it on phones), Tables now full; now 90 done, 52 not done. Still half or open: callout emoji, per-block code language, phone block drag, picks as hardware-keyboard multi-select (cell is —), PDF export. Details: `docs/rewrite/status/notes/android-b4-editor.md`.

- **Merged `rewrite/android-b4-shell` into rewrite/native (2026-12-01)**: command palette with the web's commands, shortcuts overlay and hardware keys (Ctrl+K, Ctrl+/, Ctrl+\, Ctrl+F1, F6), resizable sidebar, deep links, offline cold start with cached data, collapsible ribbon, app lock (palette commands). Merge of a branch based on the current native tip, no conflicts. Full CI run 46799732355 green on the branch head (build, JVM tests, shots, emulator tests); nothing run on a device. PARITY Android column ticked on 8 rows (Resize sidebar, Command palette, F6 (half), Offline pill (half), Deep links (half), App lock (half), Opens offline from a cold start, OneNote ribbon collapse (half)); Keyboard shortcut overlay stays half with a note; now 78 done, 64 not done. Not done: presence avatars and remote carets, invite and share-target links, Settings > Security > This device row, push notifications. Details: `docs/rewrite/status/notes/android-b4-shell.md`.

- **Merged `rewrite/android-b3-editor` into rewrite/native (2026-12-02)**: link editor, ribbon formatting (marks, colours, lists, insert), table tools and code language, box selection and clipboard (menus and hardware keys), page title and icon, templates on an empty page, page colour and rule lines, backlinks, image resize. Merge commit 13b846d3 (conflicts only in Icons.kt and lucide-to-vector.py, kept both). Full CI run 46790567922 green (build, JVM tests, shots, emulator tests); nothing run on a device. PARITY Android column ticked on 13 rows (Page icon, Select boxes / clipboard (half), Page title, Marks, Links, Tables (half: no phone table tools), Callout/toggle/quote/code/divider (half: no callout emoji), Images, Backlinks, Page colour, Rule lines, Start with a template, `{date}`/`{time}`); now 70 done, 72 not done. Parity left: phone table tools, callout emoji, per-block code language on all headers, system clipboard for boxes, template save/rename/delete, full-size image viewer. Details: `docs/rewrite/status/notes/android-b3-editor.md`.

- **Merged `rewrite/android-b3-settings` into rewrite/native (2026-12-02)**: Settings (Appearance, Profile, Notifications, Connected apps, Keyboard shortcuts, Security > Locked notes, About, feedback), notification inbox, workspace settings (General, Teams, Tags, Activity, Trash, Backup and import), New workspace. Merge commit ab7bd51b (conflicts only in AppState and Backend, kept both sides). Full CI run 46788821495 green (build, JVM tests, shots, emulator tests); nothing run on a device. PARITY Android column ticked on 19 rows (Change password, Delete account, Export my data, Privacy/Terms/Support links, Keyboard shortcuts (still half), Themes, Accent colour, Send feedback, Trash, Tags, Teams, Notification inbox, Settings Notifications, Activity feed, Workspace settings, Locked notes password (biometrics not done), Export workspace, Import from export, Connected apps). Details: `docs/rewrite/status/notes/android-b3-settings.md`.

- **Merged `rewrite/android-b3-calendar` into rewrite/native (2026-12-01)**: calendar (month / week, drag to reschedule), task filters / sort / group, saved views, team view, bulk select, swipe actions, Undo toasts, print task view, reminders and new tags. Full CI run 46786595750 green on 7968bca7 (build, JVM tests, shots, emulator tests); nothing run on a device. PARITY Android column ticked on 10 rows (Swipe, Toasts with Undo, Task detail, Views, Calendar, Filters, Saved views, Bulk, Inline rename / complete with Undo, Print task view); Quick add was already ticked. What was built, what is not and the risks: `docs/rewrite/status/notes/android-b3-calendar.md`.
- **android-b2 (2026-12-02, branch `rewrite/android-b2`, from `rewrite/android-b1`; not merged into rewrite/native)**: the unfinished work of four sub-builders, rescued and integrated. Nothing was run on a device or an emulator by me; no local JDK / built core on this PC, so checks are CI only.
  - **Built** (merged, builds, JVM tests green on the build-only push): (1) floating formatting bar for the edited box (`edit/FormatBar.kt`, `FloatingBarTest`; bold/italic/etc, colour menus, placed by the box view); (2) search palette (`ui/Search.kt`, `SearchModel.kt`, `SearchTest`; phone sheet and tab, tablet modal) plus `CalendarModel.kt` (model only, no screen); (3) Settings with Profile (name, avatar colour) and About (`ui/settings/`, `SettingsState`, `SettingsTest`), reachable from the drawer's user row and the tablet account menu; (4) workspace Members screen (people, invite by email, resend, revoke; `ui/workspace/`, `MemberRules`, `MembersTest`), reachable from the workspace menu. Overlaps in AppState / AppViewModel / Icons / Root / TabletShell / Shots / lucide-to-vector.py resolved by keeping both; `settings` and `membersScreen` are mutually exclusive and both clear on navigation.
  - **Not done**: the floating bar's Link button is a no-op (`onLink = { }`, no link editor); tablet ribbon formatting buttons; calendar screen; other Settings sections; command palette commands (search only); look shots for the new screens not compared with the references yet; the 4 new screens have no emulator test.
  - **Risks**: nothing has been seen on a screen; the shots rendered in the full CI run but were not compared with the references; sub-builder code was written without a local build, so look differences are likely.
  - **Pulled**: nothing.
  - **Rescue branches (on origin)**: `rescue/editor-format`, `rescue/settings-ui`, `rescue/workspace-members`, `rescue/search-calendar`.
  - **CI**: build-only run 46777830683 green (build + JVM tests); full run (look shots + 16 emulator tests, started by hand because a docs-only push does not trigger) 46778957472 green.
- Images, attachments, ink editing and the PARITY audit (branch `rewrite/android-media`, cut from `rewrite/native` 562c7da, not merged; **android pauses**): CI run 45422902949 green at b3d6c0c ("android app" and "emulator UI tests"; the later commits are docs only). Android column ticked in PARITY.md: 24 of 142 rows, 118 left (see Parity left). Nothing has run on a device.
- Steps A-C and the emulator UI tests are merged (b2780d2) and described under Done.

## Done

- **Project** `apps/android-native/`: Kotlin DSL, version catalog, wrapper (Gradle 8.10.2), app id `com.notivelo.app.native` (debug `.debug`), minSdk 26, target/compile 35, Compose (BOM 2024.12.01) with Material3 only as a base; every colour, size and type is custom (`look/Palette.kt`, `look/Theme.kt` = tokens from LOOK.md). AGP 8.7.3 / Kotlin 2.0.21 are pinned because the core module (`crates/nv-core/kotlin/NotiveloCore/build.gradle.kts`) pins them and a module in the same build must match; newer needs the core module bumped too.
- **Core**: `settings.gradle.kts` includes `target/android/NotiveloCore` (built by `crates/nv-core/build-android.sh`, never committed). `NotiveloCore.init(this)` in `NotiveloApp.onCreate`; calls run on `Dispatchers.IO` (`AppViewModel`), results go to a `StateFlow<AppState>`. ABIs: arm64-v8a and x86_64 only (`NV_ABIS` in CI, `abiFilters`).
- **Session**: sign-in (server defaults to `https://app.notiveloapp.com`; long-press the app name on the sign-in card shows a server field), refresh token in EncryptedSharedPreferences (`data/SessionStore.kt`), restored at launch (cached workspaces/tree first, then the server), rotated token stored again, sign out (core clears its store). Offline at launch keeps the token and shows an error on the sign-in screen.
- **Shell**: phone (<= 760 dp): top bar, tab bar, FAB, drawer with workspace switcher, notebook picker, sections tree, user row; Notes drill-down notebooks, notebook, section, page. Tablet (>= 761 dp): Notes ribbon, rail, sidebar (open from 900 dp), overview / empty section / page. Pages open a placeholder; Tasks, Calendar, Search, notifications, row menus and every write show "... is not in the native preview yet."
- **Look scenes**: `look/LookData.kt` (in-memory data of docs/rewrite/look/seed.ts), `LookRoot(state)`; a debug build opens one with `--es lookState <name>`. Paparazzi tests `app/src/test/kotlin/.../look/Shots.kt` (JVM, no emulator) render them at 390x844 @2x and 820x1180, 1180x820 @1x. CI: `recordPaparazziDebug -Pshots`, `scripts/collect-shots.py` names them like the references, `docs/rewrite/look/side-by-side.py` makes pairs. Artifacts: `notivelo-android-debug`, `android-shots`, `android-side-by-side`. No goldens committed.
- **Icons**: `scripts/lucide-to-vector.py` turns the Lucide SVGs in `docs/rewrite/look/icons/` into vector drawables (only the ones listed in the script).
- **Tests** (JVM): `TreeIndexTest` (ordering as web/Apple), `AppViewModelTest` (restore, rejected/offline token, sign-in errors, workspace switch and memory, navigation, sign out), `RelativeTimeTest`. Screenshot tests only run with `-Pshots`.

### Step B

- **Tasks** (`ui/tasks/`, `data/TaskModel.kt`): `TaskBuckets` is the Apple app's `TaskBuckets` (Today = mine, due today or earlier; Upcoming = due within 14 days, Mine or Everyone; My Tasks; All; groups Overdue / Today / Tomorrow / weekday / date / No date, sorted by date then priority; the sidebar's Upcoming count is tomorrow to 14 days). Rows, stats card, empty states, detail sheet (phone bottom sheet, tablet 480 dp side sheet). Tasks come from `Core.tasks`; the tick is `Core.setTaskDone`, shown at once and put back with a toast if the call fails (`AppViewModel.toggleTask`). Phone: Tasks tab, the drawer shows the Tasks panel on that tab. Tablet: rail, Tasks panel in the sidebar, Tasks ribbon.
- **Pages** (`ui/page/`): `AppViewModel` opens a page with `Core.openLivePage` while it is the chosen one (a core-thread listener posts to the main scope; `PageView` holds `PageInfo`, ink outlines and the status), shows `cachedPageDocument` first, closes it on leaving. `PageLayout` (pure, tested) places boxes at 40 + x, 167.95 + y (wide boxes: visible width minus 80; higher z in front), phones stack them in reading order. `Blocks.kt` draws the core's `ContentNode` tree with Compose: paragraphs, headings, bullet / numbered (the core's `markers`) / check lists, task lines (title, ticks, priority, due, checklist count, notes with a guide), callouts, toggles, quotes, code, tables, images, file cards, mentions, page links, marks (bold, italic, underline, strike, code, link, text colour, highlight, comment anchors), CSS margin collapsing. Ink: `inkStrokes` + `inkOutline` path commands to a Compose `Path` (highlighters under the boxes, pens over). Rule lines and grid, page colours. A remote change calls the listener and redraws.
- **Ribbons** (`ui/tablet/Ribbons.kt`): note ribbon (disabled editing controls, enabled page colour, rule lines, print, outline, history dimmed), Tasks ribbon, Notes ribbon.
- **Look data**: `LookPages.kt` is generated by `scripts/corpus-to-kotlin.py` from the corpus `expected.json` (the same typed tree `readPage` returns; the JVM screenshot job has no host build of the core), `LookDemoPages.kt` has Weekly sync and Q4 roadmap, `LookData.tasks` the demo tasks. Icons: `lucide-to-vector.py` now covers the ribbon and task icons and a filled flag.
- **Emoji page icons** rendered as "..." because the big icon `Text` ellipsized (`maxLines = 1`); the icon text now never wraps or ellipsizes (emoji themselves rendered all along in smaller sizes).
- **Drawer swipe** (phone): a drag from the left 24 dp edge opens, a drag left on the drawer or scrim closes. It does not follow the finger (opens and closes at once after 48 dp).
- **Tests** (JVM): `TaskBucketsTest` (buckets, groups, counts, due words, tones), `PageLayoutTest` (box places, wide boxes, z order, icon shift, phone stacking, document pages), `AppViewModelTest` (tick and refusal, page open/close, task navigation).

### Step C (editing)

- **Box text view** (`ui/page/` editor files): tapping a box on a live page opens an `EditorSession` for it (`PageHandle.openEditor` -> `EditorSession.openLive`, held by `AppViewModel.startEditing/stopEditing`); a tap on empty canvas or leaving the page ends it. A custom `View` in `AndroidView` with an `InputConnection`: commitText (newline = Enter, tab = Tab), setComposingText / setComposingRegion / finishComposingText to the core's composition calls, deleteSurroundingText (UTF-16 and code points), setSelection, batch edits, text before/after/selected, extracted text, cursor anchors, context-menu and editor actions; `updateSelection` after every change, `restartInput` when the engine drops a composition. Hardware keys: Ctrl chords to `key()`, Ctrl+C/X/V through the system clipboard (HTML + plain), arrows / Home / End by the layout. Lines are drawn with Blocks.kt's metrics; caret, selection, drag handles, double-tap / long-press word select, floating Cut / Copy / Paste / Select all. Relayout on `text_revision`, repaint on `revision`.
- **Menus**: `/`, `[[`, `@` open as a non-focusable popup at the caret (slash highlight from the engine, page and people highlight in the view; names from the tree and `Core.members`); tap, arrows, Enter, Tab, Escape.
- **Boxes** (tablet): a tap on empty canvas creates a 360-wide box 12 above the tap (snapped to rule lines) and edits it; while editing, the web's frame with a drag bar (move) and width pill (resize), live while dragging, one `LivePage.moveBox/resizeBox` at drag end, clamped as the web (0..20000, widths 120..2400). An empty box is deleted when editing ends (never the page's default box). The first tap while editing only ends editing (Apple's behaviour). Phone: boxes stay stacked (as the web); an "Add a text box" row under the stack.
- **Page undo**: phone top bar, tablet ribbon, Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y and the text menu call `LivePage.undo/redo` (also while a box is edited), enabled from `canUndo/canRedo`.
- **Task writes**: title, details, assignee, team, tags, due date, time, priority, repeat presets, subtasks, delete (confirmed), quick add with the core parser (`parseQuickAdd`, `resolveMember`, `resolveTeam`, tags by name) from the FAB, Add task rows, the Tasks panel and ribbon. Team chip, tags and other people's avatars on rows; Team and Repeat rows in the detail (from `taskDetails`, `teams`, `tags`, `members`).
- **Tests** (JVM): `BoxInputTest` (22, IME mapping against a fake engine, emoji deletes), `SuggestionsTest`, `BoxGeomTest`, `TaskEditTest`, about 20 new `AppViewModelTest` cases. Shots: edit-caret, edit-selection, slash-menu, task-detail-edit (phone and tablet, light / dark / hybrid caret).
- **Not done**: floating formatting toolbar and the editor ribbon's formatting buttons; editing a task title inside a page (`focus_task_id`); tables edit as stacked cell lines; callout emoji always 💡 and the code header always "Plain text"; no collapsed-caret handle, stylus handwriting or scroll-above-keyboard; moving a box doesn't bring it to the front; reminders and new tags in the task detail; date / time / assignee pickers are dialogs with no shot.

### Emulator UI tests

- **Offline source** (`data/OfflineBackend.kt`): debug builds only (`FLAG_DEBUGGABLE`), `--es source offline` skips sign-in and opens a one-page workspace whose two boxes are real core `EditorSession`s over local documents (as Windows' `NOTIVELO_SOURCE=offline`). Core has no offline `LivePage`, so offline page undo is the last-edited box's undo. Test tags on boxes and the phone bar's undo/redo.
- **CI job** "emulator UI tests" in `android-native.yml`: `reactivecircus/android-emulator-runner` v2.35.0, API 34 x86_64 google_apis, pixel_6, KVM, AVD cache, hardware keyboard; builds the x86_64 core only; `scripts/run-ui-tests.sh` runs `connectedDebugAndroidTest`, hides ANR dialogs, pulls failure screenshots and logcat; artifact `android-ui-test-reports`. Took 12 runs to go green (emulator timing and Compose idling in the tests, not the app).
- **Tests** (`app/src/androidTest/.../BoxEditingTest`, 16, all passing): hardware keys (typing, Enter, Backspace, arrows, Ctrl+A/C/X/V, Ctrl+Z / Shift+Z / Y); the real view's `InputConnection` (commit, composition, composing region, delete-surrounding, sendKeyEvent, setSelection, context-menu cut/copy/paste); the `/` menu (tap Heading 1, filter + Enter, Down + Escape, the `- ` shortcut); long-press word select and tap caret placement; undo/redo from the bar buttons, including a structural undo; switching boxes. Assertions read the engine's view frame.
- **Fixed**: the hardware Space key never typed (`isPrintingKey` is false for Space).
- **Not covered**: soft keyboards (Gboard, Samsung), handle dragging, `[[` and `@`, box create / move / resize, task writes, tablet width, `LivePage` undo across text, ink and boxes (no offline LivePage). Diagnostic logging (`nvLog`, a `Log.i` in the `BoxEditor` factory) is still in `AppViewModel` / `BoxEditor`; remove it when next touching them.

### Images, attachments and ink

- **Images** (`media/`): fetched through the core's `downloadFile`, memory + disk cache, decoded off the main thread with EXIF rotation, sized as the web (own width, capped to the box), in both the static and the edited box view. A just-uploaded picture is cached at once.
- **Files**: file cards open through `downloadFile`, a FileProvider and `ACTION_VIEW`. Insert: system picker (`GetContent`) -> `uploadFile` -> `insertImage` / `insertFile` in the edited box, from the `/` menu, the tablet ribbon Insert and image paste.
- **Ink** (`ink/`): a Draw button (tablet ribbon, phone page bar) opens a pen bar: pen, highlighter, eraser, partial eraser, the web's colours and widths, "draw with finger". Stylus and mouse draw, the stylus eraser end erases whole strokes, a finger scrolls unless "draw with finger" is on. One `addInkStrokeFromSamples` / `eraseInk` per gesture with a live preview; the page re-reads after each write; page undo covers it.
- **Tests** (JVM): `MediaSizingTest`, `InkModelTest` (tool-type gating, samples), 4 `AppViewModelTest` cases (upload -> insert, file open, ink writes), `InkBarShots` (3 Paparazzi). The 16 emulator tests still pass. The leftover diagnostic logging from the UI-test round is removed.
- **Not done**: camera, full-size image view, image resize, ink settings kept between launches, pressure / smoothing in the live preview (the committed stroke has them), tilt. **Unverified on a device**: the picker, clipboard image paste, FileProvider open, stylus pressure and historical points.

## Look, per state (step B; CI run 45288154806, side-by-side artifact, two rounds of fixes)

| State | Status |
|---|---|
| iphone tasks-today, tasks-upcoming, tasks-my, tasks-all, empty-tasks-*, dark / hybrid tasks-today | Close: heading, stats card, group heads, rows (69 dp), meta chips, Add task, FAB, tab bar. Differs: no Staff team chip or tags, heading and stats a few dp off after round 1 (not re-checked on every list), font. Upcoming Mine/Everyone toggle and Add filter drawn as the Apple app does. |
| iphone task-detail | Close: sheet, head, title, property rows (46 dp pitch), details box, subtasks, footer. Differs: no Team and Repeat rows, no resize grip, text a little smaller. |
| iphone page-canvas-boxes, page-blocks, page-lists, page-tasks, page-meeting, page-roadmap, page-settings-and-ink (+ -2, dark, hybrid) | Close: header, box stacking, hairlines (after round 1: heading margins from the CSS, table margins not collapsed, task notes indent and guide). Differs: images are a placeholder, the toggle row and image rows a few dp off, page links underlined without the pill, comment anchors a little stronger, "Edited" times differ (look clock), `-2` scroll offsets are a guess (800 px) not matched to the references. |
| ipad-landscape / ipad-portrait page-* | Close: ribbon (Normal, B I U S ..., history), page bar with Saved, badge and Share, boxes at their places, overlap and z order, blank box off screen. Differs: sidebar shows RECENT and no highlighted section row while a page is open, outline bars at the top right missing, sidebar Team row missing. |
| ipad-* tasks-*, task-detail, empty-tasks-* | Close: Tasks ribbon, Tasks panel with counts (Upcoming 7 after round 1), content, side sheet 480 dp. Differs: Team row, team chip, 6 dp on the heading before round 1 (fixed, not re-checked). |
| dark / hybrid page and tasks states | Close; colours follow the palettes (Hybrid page is the light palette on #fcfcfa). |

## Differences from the references (known)

- Font: system sans (Roboto). LOOK.md's stack lists Roboto after SF Pro, Inter and Segoe UI, none of which ship on Android; the references are Segoe UI, so widths and glyph shapes differ a little.
- Step B: no "Add a text box" on tablet, "Add a task to this page" or "Linked from" under a page; images are a placeholder with the alt text (uploads need an authenticated fetch); the page outline bars at the top right are not drawn; ink strokes are not in the look shots (no host core to decode them) but are drawn from the core in the app; the page bar shows the page title over the workspace name when scrolled on the web, not here; a due time reads "09:30" where the web writes "9:30" and the recurrence icon is missing; the web's text is Segoe UI, ours the system sans.
- The phone drawer shows no open-task counts (the reference has none); the tablet tree does.
- Paparazzi caps snapshots at 1000 px high, so the iphone and ipad-portrait shots are scaled down (and the side-by-side scales them back up).
- Emoji page icons depend on the renderer's emoji font.
- Shadows (card, FAB, drawer) use Compose elevation shadows, not the CSS two-layer blur.
- Phone notebook screen and section page rows have no reference; they follow the section screen's style.
- No hover, drag-resize of the sidebar, ribbon collapse, Recent group contents, Favourites, row menus, search, notifications.

## Parity left (Android, audit 2026-12-01)

Audit of `docs/rewrite/PARITY.md` (Android column) against `apps/android-native` at `origin/rewrite/native` aee13c2 (docs only; no code touched). **24 rows are ticked ✓; 118 rows with an Android ● or ◐ are not.** Classes: **buildable** = in the app now with core calls that exist (the Rust core has gained most of what the old M7 list wanted, and Android already opens it with `Core.withStore`) or with none; **needs Devon** = account, store, signing, Firebase or a product decision; **needs device** = only checkable with real hardware; **needs server (M7)** = a core call that does not exist yet, or the local-first work. Nothing here has run on a device. Not counted: the five `○` rows (ribbon, outline, ink, admin stats, Markdown import); ink is built on Android (see Images, attachments and ink), Markdown import (`importMarkdownFile`, `insertMarkdown`) and the outline (`outline`) are buildable. Not listed: `—` rows.

Requests answered since the last audit: `downloadFile` (authenticated fetch) and `setCodeLanguage` / `codeLanguages` are in the core; the store and offline task queue exist (`withStore`, `sendTaskChanges`). Still open: a change notification for `Core.tasks`, an offline `LivePage`, callout emoji and table cell position on `ViewLine`, a bring-to-front inside the move's undo step.

### Buildable (111)

| Row | Android today | What it needs |
|---|---|---|
| Create account (open sign-up) (§1) | missing (toast "Creating an account") | Create-account form on the sign-in card: `register`, then `profile` |
| Email confirmation screen (Check your email, Resend, I've verified, Sign out) (§1) | missing | Check-your-email screen: `resendVerification` (60 s countdown), "I have verified" via `profile`, sign out |
| Forgot / reset password (§1) | missing (toast) | Open the web reset page in the browser; no core call |
| Release builds locked to app.notiveloapp.com; internal builds have hidden "Change server…" (§1) | long-press shows the server field in every build | Show the field only when `FLAG_DEBUGGABLE` |
| Profile: name, avatar colour (§1) | missing (no Settings screen) | Settings > Profile: `profile`, `updateProfile` |
| Change password (§1) | missing | Settings > Account: `changePassword` |
| Delete account (preview of consequences, password) (§1) | missing | `accountDeletionPreview`, `deleteAccount` with password |
| Export my data (§1) | missing | `exportMyData`, then the share sheet (FileProvider) |
| Privacy, Terms, Support links (§1) | text, not links | Tappable links to the three web pages |
| Invite link: open, accept, join workspace (§1) | missing | `inviteInfo`, `acceptInvite` from a pasted link or a `notivelo://` intent |
| Bottom tab bar (Notes, Today, +, My Tasks, Search) (§2) | Notes, Tasks, Calendar, Search; Calendar and Search are toasts; no Today or + | Tabs as the web (Notes, Today, +, My Tasks, Search); + opens quick add |
| Create workspace (§2) | missing | `createWorkspace`, then `workspaces` |
| Section ribbons / colour tabs (§2) | section colour bars only | Section tab strip on wide layouts: `tree`, `setSectionColor` |
| Favourites and Recent (§2) | Recent in the tablet sidebar; no Favourites | Device-local favourites list (no core call); Recent on phones |
| Floating formatting toolbar (phones) (§2) | missing (formatting needs a hardware keyboard) | Floating toolbar on `EditorSession` `toggleMark`, `setHeading`, `toggleBulletList`, `toggleChecklist`, `setColor`, `setHighlight`, `editLink` |
| Command palette ⌘K (search + commands) (§2) | missing | Palette over `search`, the tree and task commands |
| Keyboard shortcut overlay (?) (§2) | missing | Overlay of the hardware-key chords the view already handles; no core call |
| Swipe actions on rows (§2) | missing | Swipe on task, page and section rows: `setTaskDone`, `deleteTask`, `deletePage` |
| Toasts with Undo (§2) | toasts without an action | Undo action on the toast: `restoreTask`, `restoreFromTrash`, `LivePage.undo` |
| Offline banner / pill (after 30 s) (§2) | Saved, Offline, Connecting only | Pill after 30 s offline; `unsentUpdates`, `unsentPages`, `unsentTaskChanges` |
| Deep links (`notivelo://`, universal links `/w/…`) (§2) | no intent filters | `notivelo://` intent filter in the manifest, route to page, task or invite |
| Themes: Light, Dark, Hybrid (default), System (§2) | follows the system only | Light / Dark / Hybrid / System in Settings > Appearance (`Palette.kt` has the palettes); no core call |
| Accent colour (8, per device) (§2) | missing | Eight accent colours, kept per device; no core call |
| Send feedback (≤4000 chars, 5/hour) (§2) | missing | `sendFeedback` (4000 chars) |
| Error reporting (§2) | missing | `reportClientError` from an uncaught-exception handler and the last run's crash |
| Create notebook (dialog, notebook templates) (§3) | missing (toast) | `createNotebook`, `setNotebookColor`; notebook templates are client-side |
| Create section; subsections up to 3 levels (§3) | missing (the ribbon's "New section" is a toast) | `createSection` (parent id for subsections up to 3 levels) |
| Create page (N, + , ribbon) (§3) | missing | `createPage`, then open it |
| Rename notebook / section / page (§3) | missing | `renameNotebook`, `renameSection`, `renamePage` |
| Page icon (§3) | icon drawn; no picker | `setPageIcon` |
| Drag to reorder / move in the tree (§3) | missing | Long-press drag in the tree: `moveNotebook`, `moveSection`, `movePage` |
| Move dialog; copy page / section (§3) | missing | Move dialog: `movePage`, `moveSection`; `copyPage`, `copySection` |
| Notebook shared vs private, share with people (§3) | missing | `notebookShares`, `setNotebookShares`, `setNotebookVisibility`, `workspacePeople` |
| Delete to Trash (60 days) (§3) | missing | `deletePage`, `deleteSection`, `deleteNotebook` (confirmed) |
| Trash: list, restore, delete forever, empty (§3) | missing | `trash`, `cachedTrashedPages`, `restoreFromTrash`, `deleteForever`, `emptyTrash` |
| Tasks of a page in Trash stay usable; page opens read-only with Restore (§3) | missing | Read-only banner with Restore on a trashed page: `restoreFromTrash`; tasks via `pageTasks` |
| Print section / notebook (All pages, Contents only) (§3) | missing | `PrintManager` over the section's pages (`pageDocument`) |
| Select boxes; cut/copy/paste/duplicate/delete boxes; context menu (§4) | no box selection | Selection state; `duplicateBoxes`, `pasteBoxes`, `deleteBoxWithContent`; copy and cut through `box_clipboard` |
| Live collaboration: edits, cursors, presence (§4) | edits live; no cursors or presence | `announcePresence`, `setLocalCursor`, `remoteCursors`, `presence`; draw carets with name flags |
| Follow a collaborator (§4) | missing | "On this page now" list from `presence`; scroll to the person's `remoteCursors` head; no other core call |
| Save state indicator (Saved / Saving / Connecting / Offline) (§4) | Saved, Offline, Connecting | Add Saving from `unsentUpdates`; hide the tick when saved on phones |
| Page title (§4) | display only | Title field: `renamePage` (refused unless the current title is known) |
| Marks: bold, italic, underline, strikethrough, code, text colour, highlight (§4) | drawn; cannot be applied without a keyboard | Toolbar and ribbon: `toggleMark`, `setColor`, `setHighlight`, `clearFormatting` |
| Links: ⌘K, editor with Text + Address (§4) | drawn; no editor | Link editor (Text + Address): `setLink`, `editLink` |
| Tables: insert/delete rows and columns, header row, merge/split (§4) | drawn; edits as stacked cell lines | Table ribbon group: `insertTable`, `addRowBefore/After`, `addColumnBefore/After`, `deleteRow`, `deleteColumn`, `toggleHeaderRow`, `mergeCells`, `splitCell`, `setColumnWidth`, `tableState`, `columnWidths` |
| Callout, toggle, quote, code block (highlighting), divider (§4) | drawn; callout emoji always the default, code header always "Plain text" | `toggleQuote`, `toggleCodeBlock`, `setCodeLanguage`, `codeLanguage`, `codeLanguages`, `openToggles`; callout emoji has no engine command (stays as the document has it) |
| Images (insert, resize by corner) (§4) | insert and display work; no resize or full-size view | `setImageWidth` on a corner drag; full-size viewer |
| Page links `[[`, create page from link (§4) | `[[` menu works | `createPage` for a new title from the link |
| Linked from (backlinks) panel (§4) | missing | `backlinks` for a "Linked from" panel under the page |
| Drag handle: move a block with its nested lines, drop anywhere; keeps numbering (§4) | missing | `moveBlockUp`, `moveBlockDown`, `moveBlockTo`, `takeBlock`, `insertBlockAt`, `moveBlock`, `linkUndoSteps` (one undo step) |
| Page colour (§4) | shown; ribbon item enabled, no write | `setPageSettings` (colour) |
| Rule lines / grid with snapping (§4) | rule lines and grid shown; no write, no snapping | `setPageSettings` (rule lines); snap on drag |
| Print page, print selection; Save as PDF (§4) | the ribbon's Print is a toast | `PrintManager` for page and selection (Save as PDF is its target) |
| Export page (Markdown / PDF) (§4) | missing | `pageMarkdown`; PDF through `PrintManager`; share sheet |
| Version history: list, preview, restore (undoable) (§4) | ribbon button dimmed | `pageVersions`, `pageVersion`, `restoreVersion` |
| Share a page with people (view / edit, outside the workspace) (§4) | missing | `pageShares`, `sharePageWithMember`, `sharePageByEmail`, `setPageShareEdit`, `removePageShare`, `revokePageInvite` |
| Share link "Anyone with the link can view" (public read-only page) (§4) | missing | `pageShareLink`, `createPageShareLink`, `deletePageShareLink` |
| Shared with me (§4) | missing | `sharedPages` |
| Start with a template on an empty page (built-in: meeting, project, journal) (§5) | missing | Picker on an empty page: `templates`, `useTemplate`, `insertTemplateContent`, `claimPendingTemplate` |
| Save as template (workspace or private; per section) (§5) | missing | `savePageAsTemplate`, `sectionDefaultTemplates` |
| Tasks in a template become new tasks; attachments copied (§5) | missing | `useTemplate` / `createPageFromTemplate` (the server copies tasks and attachments) |
| Rename / delete template (creator or admin) (§5) | missing | `updateTemplate`, `deleteTemplate` |
| `{date}`, `{time}` placeholders (§5) | missing | `insertTemplateContent` with date and time |
| Default template per section (inherited by subsections) (§5) | missing | `setSectionDefaultTemplate`, `sectionDefaultTemplates` |
| New page from template (ribbon, section menu) (§5) | missing | `createPageFromTemplate` from the section menu and ribbon |
| Task in a note is the real task (one task everywhere) (§6) | task lines drawn with real task data | Tick through `setTaskDone`; edit the title inside the page (`focus_task_id` is on the view frame); `setTaskTitle` |
| Insert task: /task, ⌘↵, Ctrl+1, ribbon Task button (§6) | missing | `/task` slash entry (engine `insertTask`, `convertToTask`) and the ribbon Task button; `createTaskWith` |
| Deleting a task line deletes the task (undoable); cut keeps it; deleted page → standalone tasks (§6) | missing | Deleting a task line removes the task: `deleteTask`, undo `restoreTask` (`canRestoreTask`) |
| Tasks on this page panel (§6) | missing | Panel from `pageTasks` |
| Task detail: title, description, due date/time, priority, assignee, tags, team, assigned-by, reminders, recurrence, From the note (§6) | title, details, assignee, team, tags, due date and time, priority, repeat, subtasks; no reminders, notes list, new tags, assigned-by | `taskReminders`, `addReminder`, `updateReminder`, `deleteReminder`, `taskNotes`, `createTag`, `Task.assignedBy` |
| Views: Today (progress strip, streak, 7 days), My Tasks, Upcoming, Team, All tasks (status Open/Completed/All) (§6) | Mine / Everyone, Today, Upcoming, My Tasks, All; no Team, status, streak | Team and status views on `tasks`, `teams`; streak and 7-day strip computed client-side |
| Calendar: month / week, drag to reschedule or onto No date, double-click to add, Mine / Everyone (§6) | tab is a toast | Month / week views on `tasks`; drag to reschedule through `updateTask`; `calendarFeedEnabled` |
| Filters (tag, team, assignee, section, status…), sort, group; filter bar with Clear (§6) | missing | Filter bar, sort, group over `tasks`, `taskDetails`, `tags`, `teams`, `Task.assignedBy` |
| Assignee menus grouped by team (subteams nested) (§6) | flat assignee picker | Groups by team from `teams`, `members` |
| Saved views (server, optionally shared) (§6) | missing | `taskViews`, `createTaskView`, `updateTaskView`, `deleteTaskView` |
| Keyboard: J/K, X/Space, D, A, 1–4, R/F2, ↵, S, ⌘A, Esc (§6) | missing | Key handling on the task list (hardware keyboard); `setTaskDone`, `updateTask` |
| Bulk select and bulk bar (complete, reschedule, assign, priority, delete; one Undo) (§6) | missing | Long-press selection and a bulk bar: `setTaskDone`, `updateTask`, `deleteTask` |
| Inline rename, complete with Undo (§6) | tick only | Inline rename: `setTaskTitle`; Undo toast with `setTaskDone` |
| Recurrence (every N days/weeks on days, monthly by date or nth weekday, last, until, count, after completion) (§6) | presets only | Custom rules with `describeRecurrence`, `previewOccurrences`, `stepAfter`, `firstOccurrence` |
| Print task view (⌘P) (§6) | missing | `PrintManager` over the open task list |
| Tags: create, rename, colour, delete (§6) | new tags only by name in quick add | `tags`, `createTag`, `renameTag`, `recolorTag`, `deleteTag` |
| Teams and subteams, members (§6) | missing | `teams`, `members`, `createTeam`, `renameTeam`, `recolorTeam`, `moveTeam`, `reorderTeam`, `setTeamMembers`, `addTeamMember`, `removeTeamMember`, `deleteTeam` |
| Tasks offline: read-only (§6) | tasks not cached for a cold start | Read `cachedTasks` offline; the store already queues edits (`unsentTaskChanges`, `sendTaskChanges`), so editable offline too |
| Reminders: fixed time or N minutes before; default time for date-only tasks (§7) | missing | `taskReminders`, `addReminder`, `updateReminder`, `deleteReminder`; default time from `notificationSettings` |
| Local notifications (§7) | missing | `AlarmManager` from `taskReminders`; `POST_NOTIFICATIONS` |
| App icon badge: due today (§7) | missing | Notification dot / count from `tasks` due today (stock Android has no numeric badge) |
| Notification inbox (bell): mentions, replies, assignments; read / read all (§7) | missing | Bell and inbox: `notifications`, `unreadNotificationCount`, `markNotificationRead`, `markAllNotificationsRead` |
| Settings → Notifications: time zone, default reminder time, email reminders, daily digest, quiet hours per workspace, calendar feed link, test notification (§7) | missing | Settings > Notifications: `notificationSettings`, `updateNotificationSettings`, `quietHours`, `setQuietHours`, `clearQuietHours`, `sendTestNotification` |
| Activity feed (workspace) (§7) | missing | `activity` |
| Comment on selected text (thread anchored in the doc) (§8) | anchors drawn only | Comment on selection: `newCommentThreadId`, `setComment`, `addCommentThread` |
| Comments panel: reply, edit, delete, resolve, reopen (§8) | missing | `pageComments`, `replyToCommentThread`, `editComment`, `deleteComment`, `deleteCommentThread`, `resolveCommentThread`, `reopenCommentThread` |
| @mentions in comments (and pages) with notifications (§8) | `@` menu in the text only | `insertMention` exists; comment mentions through `addCommentThread` / `replyToCommentThread` (the server notifies) |
| Workspace settings: General, Members, Teams, Tags, Activity, Trash (§9) | missing | Settings screens over `renameWorkspace`, `workspacePeople`, `teams`, `tags`, `activity`, `trash` |
| Rename / delete workspace (owner) (§9) | missing | `renameWorkspace`, `deleteWorkspace` (owner) |
| Invite by email; copy, resend, revoke pending invites; invite link shown (§9) | missing | `inviteMember`, `resendInvite`, `revokeInvite`, `workspacePeople` |
| Roles: owner, admin, member, viewer; change role, remove member (§9) | missing | `setMemberRole`, `removeMember`, `leaveWorkspace` |
| Access changes take effect immediately (open pages too) (§9) | a lost page shows "You no longer have access"; other cases unchecked | Handle removal in the shell: workspace list, `members` refresh, open pages |
| Search page titles, text, tasks (best first) (§10) | tab is a toast | `search` |
| Lock / unlock a private page (locked, not encrypted) (§11) | missing | `lockPage`, `removePageLock`, `unlockLockedNotes`, `lockLockedNotes`, `lockedNotesStatus` |
| One password unlocks all locked pages on the device; keepalive / auto-lock (§11) | missing | `unlockLockedNotes`, `keepLockedNotesUnlocked`, `lockLockedNotes` |
| Settings → Security → Locked notes: create / change password, biometrics on/off, reset with sign-in password + code (§11) | missing | `setLockedNotesPassword`, `startLockedNotesReset`, `finishLockedNotesReset` |
| Opens offline from a cold start (§12) | offline at launch keeps the token and shows an error on the sign-in screen | Open the shell from `cachedWorkspaces`, `cachedTree`, `cachedTasks`, `cachedPageDocument` |
| Tree and tasks cached for offline reading (§12) | tree cached; tasks not | `cachedTree`, `cachedTasks` |
| Export workspace (.zip: Markdown, tasks, attachments, templates, backup) (§13) | missing | `exportWorkspace`, then the share sheet |
| Import from export → new workspace (§13) | missing | `importWorkspace` from a picked .zip, then `workspaces` |
| Import from OneNote (Microsoft sign-in, pick notebooks, progress, cancel) (§13) | missing | Open the web importer in the browser (sign-in finishes there); no core call |
| Settings → Connected apps: list, revoke (§14) | missing | `connectedApps`, `disconnectApp` |
| Share sheet / share target: Add as task, Save as note (Inbox section) (§15) | no intent filter | `ACTION_SEND` target: `createTask`, or a page in the Inbox section |
| Home-screen Today widget (§15) | missing | App widget over `cachedTasks` / `tasks`, tick via `setTaskDone` |
| Haptics (§15) | missing | `HapticFeedback` on task ticks; no core call |
| Keyboard-aware layout (§15) | no scroll above the keyboard | `imePadding` and scroll the caret into view; no core call |

### Needs Devon (3)

| Row | Android today | What it needs |
|---|---|---|
| "New version available, reload" prompt (§2) | missing | Decision: Play in-app updates, or only the Play Store |
| Push reminders with snooze actions (10 min, 1 h, tomorrow) (§7) | missing | Firebase project and `google-services.json`, Play signing; then `registerPushDevice`, `unregisterPushDevice`, `snoozeReminder`, `sendTestNotification` |
| Universal links / app links for `/w/…` (§15) | missing | `assetlinks.json` on app.notiveloapp.com and staging with the release signing SHA-256 |

### Needs device (3)

| Row | Android today | What it needs |
|---|---|---|
| Spellcheck (§4) | custom view has no spell check | Android `SpellCheckerSession` marks and suggestions in `BoxTextView`; needs a keyboard and checker to verify |
| Face ID / Touch ID / fingerprint unlock (device registration) (§11) | missing | `registerUnlockDevice`, `removeUnlockDevice`, `unlockLockedNotesWithDevice` behind a `BiometricPrompt` and a Keystore key; only a device with a sensor can check it |
| App lock with Face ID / fingerprint (§11) | missing | `BiometricPrompt` gate on resume; hardware behaviour only checkable on a device |

### Needs server (M7) (1)

| Row | Android today | Missing core call |
|---|---|---|
| Opened pages editable offline, sync on reconnect (§12) | a page opens only through `openLivePage` (needs a connection) | An offline `LivePage` open from the stored document (core request, M7 local-first work); the store and queue exist (`unsentPages`) |

### n/a on Android (0)

None.

**Counts:** ticked 24; left 118 = buildable 111, needs Devon 3, needs device 3, needs server (M7) 1, n/a 0.

## Requests

- android -> core (optional): image width and height from `uploadFile`, or `insertImage` taking the natural size.

- android -> core: a change notification for `Core.tasks` (a tick or edit on another device or page does not redraw the task views; the app re-reads when the Tasks tab opens and after its own tick).
- ~~android -> core: `Task` team and recurrence~~ Not a core gap: read from `taskDetails` / `members` / `teams` / `tags` since step C.
- android -> core (step C): the callout emoji and code-block language on `ViewLine` (the view can't draw them); table cell row/column per line; a task-title edit path if the view should handle `focus_task_id`.
- android -> core (step C): a move or resize that also brings the box to the front in one undo step (or a `bringToFront` outside undo); a delete-empty-box outside undo, as the web's drop-on-leave.
- android -> core (low priority): an offline `LivePage` opening (local document, no server) so the emulator tests can cover page undo across text, ink and boxes.
- android -> core: an authenticated image/file fetch (`/uploads/..`) so images and file cards can open.

- android -> core (low priority): `Core.tasks` is used only to count open tasks per page row; a per-page count in `Tree` would save the call.
- android -> core: a way to set the Gradle plugin versions of `NotiveloCore/build.gradle.kts` from the including build (or a version catalog), so the app is not tied to AGP 8.7.3 / Kotlin 2.0.21.

## Handover

- Read `docs/rewrite/status/core.md` "For android" first. Build: `bash crates/nv-core/build-android.sh` (NDK + cargo-ndk), then `./gradlew assembleDebug testDebugUnitTest` in `apps/android-native` (pass `-PrustlsPlatformVerifierVersion=<value in target/android/NotiveloCore/gradle.properties>`).
- Step B unverified: a real page opened live on a device (listener thread to main, reconnects, ink outlines through JNA on Android), the task tick against staging, scrolling and pinch on the page canvas (tablet scrolls both ways, no zoom), the drawer swipe, Compose text metrics on real fonts, ink with a pen. Next: the editor ribbon and floating toolbar, reminders, Calendar and Search.
- Step C unverified: everything on a device: Gboard / Samsung keyboard composition, handles and the popup against the keyboard, scroll-into-view inside the Compose scroll, drag-bar and width-pill hit areas, box creation taps, task edits against staging, undo across text / ink / boxes live.
- Unverified: running on a device/emulator, `NotiveloCore.init` and a real TLS sign-in against staging, EncryptedSharedPreferences on devices, edge-to-edge insets, the drawer gesture (there is none yet: the menu button opens it), R8 on a release build.
