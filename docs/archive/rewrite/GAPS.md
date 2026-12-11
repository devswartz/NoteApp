# Gaps to parity (missing features only)

2026-12-06, from `docs/rewrite/PARITY.md` at `rewrite/native` cc09660c plus `status/*.md`, `status/notes/*.md`, `docs/handoff-2026-12-01.md`, `NOTES.md`. Read-only analysis; nothing was run.

Rule (Devon): only **missing features** are listed. A row marked ● (with or without ✓) is treated as done. CI-only and device checks are not listed. Rows marked ○ or ◐ are listed, except where the note says the native app already matches today's app (listed under "At today's level" per platform).

Classes: **BUILD** we can build it. **BLOCKED** external dependency. **DECISION** needs Devon (drop, keep as link-out, or build). **STORE-ACCOUNT** needs Devon's account, credentials or console. "Beyond today" = today's app has ○, so it is not needed for parity unless Devon wants it.

## Summary

| Platform | BUILD | BLOCKED | DECISION | STORE-ACCOUNT | Total |
|---|---|---|---|---|---|
| iPad | 0 | 0 | 0 | 0 | 0 |
| iPhone | 2 | 0 | 4 | 0 | 6 |
| Mac | 1 | 0 | 0 (+4 beyond today) | 1 | 2 (+4) |
| Windows | 1 | 2 | 4 | 1 (+1 beyond today) | 8 |
| Android | 10 | 0 | 2 | 2 | 14 |

(Mac 180 and 259 and Windows 236 also carry a second class in the tables. Ink, row 132, is beyond today everywhere and counted as DECISION where listed.)

