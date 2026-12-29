# Store releases (App Store iOS + Mac, Microsoft Store)

Since 2026-12-08 store submissions are bundled: **only a STORE release submits**, and it submits to every store whose app
changed since that store's last submission. Ordinary releases ship the web and, when their code changed, the Windows
installers (website and auto-update) and a native **TestFlight** build (iOS + Mac): TestFlight is the fast lane, the stores
follow every few days. Android is retired: releases never build it. The App Store gets the **native** apps (`apps/apple`); the old Capacitor iPhone app and Tauri Mac app are no
longer uploaded (`docs/store/apple-native-cutover.md`).

## How to make a store release

```sh
scripts/release.sh <PR number> --store       # or: gh workflow run release.yml -f store=true
```

The owner (or the manager, with the owner's standing OK from 2026-12-08) decides which release is a store release. No other
approval is needed: the store submissions start by themselves. Details of the Release workflow: `docs/RELEASING.md`.

## What happens

1. **Plan** (`scripts/release-plan.mjs --store true`): for the App Store (target apple) and the Microsoft Store (target
   windows), each store target that changed in this release, or since its last store submission (tag
   `store-<target>-vX.Y.Z`), is built and submitted. Unchanged since its last submission: skipped, said so in the plan.
2. **App Store**: `apple-release.yml` first runs the Apple test suites (`apple-checks.yml` and the Apple BDD in `bdd.yml`;
   if they fail, nothing is uploaded or submitted), then builds the native iPhone/iPad and Mac apps from the release's native commit at the release
   version, uploads both to App Store Connect, then calls **Store submit** (`store-submit.yml`, `scripts/store-submit.mjs`)
   for iOS and macOS. Each submit job waits for its build to finish processing (state VALID; up to 90 minutes), reuses the
   platform's editable version (renamed) or creates one, attaches the build, sets What's New, replaces the screenshots with `docs/store/screenshots/` (below), sets the App Review notes from
   `docs/store/review-notes.txt` (empty contact and demo account fields are copied from the live version) and checks that the
   sign-in is filled in, sets **release automatically after approval**, and submits for review. Description and keywords stay
   as they are.
3. **Microsoft Store**: `desktop.yml` builds the Store MSIX and `microsoft-store.yml` makes the submission with What's New and
   **commits** it, following it to PreProcessing (`docs/store/windows-store-updates.md`). This happens only if the Windows
   BDD job passed. With the variable `NV_WIN_UI_RUNNER` not `true` that job is skipped, nothing is submitted to the Microsoft
   Store and Release results fails.
4. **Recorded**: when a store's submission succeeded, the **Release results** run (`release-finish.yml`) creates `store-apple-vX.Y.Z` /
   `store-windows-vX.Y.Z` (at the native commit), which the next store release compares against and takes its What's New from.
5. **Results** are in the Release results run's summary: one row per store (and per platform for the App Store).

**A version still in review is replaced.** If a platform has a version Waiting for Review or In Review (the last store
release, say), its review submission is cancelled and it is resubmitted with the new build and number. It never replaces a
newer version with an older one, and never touches a version that is Pending Developer Release or already live (the run stops
with an error instead).

**One submission per platform at a time** (concurrency groups `store-submit-ios` / `store-submit-macos`, `microsoft-store`).

The App Store build is found by version (`CFBundleShortVersionString` = the release version); the highest build number of that
version is used. Native build numbers are dotted (`512.279.1`) and compared part by part.

Secrets: `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8` (Admin key), `APPLE_TEAM_ID`, `APPLE_DEV_CERTIFICATE(_PASSWORD)` and the
variable `APPLE_DEV_CERTIFICATE_SERIAL` (Apple); `MS_STORE_*` (Microsoft).

## What's New

Every CHANGELOG.md section since the store's last submission, newest first, combined: the same headings ("Changed", "Fixed")
merged, repeated lines dropped, developer-facing bullets left out (`scripts/store-whats-new.mjs`), and cut to the store's limit
(App Store 4000, Microsoft Store 1500 characters) with "…and more improvements." A **`## vX.Y.Z` section in
`docs/store/whats-new.md` wins** when the release has one: write one when the combined changelog would read badly (the first
native App Store release, a big feature). Check locally:

```bash
node scripts/store-whats-new.mjs v1.5.40 --since v1.5.36 --explain              # App Store text
node scripts/store-whats-new.mjs v1.5.40 --since v1.5.36 --limit 1500            # Microsoft Store text
```

The first store release per store has no `store-*` tag yet: its text is that release's own section (write a whats-new.md section).

## Retrying, or submitting by hand

- **App Store**: Actions → **Store submit** → Run workflow on `main` with `tag` = e.g. `v1.5.40`, platforms both / ios / macos,
  `since` = the last App Store version (optional), **dry_run** to only read and log. The builds must already be in App Store
  Connect (re-run `apple-release.yml` on the tag if not). Re-running is safe: a version already submitted with the same build,
  approved or live is left alone.
- **Microsoft Store**: `docs/store/windows-store-updates.md` ("Retrying").
- A by-hand submission doesn't create the `store-*` tag; create it if the next store release should start its What's New there:
  `gh api -X POST repos/{owner}/{repo}/git/refs -f ref=refs/tags/store-apple-v1.5.40 -f sha=<native commit>`.

## Skipping

Don't pass `--store`. To stop a store submission that is still waiting for its build, cancel the Apple release run (or its
App Store submit jobs) in Actions before it submits.

