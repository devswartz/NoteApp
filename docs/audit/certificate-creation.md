# "Created via API" development certificates in Apple Developer

Audit of 2026-12-03. Read-only: the Apple API was not called, nothing was deleted or revoked. Evidence is the workflow files on
`rewrite/native` and the GitHub Actions logs (`gh run view --log`).

## Cause

Automatic signing with `xcodebuild -allowProvisioningUpdates -authenticationKeyPath/-ID/-IssuerID` on a fresh GitHub runner.
The runner's keychain holds no development certificate, so Xcode asks Apple (through the App Store Connect API key) for a new
**Apple Development** certificate, which Apple names `Apple Development: Created via API (<id>)`. The runner is thrown away, so
the certificate is never reused. One new certificate per run that archives; the logs show
`Signing Identity: "Apple Development: Created via API (…)"` for the iOS archive and again for the Mac archive.

Why development and not distribution: the archive is deliberately signed for development (it keeps the App Group and push
entitlements; see `docs/IOS-SIGNING.md`) and only the export re-signs with the account's Apple Distribution certificate. The
export steps create no development certificate.

## Which steps

| Workflow | Step | Creates a certificate? |
|---|---|---|
| `apple-native.yml`, job `apple` | "Archive and upload to TestFlight" (iOS archive, `-allowProvisioningUpdates`, automatic) | **Yes**, the first one of the run |
| `apple-native.yml`, job `apple` | "Archive and upload the Mac app to TestFlight" (Mac archive, same flags) | No in practice: reuses the iOS step's certificate (one certificate was found per run, not two); it would create its own if the iOS step were skipped |
| `apple-native.yml` | the two `-exportArchive` calls per platform | No (distribution cloud signing) |
| `apple-native.yml` | iPad/iPhone and Mac Debug builds, scroll test, look shots | No: `CODE_SIGNING_ALLOWED=NO` |
| `mobile.yml`, job `ios` | "Archive and export for TestFlight" (same flags) | **Yes**, one per run |
| `mobile.yml` | "Simulator build" | No: `CODE_SIGNING_ALLOWED=NO` |
| `mac-app-store.yml` | whole job | No: imports your own stored certificates (`APPLE_MAS_*`) and signs with them; no API key, no `xcodebuild` signing |
| `desktop.yml` | whole job | No: imports the Developer ID `.p12` (`APPLE_CERTIFICATE`); the API key is only for notarisation |

The archive steps only run when `UPLOAD` is true: a pushed commit message with `[testflight]` (apple-native), or any push/tag
(`mobile.yml`) or a manual run with "testflight" ticked.

## How many

Counted from the job step results of every `apple-native.yml` run since 2026-11-20 (300 runs listed):

- Runs whose archive step(s) ran and succeeded: **44** between 2026-11-21 and 2026-12-01 (33 with both the iOS and Mac archive,
  11 earlier ones from 2026-11-21 to 2026-11-23 with the iOS archive only). **8 of them on 2026-12-01**
  (02:00, 05:13, 07:30, 09:45, 11:58, 15:07, 18:04, 21:04 UTC); the last was at 21:04 UTC. That is about **44 development
  certificates created**, one per run, plus any from failed or cancelled runs. (The listing stopped at 300 runs, back to 2026-11-21;
  earlier runs, if any, are not counted.)
- `mobile.yml` has had no run since 2026-11-21 (v1.5.13), so it created none in the 12/01-12/03 window.
- No `apple-native.yml` run on 2026-12-02 or 2026-12-03 archived anything (all upload and revoke steps skipped).

The revoke steps (`scripts/ios-revoke-ci-certs.mjs`, added earlier for exactly this) do work: the logs show "1 certificate
found, revoking" at the end of each run, and "0 found" at the start of the next. Leftovers come from runs that die between the
archive and the final revoke step: on 2026-12-01 the 15:07 run found and revoked **3** leftovers (from the cancelled runs of
14:23 and 14:49 and the earlier failure). Cancelled and failed runs are the source of certificates that stay.

