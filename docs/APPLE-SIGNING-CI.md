# Apple signing in CI: stored certificates, manual signing, no cloud signing

Status 2026-12-16. Related: `docs/audit/certificate-creation.md` (history of the development certificates since 2026-12-03),
`docs/IOS-SIGNING.md` (the older cloud-signing set-up).

## Why

Notivelo shares its Apple Developer team with Stavro Graphics. The team hit Apple's "maximum number of certificates", because
cloud signing (`xcodebuild -allowProvisioningUpdates` with the App Store Connect key) creates an **"Apple Development: Created via
API"** certificate on a fresh runner whenever it has no valid identity. This also happens when the imported certificate is valid
locally but has been revoked in the account: on 2026-12-07/08 every run imported the revoked `N7HU9J9R49`, and Xcode created
a new certificate each time. Stavro moved to manual signing with one stored Apple Distribution certificate. All three Apple
Distribution slots are taken (Notivelo, Stavro, X32 Simulator), so **no new distribution certificate can be created, and none
is needed**: Notivelo's distribution certificate and its private key are already stored as a secret.

Goal: **no CI path can create a certificate.**
- Every signed build signs manually, with stored certificates and stored profiles, and runs without `-allowProvisioningUpdates`.
- Test and simulator builds use `CODE_SIGNING_ALLOWED=NO`.

## Inventory (2026-12-16)

The data comes from two read-only runs:
- `apple-signing-inventory.yml` run 49802953046 (account);
- run 49803978140 (stored secrets: subjects, serials and profile contents; never keys).

The tooling: `scripts/ci/apple-signing-inventory.mjs` uses GET requests only, and `scripts/ci/apple-signing-secrets.py`
describes the secrets.

### Certificates in the account (8)

| id | type | serial (start) | expires | whose / stored as |
|---|---|---|---|---|
| `JV9V63MS6Z` | DISTRIBUTION (Apple Distribution) | `27F26537…` | 2027-11-14 | **Notivelo**; secret `APPLE_MAS_APP_CERTIFICATE` (with key) |
| `BG6LVP4HX7` | MAC_INSTALLER_DISTRIBUTION | `4A80E06C…` | 2027-11-14 | **Notivelo**; secret `APPLE_MAS_INSTALLER_CERTIFICATE` (with key) |
| `92KCV343G2` | DEVELOPER_ID_APPLICATION_G2 | `6ADC6F03…` | 2027-12-11 | **Notivelo** desktop; secret `APPLE_CERTIFICATE` |
| `89KGPNJL39` | DEVELOPMENT (Created via API) | `6DE56E42…` | 2027-12-08 | **Notivelo** reusable CI dev cert; secret `APPLE_DEV_CERTIFICATE`, `vars.APPLE_DEV_CERTIFICATE_SERIAL` |
| `9PVL53TAGK` | DEVELOPMENT (Created via API) | `5E306CDE…` | 2027-12-08 | **Notivelo**, unused leftover (below) |
| `V4B5VBS394` | DEVELOPMENT (Created via API) | `7514CB2E…` | 2027-12-08 | **Notivelo**, unused leftover (below) |
| `M4HR5M9S5N` | DISTRIBUTION | `75B188A1…` | 2027-10-29 | X32 Simulator (profile "X32 Simulator App Store") |
| `QC9QD2LU5H` | DISTRIBUTION | `25F278E0…` | 2027-12-16 | Stavro Graphics (profile "Stavro Graphics M0 App Store CI") |

### Profiles in the account (3)

| id | type | name | bundle id | certificate |
|---|---|---|---|---|
| `6BA24TNUKV` | MAC_APP_STORE | Notivelo Mac | com.devswartz.notivelo | JV9V63MS6Z |
| `AD755ZP7B9` | | Stavro | | Stavro |
| `C8Z899VCTX` | | X32 | | X32 |

The account has **no iOS App Store profile for Notivelo**. Cloud signing made those on the fly as Xcode-managed profiles, and
they do not persist in this list.

