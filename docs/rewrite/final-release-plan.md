# Final release of the native rewrite: plan

Status: **PLAN ONLY (phase 1), 2026-12-09.** Nothing in this document has been done. `rewrite/native` has not been merged and
nothing has been submitted to a store. Every irreversible step below waits for Devon's go, passed on by the manager.

Inputs: `origin/main` at `296a1c58` (v1.5.66), `origin/rewrite/native` at `0338a1d9`. Merge base: `3851b328` (2026-11-21).
`main` is 420 commits past the merge base and `rewrite/native` is 1315 past it. Read with this:
- `docs/RELEASING.md`, `docs/STORE_RELEASES.md`, `docs/store/apple-native-cutover.md` and `docs/store/windows-store-updates.md`
  (on main)
- `docs/DESKTOP.md` ("Retiring the Tauri app on Windows")
- on `rewrite/native`: `docs/handoff-2026-12-01.md`, `NOTES.md`, `docs/rewrite/STATUS.md`, `PARITY.md` and
  `status/offline-audit.md`

## 0. Summary

- **Most of the release pipeline has already switched.**
  - Since 2026-12-08, every release on `main` builds the native apps from `rewrite/native` (`NATIVE_REF`).
  - The App Store pipeline uploads only the native iOS and Mac apps. The Capacitor and Tauri apps can no longer reach
    App Store Connect.
  - The Microsoft Store package is the native WinUI app.
  - No store release (`--store`) has run yet: there are no `store-*` tags. So the App Store still shows the old apps,
    **iOS 1.5.13 (Capacitor)** and **macOS 1.5.13 (Tauri, Mac App Store)**.
- **The merge itself is low risk.**
  - There are 7 small conflicts, all in CI scripts and docs.
  - The server and web app do not change. `rewrite/native` never touched `server/`, `src/` or `shared/`, apart from the
    committed ink wasm.
  - After the merge, the release pipeline builds the native apps from the release commit instead of `NATIVE_REF`. It
    already handles that case.
- **What decides whether users have a good switch is not the merge.** These do:
  1. **Sign-in carry-over.** No native app imports the old app's session. As built, every iOS, Mac App Store, Windows and
     Android user who updates or switches is **signed out**. This is the main blocker (§5, §6).
  2. **Offline edits** that never synced are stranded in the old app's WebView storage (§6).
  3. **Parity with today's main.** Catch up, the task model and unified workspaces are now merged on native. Manual task
     order, saved views and select mode still need a PARITY pass against v1.5.66 (§1.5).
  4. **The offline-audit fixes**: false sign-outs and token rotation written late (§6).
  5. **Android**: the native applicationId is `com.notivelo.app.native`, so it is not an update of today's app, and it has
     no FCM push. Google Play is not set up (§3.4).
  6. **Intel Macs**: the native Mac app is arm64 only. Today's Mac App Store app is universal (§3.2).
- **Recommended store version: 2.0.0** for the merge release, on every platform (§2).
- **ETA**: about 7–9 working days from the go until the iOS, Mac and Windows store submissions, plus 1–3 days of review.
  Android follows about 1–2 weeks after Devon finishes the Play Console and FCM setup. `apps/desktop` and `apps/mobile` are
  removed about 6–8 weeks after the store release (§7).

---

## 1. The merge

### 1.1 How the two trees combine

| Area | main | rewrite/native | After the merge |
|---|---|---|---|
| `server/`, `shared/`, `src/` (web) | v1.5.66: Postgres, Catch up, OIDC groundwork, etc. | untouched since the fork, except `src/ink/generated/nv_ink_bg.wasm` (119 KB → 127 KB) | **main's**, plus native's wasm. The web app and server stay as they are. Native already calls main-only endpoints (`GET /changes`, `/catchup*`), so production must keep running main's server, which it does. |
| `crates/`, `Cargo.toml`, `Cargo.lock` | untouched since the fork | the Rust core (nv-model, nv-editor, nv-api, nv-sync, nv-store, nv-core, nv-ink) | **native's** (clean) |
| `apps/apple`, `apps/windows`, `apps/android-native` | absent | the native apps | added (clean) |
| `apps/desktop` (Tauri), `apps/mobile` (Capacitor) | still built: Tauri bundles in desktop.yml, the Capacitor Android APK in mobile.yml | untouched (merge-base copies) | **main's**; retired later (§4, §5) |
| `tests/corpus`, `tests/editor`, `scripts/corpus`, `scripts/i18n-native.mjs`, `scripts/notices.mjs`, `deny.toml`, `apps/i18n` | absent | added | added (clean) |
| Release workflows (release.yml, release-finish.yml, apple-release.yml, desktop.yml, store-submit.yml, mac-app-store.yml) | current | stale merge-base copies | **main's** (clean, because native never touched them) |
| Native CI (apple-native.yml, windows.yml, android-native.yml, rust.yml, windows-core.yml, android-core.yml, licences.yml, rewrite.yml, apple-dev-cert.yml) | rust.yml only | all of them | added; triggers adjusted (§1.3) |
| `NOTES.md`, `docs/rewrite/**`, `docs/handoff-*` | `NOTES.md` absent | present | added |

