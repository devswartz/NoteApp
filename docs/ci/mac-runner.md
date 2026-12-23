# The test Mac (the build Mac) as a self-hosted runner

The test Mac (the build Mac, an older Intel Mac on macOS 15 Sequoia) runs the **Apple BDD suite**
(XCUITest on the iPad simulator and on the Mac app) for free. TestFlight builds are not gated on any test.

```
push to rewrite/native
 ├─ apple-native.yml  → build + TestFlight on [self-hosted, macOS, notivelo-mac, xcode-26] (no tests; the shipping artifact)
 └─ apple-bdd.yml     → bdd.yml (apple) on [self-hosted, macOS, notivelo-mac, xcode-26]; jobs queue one at a time on the runner
```

> **Since the move to self-hosted only (docs/ci/self-hosted-rewrite.md, 2026-12-15)** there is no GitHub-hosted runner any more:
> every Apple job (TestFlight, checks, BDD, store screenshots, the Mac App Store build, the dev certificate) runs on this Mac with
> Xcode 26.3 (`NV_XCODE_VERSION`), and the Rust core prebuild on `[self-hosted, macOS, notivelo-mac-build]`. Signing jobs use a
> temporary per-job keychain and a temporary App Store Connect key file (scripts/ci/apple-signing.sh). Where this page still says
> "hosted" or "xcode-27", that is history.

**Xcode versions.** This Mac can run at most **Xcode 26.3** (iOS 26 simulators, macOS 15). It now also builds the TestFlight app; the
BDD job builds **its own copy of the app and the UI-test bundles on this Mac with 26.3** (`xcodegen generate`,
`build-for-testing`, then `test-without-building` in the one job, as `bdd.yml` always did). Nothing built by Xcode 27 is used in
a test: an XCUITest runner (and its `.xctestrun`) from a newer Xcode is not supported by an older `xcodebuild`. The app's
deployment targets are iOS 17 / macOS 14, it uses no iOS 27 or macOS 27 API (only `#available` for iOS 17/18/26, macOS 15), and
it is Swift 5 language mode, so it compiles with 26.3 unchanged. DerivedData is per run (`$RUNNER_TEMP/dd-bdd-ios`, `-mac`), so
every BDD build is a cold build (the step timeouts are 90 min).

- A failed scenario, a missing result or a setup failure turns the job red. The job summary lists each failure as
  `ipad · <scenario> — <message>` or `mac · <scenario> — <message>`, plus the pending and known-gap scenarios.
- Manual: Actions → **BDD** → Run workflow, `platforms=apple` (always this Mac; the `runner` input is gone, and the
  `runner:` that callers pass is ignored). There is no hosted fallback: if the Mac is off, Apple jobs wait in the queue.
- Check the Mac: Actions → **Mac runner** → Run workflow → `smoke` (prints `xcodebuild -version`, the simulators, the GUI
  session, sleep settings and disk). `cleanup` frees disk; it also runs every Sunday.
- The same Mac also runs other jobs (the Rust core prebuild). The BDD job and the Mac cleanup share the
  concurrency group `apple-bdd-self-hosted-mac`; GitHub also runs only one job at a time on a runner.

The Mac is dedicated to testing, so UI tests may take over the screen at any time. Do not put anything private on it: the repo is
public, so only the **rewrite/native** push and manual runs reach it (never fork pull requests; see "Security" at the end).

## 1. Xcode 26.3

1. Install **Xcode 26.3** (developer.apple.com/download/all; the newest this Mac can run). Put it at `/Applications/Xcode.app`
   (or `Xcode_26.3.app`) and open it once as an admin to accept the licence and install the components.
2. In Terminal as an admin:
   ```sh
   sudo xcode-select -s /Applications/Xcode.app
   sudo xcodebuild -license accept
   sudo xcodebuild -runFirstLaunch
   xcodebuild -version        # Xcode 26.3
   ```