**Critical path to cutover** (all of it needs Devon's OK; `rewrite/native` is never merged, tagged or released without it):
1. **M7 server PR #199** (`feat/m7-change-log`, draft, open): Devon's OK to merge to `main`, then deploy to prod. Local-first/offline editing on every native app syncs through this change feed. Devon.
2. **PR #198** (WNS push, windows app links): merged, on staging; production needs a tag. Devon.
3. **Updater feed**: `latest.json` needs native entries `windows-native-x86_64` / `-aarch64` (https URL ending .exe/.msi/.msix + minisign signature) and a Mac native entry with a published `.app.tar.gz` (does not exist yet). BUILD on `main` (release workflow) using the Tauri minisign key already in CI secrets; Devon confirms the key and whether a direct-download native Mac build ships next to the Mac App Store one. Fixes Windows rows 66, 259 and Mac 259.
4. **`mobile.yml` and `mac-app-store.yml` to Xcode 27** before April 2027, and `xcode-27` jobs dropped by macOS runner concurrency (run one Apple run at a time). BUILD on `main`.
5. **Windows Store setup** (Devon only): Partner Center account and app reservation (identity name/publisher already in `apps/windows/Notivelo.Identity.props`), Entra object id into `WnsEntraObjectId`, Microsoft maps the package family name (PFN), replace the placeholder COM class id, WNS credentials on the server (branch `server/windows-push-links`), serve the app-link association file with the PFN, submit the MSIX. Unlocks Windows 180, share target, `/w/` links.
6. **Mac App Store identity** (Devon, developer portal): push, App Group and Associated Domains capabilities on the Mac App ID plus provisioning (rows 180, 251, 252, 262), then the Mac `apple-app-site-association` entry.
7. **Android store** (Devon): Play Console app, upload signing, Firebase/FCM project and server FCM credentials (row 180), `assetlinks.json` on app.notiveloapp.com with the Play signing SHA-256 (rows 67, 262).
8. **Apple release**: replace 1.99.x with the real version, whats-new section, App Store Connect submission and App Review click. Devon.
9. **Merge `rewrite/native` to `main`, tag, release, retire the Tauri/Capacitor builds**. Devon. Web on the core (M10) is not part of parity.

## iPad

No missing features. (Row 132 ink is built in CI and beyond today; rows 66 and 236 match today's level.)

## iPhone

| Row | Mark | Why not done | Class |
|---|---|---|---|
| 57 OneNote-style ribbon | ○ | phone keeps the floating toolbar; "iPhone toolbar vs ribbon" waits on Devon | DECISION (drop with ✗ or build) |
| 61 Keyboard shortcut overlay (?) | ◐ | only with a hardware keyboard; not wired on iPhone | DECISION (low value) |
| 83 Drag to reorder in the tree | ◐ | Move dialog only, no drag gesture | BUILD |
| 121 Outline beside long pages | ○ | web hides it on phones; nothing to build | DECISION (record as — / ✗) |
| 166 Keyboard task-row keys | ◐ | no keyboard rows on iPhone | DECISION |
| 236 Import from OneNote | ◐ | no ribbon, so no entry point to the web link-out | BUILD (small: add a Settings / page-menu entry) |

At today's level (web phone has the same limit): 53, 66, 95, 97, 109, 118, 160, 161, 167. Ink (132) built, beyond today.

## Mac

| Row | Mark | Why not done | Class |
|---|---|---|---|
| 180 Push reminders with snooze | ◐ | needs Push capability on the Mac App ID and profile, then Mac registration with the server | STORE-ACCOUNT (then BUILD) |
| 259 Self-updater | ◐ | updater built; the native direct-download build and its `.app.tar.gz` / `latest.json` entry do not exist | BUILD (cutover item 3), DECISION whether to ship direct-download |
| 66 New-version prompt | ◐ | store/TestFlight toast built; direct-download depends on the same feed | covered by 259 |
| 181 Local notifications | ○ | today ○ too (beyond today); push would cover it | DECISION |
| 251 Share target | ○ | today ○ (beyond today); needs extension target + App ID | DECISION, STORE-ACCOUNT |
| 252 Today widget | ○ | today ○ (beyond today); needs widget target + App ID | DECISION, STORE-ACCOUNT |
| 262 Universal links `/w/…` | ○ | today ○ (beyond today); Associated Domains on the Mac App ID + site association entry | DECISION, STORE-ACCOUNT |

Beyond today and built (not gaps): admin stats, Touch ID unlock and app lock.

## Windows

| Row | Mark | Why not done | Class |
|---|---|---|---|
| 66 New-version prompt | ◐ | dialog built; `latest.json` has no native Windows entry (outside the Store only) | BLOCKED on cutover item 3 |
| 259 Self-updater | ◐ | same feed entries plus a published signed installer; direct-download build only | BLOCKED on cutover item 3 |
| 180 Push reminders with snooze | ◐ | WNS built; needs Entra object id, Microsoft PFN mapping, server registration route | STORE-ACCOUNT (cutover item 5) |
| 236 Import from OneNote | ◐ | Settings link-out exists; Notes ribbon Import has no "From OneNote…" | BUILD (small); DECISION whether the link-out is the design (web also finishes in the browser) |
| 132 Handwriting / ink | ○ | not built on Windows; ink is on hold and beyond today | DECISION |
| 218 Windows Hello unlock | ○ | beyond today's Windows app | DECISION |
| 220 App lock with Windows Hello | ○ | beyond today's Windows app | DECISION |
| 252 Today widget | ○ | needs a packaged widget provider; beyond today | DECISION, STORE-ACCOUNT |

Built, but only works from the installed MSIX (needs the Store identity): share target (251), taskbar badge, `/w/` app links. Windows admin stats and local notifications are built (beyond today).

## Android

| Row | Mark | Why not done | Class |
|---|---|---|---|
| 57 Ribbon groups | ◐ | collapse only; no formatting groups on phone | DECISION (same as iPhone) |
| 61 Shortcut overlay (?) | ◐ | Settings, Ctrl+/ and palette; no bare ? | BUILD (small) |
| 65 Offline pill after 30 s | ◐ | appears at first failed sync (within 45 s) | BUILD (small) |
| 66 New-version prompt | ○ | no update check or toast | BUILD; needs a published Play listing to test |
| 67 Deep links | ◐ | no invite or share-target routes | BUILD |
| 262 App links `/w/…` | ● | assetlinks missing, so links open the browser | STORE-ACCOUNT (cutover item 7) |
| 83 Drag to reorder in the tree | ◐ | Move dialog only | BUILD |
| 97 Box select / clipboard | ◐ | no system clipboard for boxes | BUILD |
| 110 Callout, code block | ◐ | no callout emoji; code language not on every header (needs core fields on `ViewLine`, requested) | BUILD (core request) |
| 127 Export page | ◐ | Markdown only; PDF export of a page not wired | BUILD |
| 161 Calendar | ◐ | no calendar feed link | BUILD (small) |
| 218 Fingerprint unlock, 220 App lock | ● / ◐ | no biometrics on/off (218, marked ● but status says not done); app lock has palette commands only, no Settings switch (220) | BUILD |
| 180 Push reminders | ● (local only) | local alarms built; remote push needs FCM | STORE-ACCOUNT (Firebase + server credentials) |
| 132 Handwriting / ink | ○ | on hold, beyond today | DECISION |

At today's level: 53, 62, 95, 118, 121 (tablet outline), 160, 166, 167, 236. Admin stats and Markdown import built (beyond today). Per status, rows 253 Haptics and 254 Keyboard-aware layout are marked ● and treated as done.

Android work only starts when iPhone, iPad, Mac and Windows have no buildable rows left (`NOTES.md`). Today that is true for iPad; iPhone has 2 small BUILD rows, Mac 1 (the release pipeline), Windows 1.

## Decisions Devon owes (all rows above marked DECISION)

Ink on native pages (132), iPhone ribbon vs toolbar (57, Android 57), Windows Hello unlock and app lock (218, 220), Windows Today widget (252), OneNote link-out as the design (Windows 236), Mac extras beyond today (181, 251, 252, 262), whether a direct-download native Mac build ships (259), phone shortcut overlay and keyboard rows (iPhone 61, 166), outline on iPhone as not applicable (121).