`scripts/licence-policy.json` is the identical blob on both sides.

### 1.2 Conflicts (`git merge-tree --write-tree origin/main origin/rewrite/native`: 7)

| File | Resolution |
|---|---|
| `.github/workflows/microsoft-store.yml` (add/add) | **Take main's.** It is integrated with the release (`workflow_call`, the commit action). Native's is the earlier draft-only manual version. Drop its `rewrite/windows-store-api` trigger. |
| `scripts/ms-store.py` (add/add) | **Take main's.** It commits, follows the submission and checks the version. Native's reads the wrong property names (`NvIdentityName` instead of `NvStoreIdentityName`). Also delete the committed `scripts/__pycache__/ms-store.cpython-313.pyc` on main and ignore `__pycache__/`. |
| `.github/workflows/mobile.yml` | **Take main's.** The Capacitor `ios` job is a compile check only: no signing, no upload, no revoke. Native's side added certificate import and revoke steps to that job, which is what caused the 2026-12-08 certificate loss. |
| `scripts/ios-revoke-ci-certs.mjs` (deleted on main, modified on native) | **Keep native's** (the allow-list and proof-based version). Main's apple-release.yml runs `node scripts/ios-revoke-ci-certs.mjs snapshot` inside the native checkout, and apple-native.yml uses it too. After the merge that checkout is main itself, so the file must exist. Check that no workflow on main calls its revoke mode without the allow-list. |
| `.gitignore` | Union of both: main ignores `public/third-party-notices.json`; native ignores the three app notices files. |
| `docs/design/pdf-printout.md` (add/add) | Combine them. Keep main's status line and its "Print, Import and page titles (v1.5.42)" and "Native parity" sections, plus native's more detailed Apple paragraph. Drop native's "Ctrl+P / Print still prints boxes only", which v1.5.42 contradicts. |
| `docs/licences.md` (add/add) | One line about unicode-ident. Take native's wording ("build-time only"). |

### 1.3 CI changes with the merge

- **Native source switches automatically.**
  - `release-plan.mjs` uses `head` as the native source once `apps/apple/project.yml` exists on main (`:99-101`).
  - desktop.yml and apple-release.yml then build from the release commit.
  - Afterwards, clear the repository variables `NATIVE_REF` / `NATIVE_*_REF` so nobody builds from `rewrite/native` by
    mistake.
  - The existing `native-<target>-v*` tags point at `rewrite/native` commits, which become ancestors, so the "changed since"
    diffs keep working.
- **The prototype TestFlight lane.** apple-native.yml, windows.yml and android-native.yml trigger on pushes to `rewrite/**`.
  After the merge, native work branches are cut from `main`. Options:
  - **Recommended:** keep the `rewrite/**` push triggers for work branches, rename the convention to `native/<stream>-<topic>`
    cut from main, and add `pull_request` to `main` with path filters (`apps/apple/**`, `apps/windows/**`,
    `apps/android-native/**`, `crates/**`).
  - `[testflight]` uploads stay 1.99.x, as now. apple-release.yml refuses 1.99.*, so the two lanes cannot mix.
- **Build-number coupling.** apple-native.yml's build number is `<latest mobile.yml run>.<run>`. mobile.yml stays as long as
  Capacitor Android ships, so nothing changes yet. When mobile.yml is removed (§5), base the number on
  `apple-build-number.mjs` (the highest number in App Store Connect) instead.
- **Load on main's PRs.**
  - With path filters, web-only PRs don't start the Rust, Windows or Apple jobs.
  - rust.yml checks the committed ink wasm against its source on any `crates/**` or `src/ink/generated` change.
  - Keep the rule of one Apple run at a time: macOS concurrency limits drop jobs.
- **Required checks.**
  - Add `rust` and `windows-core` as required on main PRs that touch `crates/**`.
  - apple-native and android-native stay informational: they are slow and depend on runner queues.
- **Xcode 27 before April 2027.** This applies to apple-release.yml and apple-native.yml. Once Capacitor iOS is removed it
  no longer applies to mobile.yml or mac-app-store.yml.
- **`rewrite/native` after the merge.** Freeze it (no more pushes) and keep the branch as history. Re-cut the in-flight
  stream branches (§1.5) onto main, or merge them into main through PRs.

### 1.4 Doing the merge

1. Close the blocking PARITY rows on `rewrite/native` first, through the usual manager merges with CI green (§1.5).
2. Cut `release/native-merge` from `origin/main`. Then `git merge --no-ff origin/rewrite/native`, resolve per §1.2, and make
   the §1.3 trigger edits in the same PR.
3. CI on the PR:
   - main's ci.yml (web typecheck, unit tests, e2e)
   - rust.yml (with the wasm check)
   - windows-core and android-core
   - one apple-native build without `[testflight]`
   - windows.yml
4. Merge as a merge commit, not a squash, so the native history and the `native-*` tag ancestry survive. This is Devon's
   go #1.