3. Tools: `brew install node@22 jq xcodegen git` (as the user Homebrew belongs to; the runner user needs them on its PATH: put
   `export PATH=/opt/homebrew/bin:/usr/local/bin:$PATH` in its `~/.zprofile` and in the runner's `.path`/`.env`) and Rust
   (rustup, as the runner user). The workflow's `dtolnay/rust-toolchain` step installs the pinned toolchain itself.

## 2. Simulators (iOS 26)

The suite creates a new **iPad Air 11-inch (M3)** simulator per run (falls back to the M2, iPad (A16), iPad Air (5th generation) device types; scripts/ci/apple-sim.sh, named `nv-<run>-<attempt>-<n>`, deleted at the end) on the newest installed iOS runtime, plus the Mac app.

1. Xcode → Settings → **Components** → download the **iOS 26** simulator runtime, or `xcodebuild -downloadPlatform iOS`.
2. Check: `xcrun simctl list devices available | grep iPad`. Simulators belong to the user, so do this **as the runner user**
   If no iPad Air 11-inch (M3) is listed, any iPad will be used; to add it:
   `xcrun simctl create "iPad Air 11-inch (M3)" "iPad Air 11-inch (M3)"`.
3. Boot one once by hand (`xcrun simctl boot <udid>`, then `xcrun simctl shutdown all`) so the first CI boot is not the first.
   An older Mac boots a simulator slowly; the workflow waits up to 3 minutes.

## 3. The runner: the Mac UI runner

The BDD workflows ask for `[self-hosted, macOS, notivelo-mac, xcode-26]`, so only the Mac UI runner takes them; the Rust core
prebuild runs on a separate runner of the same Mac. Homelab sets the runners up. Registration tokens come from Settings →
Actions → Runners → **New self-hosted runner** (**never paste a token into the repo, a chat or a report**).

## 4. What XCUITest needs

XCUITest needs a GUI session of the user that runs the tests, awake and usable, plus the macOS permissions for UI
automation; without them the tests fail with "not authorized for UI automation", "Failed to initialize for UI testing", or
hang at start. How this host is configured for that is kept in private notes, not in this public repository. After a macOS or
Xcode update, check the permissions again and re-run **Mac runner → smoke**.

## Security (required: the repo is public)

Anything that runs on `notivelo-mac` is code from this repo running on a physical machine. Rules for every job with
`runs-on` containing `notivelo-mac` (the BDD apple job, `mac-runner.yml`):

1. **Triggers: only `push` (to `rewrite/native`, `main`) and `workflow_dispatch`** (and `schedule` for the cleanup). Never
   `pull_request` or `pull_request_target`, in the workflow itself or in a workflow that calls `bdd.yml` with `runner: self`.
2. **Job guard:** `if: github.repository == 'devswartz/NoteApp' && github.event_name != 'pull_request'`. A fork or a PR event skips the job.
3. **No untrusted refs.** Only check out refs of this repo (`native_ref`, `features_ref` are branch/tag/SHA names of this repo;
   a dispatch needs write access). Never check out a PR head or a fork.
4. **Secrets only where needed.** BDD: `permissions: contents read`, no `secrets:` into `bdd.yml` (the BDD apps build with
   `CODE_SIGNING_ALLOWED=NO`). The signing jobs (apple-native, mac-app-store, apple-dev-cert, store-screenshots upload) get the
   certificate and the App Store Connect key only through scripts/ci/apple-signing.sh: a temporary keychain and key file under
   `$RUNNER_TEMP`, deleted in an `if: always()` step. Checkouts use `persist-credentials: false`.
5. **Clean the workspace after each run:** the last step of the apple job (`Clean the workspace`, `if: always()`) empties
   `$GITHUB_WORKSPACE`; the simulators are shut down and the scheduled `cleanup` removes the DerivedData folders. Results leave
   only as the `bdd-apple` artifact.
6. Settings → Actions → General: "Fork pull request workflows from outside collaborators" = **Require approval for all outside
   collaborators**; keep the runner's labels private to this repo (do not register it at the organisation or for other repos).
7. Keep no private data in folders the tests can read, and run them only from commits pushed by the maintainer.

## 5. Disk cleanup

- **Per run:** the BDD apple job shuts the simulators down at the end and keeps `dd-bdd-ios`/`dd-bdd-mac` for incremental builds (the weekly cleanup removes them).
- **Weekly:** workflow **Mac runner** (`.github/workflows/mac-runner.yml`) runs `scripts/ci/mac-runner-cleanup.sh` every Sunday
  04:17 (and on demand: `command=cleanup`): removes DerivedData, Archives, unavailable simulators, simulator caches, the runner's
  old logs and `brew cleanup`. It uses the same concurrency group as the BDD job, so it never runs under a suite. (Scheduled
  workflows run from the default branch, so the weekly job starts once `mac-runner.yml` is on `main`; until then run it by hand.)
- **By hand:** `bash scripts/ci/mac-runner-cleanup.sh`. Also now and then: Xcode → Settings → Components → delete simulator
  runtimes you no longer use; `xcrun simctl delete unavailable`.
- Keep at least 50 GB free; the smoke test prints the free space.

## 6. Confirm

1. GitHub → Settings → Actions → Runners: **notivelo-mac** shows **Idle**.
2. Actions → **Mac runner** → Run workflow → `smoke`. Expect green, `xcodebuild -version` equal to the hosted one, an iPad Air
   11-inch device type in the simulator list.
3. Actions → **BDD** → Run workflow → `platforms=apple`, `suite=smoke`.
4. Push to `rewrite/native`: TestFlight (`apple-native.yml`) and **Apple BDD (test Mac)** start side by side.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Runner offline | Ask Homelab to check the Mac and restart the runner |
| "not authorized for UI automation", Mac column "setup failed", UI tests hang at start | Section 4: ask Homelab to check the host setup |
| "no iPad simulator" | Section 2: install the iOS runtime, create the iPad |
| Disk full | Section 5 `cleanup` |
| Mac off for a while | Apple jobs wait in the queue (no hosted fallback); Xcode Cloud can still build TestFlight |
