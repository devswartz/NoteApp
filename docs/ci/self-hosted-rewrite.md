# CI on self-hosted runners only (branch `rewrite/ci-self-hosted`, 2026-12-15)

Goal: the repository can go **private with GitHub Actions at $0**. No job may run on a GitHub-hosted runner (`ubuntu-*`,
`macos-*`, `windows-*`, `xcode-27`), because private repositories pay for every hosted minute. All 24 workflows were changed. No
repository variable (`NV_RUNNER_*`, `NV_APPLE_CORE_*`, `NV_WIN_ARM64_SELF_HOSTED`) is read any more, and there is no hosted
fallback. If a runner is offline, its jobs wait in the queue.

**One exception since 2026-12-29** (`docs/ci/hosted-ios-simulators.md`): the iPad BDD job and the iPhone/iPad UI tests run on
GitHub's standard hosted `macos-26` while the repository is public, because the Intel Mac cannot start an app in the iPad
simulator. Repository variable `NV_IOS_SIM_RUNNER` switches them; when it is not set they move to our own Mac by themselves as
soon as the repository is private, so the $0 goal holds.

## Runners and labels

| Work | Labels | Machine |
|---|---|---|
| Linux (web, Rust, licences, releases, Android builds, small jobs) | `[self-hosted, Linux, X64, notivelo-linux]` | homelab Linux VM |
| Android emulator (UI tests, BDD) | `[self-hosted, Linux, X64, notivelo-linux, kvm]` | the Linux runner VM with `/dev/kvm` |
| Rust core prebuild for Apple (`apple-core.yml` `build`) | `[self-hosted, macOS, notivelo-mac-build]` | the build Mac, user `<service-user>`, LaunchDaemon |
| All other Apple work (TestFlight, checks, BDD, screenshots, Mac App Store, dev cert, legacy desktop/mobile) | `[self-hosted, macOS, notivelo-mac, xcode-26]` | the Mac UI runner (GUI session) |
| Windows builds | `[self-hosted, Windows, X64, notivelo-win]` | the Windows runner PC only |
| Windows UI (FlaUI, store screenshots, BDD) | `[self-hosted, Windows, X64, notivelo-win-ui]` | the Windows runner PC, a runner in the logged-in session (homelab adds the label) |

ARM64 Windows builds are cross-compiled on x64, so there is no ARM64 runner.

## Per workflow: old → new

| Workflow | Job(s) | Before | Now | Trigger changes |
|---|---|---|---|---|
| `android-core.yml` | `android`, `jvm` | `ubuntu-latest` | notivelo-linux | fork guard |
| `android-native.yml` | `android` / `ui-tests` | `ubuntu-latest` | notivelo-linux / + `kvm` | – (push and dispatch only) |
| `apple-bdd.yml` → `bdd.yml` apple | `bdd` | (already self-hosted Mac, merged from `rewrite/mac-runner`) | notivelo-mac, xcode-26 | – |
| `apple-checks.yml` | `checks` | `xcode-27` | notivelo-mac, xcode-26 | – (workflow_call) |
| `apple-core.yml` | `key`, `publish` / `build` | `NV_RUNNER_LINUX` or `ubuntu-latest` / `NV_RUNNER_APPLE_CORE` or `macos-15` | notivelo-linux / notivelo-mac-build | the `dispatch` job to `devswartz/apple-artifacts` is gone |
| `apple-dev-cert.yml` | `create` | `xcode-27` | notivelo-mac, xcode-26 | – |
| `apple-native.yml` | `apple` | `xcode-27` | notivelo-mac, xcode-26 | feature-branch builds stay opt-in (`[apple]` / `[testflight]`) |
| `bdd.yml` | `web`, `summary` / `windows` / `apple` / `android` | `ubuntu-latest` / `windows-latest` / `xcode-27` / `ubuntu-latest` | notivelo-linux / notivelo-win-ui / notivelo-mac / notivelo-linux+kvm | Windows only in a dispatched run (manual only, see below) |
| `ci.yml` | all | `ubuntu-latest` | notivelo-linux | fork guard; `runner-cleanup` after the Docker build |
| `desktop.yml` (legacy Tauri) | `build` mac / win, `release` | `macos-15` / `windows-latest` / `ubuntu-latest` | notivelo-mac / notivelo-win / notivelo-linux | unchanged: version tags and dispatch |
| `licences.yml` | all | `NV_RUNNER_LINUX` or `ubuntu-latest` | notivelo-linux | feature-branch pushes no longer depend on the variable |
| `mac-app-store.yml` | `mas` | `macos-15` | notivelo-mac, xcode-26 | unchanged: **already version tags and dispatch only** |
| `mac-runner.yml` | `mac` | self-hosted | unchanged | – |
| `microsoft-store.yml`, `publish.yml`, `rewrite.yml`, `site.yml`, `store-submit.yml`, `xcode-cloud.yml` | all | `ubuntu-latest` (or `NV_RUNNER_LINUX`) | notivelo-linux | fork guards where there is a pull_request trigger |
| `mobile.yml` (legacy Capacitor) | `android` / `ios` | `ubuntu-latest` / `macos-15` | notivelo-linux / notivelo-mac | `ios` no longer runs for pull requests (tags and dispatch only); `android` keeps the PR trigger with a fork guard |
| `rust.yml` | `rust`, `ink-wasm` | `NV_RUNNER_LINUX` or `ubuntu-latest` | notivelo-linux | – |
| `store-screenshots.yml` | `apple` / `windows` | `xcode-27` / `windows-latest` | notivelo-mac / notivelo-win-ui | `windows`: dispatch only |
| `windows-core.yml` | `windows`, `windows-package` | self-hosted x64 or `windows-latest` / `windows-latest` | notivelo-win (both) | **push and pull_request removed**: dispatch and `workflow_call` only |
| `windows.yml` | `windows` (x64 + arm64), `windows-installer`, `windows-store` / `windows-uitest`, `windows-store-shots` | self-hosted x64 or `windows-latest` | notivelo-win / notivelo-win-ui | **push and pull_request removed**: dispatch and `workflow_call` only |

