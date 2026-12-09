# iOS signing in CI

The release workflow (`.github/workflows/mobile.yml`, job `ios`) archives the app and uploads it to TestFlight with Xcode's
**cloud-managed signing**: the App Store Connect API key (`ASC_KEY_P8`, `ASC_KEY_ID`, `ASC_ISSUER_ID`) plus `APPLE_TEAM_ID` let
`xcodebuild -allowProvisioningUpdates` create what it needs for the app and its extensions (App, ShareExtension, TodayWidget).
There is no `.p12` or provisioning profile to keep.

## The flow

0. **Import the reusable development certificate** (`APPLE_DEV_CERTIFICATE`, made once by `apple-dev-cert.yml`), so Xcode
   creates none.
1. **Record the certificates before the archive** (`scripts/ios-revoke-ci-certs.mjs snapshot`, using the same API key): the
   ids of every certificate in the account at that moment.
2. **Archive** with automatic signing (`CODE_SIGN_STYLE=Automatic`, `-allowProvisioningUpdates`, the API key). The archive is
   signed for development, which is what keeps the **App Group** and **push** entitlements in the app and both extensions.
3. **Export** with `method = app-store-connect`, automatic signing: Xcode re-signs everything with the account's cloud-managed
   **Apple Distribution** certificate and App Store profiles. First to a local `.ipa`.
4. **Verify** that `.ipa`: the app and each extension must be signed by an `Apple Distribution` authority and keep their App Group
   entitlement, and the app its push (`aps-environment`) entitlement. The log prints the authority and entitlement lines.
5. **Upload** to TestFlight (a second export with `destination = upload`).
6. **Revoke** the development certificate this run created, and only that one (`ios-revoke-ci-certs.mjs revoke`, `if: always()`).
   With step 0 in place there is none, so normally nothing is revoked.

## Shared Apple team: never revoke by name

The Apple team and the App Store Connect key are **shared with another project (Casa)**. Every certificate made through the API
is named "Apple Development: Created via API …", whoever made it, so a name proves nothing. On 2026-12-05 the old version of this
script (which revoked every "Created via API" development certificate) revoked Casa's certificates (for example B7Q3BV8988 and
79DM6MT4NA), and Casa's own name-based cleanup had revoked ours. Rule for both projects: **a workflow may only revoke a
certificate it can prove it created**; see `docs/audit/certificate-creation.md`.

## Why the revoke step

Automatic signing on a fresh macOS runner asks Apple for an *Apple Development* certificate on every run (they show up named
"Apple Development: Created via API …"), and the account has a small limit, so after enough releases the archive fails with
"Your account has reached the maximum number of certificates … No profiles for 'com.devswartz.notivelo'". The runner is thrown
away, so those certificates can never be reused. The fix is the imported certificate (step 0); the revoke step is only the
fallback for a run where Xcode still made one.

`scripts/ios-revoke-ci-certs.mjs` (ES256 token from the API key; no dependencies) revokes a certificate only if **all** hold,
otherwise it revokes nothing:
- the repository variable `APPLE_DEV_CERTIFICATE_SERIAL` is set, well-formed, and names a certificate that is in the account
  (fail closed);
- its id is not in the snapshot taken before the archive, and its `notBefore` falls in this run's window;
- its DER (and serial) equals the signing certificate extracted from this run's own archive (`codesign --extract-certificates`);
  a runner can only sign with a certificate whose private key is in its own keychain, so this proves the run made it;
- it is a development certificate, not allow-listed and not the imported one (`DEV_CERT_SERIAL`).

It never revokes by name, never touches "leftovers" from earlier runs, and no longer deletes profiles (Xcode-managed profile
names are shared with the other project too). It logs ids, serials and names (never a key), never fails the build, and
`revoke … --dry-run` only prints. `node scripts/ios-revoke-ci-certs.mjs list` prints every certificate read-only.

The API key needs the **Admin** role (certificates can only be revoked with it).

## What was tried instead, and failed (v0.4.5–v0.4.6)

- **Unsigned archive** (`CODE_SIGNING_ALLOWED=NO`) and signing at export: the exported app had no App Group entitlement, even
  with the entitlements copied into the archive by hand (export does not sign with them).
- **Archive with an Apple Distribution identity under automatic signing**: Xcode refuses ("X is automatically signed for
  development, but a conflicting code signing identity Apple Distribution has been manually specified").
- A stored distribution certificate with manual profiles would work too but needs a Mac or a signing script and secrets to renew
  every year; not used.

## What to check on a run

- "Record the certificates before the archive" logs how many it recorded; "Revoke the development certificate this run created"
  logs the archive's signing serial, each new certificate and why it was or was not revoked (normally: 0 revoked).
- The archive and export succeed; the log shows `Authority=Apple Distribution: …` for the app and each `.appex`, with
  `application-groups` (and `aps-environment` for the app).
- The build appears in App Store Connect → TestFlight.
- If the account is at its limit, nothing in CI frees it any more: Devon revokes certificates by hand after checking with the
  other project which ones are whose.
