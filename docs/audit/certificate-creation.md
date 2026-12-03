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

**Until the variable is set**, no `[testflight]` build may run: its revoke steps would delete the new certificate (it is named
"Created via API"). Then run a `[testflight]` build. The log should say "Reusing the imported development certificate" and the
revoke step "keeping certificate … (allow-listed)" and "0 'Created via API' to revoke".

Alternative without the workflow: export your own Mac's "Apple Development: <your name>" certificate with its key as `.p12` and
set the two secrets by hand (no variable needed; the import step spares it by serial anyway).

### Not verified

Not run: the Apple workflows were not triggered (instruction), and nothing could be compiled or executed here. The YAML parses.
That Xcode really skips creating a certificate when an imported one is present is standard automatic-signing behaviour but is
confirmed only by the first run after the secret is added.
