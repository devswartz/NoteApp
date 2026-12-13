# App Store: switching to the native apps (cutover, 2026-12-08)

From now on the App Store gets the **native** iPhone/iPad and Mac apps (`apps/apple`, built from `rewrite/native` until it is
merged into `main`), not the old Capacitor iPhone app (`apps/mobile`) or the Tauri Mac app (`apps/desktop`). Devon decided this
on 2026-12-08. How releases work now: `docs/RELEASING.md` and `docs/STORE_RELEASES.md`.

## What changed in the pipeline

| Before | Now |
|---|---|
| `mobile.yml` job `ios` archived the Capacitor app and uploaded it to TestFlight on every tag | The `ios` job only compiles the Capacitor shell for pull requests; it never signs or uploads, and never runs on tags |
| `mac-app-store.yml` built the Tauri `.pkg` and uploaded it on every tag | No tag trigger and no upload: a manual run only keeps the `.pkg` as an artifact |
| `store-submit.yml` ran on every tag push and submitted when `docs/store/whats-new.md` had a section | No tag trigger. It is called by `apple-release.yml` for STORE releases only (or run by hand) |
| `apple-native.yml` (on `rewrite/native`) uploaded prototype builds as 1.99.x | Unchanged: still the fast TestFlight lane for work in progress |
| (none) | `apple-release.yml`: the native app at the **release version** (e.g. 1.5.36), iOS and Mac, on every release whose Apple target changed; store releases also submit both for review |

So the old app can no longer reach TestFlight or the App Store: nothing uploads a Capacitor or Tauri build to App Store
Connect any more.

## The App Store record

- Bundle id **`com.devswartz.notivelo`** for both platforms (`apps/apple/project.yml`: `PRODUCT_BUNDLE_IDENTIFIER`, iOS target
  `Notivelo` and Mac target `NotiveloMac`). This is the existing record: the Capacitor iOS app and the Tauri Mac app (universal
  purchase, `docs/MAC_APP_STORE.md`) both used it, and apple-native.yml's 1.99.x TestFlight builds for iOS and macOS already go
  there. Extensions keep the old ids (`com.devswartz.notivelo.ShareExtension`, `.TodayWidget`). `apple-release.yml` checks the
  bundle id of both exported apps before uploading.
- **Version**: `CFBundleShortVersionString` = the release version. It must be higher than the version live on each platform
  (`store-submit.mjs` stops with an error otherwise). The live versions are listed at the start of every Store submit run log
  ("iOS versions: …", "macOS versions: …").
  Checked 2026-12-08 (read-only Store submit dry run 48066001597): live **iOS 1.5.13** and **macOS 1.5.13** (the Capacitor and
  Tauri apps); the newest old builds are iOS 1.5.32 build 170 and macOS 1.5.32 build 30. Any release version from 1.5.33 on is
  higher, and every native build number (`<n>.<m>.<k>`, n ≥ 170) is higher than the old ones.
- **Build number**: `scripts/apple-build-number.mjs` reads every build of the app in App Store Connect (both platforms, all
  versions) and bumps the third part of the highest (`512.279` → `512.279.1`). Same number for iOS and Mac. It is higher than
  any earlier upload (macOS requires that) and lower than apple-native.yml's next prototype build (`<mobile run>.<run>`).
- **Signing**: as apple-native.yml's TestFlight uploads (docs/audit/certificate-creation.md): the App Store Connect API key,
  automatic signing, the one imported development certificate **N7HU9J9R49** for the archive, and the team's cloud-managed
  **Apple Distribution** certificate for the export (Xcode cloud signing: no distribution certificate or profile is stored or
  created by us). The run stops before the archive if `APPLE_DEV_CERTIFICATE` is missing or the allow-listed certificate is
  no longer in the account, instead of letting Xcode create one. **apple-release.yml has no revoke step**: its only certificate
  API call is a read-only list. No certificate was revoked by this change.
  **The Mac archive is unsigned** (`CODE_SIGNING_ALLOWED=NO`, then ad hoc with `NotiveloMac.entitlements`), as in
  apple-native.yml: with the push entitlement, automatic Development signing of a Mac archive needs a Mac App Development
  profile, which Apple only makes when the team has a registered Mac. v1.5.71's Mac archive failed on exactly that ("Your team
  has no devices from which to generate a provisioning profile"). The export still signs with Apple Distribution and the
  Mac App Store profile (aps-environment production, checked).