What I could not establish from the logs alone: the certificates dated 2026-12-02 and 2026-12-03 that Devon sees. No archive step
ran on those days in `apple-native.yml` or `mobile.yml`. The dates in the Apple portal are **expiry** dates (2027/12/01-03), which
correspond to creation dates 2026-12-01..03, so the 12/02 and 12/03 ones need another explanation, for example an archive
cancelled mid-run on a branch whose run list I did not see, or a run outside the listed workflows. If they keep appearing after
this change, check which machine/key created them in the Apple portal's certificate details.

## Fix (branch `rewrite/ci-no-cert-creation`)

The distribution signing behaviour is unchanged (same flags, same export, same verification). Added to `apple-native.yml` and
`mobile.yml`, before the archive:

- **Step "Import the reusable development certificate"**: when the optional secrets `APPLE_DEV_CERTIFICATE` (base64 `.p12`) and
  `APPLE_DEV_CERTIFICATE_PASSWORD` exist, it imports that one certificate into a temporary keychain and puts it on the search
  list. Xcode reuses a valid development certificate whose private key is in the keychain, so the archive creates none.
  The keychain is deleted at the end of the job (`if: always()`).
- Without the secrets the workflows behave exactly as before (a warning is logged; the revoke steps still clean up), so nothing
  breaks until the secret is added.