**Windows triggers.** Devon decided that Windows jobs run only on release, tag, `workflow_dispatch` or `workflow_call`, never on
a push or pull request. This branch removes the push and pull_request triggers from `windows.yml` and `windows-core.yml` and
adds `workflow_call`. It does **not** add a tag trigger. A release must start them, either by calling them from the release
workflow or with `gh workflow run windows.yml --ref <ref>`. Until that is wired up, nothing builds Windows automatically.
Core changes are still checked on every push by `rust.yml` (Linux) and the Apple core build.

## Windows UI jobs: manual only (manager decision, 2026-12-15)

There is no `notivelo-win-ui` runner for now, because the Windows runner PC is also a desktop in daily use. Every job that needs it runs **only from
a `workflow_dispatch`** (directly, or through `workflow_call` from a caller that was itself dispatched, since a called
workflow sees the caller's `github.event_name`):

| Workflow | Job | Guard |
|---|---|---|
| `windows.yml` | `windows-uitest` | `github.event_name == 'workflow_dispatch'` and `run_ui_tests` (default **off**; `ui_tests_only` must name one test class, or `all`) or `store_package` |
| `windows.yml` | `windows-store-shots` | `github.event_name == 'workflow_dispatch'` and `store_shots` (default off) |
| `bdd.yml` | `windows` | `github.event_name == 'workflow_dispatch'` and platforms **names** windows (`all`, the default, now means web + apple + android, also in the summary) |
| `store-screenshots.yml` | `windows` | `github.event_name == 'workflow_dispatch'` and platforms `windows` or `both` (default now **`apple`**) |

They need the Windows runner PC in a logged-in session with a runner labelled `notivelo-win-ui`. Since 2026-12-26 each of these four jobs
also needs repository variable `NV_WIN_UI_RUNNER` to be `true`: set it when a runner gets the label
(`gh variable set NV_WIN_UI_RUNNER --body true`) and remove it with the label. Without it the job is **skipped** instead of
waiting in the queue for a runner that does not exist (GitHub cancels such a job only after 24 hours). A skipped
`windows-uitest` or `bdd` windows on a `store_package` run also skips `windows-store`, so no Store package is built without them;
a skipped `bdd` windows makes the BDD summary fail with "no results" for windows.
So every dispatch input that routes a job there defaults to off (manager, 2026-12-15): a dispatch with default inputs never
queues a job nobody picks up. `store_package=true` still runs `windows-uitest` and `bdd` windows (the Store release gate):
only start it once the runner exists.
Nothing automatic waits on them: `windows-store` (which needs `windows-uitest` and `bdd`) is itself a `store_package` dispatch,
and the `bdd.yml` summary runs with `always()`. They do **not** block making the repository private.

## Apple core: build without publishing

`apple-core.yml` has `publish` (default true for callers) and `force_build` (default false) inputs, and a `workflow_dispatch`
trigger whose defaults are the safe ones: `force_build` on, `publish` off. A manual run therefore builds and tests the core on
`notivelo-mac-build` and keeps it as a 1-day artifact, without touching the `apple-core-prebuilt` prerelease.
`apple-native.yml` has `publish_core` (default on, as before; off = a manual run never publishes) and `force_core` (default off)
dispatch inputs. `apple-core.yml` itself is not dispatchable until it is on the default branch (GitHub only registers a
workflow it has seen on a push or on the default branch), so a forced core check goes through `apple-native.yml`:
`testflight=false run_ui_tests=false publish_core=false force_core=true`.

## Apple checks on the Intel Mac: compile once

`apple-checks.yml` (the slow `checks` job) ran out of time on the Mac UI runner in run 49632812727: the scroll test compiled the
app and the test bundles a second time in its own derived data (`dd-uitest`), the iPhone hit its 20-minute limit while still
compiling (`** BUILD INTERRUPTED **`), and the 35-minute step limit cut the iPad off. Now:

- Step "iPad/iPhone simulator build" runs `xcodebuild build-for-testing` (was `build`) into `$RUNNER_TEMP/dd-ios`: the app
  for the look and typing steps plus `NotiveloUITests`, `NotiveloUnitTests` and an `.xctestrun`. On an x86_64 host it builds
  `ARCHS=x86_64` only (the generic simulator destination otherwise builds arm64 too, for simulators the Intel Mac cannot run).
- Step "Scroll test" runs `scripts/ci/apple-scroll-test.sh <dd-ios> <dd-uitest>`: `xcodebuild test-without-building
  -xctestrun …` on the iPhone, then the iPad; same tests, `[only A,B]`, retry and logs (`dd-uitest-scroll-*.log`,
  `dd-uitest-shots`) as `apps/apple/scripts/scroll-test.sh`, which stays for local use. Boot wait up to 15 min, then
  `NV_SCROLL_LIMIT` (default 1800 s) per simulator for the tests.
- Step limits on the Intel Mac: Mac screenshots 20 → 30 min, Look 50 → 70 min (it took 50), Scroll test 35 → 95 min,
  job 300 → 330 min.

## Private flip: Xcode Cloud core fetch

The prebuilt Apple core (`NotiveloCore-<key>.tar.gz` + `.sha256`, key from `scripts/ci/apple-core-key.sh`) was read from the
`apple-core-prebuilt` GitHub prerelease. That stops working anonymously once the repository is private. Two kinds of readers:

- **Our self-hosted jobs** (apple-native, apple-checks, bdd apple, store-screenshots, apple-core's own `key`/`build` checks):
  every call of `scripts/ci/apple-core-fetch.sh` gets `GH_TOKEN: ${{ github.token }}` with `contents: read`, and the script
  reads the release through the GitHub API (`Accept: application/octet-stream` on the asset URL; a token on
  `browser_download_url` does not work for a private repo). A 401/403 or a rate limit fails with a clear message.
- **Xcode Cloud** has no `github.token`. Options considered:
  - (a) a fine-grained PAT (`devswartz/NoteApp` only, Contents: read) as a secret environment variable `NV_CORE_TOKEN` in the
    Xcode Cloud workflow: works, but expires (max 1 year), must be rotated in App Store Connect by Devon, and leaks read access
    to the whole private repository if it ever escapes.
  - (b) **chosen (manager, 2026-12-15):** publish the core to the downloads host too and fetch it from there without a token,
    checked against a SHA-256 pinned in the repository. Nothing to rotate. Trade-off, accepted by the manager: **the core
    binary (the compiled Rust core + its Swift bindings, no source) becomes publicly downloadable.**

How (b) works:

1. `apple-core.yml` job `publish` (only where it publishes to the GitHub prerelease: trusted events, `publish` input true) runs
   `scripts/ci/apple-core-r2-upload.sh core <key>`: uploads both files to the R2 bucket `notivelo-downloads` under
   `core/<key>/` (public: `https://downloads.notiveloapp.com/core/<key>/NotiveloCore-<key>.tar.gz`), the `.sha256` last.
   Same credentials and S3/sigv4 upload as `scripts/publish-downloads.sh` (docs/DOWNLOADS.md, PR #334):
   | Name | Kind |
   |---|---|
   | `DOWNLOADS_S3_ENDPOINT` | repo variable |
   | `DOWNLOADS_ACCESS_KEY_ID`, `DOWNLOADS_SECRET_ACCESS_KEY` | repo secrets (R2 token, Object Read & Write on `notivelo-downloads` only) |

   The callers (`rust.yml`, `apple-native.yml`) pass the two secrets to `apple-core.yml` (optional `workflow_call` secrets).
   Until they exist the step prints a notice and skips; the job stays green.
   A key that is already on the prerelease is never built again, so `publish` never copies it. Job **`mirror`** covers that
   (trusted events, key already published): if `core/<key>/` is missing on the host it downloads both files from the
   prerelease, checks the `.sha256` and, when the key is pinned, `scripts/ci/apple-core.pin`, then uploads them. First run:
   49687077143 copied `nvcore1-53ebeeabdc0cadc9f814` (published before the secrets existed); its SHA-256 equals the pin.
   `apple-native.yml` now also runs on a push that changes `apple-core.yml`.
2. The same step prints the pin line `<key> <sha256>` in the run summary. It goes into **`scripts/ci/apple-core.pin`** (one line
   per key, newest last; or `bash scripts/ci/apple-core-pin.sh [<key>]`, which reads the published `.sha256` with `gh`).
   The pin file is not an input of the key, so committing the line does not change the key. The key itself is not bumped by
   hand anywhere: it is a hash of the core's inputs, so a new pin line is needed after every core change.
3. `scripts/ci/apple-core-fetch.sh` without a token (Xcode Cloud, `apps/apple/ci_scripts/ci_post_clone.sh`): downloads from
   the downloads host and checks it against the pinned SHA-256 (mismatch: fails hard). A key **not pinned yet** is checked
   against the `.sha256` stored next to it on the host instead, with a warning in the log. That fallback is **weaker**: it
   catches a broken or partial download, not a replaced file (anyone who can write the bucket can write both files); the
   pin is what ties the binary to a reviewed commit. `NV_CORE_REQUIRE_PIN=1` (Xcode Cloud environment variable) turns the
   fallback off: an unpinned key then fails with exit 4. It never uses the anonymous GitHub API. With a token it uses the GitHub release (also checked
   against the pin when there is one) and falls back to the downloads host only for a pinned key.
   `NV_CORE_TOKEN` stays as an optional override (then it reads GitHub), but it is no longer the recommended setup.

How the pin file stays current (decision, 2026-12-15): **by hand, from the publish summary**, with the R2 `.sha256` fallback
above covering the gap. Not chosen: `apple-core.yml` committing the pin line back to `rewrite/native` itself with
`github.token` (`contents: write`, `[skip ci]`). Reasons: it needs a CI bot pushing to the main development branch (branch
protection bypass, races with merges, a policy decision for Devon), and it would not help the commit being built anyway (the
line lands on a later commit). If Devon OKs bot pushes to `rewrite/native`, that step can be added to the `publish` job and
`NV_CORE_REQUIRE_PIN=1` set in Xcode Cloud. Until then: after a core change, commit the summary's pin line with the next
change (or `bash scripts/ci/apple-core-pin.sh`); Xcode Cloud builds in between use the fallback and say so in the log.
Old keys on R2 are not pruned (the GitHub prerelease keeps the newest 80 keys); a core is ~tens of MB, so prune `core/` by
hand when it matters.

## Rules every job follows

- **Fork guards.** No self-hosted job runs for a pull request from a fork. Every workflow with a pull_request trigger checks
  the head repository (or `github.repository == 'devswartz/NoteApp'`). The others run only on push, tags, dispatch or
  workflow_call.
- **Concurrency.** Every workflow has a concurrency group. Apple BDD jobs share `apple-bdd-self-hosted-mac` and the Rust core
  builds share `apple-core-build-<key>`.
- **One Android emulator at a time (manager order, 2026-12-15).** All `notivelo-linux` runners (Linux runners a-d)
  share one host, the Linux runner VM. On 2026-12-15 an emulator next to a Gradle build stalled ("detected a hanging thread 'QEMU2 main
  loop'") and the runner went offline. So every job that boots an emulator has the job-level
  `concurrency: { group: nv-android-emulator, cancel-in-progress: false }`. These jobs are android-native.yml `ui-tests` and
  bdd.yml `android`. main's `ci/self-hosted` uses the same group name, so emulator jobs from both branches queue behind each
  other. A new emulator job must use exactly this group. No new runner label is used, because that would need runner
  changes on the host.
  GitHub caveat: a concurrency group holds one running job and only **one pending** job. A newer pending job replaces, and
  so cancels, the older pending one. The running job is never cancelled. If three emulator jobs start together, the middle
  one is cancelled ("Canceling since a higher priority waiting request ... exists") and has to be re-run.
- **Bounded Gradle memory on the Linux runner VM (manager order, 2026-12-15).** One of the Linux runners was OOM-killed when four parallel
  Gradle and emulator jobs used 15.6 GB of 16 GB. The Linux runner VM now has 8 GB of swap and will grow to 22 GB after a restart. Homelab
  restarts it when all four runners are idle, so a Linux job can be interrupted around then: re-run that job, it is not a
  failure. Every Android Gradle job sets `GRADLE_OPTS` in the workflow. These are android-core.yml and android-native.yml at
  workflow level, and bdd.yml `android` at job level:
  `"-Dorg.gradle.jvmargs=-Xmx2g -XX:MaxMetaspaceSize=512m -Dfile.encoding=UTF-8"`, `-Dorg.gradle.workers.max=2`, and
  `kotlin.daemon.jvmargs` (both as `-Dorg.gradle.project.` and as a plain `-D`): `-Xmx2g` in android-native.yml and bdd.yml,
  which compile the app, and `-Xmx1g` in android-core.yml.
  - The Kotlin compiler runs in its own JVM, so this is its whole heap. With 1 GB, `:app:compileDebugKotlin` failed about
    every second run on 2026-12-26 ("OutOfMemoryError: GC overhead limit exceeded", "Not enough memory to run
    compilation") once the app had grown to about 48,000 lines of Kotlin. It was not the runner: the same commit passed and
    failed. A heap limit is a ceiling, not a reservation, and the compiler's JVM lives only for the compile tasks.
  - These are system properties, so they beat `apps/android-native/gradle.properties` (`-Xmx3g`). That file is untouched,
    so local builds are unchanged.
  - The Gradle start scripts (gradlew and setup-gradle's `gradle`) split `GRADLE_OPTS` with xargs, which keeps the quoted
    jvmargs together.
  - Every Gradle call uses `--no-daemon`: the workflows, `crates/nv-core/test-kotlin-jvm.sh`,
    `apps/android-native/scripts/run-ui-tests.sh` and `bdd-android.sh`. No Gradle daemon outlives a job.
  - There is deliberately no `gradle --stop` step. The runners share one `$HOME`, and so one Gradle user home, so that
    command would stop other jobs' daemons.
  - A new Gradle job on these runners needs the same `GRADLE_OPTS` and `--no-daemon`.
- **`Swatinem/rust-cache` always runs with `cache-bin: false` (2026-12-15).** With the default (`true`), its post step
  ("Cleaning cargo/bin") deletes every file in `CARGO_HOME/bin` except tools cargo-installed during the job. On a self-hosted
  runner where CARGO_HOME is the user's real `~/.cargo`, that removes rustup and its proxies. The Windows runner PC lost `rustup.exe` that way
  at 15:53Z (ci/self-hosted run 49579203622, a Tauri job with dtolnay/rust-toolchain and rust-cache on `%USERPROFILE%\.cargo`).
  This branch's Windows jobs don't use rust-cache, and its Linux jobs use a per-runner CARGO_HOME with symlinked proxies; the
  setting is a second guard. Tools a job needs in `bin` (cargo-ndk) are cached on their own.
- **Rust on Windows and the Mac never writes the user's `~/.cargo` or `~/.rustup` (2026-12-15).** `scripts/ci/rust-home.sh`
  (called by `self-hosted-env.sh` and `apple-rust.sh`, and by the macOS Rust steps of desktop.yml and mac-app-store.yml) sets
  `CARGO_HOME` and `RUSTUP_HOME` to `_work/_nv-rust/{cargo,rustup}` of the runner. It runs only the user's `rustup` binary and
  never installs rustup. Toolchain, targets (`rustup target add` in the build scripts), registry and `cargo install` output stay
  per runner. On the Windows runner PC the runner user is not a CI-only account. The first job per runner downloads the pinned toolchain once (about 0.5–1.5 GB
  per runner; on the Mac, mind the 20 GB disk check). The Linux runners (one CI-only user on the Linux runner VM) keep the shared `~/.rustup`
  with a per-runner `CARGO_HOME` (`linux-cargo-home.sh`).
- **The emulator's AVD stays on the host, not in the GitHub cache (2026-12-15).** On run 49568994039, `actions/cache`
  saved the 2.7 GB AVD snapshot at about 1.3 MB/s. The post step was still at 55 % after 18 minutes, and it held the
  `nv-android-emulator` group the whole time. Because the save never finished, every run would miss and upload again.
  The Linux runners share one user and `$HOME`, so `~/.android/avd` survives between jobs anyway. android-native.yml
  `ui-tests` and bdd.yml `android` therefore check the local AVD with the step "AVD on this host":
  - The marker `~/.android/avd/nv-avd-key` must hold the AVD key, and `test.avd/snapshots/default_boot` must exist.
  - If either is missing, the step deletes `test.avd`, the snapshot is created once, and then the marker is written.
  - To force a new AVD, change `AVD_KEY` in both workflows.
- **No sudo, no system installs.** Xcode is chosen through `DEVELOPER_DIR` (`scripts/ci/apple-xcode.sh`, `NV_XCODE_VERSION:
  '26.3'`). Rust goes into a per-runner `RUSTUP_HOME`/`CARGO_HOME` through the user's rustup (`scripts/ci/apple-rust.sh` on the Mac,
  `scripts/ci/self-hosted-env.sh` on Windows, both via `scripts/ci/rust-home.sh`). `dtolnay/rust-toolchain` is used only on the Linux runner.
- **Signing.** Signing uses a per-run keychain (`$RUNNER_TEMP/nv-*-<run>-<attempt>.keychain-db`) and a per-run App Store
  Connect key (`API_PRIVATE_KEYS_DIR` under `$RUNNER_TEMP`). An `always()` step deletes both and restores the user's keychain
  search list. Nothing is written to `~/.appstoreconnect`.
- **Per-run simulators and DerivedData.** Each run gets its own simulators and DerivedData under `$RUNNER_TEMP`. Simulators are
  deleted in `always()` (`scripts/ci/apple-sim.sh cleanup`, which also runs `xcrun simctl delete unavailable`).
- **Artifact retention.** Every `upload-artifact` sets `retention-days`: 1 for large intermediates (`apple-core-<key>`, the
  MSIX to sign, the encrypted dev cert), otherwise 3 to 7. The private repository has 500 MB of artifact storage.
- **Look diffs.** The look diff steps stay `continue-on-error`.
- **Feature branches.** Apple builds on feature branches stay opt-in.

## Runner requirements

### Linux (the Linux runner VM, `notivelo-linux`)

- The runner user is in the `docker` group, and in the `kvm` group on the runner with the `kvm` label.
- Android SDK with platform-tools, the build tools and the NDK version from `apps/android-native` (`ANDROID_HOME` set).
- Java 17 and 21 (or let `actions/setup-java` download them into the tool cache, which needs no root).
- Node 22, `python3`, `jq` and `gh`.
- The Playwright system libraries, installed once as root (the jobs cannot run `--with-deps` without sudo).
- rustup for the runner user.
- The four runners share one user and `$HOME`, so every Linux cargo job first runs `scripts/ci/linux-cargo-home.sh`, which
  gives each runner its own `CARGO_HOME` (`~/.cargo-runners/<runner>`, rustup proxies linked from `~/.cargo/bin`). Without it,
  `Swatinem/rust-cache` on one runner deleted `~/.cargo/registry/src` while another runner compiled from it.
- The four runners also share the host's network, so a job that starts the test servers (`ci.yml` e2e shards, `bdd.yml`
  web) first runs `scripts/ci/e2e-ports.sh`: each runner gets its own block of ports, from the letter its name ends with
  (4317 + 10 x (a=0, b=1, ...); `E2E_PORT`, `BDD_PORT`). A new runner on this host needs a name ending in an unused letter.
- Enough disk for Docker images. The jobs that build one (`ci.yml` docker, `publish.yml`, `site.yml`) end with
  `.github/actions/runner-cleanup`, which removes old leftovers. Never run `docker image prune` or `docker system prune` while jobs
  run, not even with a filter: it breaks their pulls and loads (docs/ci/runner-cleanup.md).

### Mac (the build Mac: `notivelo-mac` = the Mac UI runner, `notivelo-mac-build` = `<service-user>`; they share one small disk)

- Xcode 26.3 at `/Applications/Xcode_26.3.app` or `/Applications/Xcode.app` (`scripts/ci/apple-xcode.sh` finds it).
- **One iOS simulator runtime**, the one Xcode 26.3 ships. `apple-sim.sh` picks the runtime that matches `xcrun --sdk
  iphonesimulator --show-sdk-version` and creates one iPad and one iPhone per run. Delete other runtimes with `xcrun simctl
  runtime delete`.
- Node 22, `jq`, `xcodegen`, `gh` and `python3` on the runner user's PATH. No Homebrew installs happen in jobs.
- rustup installed for **both** runner users.
- **Disk.** `scripts/ci/apple-disk.sh` runs first in every Mac job (through `apple-xcode.sh`) and fails below **20 GB** free
  (`NV_MIN_FREE_GB`). On failure it prints what takes the space: `_nv-cache`, DerivedData and CoreSimulator devices.
  - DerivedData, archives and `.xcresult` bundles live in `$RUNNER_TEMP`.
  - The cargo target dirs live in `_nv-cache/<name>-target`, capped at `NV_TARGET_CAP_GB` (default 15). A bigger dir is deleted
    and the build is cold. The other target dirs are deleted when together they pass twice the cap.
  - `scripts/ci/mac-runner-cleanup.sh` is the manual cleanup (Actions → Mac runner).

### Windows (the Windows runner PC, `notivelo-win` / `notivelo-win-ui`)

`scripts/ci/windows-runner-tools.ps1` installs the tools once, elevated. Every Windows job runs these steps first:

1. checkout (`clean: true`, `persist-credentials: false`)
2. `scripts/ci/self-hosted-bootstrap.ps1` (Git Bash, LF checkout)
3. **`scripts/ci/check-windows-runner.ps1 [-Arm64] [-Packaging] [-Inno]`**, which installs nothing and fails with one list of
   everything missing (also written to the job summary)
4. `scripts/ci/self-hosted-env.sh setup`

`check-windows-runner.ps1` checks:

| Check | Switch |
|---|---|
| Git with `core.longpaths=true` (global or system) | always |
| VS 2022 Build Tools, component `VC.Tools.x86.x64` (vswhere) | always |
| VS component `VC.Tools.ARM64` | `-Arm64` |
| Windows SDK 10.0.22621.0 and 10.0.26100.0 (`Include\<v>\um\windows.h`) | always |
| `makeappx.exe`, `signtool.exe` (x64, from the SDK) | `-Packaging` |
| Inno Setup 6 `ISCC.exe` | `-Inno` |
| rustup for the runner user (the toolchain and targets go into the per-runner `RUSTUP_HOME`; not required in the user's own) | always |
| `uniffi-bindgen-cs` `v0.12.0+v0.32.0` (`UNIFFI_BINDGEN_CS_TAG`), on PATH or in `_nv-cache\uniffi-bindgen-cs\<tag>\bin` | always |
| .NET 8 SDK and runtime, Node ≥ 22, `gh` | always |
| **Smart App Control off**: `HKLM\SYSTEM\CurrentControlSet\Control\CI\Policy` `VerifiedAndReputablePolicyState` = 0 (or absent) | always |

Other Windows runner PC rules:

- The Windows runner PC has no `pwsh`, so every PowerShell step uses `shell: powershell` (5.1).
- The screen resolution is only checked, never changed: 1600×960 or larger for store screenshots.
- **Artifacts are public and these PCs are in use.** UI-test pictures are of the app under test's own windows (`WindowShot.cs`),
  never of the screen, and logs come only from `$RUNNER_TEMP`. `scripts/ci/public-evidence.sh` makes the folder that is uploaded: pictures,
  and text without the account's and the computer's names. The harness (`RunRules.cs`) starts the app only in a sample mode or on a server
  on the same PC (the Store screenshots), with a data folder of its own; there the app leaves the Credential Locker alone. `bdd.yml` uploads test result files only, because `native_ref` can be
  older than this.
- **Devon's own copy of Notivelo is never touched** (manager rule, 2026-12-15). The installer smoke test is OFF by default
  (`-f installer_smoke=true` turns it on). It never installs the release setup: that one shares the release AppId
  `{8B4C2E1A-...}`, folder `%LOCALAPPDATA%\Programs\Notivelo` and Start-menu group `Notivelo` with a real install. Instead it builds
  a CI-only variant of the same `Notivelo.iss` and x64 payload: AppId `{5F0C9A7E-2B41-4D8C-A6E3-C1B7D94F0E21}`, name and
  Start-menu group `Notivelo CI smoke`, folder `%LOCALAPPDATA%\nv-ci\installer-smoke\app`. The script has no associations,
  URL protocols, autostart or registry entries (the step fails if that ever changes). The app is not launched: it would use
  `%LOCALAPPDATA%\Notivelo`, the real app's settings and offline store. A leftover is removed only when it carries the
  CI marker file and is the CI AppId's entry for the CI folder; anything else fails the step untouched. Store
  screenshots use the demo server port 4518, not 4417.
- The UI jobs need a runner in a logged-in session (`notivelo-win-ui`). Until homelab adds that label, they wait in the
  queue.

## Taken from other branches

- `rewrite/mac-runner` (19f5f840) was merged: Apple BDD on the Mac UI runner, `docs/ci/mac-runner.md`, `mac-runner.yml` and the
  `mac-runner-*` scripts.
- `ci/local-runners` and the zero-minutes plan were used as references for `self-hosted-bootstrap.ps1` and
  `self-hosted-env.sh` (already on `rewrite/native`) and for the label scheme. No files were copied from them.

## What could not move, or is not done here

- **Xcode Cloud** (`xcode-cloud.yml` only lists and starts builds from Linux) is Apple's service, not a GitHub runner. It is
  unaffected.
- **Nothing calls `windows.yml` or `windows-core.yml` automatically yet** (see Windows triggers above). The release workflow
  on `main` should call them.
- The `docs/ci/test-policy.md` note that the Store MSIX is not gated by FlaUI is still true.
- No workflow was run on this branch: the rule was no local builds or tests on the development PC. Only the YAML parse, `bash -n`
  and the PowerShell parse were checked. The first real runs will show what is missing on each runner.

## Risks

- **Xcode 26.3 only.** TestFlight and App Store uploads are built with Xcode 26.3. Apple's yearly SDK minimum (expected
  spring 2027) will need a Mac that runs Xcode 27, or Xcode Cloud. Swift type-check timeouts that Xcode 27 tolerated may show
  up with 26.3.
- **One Mac, one Windows PC.** Every Apple job queues on one Mac and every Windows job on the Windows runner PC, so a release, BDD and
  screenshots wait on each other. The Apple BDD jobs share the concurrency group `apple-bdd-self-hosted-mac`.
- **Cold builds.** DerivedData is per run and the target dirs are capped, so many Apple builds are cold (timeouts 90–180 min).
- **The small Mac disk.** Both Mac runners share one disk. A full disk fails jobs clearly at the 20 GB check, but someone
  must clean up (`mac-runner-cleanup.sh`, old runtimes).
- **`bdd.yml` apple** runs scripts from `NATIVE_REF` (the native commit under test). An older ref without
  `apple-sim.sh`/`apple-disk.sh` gets the older behaviour.
- **FlaUI on the Windows runner PC.** FlaUI hotkey tests failed on the development PC when a user session was active. Expect the same on the Windows runner PC.
- **Installer smoke test** is opt-in (`installer_smoke`) and tests a CI-identity variant of the setup. Upgrading a real
  release install is not covered on the Windows runner PC.
- **500 MB of artifact storage.** Windows portable, MSIX and installer artifacts for x64 and arm64 are large. A full store
  release can come close even with 1 to 7 day retention.
- **Store screenshots** (`scripts/store-assets/native/apple-shots.sh`) still create several "store <device>" iPhone and iPad
  simulators on the newest installed runtime, not the one-runtime choice of `apple-sim.sh`. The job deletes them afterwards.
  Aligning that script with `apple-sim.sh` is a follow-up.
- **Linux runner tools.** `dtolnay/rust-toolchain`, `setup-java` and `setup-node` still run on the Linux runner VM. They install per user
  or into the tool cache, but need internet access on every cold run.
