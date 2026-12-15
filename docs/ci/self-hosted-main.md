# main's workflows on self-hosted runners

Goal: the repository can go **private** with GitHub Actions at **$0**, so no job on `main` runs on a GitHub-hosted
runner. Every `runs-on` is a hard-coded self-hosted label array: no hosted fallback and no matrix with hosted images.
(Branch `ci/self-hosted`, December 2026. The workflows that exist only on `rewrite/native`, such as apple-native,
windows and android-native, are not covered here.)

## Runners and labels

| Labels | Machine | Used for |
|---|---|---|
| `[self-hosted, Linux, X64, notivelo-linux]` | homelab VM132 (`homelab-linux-1`) | everything that is not Apple or Windows |
| `[self-hosted, Linux, X64, notivelo-linux, kvm]` | a notivelo-linux runner with `/dev/kvm` | Android emulator (BDD android) |
| `[self-hosted, macOS, notivelo-mac, xcode-26]` | `buildmac2014-ui` (Intel, macOS 15, Xcode 26.3, GUI user `devonswartzentruber`) | Apple archive/sign/upload, XCUITest/BDD, Mac builds |
| `[self-hosted, macOS, notivelo-mac-build]` | Mac build runner | Rust core prebuild only (no job on main uses it today) |
| `[self-hosted, Windows, X64, notivelo-win]` | Windows host (probably the Home PC, which sleeps) | Windows builds and installers |
| `[self-hosted, Windows, X64, notivelo-win-ui]` | Windows host with an interactive, unlocked desktop | FlaUI UI tests and screenshots |

## Per workflow and job

| Workflow | Job | Before | Now | Trigger changes |
|---|---|---|---|---|
| ci.yml | changes, check, check-pg, docker, e2e, verify-deploy | ubuntu-latest | notivelo-linux | fork pull requests: every job skipped (the guard below). Required check names unchanged. |
| ci.yml | e2e-suite, publish | reusable (e2e.yml, publish.yml) | (see those) | none |
| e2e.yml | e2e-shards (4), e2e | ubuntu-latest | notivelo-linux | none (dispatch, workflow_call) |
| publish.yml | publish | ubuntu-latest | notivelo-linux | none |
| rust.yml | rust, ink-wasm | ubuntu-latest | notivelo-linux | fork pull requests skipped |
| site.yml | site | ubuntu-latest | notivelo-linux | fork pull requests skipped |
| flow-ci.yml | check, e2e-flow | ubuntu-latest | notivelo-linux | none (push feat/flow, dispatch) |
| release.yml | plan, promote, tag, apps, verify, finish | ubuntu-latest | notivelo-linux | none |
| release-finish.yml | finish | ubuntu-latest | notivelo-linux | none |
| microsoft-store.yml | store | ubuntu-latest | notivelo-linux | none |
| store-screenshots.yml | screenshots | ubuntu-latest | notivelo-linux | none |
| store-submit.yml | whats-new, submit | ubuntu-latest | notivelo-linux | none |
| apple-checks.yml | checks | xcode-27 (hosted) | notivelo-mac, xcode-26 | none (workflow_call) |
| apple-release.yml | source | ubuntu-latest | notivelo-linux | none (dispatch) |
| apple-release.yml | build | xcode-27 (hosted) | notivelo-mac, xcode-26 | none |
| bdd.yml | web, summary | ubuntu-latest | notivelo-linux | none (dispatch, workflow_call) |
| bdd.yml | android | ubuntu-latest | notivelo-linux, kvm | none |
| bdd.yml | apple | xcode-27 (hosted) | notivelo-mac, xcode-26 | none |
| bdd.yml | windows | windows-latest | notivelo-win-ui | none |
| desktop.yml | build: macOS (universal) | macos-15 | notivelo-mac, xcode-26 | none: tags v*.*.* and dispatch only (it never ran on push to main) |
| desktop.yml | build: Windows (x64) | windows-latest | notivelo-win | as above |
| desktop.yml | windows-native, windows-store | windows-latest | notivelo-win | as above |
| desktop.yml | release | ubuntu-latest | notivelo-linux | as above |
| mac-app-store.yml | mas | macos-15 | notivelo-mac, xcode-26 | none (dispatch, retired, never uploads) |
| mobile.yml | android | ubuntu-latest | notivelo-linux | fork pull requests skipped |
| mobile.yml | ios | macos-15 | notivelo-mac, xcode-26 | **workflow_dispatch only** (it used to run on pull requests and branch pushes) |