5. Then make an ordinary release (not `--store`) to prove the pipeline from main. This is `2.0.0-rc` behaviour on
   TestFlight; see §2 for how it is numbered.

### 1.5 Native parity with today's main (what must be in before the store release)

Main shipped these between v1.5.14 and v1.5.66, after the fork. Checked 2026-12-09 on `origin/rewrite/native` at `0338a1d9`:

| Feature (main version) | Native status | Gate? |
|---|---|---|
| Catch up (v1.5.65) | **merged**: the core plus the apple, windows and android catch-up branches. The apps call `catchUpFeed` | Check in the PARITY pass |
| Task model (move/detach/duplicate, Trash) (v1.5.26–v1.5.34), Tasks inline persist | **merged**: `task_place` and the rest in the core; the `*-tasks-inline-persist` branches are merged; all three apps call it | Check in the PARITY pass |
| Unified workspaces (v1.5.25) | **merged**: `nv-core/src/unified.rs`; the apps call `syncAll` and `accountTree` | Check in the PARITY pass |
| Workspace order (v1.5.35), Tasks page redesign and saved views (v1.5.30–v1.5.34), select mode and manual order (v1.5.64–v1.5.66) | no core call for manual task order found; the rest is unknown | Decide per row with Devon |
| `rewrite/apple-task-scroll-cut` | pushed, not merged | Manager merges it if CI is green |
| Flow (architecture graphs) | web only | No: say "on the web" in the notes |
| Ink on native pages (PARITY row 132) | core only, not wired into the apps | No (waiting on Devon's decision): today's iPad users who have ink need a "view on web" fallback, see §6 |
| OIDC native sign-in | `rewrite/core-auth-native`, not merged | **Sequencing rule:** production must stay `AUTH_MODE=local` (as now) until native OIDC ships. In `oidc` mode `/auth/login` returns 403 and today's native apps could not sign in. |

**Recommendation:** run a fresh PARITY pass against v1.5.66. PARITY.md was last brought up to date before Catch up and
manual order shipped. The pass marks each open row "accepted gap" or "blocker" for Devon, then one build round closes the
blockers.

---

## 2. The version jump

- **Live store versions:**
  - App Store: iOS 1.5.13 (Capacitor) and macOS 1.5.13 (Tauri).
  - App Store Connect also holds 1.99.x TestFlight builds and old 1.5.32 builds.
  - Microsoft Store: published 1.0.1.0 or a later 1.5.x.0. The run log of `microsoft-store.yml -f action=status` shows it.
  - Web and server: v1.5.66.
- **Recommendation: the merge release is v2.0.0**, the same number for everything:
  - package.json / web
  - `CFBundleShortVersionString` on iOS and Mac
  - MSIX `2.0.0.0`
  - Android versionName `2.0.0`
  - the Tauri bundles' final `latest.json`
- **Why 2.0.0:**
  - It is higher than every live 1.5.x, as store-submit and ms-store.py both require.
  - It is higher than the 1.99.x prototypes, so testers who had 1.99.x don't see a "lower" version.
  - It tells users this is a different app.
  - The pipeline needs no change: `release-prep.mjs 2.0.0`.
- **Build numbers stay automatic:**
  - Apple: `apple-build-number.mjs` takes the highest build in App Store Connect and bumps its third part. The result is
    higher than every Capacitor and Tauri build.
  - MSIX: the version itself.
  - Android: versionCode must be higher than every Capacitor code (`github.run_number` of mobile.yml). Use
    `max(mobile.yml run) + 1000` or a fixed 200000 and count up from there (§3.4).
- **What users see:**
  - Store pages show version 2.0, with What's New text (§3).
  - On first launch, a one-time "Welcome to the new Notivelo" sheet. The native apps don't have one yet; this needs a small
    task per app: 3 bullets plus a link to the user guide.
  - The web shows v2.0.0 in Settings > About, with no other change.
  - Release notes for v2.0.0 go in CHANGELOG.md, plus a `## v2.0.0` section in `docs/store/whats-new.md`. That section wins
    on both stores. Keep it under 1500 characters so the Microsoft Store can use it too.
- **Alternative:** keep counting (1.5.67+). It works technically, but users would get no signal of the change, and a version
  below the 1.99.x prototypes looks odd. Not recommended.

---

## 3. Per store

All store releases go through `scripts/release.sh <PR> --store`. That builds and submits every store target that changed
since its last `store-*` tag; the first time, it submits all of them. The text comes from the `## v2.0.0` section in
`docs/store/whats-new.md`.

### 3.1 iOS App Store (iPhone and iPad)

- **What is submitted:** the native `Notivelo` target, bundle `com.devswartz.notivelo`, with `.ShareExtension` and
  `.TodayWidget` (same ids and App Group as today). It is built with `APP_STORE`, so there is no preview footer, no staging
  switch and no updater. It is an **update** of the live Capacitor app.
- **Pre-flight:** already done in `docs/store/apple-native-cutover.md`: privacy manifest, export compliance, permission
  strings, account deletion, no Sign in with Apple needed, and the review sign-in checked. Its fixes are on
  `rewrite/native` (for example, `SelfUpdater.swift` is left out under `APP_STORE`).
- **Review risks:**
  1. The screenshots show the old app. Reviewers check that screenshots match (guideline 2.3.3). New screenshots are needed
     for iPhone 6.9"/6.3" and iPad 13" (Devon; `docs/store/app-store-listing.md`). If they are not ready, it is a 2.3.3
     rejection risk.
  2. The review notes talk about the old UI ("Tasks tab"). Update them in App Store Connect (Devon) and add one Mac line.
  3. Nothing has been verified on a real device. Every tick means "compiled". A crash on launch is a certain 2.1
     rejection. Devon's TestFlight pass of the release candidate (§7, step 6) is required before submitting.
  4. Face ID was never tested on a device.
- **Release mode:** for this one release, change store-submit from "release automatically after approval" to **manual
  release plus a 7-day phased release** (one input). This allows a pause (§6.5). The next releases can go back to automatic.
- **What's New (draft):**
  > Notivelo 2.0 is a brand-new app, built natively for iPhone and iPad. Faster to open, smoother to write in, and it works
  > offline: pages and tasks you have opened stay editable without a connection and sync when you're back.
  > - Everything you know is still here: notebooks, pages on a free canvas, tasks inside your notes, calendar, sharing and
  >   live co-editing, locked pages with Face ID.
  > - New: Catch up shows what changed since you last looked.
  > - Your notes stay in your account; you stay signed in.
  > (Final text after §1.5 decides what's in; mention drawing/ink only if it ships.)

### 3.2 Mac App Store

- **What is submitted:** the native `NotiveloMac` target, the same record (universal purchase). Sandboxed, with no
  self-updater in the store build. It is an update of the live Tauri MAS app 1.5.13.
- **Review risks:**
  - Screenshots, as on iOS (Mac screenshots in `docs/store/mac/` show the old app).
  - **Arm64 only.** Intel Macs on 1.5.13 stop receiving updates, and new Intel users cannot install.
    - Recommendation: add the `x86_64` slice to the core xcframework (core has an open request for it) and build universal
      before 2.0.0. That is about 1 day plus a CI run.
    - Otherwise Devon accepts that Intel stays on 1.5.13. That build keeps working because the server API is backwards
      compatible.
- **What's New:** the same text, with "Mac" instead of "iPhone and iPad", and Touch ID instead of Face ID. The pipeline uses
  one section for both platforms, so write a text that is neutral about the platform.

### 3.3 Microsoft Store

- **What is submitted:** this store already gets the native WinUI app. Identity `DevonSwartzentruber.Notivelo`, Store ID
  9P4N50QX0D51, x64 and arm64 MSIX version `2.0.0.0`. The store release commits the submission automatically.
- **Open items (Devon):**
  - Windows push registration in Partner Center/Azure; the WNS COM class id is still a placeholder.
  - Confirm that PR 198 (WNS push and windows-app-web-link) reached production. Many tags have been made since then, so it
    most likely did; check `/.well-known/windows-app-web-link` on prod.
- **Review risks:**
  - Never run on a real Windows PC.
  - The store screenshots probably show the old Tauri app.
  - Certification takes a few hours to 3 days.
  - A gradual rollout can be set in Partner Center (package rollout percentage). Recommended: 20% for the first 3 days.
- **What's New:** at most 1500 characters, from the same section.

### 3.4 Google Play (blocked on Devon: Play Console and FCM)

Today there is **no Play app**. Android users have the Capacitor APK from GitHub releases (`Notivelo.apk`, applicationId
`com.devswartz.notivelo`, signed with the CI upload keystore).

**Recommended decisions (before any Play upload):**

1. **The native applicationId becomes `com.devswartz.notivelo`.** Today it is `com.notivelo.app.native`; the comment in
   `build.gradle.kts` even names the Capacitor id wrongly.
   - With the same id, and the same signing key enrolled as the Play app-signing key, Play can update existing APK installs.
   - The native app can then also read the old app's data, for the sign-in import (§5).
   - Keep the `.debug` suffix for CI builds.
   - assetlinks (`server/wellKnown.ts`, `ANDROID_PACKAGE`) already names `com.devswartz.notivelo`.
2. **FCM.** Native Android has no push (AlarmManager reminders only), while the Capacitor app has FCM. Wiring it up needs
   Devon's Firebase project (`google-services.json` as a CI secret) and is about 1–2 days of work.
3. **Parity.** Android is at 24 of 142 rows on `rewrite/native`, with more on the b1–b5 branches. This is far from releasable.

**Plan:** Android does **not** block 2.0.0 on iOS, Mac and Windows.
- Until the native app is ready, keep shipping the Capacitor APK from `apps/mobile`. It works against main's server.
- After Devon finishes the Play setup:
  1. Internal testing track.
  2. Closed testing (new personal Play accounts need 12 testers for 14 days before production).
  3. Production.

**Review risks:**
- The data safety form.
- The target API level.
- The account deletion link.
- Screenshots.

**What's New:** Play's limit is 500 characters per language; write a short variant.

---

## 4. Retiring Tauri (apps/desktop)

Who uses it:
- direct-download Windows (NSIS/MSI)
- direct-download Mac (dmg, universal)
- Mac App Store 1.5.13 (handled by §3.2)

`clients7d` in `GET /api/admin/stats` counts `tauri-windows` and `tauri-mac` users. Read it before and during the
transition (Devon or the homelab agent, as instance admin).

### 4.1 Windows direct download

- **Today:** the Tauri updater reads only `windows-x86_64` in `latest.json`, and the native app reads only
  `windows-native-*`. The v1.5.61 banner points Tauri Windows users to the Microsoft Store.
- **Problems:**
  1. Nothing carries the sign-in over (§5.3).
  2. People who can't use the Store, such as managed PCs, need the direct installer: `Notivelo-Setup-<v>-x64.exe` from the
     release page.
  3. Tauri and native are separate apps. Both can run at once with **the same refresh-token family**. If native imported the
     Tauri token and then rotated it, the Tauri app's next refresh would reuse the old token after 60 s, and the server
     would **revoke the whole family**. That signs out the native app too.
- **Plan:**
  1. **v2.0.0:**
     - The banner gets a second button, "Download installer", that links the native installer for the right architecture.
     - The banner text says "your notes are in your account; you will stay signed in".
     - Native Windows gets the Tauri import (§5.3). After a successful import, the native app deletes Tauri's Credential
       Manager entry, and the banner tells the user to close the old app.
  2. **v2.0.x + 4 weeks:** the banner can no longer be dismissed ("This app no longer gets updates").
  3. **About 8 weeks, or when `clients7d["tauri-windows"].users` has been 0 for 2 weeks:** stop building the Tauri Windows
     bundle. `latest.json` keeps a `windows-x86_64` key pointing at the **last** Tauri build, so old apps see "up to date"
     rather than an error.
     - Optionally, the server then answers Tauri refreshes with a clear message ("Install the new app"). The banner's
       "keep signing in" wording already prepares for that. This is Devon's choice and is not recommended in the first
       8 weeks.
- **Rejected option:** point the Tauri updater's `windows-x86_64` at the native installer. The Tauri updater runs NSIS/MSI
  with its own arguments, and the native Inno installer doesn't accept them. That is too risky for an unattended update.

### 4.2 Mac direct download

- **Today:** there is no banner on the Tauri Mac app. The native Mac app has a direct-download self-updater
  (`SelfUpdater.swift`, not compiled into store builds). It reads the **same** `latest.json` keys (`darwin-aarch64` /
  `darwin-x86_64`), with the same minisign key, and expects a Developer-ID-signed `Notivelo.app.tar.gz`. Nothing builds or
  notarises a native Developer-ID Mac app on main yet.
- **Options (Devon decides):**
  - **A (recommended, smaller):** a Mac banner in the Tauri app, like Windows: "Get the new Notivelo from the Mac App
    Store", with a note to move the old app to the Trash first. The App Store won't install over a non-store app with the
    same bundle id.
    - Tauri dmg users keep working until §4.1 step 3.
    - Intel Mac users stay on Tauri until the universal native build exists.
  - **B (seamless, about 2 days):** add a Developer-ID native Mac build and notarisation to desktop.yml, and publish it as
    the `darwin-aarch64` entry in `latest.json`.
    - The Tauri updater then swaps `/Applications/Notivelo.app` for the native app automatically, because both are tar.gz
      app bundles.
    - Needs a test on a real Mac: same bundle id, keychain access from the Tauri keyring item, and the sandbox container.
    - Keep `darwin-x86_64` on Tauri until the native app is universal.

### 4.3 When to remove `apps/desktop`

Remove it when **all** of these hold:
1. The Tauri MAS app has been replaced by native 2.0.0, released at 100% of the phased release.
2. `clients7d` `tauri-windows` and `tauri-mac` have been 0 (or near 0, with Devon's OK) for 14 days.
3. The final `latest.json` keys have been frozen (§4.1 step 3).

Expected: about 6–8 weeks after 2.0.0. Remove the following in one PR:
- `apps/desktop`
- the Tauri jobs in desktop.yml
- mac-app-store.yml
- the Tauri platform adapter (`src/platform/tauri*`)
- the `desktop:*` npm scripts
- the `TAURI_*` secrets

Keep `latest.json` generation for the `windows-native-*` keys, plus `darwin-*` if option B is chosen. Move it out of
`apps/desktop/scripts`.

---

## 5. Retiring Capacitor (apps/mobile)

### 5.1 iOS: the update replaces the app in place

Same bundle id, team, App Group and associated domains. The update keeps the app container: Keychain, App Group,
`Library/WebKit` and Application Support. That means the old data can be read; it just isn't yet.

| Item | Old (Capacitor) | Native | Carries over today? | Fix |
|---|---|---|---|---|
| **Sign-in** | refresh token in secure storage (`@aparajita/capacitor-secure-storage`, key `noteapp.refreshToken`, `afterFirstUnlockThisDeviceOnly`, default access group `<TEAM>.com.devswartz.notivelo`) | Keychain service `com.devswartz.notivelo.native`, account = server URL. `Keychain.swift` says: "nothing is shared or migrated" | **No: every user is signed out** | **One-time import** (§5.4) |
| Server choice | localStorage `noteapp.server*` | prod only in store builds | n/a | none |
| Offline page edits | y-indexeddb `noteapp-page-<id>` in WKWebView IndexedDB (origin `capacitor://localhost`) | nv-store SQLite | **No: unsynced edits stranded** | §6.2 |
| Offline cache (tree, tasks) | IndexedDB `noteapp-cache` | nv-store | no, but it is only a cache | nothing (refilled online) |
| Push | APNs token via `POST /notifications/devices {platform:'ios'}` | same route, same topic (bundle id) | yes, after sign-in: native registers again, and `device_tokens.token` is UNIQUE, so no duplicates | none. Check that the old token isn't left on a different user (UNIQUE upsert covers it) |
| Locked pages: Face ID device secret | secure storage `noteapp.lockedNotes.<userId>` | `DeviceUnlock` keychain item | no: the password works, Face ID must be set up again | optional: import it too (same §5.4 code); or accept and say so in What's New |
| App lock setting | localStorage | native settings | no | accept (off by default) |
| Share extension inbox | App Group `pendingShares` | same App Group and extension id | yes | check on a device |
| Today widget | App Group `todaySnapshot` | same | yes | check on a device |
| Deep links | `notivelo://`, universal links `/w/*` | the same, plus `/page/`, `/invite/`, `/shared/` | partly | **Server:** the AASA (`server/wellKnown.ts:80`) and assetlinks declare only `/w/*`. Add `/page/*`, `/invite/*` and `/shared/*`. A server-only release, safe ahead of 2.0.0 (old apps ignore paths they don't handle; check that the old app treats them as "open in app" without breaking) |

### 5.2 Mac App Store (Tauri MAS → native)

- The same sandbox container is kept.
- The Tauri token is in the keychain through the `keyring` crate: service `com.devswartz.notivelo`, account
  `noteapp.refreshToken@<server>`, in the login keychain. The item's access control is tied to the app's signature
  (bundle id plus team), so native should be able to read it. **Check on a real Mac** before relying on it.
- Import as in §5.4.
- Offline edits sit in WebKit storage under the container (§6.2).

### 5.3 Windows (Tauri → native)

Different apps, both installed.
- **Tauri token:** Credential Manager through `keyring`; service `com.devswartz.notivelo`, user
  `noteapp.refreshToken@https://app.notiveloapp.com`. The exact target-name format must be checked on a PC.
- **Native token:** PasswordVault `"Notivelo refresh token"`.

Because both apps can run at once (§4.1), the import must **not** reuse the Tauri token's family. See §5.4, step 3.

### 5.4 The sign-in import (needed on iOS, Mac and Windows; Android after the id change)

1. On first launch with no native token, look for the old token in the places in §5.1–5.3:
   - iOS: the Capacitor secure-storage item. Confirm its exact service and account attributes with a debug dump on a device
     that has 1.5.13 installed, before writing the code.
   - Mac: the Tauri keyring item.
   - Windows: the Tauri Credential Manager entry.
2. **iOS and Mac (the old app is gone):** `core.restoreSession(refreshToken:)` with the old token, store the rotated token
   in the native keychain at once (the offline audit's "token rotated" callback), then delete the old item. If refresh
   fails (expired: tokens live 30 days), show the normal sign-in, as today.
3. **Windows (the old app may still run):** a new server endpoint `POST /auth/fork`.
   - It is given a valid refresh token and returns a new, independent token family for the new client. The old family is
     left alone.
   - It is rate-limited and records the client kind, so `clients7d` shows the move.
   - It is used on all platforms, for simplicity. A slightly safer variant of step 2: fork, then delete the old item.
   - About 0.5 day of server work, plus tests. A server-only release, shipped before 2.0.0.
4. **OIDC:** the import must happen before production ever switches to `AUTH_MODE=oidc`. A forked local-mode token keeps
   working in `both` mode (`core-auth-migration.md`: "nothing already signed in is ever thrown out").
5. **Tests:**
   - core unit tests (fork, restore)
   - per-app UI tests with a planted old item
   - **one real-device run per platform**: install 1.5.13 from the store or TestFlight (or an old build), sign in, update
     to the RC, and stay signed in.

About 1 day per platform, plus 0.5 day for the server.

### 5.5 When to remove `apps/mobile`

- **iOS part:** after native 2.0.0 is at 100% on the App Store and 2.0.1 is out (one fix-forward cycle). Remove the iOS
  shell, the `ios` compile job and the Capacitor iOS plugins.
- **Android part:** only after native Android is live on Play and the APK users have been moved:
  - The last Capacitor APK gets a banner: "Get Notivelo from Google Play".
  - If applicationId and key are the same, Play updates the app in place.
- Then remove all of `apps/mobile`, mobile.yml, the `mobile:*` scripts and the Capacitor dependencies. Rebase
  apple-native's build number first (§1.3).
- Expected: iOS part about 4 weeks after 2.0.0; Android part with the Play launch plus 4 weeks.

---

## 6. Data and session risks, and rollback

### 6.1 Risk table

| # | Risk | Platform | Impact | Mitigation | Status |
|---|---|---|---|---|---|
| R1 | Signed out on update or switch | iOS, Mac, Windows, Android | every user must sign in again; some forget passwords | sign-in import (§5.4) | **must build** |
| R2 | Unsynced offline edits stranded in WebView storage | iOS, Mac, Windows (and Android later) | edits lost (only those never synced: offline and never reopened online) | §6.2 | **should build** |
| R3 | False sign-outs (401/403 deletes the token; rotated token written late, so the 60 s reuse revokes the family) | native, all | random sign-outs after the release | `status/offline-audit.md` fixes: core "token rotated" callback, about 0.5 day per app | **must build** |
| R4 | Cold start offline waits 30 s on `/auth/refresh` | native | app looks frozen offline | offline-audit fix (show stored data first) | **must build** |
| R5 | Token family revoked by Tauri and native running together | Windows, Mac direct download | both signed out | `/auth/fork` (§5.4 step 3) | must build |
| R6 | Feature gaps vs main (manual order, saved views, select mode; anything the PARITY pass finds) | native, all | users lose features they had yesterday | PARITY pass + one round (§1.5) | must check |
| R7 | Ink drawings on pages | iPad/Mac | native shows no ink (not wired) | until ink ships: show "This page has a drawing: open on the web" where a page has ink. Ink data stays on the server and is never removed by native saves; **verify that native saves keep the ink parts of the doc** (core corpus `settings-and-ink` covers reading; add an edit round-trip test) | **must check** |
| R8 | Intel Macs | Mac | no updates | universal build, or accept | Devon decides |
| R9 | Never run on real devices or a real Windows PC | all | crash or blocker after review | Devon's RC pass (§7 step 6) | must do |
| R10 | Face ID / Touch ID must be set up again | iOS, Mac | small annoyance | import the device secret, or say so | optional |
| R11 | Deep links `/page/`, `/invite/`, `/shared/` open the browser | iOS, Android | annoyance | AASA/assetlinks paths (§5.1) | server release |
| R12 | Android: no push, separate app id | Android | missed reminders; no update path | §3.4 | gated on Play |
| R13 | Production switched to OIDC before native OIDC ships | all native | nobody can sign in with a password | keep `AUTH_MODE=local` until native OIDC is merged and released | rule |

### 6.2 Stranded offline edits (R2)

- Normally y-indexeddb pushes edits as soon as the page connects. Only edits made offline that never reconnected before the
  update are at risk.
- **Recommended:** a one-time rescue in the native apps, using the same importer as §5.4.
  - **iOS and Mac:** a hidden `WKWebView` with a scheme handler for the old origin (`capacitor://localhost` on iOS; the
    Tauri origin in the Mac container) loads a tiny bundled page.
  - That page opens every `noteapp-page-<id>` IndexedDB database and returns the Yjs updates. The core then applies each
    update to the page and syncs it. Yjs merges, so applying an update the server already has is a no-op.
  - Then the databases are deleted.
  - **Windows:** the same through WebView2, pointed at Tauri's `EBWebView` user data folder (read-only copy).
  - About 1.5 days per platform family; it can ship in 2.0.1 if needed. WebKit keeps the data until the app deletes it.
- **Cheaper fallback:** none on iOS and Mac. Capacitor and Tauri builds can no longer be uploaded, so a "sync before you
  update" release of the old app is impossible. On Windows, the banner can say "open the old app once while online before
  you switch".

### 6.3 Server and web

- No server change comes with the merge.
- The server changes this plan needs are all additive and ship **before** 2.0.0 as ordinary server-only releases:
  - `/auth/fork`
  - the AASA path `/page/*` (shipped with `/auth/fork`); `/invite/*` and `/shared/*` ship with the App Store 2.0.0 release (§7 step 10a)
  - the Android package and certificate in assetlinks (Play app-signing SHA-256, once known)
- The web keeps running main's React app.
- The only web artefact from `rewrite/native` is the ink wasm. rust.yml checks it against the source, and e2e covers ink.

### 6.4 Rollback

| Layer | How to roll back |
|---|---|
| The merge commit on main | `git revert -m 1 <merge>` in a PR. Releases fall back to `NATIVE_REF=rewrite/native` (set the variable again). No user impact, because the merge changes no server or web behaviour. |
| Server-only pre-releases (`/auth/fork`, well-known paths) | re-promote the previous image tag (`:vX.Y.Z` → `:prod`, as in release.yml `promote`). The changes are additive, so the old clients don't care. |
| App Store (iOS/Mac) | No binary rollback exists. Instead: manual release plus 7-day phased release; **pause** the phased release in App Store Connect on a bad signal (crash rate, sign-out reports, `clients7d`). Fix forward with 2.0.1 (expedited review if needed). A build already submitted can be pulled before release ("Remove from review"). The old 1.5.13 stays live for anyone who hasn't updated until we release. |
| Microsoft Store | halt the gradual rollout in Partner Center; or resubmit the previous MSIX with a **higher** version (e.g. rebuild 1.5.66 as 2.0.0.1 from the pre-merge commit with `desktop.yml -f native_ref=<old sha>`). |
| Tauri `latest.json` | the GitHub release marked "Latest" decides what is fetched. To pull back, mark the previous release as Latest. |
| Android | Play: halt the staged rollout; the APK on GitHub stays as it is. |
| Data | Native never deletes server data. The import deletes the old token only after the new one is stored. The offline-edit rescue deletes the old IndexedDB only after the core has stored the update (then it syncs from the store). |

**Go/no-go signals during the phased release** (first 72 h):
- crash-free sessions ≥ 99% (App Store Connect, Partner Center)
- `clients7d.native.users` rising
- sign-in counts: a spike in `POST /auth/login` from native clients means R1 or R3 is not fixed
- no data-loss reports

---

## 7. Steps, owners and ETA

Day numbers count working days after the manager and Devon say go. **D** = needs Devon. **S** = server-only release
(manager, with the standing OK). Nothing is irreversible until step 9.

| # | Step | Owner | Days |
|---|---|---|---|
| 1 | Decisions: v2.0.0; Intel (universal or accept); Mac Tauri option A or B; manual + phased release for 2.0.0; Android applicationId → `com.devswartz.notivelo`; which §1.5 gaps block | **D** | 0 |
| 2 | PARITY pass against v1.5.66 (§1.5); one build round for the blocker rows; merge `rewrite/apple-task-scroll-cut` | manager + CMD Line | 1–3 |
| 3 | Offline-audit fixes R3/R4 (core "token rotated" callback; Apple and Windows) | core, apple, windows | 1–2 (parallel with 2) |
| 4 | `/auth/fork` + AASA path `/page/*` → **S** release (done: `/invite/*` and `/shared/*` wait for step 10a; assetlinks has no paths, Android takes them from its manifest) | server | 1 |
| 5 | Sign-in import (§5.4) on Apple and Windows; offline-edit rescue (§6.2) if in scope; welcome sheet; ink fallback check (R7); optional universal Mac | apple, windows, core | 2–3 |
| 6 | RC: ordinary release from `rewrite/native` → TestFlight + native Windows installer. **D**: real-device test on iPhone, iPad, Mac and a Windows PC, including updating *from 1.5.13* and staying signed in | **D** | 1–2 |
| 7 | Merge PR `release/native-merge` → main (§1.4), CI green. **D: go #1** | manager | 0.5 |
| 8 | **D**: new screenshots (iPhone 6.9"/6.3", iPad 13", Mac, Windows); App Review notes; check the review account signs in; MS Store listing text | **D** | parallel with 5–7 |
| 9 | `## v2.0.0` in whats-new.md + CHANGELOG; `scripts/release.sh <PR> --store` at 2.0.0 (App Store manual release + phased; MS Store 20%). **D: go #2** | manager | 0.5 |
| 10 | Review: Apple 1–3 days, Microsoft hours to 3 days. **D**: press "Release" in App Store Connect after approval | **D** | 1–3 |
| 10a | **S** release, together with pressing "Release" for 2.0.0: add `/invite/*` and `/shared/*` to `AASA_PATHS` (`server/wellKnown.ts`) and its test. Not earlier: the old Capacitor app (iOS 1.5.13) ignores those links, so claiming them would open the old app and do nothing. 1.5.13 users still in the phased rollout get that until they update | server | 0 (same day) |
| 11 | Watch for 72 h (§6.4 signals); then phased release continues to 100% | manager | 3–7 |
| 12 | Windows banner second stage; Mac banner (option A) or native Mac in `latest.json` (option B) in 2.0.x | windows/web | +1–2 weeks |
| 13 | **D**: Play Console (developer account, app `com.devswartz.notivelo`, app signing with the existing key), Firebase/FCM `google-services.json`; then native Android id change, FCM, parity rounds, internal → closed (12 testers × 14 days) → production | **D** + android | after Devon's setup: 1–2 weeks of work + 14-day closed test |
| 14 | Remove iOS part of apps/mobile (§5.5) | manager | about 4 weeks after 2.0.0 |
| 15 | Remove apps/desktop (§4.3) | manager | about 6–8 weeks after 2.0.0 |
| 16 | Remove rest of apps/mobile after the Play launch plus 4 weeks | manager | later |

**ETA:** iOS, Mac and Windows 2.0.0 in review about **7–9 working days** after the go (steps 1–9). Live after review, at
about 2 weeks, with the phased rollout to 100% a week later. Android depends on Devon's Play and FCM setup, then roughly 4–5
weeks including Google's closed-test period.

**Needs Devon, in one list:**
- the step 1 decisions
- real-device RC testing (step 6)
- screenshots and review notes (step 8)
- the two go's (the merge, the store release)
- pressing Release after approval
- Windows push/WNS setup in Partner Center
- the Play Console and Firebase setup
- reading `clients7d` (or asking the homelab agent) before removing Tauri
