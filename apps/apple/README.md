# Notivelo for iPad, iPhone and Mac (native rewrite)

SwiftUI apps on the shared Rust core (`docs/ARCHITECTURE.md`, `docs/rewrite/PLAN.md`). Today (M5): sign-in through the core (refresh token in the keychain), the workspace tree in the sidebar, pages open live, the iPad/iPhone canvas edits a box at a time through the editor engine (`EditorSession`; `Sources/iOS/BoxTextView.swift` is the UITextInput view, `Sources/Shared/PageEditing.swift` the sync glue), and the task list with ticks. `-previewSignedIn YES` skips sign-in and shows the bundled corpus pages, editable on the device only (CI screenshots); add `-demoEdit YES` to type into the first box through UITextInput.

- `project.yml`: the XcodeGen project. Targets **Notivelo** (iPad + iPhone, bundle ID `com.devswartz.notivelo`, iOS 17+) and **NotiveloMac** (same bundle ID, macOS 14+). The `.xcodeproj` is generated, not committed.
- `Sources/Shared`: code for both (SwiftUI). `Sources/iOS`, `Sources/macOS`: platform-only code.
- `Sources/Shared/CoreBridge.swift`: the one call into the Rust core (`nv-core`), compiled in once the core's XCFramework is linked.

Build on a Mac:

```sh
brew install xcodegen
cd apps/apple && xcodegen generate && open Notivelo.xcodeproj
```

CI: `.github/workflows/apple-native.yml` (macos-15) builds both on pushes to `rewrite/**`. A commit message with `[testflight]` also archives the iPad/iPhone app and uploads it to TestFlight as **1.99.x** (internal testing only, never App Review). The build number is `<mobile.yml's latest run>.<this run>`, so it sorts above every build already uploaded and below the next real release build.

Xcode Cloud (TestFlight without GitHub's macOS runners): `ci_scripts/ci_post_clone.sh` downloads the prebuilt core (built on the self-hosted Mac mini by `.github/workflows/core-xcframework.yml`), generates the project and sets the version 1.99.<Xcode Cloud build number>. Setup and budget: `docs/rewrite/xcode-cloud.md`. The same script sets up a Mac without Rust: `apps/apple/ci_scripts/ci_post_clone.sh && open apps/apple/Notivelo.xcodeproj`.

Test steps for each TestFlight build: `docs/rewrite/status/apple.md`, "How Devon tests this build".

The core's task, search and comment calls are used by `Sources/iOS/Shell/TaskDetail.swift`, `TaskPickers.swift`, `Search.swift` and `Comments.swift`.
The Mac app (M6, AppKit) shares Sources/Shared with the iPad/iPhone app; its own code is in Sources/macOS.

Tree edits, sharing, version history, the Trash and locked pages call the core from Sources/Shared/Shell (TreeActions, Sheets, LockScreen, SharedWithMe).

The Mac build also goes to TestFlight (macOS) with the iPad/iPhone build, as the same 1.99.x version and build number.

Ink on iPad pages: pen tools are in the ribbon's Draw button; the Pencil draws, and with "Draw with a finger" on a finger does too (two fingers scroll and zoom). Undo and redo (ribbon, Cmd-Z, shake, three-finger swipes) are the page's one undo (core's `LivePage.undo()`): text, ink and box moves, newest first. The Mac draws with the mouse or trackpad through the same Draw button; iPhone shows ink read-only (the web has no ink on phones either).

Mac parity: right-click tree menus, Esc closes dialogs, Cmd-F opens the search.

The page icon row (Add icon, emoji picker) is in the shared page header; it saves through the core's setPageIcon.

Calendar (month and week, drag a task to another day), quick add (natural-language line), Settings (theme, accent colour, locked pages password) and the page panel's Tasks tab are in the shared SwiftUI shell, so iPad, iPhone and the Mac have them.

Create account, Check your email, invite links, Members and Export as Markdown (2026-11-23).

Page-level undo and the calendar Status, tag and person filters are in this build.

Settings: profile edit, password, notifications, connected apps, keyboard shortcuts, bordered fields are in this build.

Images and attachments (show, insert from Photos/Files/camera, paste, drop, resize, open) are in this build.

Editable page title, task filters/sort/group, favourites, offline start, print/PDF, notivelo:// links, swipe rows, privacy manifest are in this build.

Notification inbox, app badge, public share link, delete account, who is on the page are in this build.

Push reminders with snooze and universal links (iOS), templates, box copy/paste/duplicate, Mac sidebar drag are in this build.

Share extension, Today widget, table tools, collaborator carets, workspace/teams/tags/activity, Mac menu bar extras are in this build.

iPad tree drag, saved views, bulk select, outline, backlinks, follow, block handle, Members section, Mac menu bar count are in this build.

Team chips, bulk delete Undo, inline rename, complete Undo, real streak, From the note, code colours, app lock, palette commands are in this build.

Line picks (Cmd-click multi-select), block drag across boxes, Link to page and Divider, template section scoping, sidebar arrow keys and F6 are in this build.
Picks and block drag need a hardware keyboard on iPad, or the page menu's Select lines mode.

Batch 16: full width pages (per-device View setting), text PDFs, store new-version banner, Mac self-updater (inert until an unsandboxed Developer ID build exists).

Batch 17: one-undo-step cross-box block drops, picks of several boxes drop together, Import Markdown (page menu), iPad Select lines mode.
Batch 17 final run: build-only check green on a87311b; this commit starts the checks and TestFlight run.

Prototype build 2026-12-05: rewrite/native with Apple ink (selection tools) and offline editing; TestFlight 1.99.x.

Prototype build 2026-12-07: rewrite/native with everything merged (ink on every platform's app, offline editing, gaps batches, iPhone tree drag and OneNote entry, bugfix-1); TestFlight 1.99.x.

Prototype build 2026-12-07 (offline-first): opens stored notes at once without the network, resumes the sign-in in the background, keeps rotated tokens at once, pages open from the stored copy and are prefetched; TestFlight 1.99.x.

Prototype build 2026-12-07 (Mac fixes): task-line chips work on Mac, iPad and iPhone (flag, due date, assignee open the task sheet on their picker; Add checklist; open), View menu Toggle Sidebar / Ribbon / Full Width, sidebar resize and tree drags on the Mac; TestFlight 1.99.x.

Prototype build 2026-12-07 (iPhone chips): task-line chips work with the keyboard up, answer taps in 44 pt and are drawn larger on iPhone; due date, priority and assignee open one bottom sheet on iPhone (quick choices, calendar, Clear and Done); TestFlight 1.99.x.

Unified workspaces (phase 5): no workspace switcher, notebooks grouped by workspace, Settings > Workspaces, notebook grants Share dialog, workspace chips on tasks and search, standalone task audience.

Prototype build 2026-12-08 (train 1): rewrite/native with unified workspaces on Apple and Android, plus task fold arrow, Tab sets parent, Make Link and Enter on a parent makes a task; TestFlight 1.99.x.

Prototype build 2026-12-08 (train 2): ink mode clean page with the pen tools in the ribbon and zoom reset on exit, links bubble on tap, a tap right of a line puts the caret at the line end; TestFlight 1.99.x.



<!-- TestFlight train 2026-12-08: Task menu (ribbon/toolbar) + PDF printouts. -->
- TestFlight: tap right of a line end keeps the caret on that line; tick checklist boxes.

- TestFlight: select words in a box's text (long press, double tap, handles, Select); swipe the page down to put the keyboard away.