The fork guard is `if: github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository`.
It is added to every job of workflows with a `pull_request` trigger (ci, rust, site, mobile). No workflow uses
`pull_request_target`.

**Windows jobs** are already release or dispatch only: desktop.yml runs on `v*.*.*` tags and by hand, and bdd.yml
runs by hand or from a release. No Windows job runs per push or per pull request. A tag still waits in the queue until
the Windows host is awake.

## What changed for persistent runners

- **Ports**:
  - check-pg's Postgres service publishes a random host port; DATABASE_URL is built from `job.services.postgres.ports['5432']`.
  - tls-check gets a free port, no longer the fixed 55433.
  - Each e2e shard, flow-ci and BDD web picks four free consecutive ports (`E2E_PORT` / `BDD_PORT`).
  - The site smoke test lets Docker pick the port (`-p 127.0.0.1::80`).
- **Docker**:
  - ci's docker job tags `noteapp:ci-<run>-<attempt>` and removes the image in an `always()` step.
  - site uses per-run image and container names and removes the container and all its tags in `always()`.
  - Registry logins (site, release promote including setup-crane's own) go to a per-job `DOCKER_CONFIG` under
    `RUNNER_TEMP`, never `~/.docker`.
  - publish.yml keeps docker/login-action, which logs out in its post step.
- **No sudo/apt per run**:
  - Playwright's system libraries are installed once on the host. Jobs only download the browser (`npx playwright install chromium`).
  - If Chromium will not launch, the job fails and tells you to install the libraries once.
  - BDD android checks that `/dev/kvm` is usable and no longer rewrites udev rules with sudo.
  - Inno Setup is installed with choco only when ISCC.exe is missing.
- **Apple**:
  - Xcode:
    - One env var at the top of each Apple workflow: `XCODE_APP: /Applications/Xcode_26.3.app`. If it is missing, `/Applications/Xcode.app` is used.
    - Each job exports `DEVELOPER_DIR` and never runs `sudo xcode-select`.
    - `/usr/local/bin` (Intel Homebrew) is added to PATH.
  - Signing:
    - Each signing job saves the user's keychain search list and imports into a temporary keychain in `RUNNER_TEMP`.
    - An `always()` step restores the search list and deletes the keychain. The login keychain stays the default throughout.
    - ASC keys are written to `RUNNER_TEMP`, and are trapped or removed. altool uses `API_PRIVATE_KEYS_DIR` and no longer `~/.appstoreconnect`.
    - mac-app-store removes the provisioning profile it copied.
  - Builds and simulators:
    - apple-release adds the x86_64 Rust targets (Intel runner, universal Mac app) and setup-node.
    - It archives with derived data in `RUNNER_TEMP`.
    - BDD apple cleans its derived data (outside the workspace) before and after the job.
    - Simulators are shut down after apple-checks and BDD apple.

## Software each runner needs (installed once, by hand)

**notivelo-linux (Ubuntu 24.04, x64)**
- Docker Engine 27+ with buildx; the runner user in the `docker` group. Service containers (check-pg) need Docker.
- git 2.4x, curl, jq, python3 (3.10+), openssl, unzip, `gh` 2.6x.
- Playwright Chromium system libraries: `sudo npx playwright@<version in package-lock> install-deps chromium`. Re-run
  it after a Playwright upgrade.
- The actions install Node 22, Rust 1.99.1 (rustup, via dtolnay/rust-toolchain), Java 21 and crane. They need
  outbound HTTPS.
- Android SDK (cmdline-tools, platform-tools, build-tools, platforms) at `ANDROID_HOME` for mobile.yml android and
  BDD android. Hosted images shipped it; the setup actions do not install it.
- kvm-labelled runner: `/dev/kvm` readable and writable by the runner user (kvm group or a udev rule), and the
  emulator's system image (reactivecircus/android-emulator-runner downloads it).
- Disk: Docker images and Rust/Gradle caches grow, so prune now and then (`docker system prune` with a filter).

**notivelo-mac / xcode-26 (buildmac2014-ui)**
- macOS 15.6 or newer (Xcode 26.3 needs it), with Xcode 26.3 at `/Applications/Xcode_26.3.app` or `/Applications/Xcode.app`.
  Accept the licence and run the first launch (`xcodebuild -runFirstLaunch`) once.
- iOS 26.x simulator runtime with iPhone and iPad devices:
  - The scripts look for "iPad Air 11-inch (M3)" or "iPad (A16)", "iPhone 16e"/"iPhone 17", and "iPad Pro …" for the typing shots.
  - If none of those exist, they fall back to the first iPad or iPhone.
- Homebrew in `/usr/local`, with `xcodegen` and `jq`.
- rustup in the runner user's home. dtolnay/rust-toolchain adds the toolchain and targets.
- The runner runs as the GUI user, in a logged-in, unlocked session:
  - XCUITest and BDD need UI automation permission (System Settings › Privacy › Accessibility/Automation for the runner).
  - Turn off screen lock and sleep.
- No signing identities need to be in the login keychain: every signing job imports its own.

**notivelo-win / notivelo-win-ui (Windows 11 x64)**
- Git for Windows (Git Bash as `bash`), PowerShell 7 (`pwsh`).
- Visual Studio 2022 Build Tools with the C++ workload and Windows 11 SDK (signtool, MSVC for Rust). WinAppSDK
  builds also need the Windows App SDK workload.
- Inno Setup 6 at `C:\Program Files (x86)\Inno Setup 6` (or choco with admin rights).
- The actions install .NET 8, Node 22 and Rust 1.99.1.
- notivelo-win-ui: the runner is started in the logged-in user session (not as a service), the desktop is unlocked, and
  the resolution is at least 1440×900 (1920×1080 preferred).

## Not moved / open risks

- **verify-deploy** (ci.yml) and **verify** (release.yml) curl `app.notiveloapp.com` / `staging.notiveloapp.com`
  from the homelab. If the homelab cannot reach its own public hostnames (hairpin NAT), these fail even though the
  deploy worked.
- **e2e shards** run in parallel only if there are several notivelo-linux runners. With one runner they run one after
  another (about 4× longer).
- **BDD windows**:
  - The earlier self-hosted Windows PCs failed FlaUI modifier/hotkey input, which is why it used to run on hosted runners.
  - On notivelo-win-ui this needs checking, and the BDD summary may show failures that come from the host, not the app.
  - A sleeping Home PC blocks release runs that call BDD with `windows`.
- **Apple on an Intel 2014 Mac with Xcode 26.3**:
  - Nothing has been run there yet.
  - apple-checks may be slower than its 150-minute timeout allows.
  - Simulator device names differ between Xcode versions.
  - Cloud-managed distribution signing (`-allowProvisioningUpdates`) stores downloaded profiles in the user's
    `~/Library/Developer/Xcode/UserData/Provisioning Profiles` (as on any developer Mac).
- **Only one Apple job at a time**: the callers' `needs:` and concurrency groups already serialise them. desktop.yml's
  macOS bundle and apple-release share the same Mac.
- **actions/cache** keeps working while the repo is private (10 GB, no minutes). Artifact storage counts against the
  private-repo storage quota (500 MB free on the Free plan). Watch the retention days.
- Not validated with real runs: this branch only passed a YAML parse (`python -c "import yaml"`). actionlint was
  not available.