- The revoke script spares the reusable certificate by **id or serial number**, never by name, because a certificate made
  through the API is always named "Apple Development: Created via API (…)" (Apple ignores the CSR's name). Sources:
  the repository variable `APPLE_DEV_CERTIFICATE_SERIAL` (`"<certificate id> <serial>"`, passed to every revoke step), and
  `DEV_CERT_SERIAL`, which the import step reads from the imported certificate itself. The import step no longer refuses
  "Created via API" certificates; it refuses one whose serial it cannot read.

CI check and test builds already use `CODE_SIGNING_ALLOWED=NO`; no change needed there. `mac-app-store.yml` and `desktop.yml` do not
create certificates and are unchanged.

### One-time setup: `apple-dev-cert.yml` (approved: exactly one more development certificate)

Manual workflow on the `xcode-27` runner, no PAT needed (`GITHUB_TOKEN` cannot write secrets, so the secrets are set from a
local `gh` login). The repository is **public**, so artifacts are downloadable by any GitHub user: the workflow uploads only a
bundle encrypted to an RSA public key you pass in; the private key never leaves your machine.

What the run does: guards (refuses if the `APPLE_DEV_CERTIFICATE` secret or the `APPLE_DEV_CERTIFICATE_SERIAL` variable is
set, if an earlier run of it succeeded, or while `apple-native.yml`/`mobile.yml` is running or queued); makes an RSA key and
CSR; creates one `DEVELOPMENT` certificate through the App Store Connect API (`scripts/apple-dev-cert.mjs`, key secrets
`ASC_KEY_*`); checks the certificate matches the key; builds a `.p12` with a random password and checks it imports in a
throwaway keychain; encrypts `devcert.p12`, `devcert.p12.b64`, `password.txt` and `keep.txt` (AES-256-CBC with a random key,
key wrapped with RSA-OAEP) and uploads `bundle.tgz.enc` + `key.enc` as artifact `apple-dev-cert-encrypted`, kept 1 day. If it
fails after Apple made the certificate and before the upload, it revokes that certificate. It prints ids, serial and subject
only, never the key, password or `.p12`.

Steps (Git Bash's `openssl` is enough; replace `<branch>` and `<run-id>`):

```sh
mkdir devcert && cd devcert
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:4096 -out recipient.key
openssl pkey -in recipient.key -pubout -out recipient.pub
gh workflow run apple-dev-cert.yml --ref <branch> -f recipient_public_key="$(base64 -w0 recipient.pub)"
# when it has succeeded:
gh run download <run-id> -n apple-dev-cert-encrypted -D enc
openssl pkeyutl -decrypt -inkey recipient.key -pkeyopt rsa_padding_mode:oaep -in enc/key.enc -out aes.txt
openssl enc -d -aes-256-cbc -K "$(cut -d' ' -f1 aes.txt)" -iv "$(cut -d' ' -f2 aes.txt)" -in enc/bundle.tgz.enc -out bundle.tgz
mkdir out && tar -xzf bundle.tgz -C out
gh secret set APPLE_DEV_CERTIFICATE < out/devcert.p12.b64
gh secret set APPLE_DEV_CERTIFICATE_PASSWORD < out/password.txt
gh variable set APPLE_DEV_CERTIFICATE_SERIAL < out/keep.txt
# delete the artifact, then the local files
gh api -X DELETE "repos/{owner}/{repo}/actions/artifacts/$(gh api "repos/{owner}/{repo}/actions/runs/<run-id>/artifacts" -q '.artifacts[0].id')"
cd .. && rm -rf devcert
```

The file also has a `push` trigger for its own branch (`rewrite/ci-dev-cert-job`) whose run is always skipped: it only makes
GitHub register the workflow, so it can be dispatched with `--ref rewrite/ci-dev-cert-job` without merging to `main`. If
`gh workflow run` still says the workflow is not found, check `gh workflow list` for it (it appears after that push).

Since 2026-12-05 the revoke step only revokes a certificate created during the same run and signing its archive (section
"Shared team" below), so it cannot touch the new certificate either way; until the variable is set it revokes nothing at all.
After setting it, a `[testflight]` build should log "Reusing the imported development certificate", the archive signed by the
allow-listed serial, and "Revoked 0 certificate(s)".

Alternative without the workflow: export your own Mac's "Apple Development: <your name>" certificate with its key as `.p12` and
set the two secrets by hand (no variable needed; the import step spares it by serial anyway).

### Not verified

Not run: the Apple workflows were not triggered (instruction), and nothing could be compiled or executed here. The YAML parses.
That Xcode really skips creating a certificate when an imported one is present is standard automatic-signing behaviour but is
confirmed only by the first run after the secret is added.

## 2026-12-05: the reusable certificate 2K2B4WXJYJ was revoked outside this repository

Read-only investigation (GitHub run logs and job step results; the Apple API was not called).

### Timeline (UTC)

| When | What | Evidence |
|---|---|---|
| 2026-12-03 23:49 | `apple-dev-cert.yml` creates `2K2B4WXJYJ`, serial `5A090FF5406FFC7E78ABA9F1D0C46373` (Apple's expiry stamp 2027-12-03T23:39:15, i.e. about 10 minutes before the real creation time; the same offset holds for the other certificates below) | run 47230767941 |
| 12-03 23:50 to 12-05 14:32 | 9 `apple-native.yml` runs (`rewrite/native`, `rewrite/merge-*-tmp`, `rewrite/ink-apple`): every import and revoke step **skipped** (no `[testflight]`) | runs 47230982605, 47239160033, 47239220747, 47243135511, 47244925199, 47248952355, 47248962501, 47331488760, 47531142904 |
| 12-05 13:39:21 | One-off `apple-cert-cleanup` (`rewrite/ci-cert-cleanup`, `[revoke-certs]`): 15 certificates, revokes 10 "Created via API" development certificates, **keeps 2K2B4WXJYJ** ("kept certificate 2K2B4WXJYJ still present") | run 47526163044 |
| 12-05 ~13:55, ~15:40, ~16:19, ~16:20 | Four new "Created via API" development certificates appear (`B7Q3BV8988`, `79DM6MT4NA`, `3FJ4P778TA`, `8ZNXPYZ58C`). No NoteApp run archived anything then; their times match signed runs of the **Casa** repository's `iOS shell` workflow (13:47, 15:30, 16:10 ×2) | Casa runs 47526891831, 47536558112, 47540414664, 47540440096 (log: `Signing Identity: "Apple Development: Created via API"`) |
| 12-05 16:22:16 | `apple-native.yml` `[testflight]` run, first revoke step: "4 development certificate(s) in the account; 4 'Created via API' to revoke; keeping 0", revokes the four Casa certificates above. **2K2B4WXJYJ is already gone.** (The import step still "succeeded": the revoked certificate was valid in the runner's keychain, but Xcode did not use it and created `675CK737FC`, which the final revoke step removed.) | run 47540396712 |
| 12-05 16:42 | `apple-cert-cleanup` list-only run: "The certificate to keep was not found in the account; refusing to continue." | run 47543555106 |

So 2K2B4WXJYJ was revoked between **13:39:23 and 16:22:16 on 2026-12-05**. All 48 NoteApp workflow runs created after the
certificate (any workflow, any branch) were checked: none ran a revoke step in that window. `mobile.yml`, `mac-app-store.yml`,
`desktop.yml` and `store-submit.yml` had no runs at all after 12-03 23:40. The branches without the allow-list (below) had no
`[testflight]` run in the window either.

### Cause: the Casa repository's certificate cleanup

`devswartz/Casa` signs its iOS app with the **same Apple team** and the same pattern as ours:

- `.github/workflows/ios.yml` (Casa, at `ad755bd5`), triggered by pushes touching `ios/**` and by hand, step **"Archive (signed)"**
  runs `xcodebuild -allowProvisioningUpdates -authenticationKeyPath/ID/IssuerID … archive` on a fresh `macos-15` runner, so Xcode
  mints a new `Apple Development: Created via API` certificate on every signed run. That workflow has **no** revoke step itself.
- The revocation is done by Casa's homelab agent with an **out-of-repository** script, documented in Casa
  `docs/ops/apple-portal-automation.md` ("Certificate limit", commit `06c91cd6`, 2026-12-05 13:47):
  `/home/agent/casa-work-jobs/asc/cert-cleanup.mjs --apply < AuthKey_<key id>.p8`. Filter: `certificateType` is
  `DEVELOPMENT` or `IOS_DEVELOPMENT` **and** the name is exactly `Apple Development: Created via API`; it keeps only the
  **newest 2** (`--keep 0` deletes all) and is meant to be run "before every TestFlight run".

Our reusable certificate has exactly that name (Apple names every API-created certificate so), and it was the **oldest** one.
As soon as two newer Casa certificates existed (from ~15:40), any `--apply` run before Casa's 15:52, 15:57 or 16:10 dispatches
revoked it. The exact minute is not visible from GitHub (the script runs on the homelab, not in Actions); its doc says it ran
on 12-05 from ~13:45 on. Nothing in this repository can prevent it: the Casa script must spare the certificate by id/serial
before a replacement is created.

The interference goes both ways: our revoke steps revoke Casa's throwaway certificates too (they are "Created via API" and not
allow-listed), e.g. the four above at 16:22, which can break a Casa run that is between its archive and export.

### What has to change before a replacement certificate is created

1. **Casa** (Devon / Casa's agent): `cert-cleanup.mjs` must never revoke the NoteApp certificate, by id or serial (read from
   NoteApp's `APPLE_DEV_CERTIFICATE_SERIAL` variable, or a hard-coded list kept in sync), and "keep newest N" must not count it.
   Better: Casa reuses one certificate too (the fix its own doc proposes), so it stops minting certificates.
2. **NoteApp** (done on `rewrite/native`, branch `rewrite/ci-cert-protect`): `scripts/ios-revoke-ci-certs.mjs` fails closed:
   with `APPLE_DEV_CERTIFICATE_SERIAL` unset or empty it revokes nothing (and deletes no profiles); it always spares the
   certificate whose serial matches the imported `.p12` (`DEV_CERT_SERIAL`); and it warns when the allow-listed certificate is
   missing from the account (revoked elsewhere). Trade-off: until the variable is set again, `[testflight]` runs leave the
   certificate Xcode creates behind, one per run; keep those runs rare or clean up by hand.

3. **NoteApp, superseding 2.** (below, "Shared team"): name matching is gone altogether; only a certificate proven to be the
   run's own is revoked.

### Workflows with a revoke step

On `rewrite/native`: `apple-native.yml` and `mobile.yml` each have one snapshot step before the archive and one revoke step
after it (proof-based, below); `apple-dev-cert.yml` only revokes the certificate it created itself, by id, if its own run fails.
`apple-cert-cleanup.yml` exists only on `rewrite/ci-cert-cleanup` (not merged); it keeps a hard-coded id/serial and refuses to
run when that certificate is missing, so it is safe but stale once a replacement exists.

Still **without** the allow-list (old workflow files and the old script, so the fail-closed script does not protect them):

- `main`: `mobile.yml` (2 steps). A release tag (`v*.*.*`, `mobile-v*`) built from `main` would revoke the reusable
  certificate. Bring the change to `main` before the next tag, or tag only from a commit that has it.
- 148 stale `rewrite/*` branches, all forked before `335eddcd` and already merged (`apple-left*`, `windows-left*`, `core-*`,
  `editor-*`, `android-*`, `merge-*`, `offline-*`, `ink-core`, `ink-uniffi`, `ci-no-cert-creation`, …): `apple-native.yml`
  and/or `mobile.yml`. They only revoke on a pushed `[testflight]` commit or a manual run with TestFlight ticked; do neither on
  them (or delete the branches).
- 21 other old branches (`feat/*`, `fix/*`, `ci/*`, …): `mobile.yml` only. It uploads (and revokes) only on a tag push or a manual
  TestFlight run, so they matter only if a tag is put on one of their commits.

## Shared team: revoke only what this run provably created (2026-12-05, branch `rewrite/ci-cert-protect`)

Casa's manager reported that our revoke steps revoked Casa-made certificates (for example `B7Q3BV8988` and `79DM6MT4NA`, in our
run 47540396712 at 16:22), because the script revoked by **name** and every API-made certificate is called
"Apple Development: Created via API" whoever made it. Casa fixed its side. Rule from now on, for both projects:

> Notivelo and Casa share one Apple team and one App Store Connect key. A workflow may only revoke a certificate it can prove it
> created. Names, "Created via API", age or "keep newest N" are never proof.

`scripts/ios-revoke-ci-certs.mjs` now works in two phases:

1. `snapshot <before.json>`, before the archive: the ids of every certificate in the account, and the time.
2. `revoke <before.json> <archive-certs-dir>`, after the archive (`if: always()`). The workflow first extracts the signing
   certificates from this run's own `.xcarchive`(s) with `codesign -d --extract-certificates`. A certificate is revoked only if
   **all** of these hold:
   - `APPLE_DEV_CERTIFICATE_SERIAL` is set, well-formed (`<id> <serial>`) and names a certificate present in the account;
     otherwise nothing is revoked (fail closed);
   - its id is not in the snapshot, and its X.509 `notBefore` is within the run's window (snapshot time minus 30 minutes .. now; Apple backdates `notBefore` by about 10 minutes);
   - its DER (SHA-256) and serial equal a leaf signing certificate of this run's archive. A runner can only sign with a
     certificate whose private key is in its own keychain, so a certificate made by Casa (or any other run) can never match;
   - it is a development certificate, not allow-listed and not the imported one (`DEV_CERT_SERIAL`).

No snapshot, no extracted certificate, an API error or any doubt: nothing is revoked. Leftovers of earlier runs are never
touched, and profiles are no longer deleted (Xcode-managed profile names are shared too). With the imported certificate in use
Xcode makes none, so normally the step logs "Revoked 0 certificate(s)". The `apple` job of `apple-native.yml` also checks, on
every run and without secrets, that the script parses and does nothing without its inputs. Not run end to end: that needs a
`[testflight]` build, which this change did not trigger.

`mac-app-store.yml` and `desktop.yml` have no revoke step (they import their own certificates).

Certificate `68KYHBPJTB` (created 2026-12-05 16:34:55Z, possibly by one of our runs) is left alone: Casa will not touch it and
neither does this repository; it was only listed (re-run 2 of the list-only run 47543555106, 2026-12-05 17:01 UTC):
`68KYHBPJTB` DEVELOPMENT "Created via API", serial `7C2924BA3C7674753DE3B575548082A0`, expiry stamp 2027-12-05T16:34:54 (it was
**not** in the account at 16:42:26, so it was really created after that, consistent with the ~10-minute backdating). A second
one, `LV7AD7JG99` (serial `490CD98813BCBD935AA4875B7D3FA6B`, expiry stamp 16:48:35), was also present. No Notivelo run
archived or signed anything after 16:42 (the `[testflight]` run 47540396712 finished its `apple` job at 16:40:00), so neither
was made by this repository as far as GitHub shows; both are left alone.

### Replacement certificate (2026-12-05)

The stale `APPLE_DEV_CERTIFICATE`, `APPLE_DEV_CERTIFICATE_PASSWORD` and `APPLE_DEV_CERTIFICATE_SERIAL` (2K2B4WXJYJ) were removed,
the guard in `apple-dev-cert.yml` stopped counting run 47230767941, and run 47557424663 (on `rewrite/native`) created the one
approved replacement: **`N7HU9J9R49`**, serial `2A0C287B9729A9C3907E38A6BD52539A`, expiry stamp 2027-12-05T18:54:38. The two
secrets and the variable (`N7HU9J9R49 2A0C287B9729A9C3907E38A6BD52539A`) are set from local files; the artifact and the local
key directory were deleted. Casa must never revoke this certificate.

## 2026-12-07/08: N7HU9J9R49 revoked by main's old mobile.yml; replacement 89KGPNJL39

`main`'s `mobile.yml` (job `ios`) still ran the old name-based `scripts/ios-revoke-ci-certs.mjs` ("keeping 0") before and after
every Capacitor TestFlight upload, and `release.yml` dispatched it on every release (the open item "main: mobile.yml (2 steps)"
above). Run 47851351739 (v1.5.16, 2026-12-07 15:13Z) revoked 58XN6473L5, 68KYHBPJTB, LV7AD7JG99, LW98B7Q8A4 and **N7HU9J9R49**;
every release after it revoked whatever "Created via API" certificate existed (v1.5.17 … v1.5.35). PR #235 removed the iOS upload
and both revoke steps from `main` (and the old script); PR #234 retired the Capacitor iOS app from releases.

Replacement (manager's instruction, 2026-12-08): the stale `APPLE_DEV_CERTIFICATE`, `APPLE_DEV_CERTIFICATE_PASSWORD` and
`APPLE_DEV_CERTIFICATE_SERIAL` were deleted; `apple-dev-cert.yml` (branch `rewrite/ci-dev-cert-again`: run 47557424663 no longer
counted, and the "Apple workflow running" guard dropped because no name-based revoke is left and the proof-based one is inert
while the variable is unset) run **48092252598** created **`89KGPNJL39`**, serial `6DE56E429816B3967BFBF7C45E9E3C30`, expiry stamp
2027-12-08T15:15:25. The two secrets and the variable (`89KGPNJL39 6DE56E429816B3967BFBF7C45E9E3C30`) were set from the decrypted
bundle; the artifact and the local key directory were deleted. (Run 48089882664 before it stopped at that guard and created
nothing.) Nothing was revoked.