## Pre-flight checklist for the first native submission

Checked on `rewrite/native` at `bef4e623` (2026-12-08). Fixes on branch **`rewrite/apple-store-preflight`** (commit `ac26c328`),
to be merged into `rewrite/native` by the manager (Apple train).

| Check | Result |
|---|---|
| Privacy manifest | `Resources/PrivacyInfo.xcprivacy` in the iOS and Mac app, own manifests in the share extension and widget; no tracking. Required-reason APIs: UserDefaults (CA92.1), file timestamps (C617.1), boot time (35F9.1). **Fixed:** the app also reads the App Group suite (`SharedStore`), so UserDefaults also declares **1C8F.1**. |
| Export compliance | `ITSAppUsesNonExemptEncryption = false` in the iOS and Mac Info.plist (project.yml). Store submit also answers "no non-exempt encryption" for a build without it. |
| Permission strings | Face ID (`NSFaceIDUsageDescription`) and camera (`NSCameraUsageDescription`) are used and described. Photo picker and notifications need none. Mac: Touch ID and open/save panels only; sandbox (network client, user-selected files) and hardened runtime on. |
| Account deletion | Settings > Profile > Delete account… calls `DELETE /auth/account` (shared code, iOS and Mac). |
| Sign in with Apple | Not required: sign-in is email and password only (Microsoft appears only for the OneNote import, not as a login). |
| "Native preview" on the sign-in screen | **Fixed:** store builds show only the version. |
| Hidden staging-server switch (long-press on the version) | **Fixed:** not in store builds. |
| Mac self-updater | **Fixed:** guideline 2.4.5 forbids an own updater in Mac App Store apps (it was only switched off at run time by the receipt check). Store builds compile without `SelfUpdater.swift`, its menu item and its launch check. |
| Debug/preview launch flags (`-previewSignedIn`, corpus, `-demoEdit`) | Only reachable by launch argument; fine. |
| Purchases, private APIs | None. |
| App icons, category, minimum OS | Complete iOS and Mac icon sets; Mac category productivity; iOS 17 / macOS 14. |
| Review account and notes | Reused from App Store Connect (store-submit does not change them). Store submit now checks, before submitting, that the review sign-in is filled in (it logs only "set"/"MISSING", never the account or password) and stops otherwise. |

"Store builds" = compiled with `SWIFT_ACTIVE_COMPILATION_CONDITIONS=APP_STORE`, which `apple-release.yml` sets for both archives.
apple-native.yml's 1.99.x builds and Debug builds are unchanged (they keep the preview footer, the staging switch and, on a
direct-download Mac build, the updater).

### Not verified / risks

- **Mac architecture.** The native Mac app is built for Apple silicon only (`EXCLUDED_ARCHS[sdk=macosx*]: x86_64`), while the
  live Tauri Mac app is universal. Intel Macs will no longer get updates. App Store Connect accepted the arm64-only 1.99.x
  TestFlight uploads on this record; whether App Review raises it is unknown.