Notivelo bundle ids are `com.devswartz.notivelo`, `com.devswartz.notivelo.ShareExtension` and
`com.devswartz.notivelo.TodayWidget`, all UNIVERSAL. The account also holds the older `com.devswartz.noteapp*` ids and other
projects' ids.

### Stored secrets

| secret | contents |
|---|---|
| `APPLE_MAS_APP_CERTIFICATE` (+`_PASSWORD`) | Apple Distribution, serial `27F26537…` = **JV9V63MS6Z**, 1 private key |
| `APPLE_MAS_INSTALLER_CERTIFICATE` (+`_PASSWORD`) | 3rd Party Mac Developer Installer, serial `4A80E06C…` = BG6LVP4HX7, with key |
| `APPLE_MAS_PROVISION_PROFILE` | "Notivelo Mac", Mac App Store profile, expires 2027-11-14. Entitlements: aps-environment production, app group `group.com.devswartz.notivelo`, associated domains, keychain access groups. Holds certificate 27F26537 (JV9V63MS6Z) |
| `APPLE_DEV_CERTIFICATE` (+`_PASSWORD`) | Apple Development 89KGPNJL39, serial `6DE56E42…`, 1 key |
| `APPLE_CERTIFICATE` (+`_PASSWORD`) | Developer ID Application 92KCV343G2 (desktop.yml, not App Store) |
| `ASC_KEY_P8`, `ASC_KEY_ID`, `ASC_ISSUER_ID`, `APPLE_TEAM_ID` | App Store Connect API key (upload, read-only inventory) |
| `APPLE_IOS_*_APPSTORE_PROFILE`, `APPLE_DIST_P12_BASE64` | **not set** |

### Workflows that sign, before this change