## Screenshots

(`docs/store/screenshots/windows/` holds the Microsoft Store screenshots; see `docs/store/windows-store-updates.md`.)

`docs/store/screenshots/<device>/*.png`, in file name order, are the App Store screenshots (`scripts/store-screenshots.mjs`):
`iphone-6.9` -> APP_IPHONE_67 (1320x2868), `iphone-6.3` -> APP_IPHONE_61 (1206x2622), `ipad-13` -> APP_IPAD_PRO_3GEN_129
(2064x2752, either orientation), `mac` -> APP_DESKTOP (2880x1800). The API has no APP_IPHONE_69/63 types: 6.9" and 6.3" go in
the 6.7"/6.1" slots. Store submit replaces them on the version before it submits (unchanged sets are left alone; a missing
folder leaves that device as it is). Sizes are checked; nothing is resized.

On their own, for a version that already exists: Actions -> **Store screenshots** (`store-screenshots.yml`), or
`gh workflow run store-screenshots.yml -f version=1.5.88 -f platforms=both -f dry_run=false`. Apple only allows screenshot
changes while the version is editable (Prepare for Submission, Rejected, Metadata Rejected, Developer Rejected, Invalid Binary;
[app statuses](https://developer.apple.com/help/app-store-connect/reference/app-and-submission-statuses): screenshots can't be
uploaded or edited while Waiting for Review). A version in review is refused with an error; the script never removes a version
from review. To change them then: remove it from review in App Store Connect, run the workflow, resubmit (or run Store submit
for the tag, which cancels the review, replaces the screenshots and resubmits).

## Still needs a person

- **Making new screenshots** when the UI changes noticeably: commit them to `docs/store/screenshots/` (below).
- **Description, keywords, promotional text, privacy answers, age rating**: in App Store Connect / Partner Center.
- **App Review**: questions in Resolution Center, rejections (fix, make a new store release), and the review account staying
  valid (Store submit checks that its sign-in is filled in, not that the password works).
- **A version Pending Developer Release** (only if someone switched to manual release) must be released or rejected by hand.
- **A failed submit** (missing metadata, a new required screenshot size, an export compliance question) stops with an
  `::error::` naming the problem: fix it in App Store Connect and run Store submit again for the tag.

Export compliance: `ITSAppUsesNonExemptEncryption = false` is in the native iOS and Mac apps' Info.plist (`apps/apple/project.yml`),
so builds don't ask. For a build without it, the job answers "no non-exempt encryption" (HTTPS only) before attaching it.