- **Review notes**: updated for the native app (iPhone, iPad and Mac, with and without passwords on) in
  `docs/store/app-store-listing.md` "Review account"; paste them into App Store Connect for both platforms (the pipeline
  doesn't change them).
- **Screenshots and description** stay as they are for this round (they show the old app's look).
- The review account's password itself can't be checked by CI (only that it is filled in): sign in once with it before the
  first store release.

## When the first native App Store submission happens

The first **store release** (`scripts/release.sh <PR> --store`, or `release.yml` with `store=true`) after this pipeline and the
pre-flight branch are merged. The Apple target always builds on it (there is no `store-apple-*` tag yet), so it uploads the
native iOS and Mac builds at the release version and submits both for review, released automatically after approval. Ordinary
releases before then only upload native builds to TestFlight.

For that first submission there is no earlier store tag, so What's New would be only that release's CHANGELOG section. Write a
`## vX.Y.Z` section in `docs/store/whats-new.md` in the release PR instead ("All-new native app …"): a section there always wins.

Pre-merge test: see the pull request ("Test runs").

## Pre-merge test (2026-12-08)

`apple-release.yml` was run from the pull request branch (temporary push trigger, since removed) as version **1.5.99**, TestFlight
**internal only** (such a build can never be attached to an App Store version), native source `rewrite/apple-store-preflight`
(`ac26c328`), compiled with `APP_STORE`:

- Run 48069213143: success. Build number from App Store Connect: 185 builds, highest `175` → **`175.0.1`**. iOS
  `com.devswartz.notivelo 1.5.99 (175.0.1)` and macOS `com.devswartz.notivelo 1.5.99 (175.0.1)` exported with Apple Distribution
  (cloud signing), uploaded, iOS processed to VALID. So versioning, bundle ids, distribution signing and the `APP_STORE` build work.
- Run 48065929704 (before it) failed on a line continuation in the workflow, fixed.

**Certificate finding.** The reusable development certificate **N7HU9J9R49** is no longer in the Apple account (the revoke step:
"The allow-listed certificate … is not in the account"), although the repository variable still names it. The imported copy
still looked valid in the runner's keychain, so Xcode created a new development certificate for the archive (`Apple
Development: Created via API`, serial `1BCA7BFE40092198681FBEA0C115C43B`), and the proof-based revoke step left it alone (fail
closed: the log says "nothing is revoked"). The earlier run 48065929704 also revoked nothing ("No signing certificate extracted
from this run's archive … nothing is revoked"). Nothing was revoked by hand. apple-native.yml `[testflight]` runs will create
one on every run until a replacement exists.

Later the same day the manager reported that the team has **no** development certificates left: N7HU9J9R49, 68KYHBPJTB,
LV7AD7JG99 and the test run's 1BCA7BFE… are all gone, not revoked by Casa; the cause is being investigated. Until then the
revoke step was removed from `apple-release.yml` altogether, and Apple test runs are paused.
`apple-release.yml` now checks before the archive that the allow-listed certificate is still in the account and **stops**
otherwise, so a release never mints a certificate.

### Cause: main's mobile.yml revoked them by name

`main`'s `mobile.yml` job `ios` still ran the **old** `scripts/ios-revoke-ci-certs.mjs` (revoke every "Created via API"
development certificate, no allow-list, "keeping 0") before and after each Capacitor TestFlight upload, and `release.yml`
dispatched it with `testflight=true` on every release. This was the open item in `docs/audit/certificate-creation.md` ("main:
mobile.yml (2 steps) … would revoke the reusable certificate"). Evidence from the run logs:

- Run 47851351739 (v1.5.16, 2026-12-07 15:13Z): "5 development certificate(s) in the account; 5 "Created via API"; keeping 0",
  revoking 58XN6473L5, **68KYHBPJTB**, **LV7AD7JG99**, LW98B7Q8A4 and **N7HU9J9R49**.
- Every release since (v1.5.17 … v1.5.35, 2026-12-07/08) revoked each certificate that existed at that moment the same way
  (e.g. v1.5.35, run 48068836339: UQ2F4K6CZ7, TFGVC2F4N9). The test run's 1BCA7BFE… (made ~13:30Z on 2026-12-08) was gone by
  the next such run (v1.5.36, run 48071453105).

This change removes both steps (the `ios` job no longer signs, uploads or revokes), so `main` has no revoke step left.

### Replacement certificate (done 2026-12-08)

After PR #235 removed main's name-based revoke, the stale secrets and variable were deleted and `apple-dev-cert.yml` (run
48092252598, branch `rewrite/ci-dev-cert-again`) created the replacement **`89KGPNJL39`** (serial
`6DE56E429816B3967BFBF7C45E9E3C30`). `APPLE_DEV_CERTIFICATE`, `APPLE_DEV_CERTIFICATE_PASSWORD` and
`APPLE_DEV_CERTIFICATE_SERIAL` are set again, so `apple-release.yml` and `apple-native.yml` reuse it. Details:
`docs/audit/certificate-creation.md` on `rewrite/native`.