| workflow (branch) | how it signs | certificate used / created | how often | secrets |
|---|---|---|---|---|
| `apple-release.yml` (main): **iOS** | archive and export: `-allowProvisioningUpdates`, automatic | Archives with imported dev cert 89KG and exports Apple Distribution through cloud signing. **Creates a dev cert** if 89KG is missing or revoked, guarded since e46eef01 (stops if 89KG is not in the account) | Dispatched by release.yml per store tag (a few a week) | ASC_*, APPLE_TEAM_ID, APPLE_DEV_CERTIFICATE(+PW), vars.APPLE_DEV_CERTIFICATE_SERIAL |
| `apple-release.yml` (main): **Mac** | unsigned archive, ad hoc, export `-allowProvisioningUpdates` automatic | Cloud export with Apple Distribution and the installer certificate. Could create a cloud-managed distribution certificate if none is usable | same | ASC_*, APPLE_TEAM_ID |
| `apple-native.yml` (rewrite/native): **iOS** | same as main iOS, **without** the still-in-account guard | Dev cert 89KG imported; on 12-07/08 the revoked N7HU was imported and each run created a new dev cert | Every `[testflight]` push or dispatch on rewrite/** (57 archive runs 12-05..12-15) | same as main |
| `apple-native.yml` (rewrite/native): **Mac** | as main Mac | as main Mac | same | ASC_*, APPLE_TEAM_ID |
| `mobile.yml` (rewrite/native only): Capacitor iOS TestFlight | `-allowProvisioningUpdates`, automatic | Dev cert (imported or **created**) | tags `v*.*.*` / `mobile-v*` on native commits, dispatch `testflight` | ASC_*, APPLE_DEV_CERTIFICATE. **Removed on main in PR #235** |
| `apple-dev-cert.yml` (rewrite/native) | ASC API `POST /v1/certificates` | **Creates one** DEVELOPMENT certificate, on purpose | Manual, one-off (2K2B…, N7HU…, 89KG…) | ASC_* |
| `mac-app-store.yml` (main, Tauri, retired) | manual, stored p12 and profile | JV9V63MS6Z + BG6LVP4HX7 | dispatch only | APPLE_MAS_* |
| `desktop.yml` | Developer ID, manual | 92KCV343G2 | releases | APPLE_CERTIFICATE |
| `xcode-cloud.yml` | Xcode Cloud manages its own signing | Apple-managed cloud certificates (do not use a team slot) | manual | — |
| `apple-checks.yml`, `bdd.yml`, `mobile.yml` ios build, apple-native simulator/Mac builds | **`CODE_SIGNING_ALLOWED=NO`** | none | every push/PR | none |

Test and simulator builds already use `CODE_SIGNING_ALLOWED=NO` everywhere; the Mac Release ad-hoc artifact signs with `-`.

## The plan

1. **Mac (done in this change, no new secrets).** The Mac archive is unsigned and then signed ad hoc with its entitlements, as
   before. The export is now **manual**:
   - a temporary keychain holds `APPLE_MAS_APP_CERTIFICATE` (Apple Distribution JV9V63MS6Z) and `APPLE_MAS_INSTALLER_CERTIFICATE`;
   - the `APPLE_MAS_PROVISION_PROFILE` profile is installed;
   - ExportOptions use `signingStyle manual`, `signingCertificate "Apple Distribution"`,
     `installerSigningCertificate "3rd Party Mac Developer Installer"` and `provisioningProfiles {com.devswartz.notivelo: <UUID>}`;
   - there is **no `-allowProvisioningUpdates`**; the API key is passed only so that `destination upload` can upload.
   - Shared logic: `scripts/ci/apple-manual-signing.sh`.
2. **iOS (dormant until Devon adds three profiles).** Once `APPLE_IOS_APPSTORE_PROFILE`, `APPLE_IOS_SHARE_APPSTORE_PROFILE` and
   `APPLE_IOS_WIDGET_APPSTORE_PROFILE` all exist, the iOS step:
   - archives unsigned;
   - signs the extensions and then the app ad hoc with their entitlements (the Mac pattern);
   - exports manually with the same distribution certificate and the three profiles;
   - runs without `-allowProvisioningUpdates`.

   Until then it keeps the imported dev certificate 89KG, now with two guards. The run **fails** instead of letting Xcode create
   a certificate when:
   - `APPLE_DEV_CERTIFICATE` is missing or invalid (on native this was a warning before); or
   - 89KG is no longer in the account (this guard now exists on native too).
3. **Reuse the existing distribution certificate.** JV9V63MS6Z is stored with its key, and its profiles live until 2027-11-14.
   No new distribution certificate is created. `APPLE_MAS_APP_CERTIFICATE` is the distribution .p12 for iOS too, so no new .p12
   secret is needed. If wanted, Devon can store the same .p12 again as `APPLE_DIST_P12_BASE64` / `APPLE_DIST_P12_PASSWORD`
   under a platform-neutral name; nothing requires it.
4. **Capacitor iOS TestFlight on rewrite/native:** removed (as PR #235 did on main).
5. **`apple-dev-cert.yml`** stays as a manual, approval-only tool. After iOS moves to manual signing it is no longer needed.
6. **After the switch:** revoke the leftover dev certificates (below), then 89KG. Remove `APPLE_DEV_CERTIFICATE`,
   `APPLE_DEV_CERTIFICATE_PASSWORD` and `vars.APPLE_DEV_CERTIFICATE_SERIAL`. Remove the import, snapshot and revoke steps.

## What Devon must do (Apple side + secrets)

1. In developer.apple.com → Profiles, create three **App Store** (iOS "App Store Connect") profiles. Each one uses certificate
   **JV9V63MS6Z** (Apple Distribution, expires 2027-11-14). A profile does not use a certificate slot.

   | profile (suggested name) | bundle id | capabilities that must be on the App ID |
   |---|---|---|
   | Notivelo iOS App Store CI | `com.devswartz.notivelo` | App Groups (`group.com.devswartz.notivelo`), Push Notifications, Associated Domains |
   | Notivelo Share App Store CI | `com.devswartz.notivelo.ShareExtension` | App Groups |
   | Notivelo Widget App Store CI | `com.devswartz.notivelo.TodayWidget` | App Groups |

2. Add them as repository secrets (base64 of each `.mobileprovision`, e.g. `base64 -i X.mobileprovision | pbcopy`):
   - `APPLE_IOS_APPSTORE_PROFILE`
   - `APPLE_IOS_SHARE_APPSTORE_PROFILE`
   - `APPLE_IOS_WIDGET_APPSTORE_PROFILE`
3. Optional: add `APPLE_DIST_P12_BASE64` / `APPLE_DIST_P12_PASSWORD` (the same .p12 as `APPLE_MAS_APP_CERTIFICATE`). Not
   required.
4. Run `apple-signing-inventory.yml` to check the new secrets. It prints each profile's UUID, its app id and the serials of its
   certificates, which must include `27F26537…`. Then run one TestFlight build.
5. Later, revoke the certificates listed below, **by id only**, never by name ("Created via API" names are shared with Stavro).

## Notivelo-made development certificates that can be revoked later

Revoke nothing now. Each certificate is matched to the run that created it. An API-created certificate's expiry stamp is its
creation time + 1 year − 10 minutes (calibrated on 89KGPNJL39: created 15:25:25Z, stamp 2027-12-08T15:15:25Z).

| id | serial | created (from stamp) | evidence | revoke when |
|---|---|---|---|---|
| **`9PVL53TAGK`** | `5E306CDE1135BDD13A25117ED76EDF64` | 2026-12-08 ≈14:20:12Z | apple-native run **48074234930** (rewrite/native). Its pre-archive snapshot at 14:19:34 counted 5 certificates. The log shows the archive "signed by serial 5E306CDE…", and the revoke step failed closed because the allow-listed N7HU was no longer in the account. It is not a stored secret, and no run has used it since 12-08 17:12 (every run since 48115369194 signs with 89KG) | any time: nothing uses it |
| **`V4B5VBS394`** | `7514CB2E5EAFF2122C231EE249470016` | 2026-12-08 ≈13:48:19Z | Inside iOS TestFlight job 147495081860 of **Mobile v1.5.36** (run **48071453105**, main's old mobile.yml). The job ran 13:44:52–13:50:39 and was cancelled before its revoke step. The job log has expired (BlobNotFound), so the match is by time. No other Notivelo signing job, and no run in another devswartz repository, overlaps the window. The workflow made and revoked certificates like this one: the previous run, v1.5.35 (48068836339), revoked TFGVC2F4N9 and UQ2F4K6CZ7 | any time: nothing uses it |
| `89KGPNJL39` | `6DE56E429816B3967BFBF7C45E9E3C30` | 2026-12-08 15:25:25Z | apple-dev-cert.yml run 48092252598 (docs/audit/certificate-creation.md). **In use** | only after iOS signs manually on main, rewrite/native and any self-hosted branch; then delete its secrets and variable |

Other certificates (Stavro's `QC9QD2LU5H` and X32's `M4HR5M9S5N`) belong to the other projects and must not be touched. All 10
certificates Notivelo created on 12-07/08 other than 9PVL53TAGK are already gone from the account, including a certificate from
apple-release run 48069213143, serial `1BCA7BFE…`. On 12-15 the count rose from 7 to 12 and later fell to 8. In that window
Notivelo ran only unsigned builds and runs that reused 89KG, so that rise was not Notivelo's.

## Caveats

- **Upload without `-allowProvisioningUpdates`.** `xcodebuild -exportArchive` with `destination upload` and only the key flags is
  the intended path, and it keeps `testFlightInternalTestingOnly`. If Apple rejects it, the fallback is to export the
  `.pkg`/`.ipa` locally (already done for the checks) and upload with `xcrun altool --upload-package` and the same key, which is
  what Stavro does.
- **rewrite/ci-self-hosted** rewrites `apple-native.yml` too. When it merges, it must keep manual signing (or take this file's
  signing steps).
- The iOS manual path runs only once the profiles exist. Its first run is the real test: check the entitlements printed for each
  bundle (App Groups on all three; aps-environment and associated domains on the app).
