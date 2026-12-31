# main's workflows on self-hosted runners

Goal: the repository can go **private** with GitHub Actions at **$0**, so no job on `main` runs on a GitHub-hosted
runner. With the repository variables as they are (2026-12-26), none does. Apple, Windows and most Linux jobs name a
self-hosted label array. The exceptions are three switches that can put some Linux jobs back on `ubuntu-latest`:
`NV_PUSH_CI_SELF_HOSTED`, `NV_RELEASE_GATES_HOSTED` and `NV_RELEASE_HOSTED` (below). Once the repository is private,
a hosted job costs billed minutes.
(Branch `ci/self-hosted`, December 2026. The workflows that exist only on `rewrite/native`, such as apple-native,
windows and android-native, are not covered here.)

## Runners and labels

| Labels | Machine | Used for |
|---|---|---|
| `[self-hosted, Linux, X64, notivelo-linux]` | homelab Linux VM | everything that is not Apple or Windows |
| `[self-hosted, Linux, X64, notivelo-linux, kvm]` | a notivelo-linux runner with `/dev/kvm` | Android emulator (BDD android) |
| `[self-hosted, macOS, notivelo-mac, xcode-26]` | the Mac UI runner (Intel, macOS 15, Xcode 26.3, GUI user `<gui-user>`) | Apple archive/sign/upload, XCUITest/BDD, Mac builds |
| `[self-hosted, macOS, notivelo-mac-build]` | Mac build runner | Rust core prebuild only (no job on main uses it today) |
| `[self-hosted, Windows, X64, notivelo-win-release]` | the Windows runner PC only (a fixed label; the PC sleeps) | Windows release builds: installers and the Store package (desktop.yml) |
| `[self-hosted, Windows, X64, notivelo-win]` | whichever Windows PC is not in use (the Homelab project moves the label) | other Windows jobs; none on `main` today |
| `[self-hosted, Windows, X64, notivelo-win-ui]` | Windows host with an interactive, unlocked desktop | FlaUI UI tests and screenshots. No runner has this label today: the jobs also need repository variable `NV_WIN_UI_RUNNER=true` and are skipped without it (see below) |

**One label for the non-emulator Linux jobs: repository variable `NV_LINUX_LABEL`.** Every Linux job except the emulator
ones (label `kvm`) asks for `[self-hosted, Linux, X64, <NV_LINUX_LABEL>]`, default `notivelo-linux` when the variable is
unset. Once the homelab's `notivelo-light` runners are online (the Linux runner VM at 12 vCPU, 2026-12-17 plan), move every such job there
without a pull request, and back the same way:

    gh variable set NV_LINUX_LABEL --repo devswartz/NoteApp --body notivelo-light
    gh variable delete NV_LINUX_LABEL --repo devswartz/NoteApp   # back to notivelo-linux

Emulator jobs keep `[self-hosted, Linux, X64, notivelo-linux, kvm]` (one at a time, concurrency group `nv-android-emulator`).
Pushes to main and tags (ci.yml, publish.yml) run on GitHub-hosted runners unless repository variable
`NV_PUSH_CI_SELF_HOSTED` is `true`. To move them to the `NV_LINUX_LABEL` runners (and back), without a pull request:

    gh variable set NV_PUSH_CI_SELF_HOSTED --repo devswartz/NoteApp --body true   # delete it to return to GitHub-hosted

**Set to `true` on 2026-12-17** (Devon accepts main CI at about 11.5 min). Pushes to main and tags now run ci.yml and publish.yml on the `NV_LINUX_LABEL` runners.

**Release runner: label `notivelo-release`** (the release runner host, the release runner; outbound 443 only; node 20, gh, jq, git, curl; no Docker).
Its job-started hook refuses any job that is not this repo, on main or a `v*` tag, from release.yml or release-finish.yml.
release.yml's plan, promote, tag, verify and finish jobs and all of release-finish.yml's own jobs run there; the gates (e2e.yml,
bdd.yml web) take their runner type from repo variable `NV_RELEASE_GATES_HOSTED` (`true` = GitHub-hosted; unset or `false` = the `NV_LINUX_LABEL` runners, set to `false` since 2026-12-26; measured 2026-12-17: e2e 7-9 min self-hosted vs 4m17s hosted). To put the release runner jobs back on GitHub-hosted without a pull request:

    gh variable set NV_RELEASE_HOSTED --repo devswartz/NoteApp --body true     # delete it to return to notivelo-release

release.yml has a `dry_run` input (plan, gates and the promote checks; moves no image tag, pushes no git tag, writes no release,
builds nothing): `gh workflow run release.yml -f dry_run=true`.

## Per workflow and job

| Workflow | Job | Before | Now | Trigger changes |
|---|---|---|---|---|
| ci.yml | changes, check, check-pg, docker, e2e, verify-deploy | ubuntu-latest | notivelo-linux for pull requests and manual runs; pushes to main and tags too while `NV_PUSH_CI_SELF_HOSTED=true` (set 2026-12-17), else ubuntu-latest | fork pull requests: every job skipped (the guard below). Required check names unchanged. |
| ci.yml | e2e-suite, publish | reusable (e2e.yml, publish.yml) | (see those) | none |
| e2e.yml | e2e-shards (4), e2e | ubuntu-latest | notivelo-linux; ubuntu-latest when release.yml calls it with input `hosted` (only while `NV_RELEASE_GATES_HOSTED=true`; `false` since 2026-12-26) | none (dispatch, workflow_call) |
| publish.yml | publish | ubuntu-latest | notivelo-linux; from pushes to main and tags as ci.yml (ubuntu-latest only without `NV_PUSH_CI_SELF_HOSTED=true`) | none |
| rust.yml | rust, ink-wasm | ubuntu-latest | notivelo-linux | fork pull requests skipped |
| site.yml | site | ubuntu-latest | notivelo-linux | fork pull requests skipped |
| flow-ci.yml | check, e2e-flow | ubuntu-latest | notivelo-linux | none (push feat/flow, dispatch) |
| release.yml | plan, promote, tag, verify, finish | ubuntu-latest | **notivelo-release** (ubuntu-latest if `NV_RELEASE_HOSTED=true`) | none; passes `hosted` to e2e.yml and bdd.yml from repository variable `NV_RELEASE_GATES_HOSTED` (`false` since 2026-12-26: the gates run self-hosted) |
| release-finish.yml | state, start-windows, start-apple, finish | ubuntu-latest | **notivelo-release** (ubuntu-latest if `NV_RELEASE_HOSTED=true`) | none |
| microsoft-store.yml | store | ubuntu-latest | notivelo-linux | none |
| store-screenshots.yml | screenshots | ubuntu-latest | notivelo-linux | none |
| store-submit.yml | whats-new, submit | ubuntu-latest | notivelo-linux | none |
| apple-checks.yml | checks | hosted macOS | notivelo-mac, xcode-26 | none (workflow_call) |
| apple-checks.yml | sim-tests (the XCUITests incl. the scroll test, split from `checks` 2026-12-29) | hosted macOS | **standard hosted `macos-26` while the repository is public**, notivelo-mac, xcode-26 when it is private or `NV_IOS_SIM_RUNNER=self` (docs/ci/hosted-ios-simulators.md) | none (workflow_call) |
| apple-release.yml | source | ubuntu-latest | notivelo-linux | none (dispatch) |
| apple-release.yml | build | hosted macOS | notivelo-mac, xcode-26 | none |
| bdd.yml | web, summary | ubuntu-latest | notivelo-linux; ubuntu-latest when release.yml calls it with input `hosted` (only while `NV_RELEASE_GATES_HOSTED=true`) | none (dispatch, workflow_call) |
| bdd.yml | android | ubuntu-latest | notivelo-linux, kvm | none |
| bdd.yml | apple | hosted macOS | notivelo-mac, xcode-26 | none |
| bdd.yml | windows | windows-latest | notivelo-win-ui | none; **manual BDD dispatch** (guard `github.workflow == 'BDD'`) **and Microsoft Store releases** (`windows_in_release`), label added by hand for approved sessions; other releases skip it (the summary says skipped) |
| desktop.yml | build: macOS (universal) | macos-15 | notivelo-mac, xcode-26 | none: tags v*.*.* and dispatch only (it never ran on push to main) |
| desktop.yml | build: Windows (x64) | windows-latest | notivelo-win-release | as above |
| desktop.yml | windows-native, windows-store | windows-latest | notivelo-win-release | as above |
| desktop.yml | release | ubuntu-latest | notivelo-linux | as above |
| mac-app-store.yml | mas | macos-15 | notivelo-mac, xcode-26 | none (dispatch, retired, never uploads) |
| mobile.yml | android | ubuntu-latest | notivelo-linux | fork pull requests skipped |
| mobile.yml | ios | macos-15 | notivelo-mac, xcode-26 | **workflow_dispatch only** (it used to run on pull requests and branch pushes) |

The fork guard is `if: github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository`.
It is added to every job of workflows with a `pull_request` trigger (ci, rust, site, mobile). No workflow uses
`pull_request_target`.

**The web release path is self-hosted** since 2026-12-26: main's CI and publish run on the `NV_LINUX_LABEL` runners,
release.yml's own jobs on `notivelo-release`, and its e2e and BDD-web gates on the `NV_LINUX_LABEL` runners
(`NV_RELEASE_GATES_HOSTED=false`). The 2026-12-17 decision to keep it hosted, and its timings, are history in
docs/ci/private-flip-go-no-go.md. Note that promote waits for main's CI to publish the `:sha-<short>` image, so a busy
Linux queue slows a release.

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
  - Registry logins (site) go to a per-job `DOCKER_CONFIG` under
    `RUNNER_TEMP`, never `~/.docker`.
  - publish.yml keeps docker/login-action, which logs out in its post step.
- **No sudo/apt per run**:
  - Playwright's system libraries are installed once on the host. Jobs only download the browser (`npx playwright install chromium`).
  - If Chromium will not launch, the job fails and tells you to install the libraries once.
  - BDD android checks that `/dev/kvm` is usable and no longer rewrites udev rules with sudo.
  - **One emulator at a time**: the BDD android job (the only one that boots an emulator on main) has job-level `concurrency: { group: nv-android-emulator, cancel-in-progress: false }`; rewrite/ci-self-hosted uses the same group name, so both branches share one slot on the Linux runner VM. Caveat: GitHub keeps only ONE pending job per group, so when a newer job queues behind a running one, the older pending job is cancelled (replaced). Re-dispatch the cancelled one after the running emulator job ends.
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

## Rust on self-hosted runners (rule since 2026-12-15)

- Every self-hosted job that builds Rust runs `bash scripts/ci/rust-home.sh` before dtolnay/rust-toolchain. It sets
  `CARGO_HOME` and `RUSTUP_HOME` to `_work/_nv-rust/{cargo,rustup}` of that runner. Toolchains, targets, the registry,
  `cargo install` output (cargo-ndk, uniffi-bindgen-cs, their actions/cache paths) and rust-cache all stay per runner.
- The runner user's own `~/.cargo` and `~/.rustup` are never written. Only the user's `rustup` binary is executed,
  from `~/.cargo/bin` or PATH. The script never installs rustup, so dtolnay never runs rustup-init (that would edit PATH).
- `Swatinem/rust-cache` always runs with `cache-bin: false`. Its post step "Cleaning cargo/bin" deletes every file in
  `CARGO_HOME/bin` that the job did not install. With `CARGO_HOME` = `%USERPROFILE%\.cargo` it deleted rustup.exe
  and its proxies on the Windows runner PC: ci/self-hosted run 49579203622, job 152665625822, 2026-12-15.
  dtolnay/rust-toolchain also ran `rustup default` there, which changes the user's default toolchain.
- So the Windows runner check (`check-windows-runner.ps1 -RustToolchain none`) needs only rustup, not the
  user's toolchains or targets.
- Per runner, the first job downloads the pinned toolchain and its targets once (about 0.5–1.5 GB per runner).
- Jobs whose root checkout is another ref (the native source, `NATIVE_REF`, `inputs.ref`) first check out
  `scripts/ci` of the run's own commit into `.nv-ci` and run `.nv-ci/scripts/ci/rust-home.sh`. The other ref may not
  have the script, and a later root checkout cleans `ci-check`.
- No installs into system folders from a job. The self-hosted Windows jobs have no `actions/setup-dotnet`: it tried to
  install .NET 8.0.x into `C:\Program Files\dotnet` and failed on the Windows runner PC. They use the installed .NET 8 SDK
  (`check-windows-runner.ps1 -Need dotnet`). Inno Setup is found machine-wide or per user
  (`%LOCALAPPDATA%\Programs\Inno Setup 6`, as on the Windows runner PC) and never installed with choco.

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
- Disk: Docker images and Rust/Gradle caches grow; every job's `runner-cleanup` step bounds them. Never run `docker image prune` or
  `docker system prune` while jobs run, not even with a filter: it breaks their pulls and loads (docs/ci/runner-cleanup.md).

**notivelo-mac / xcode-26 (the Mac UI runner)**
- macOS 15.6 or newer (Xcode 26.3 needs it), with Xcode 26.3 at `/Applications/Xcode_26.3.app` or `/Applications/Xcode.app`.
  Accept the licence and run the first launch (`xcodebuild -runFirstLaunch`) once.
- The one iOS 26.x simulator runtime that Xcode 26.3 ships (no extra runtimes: disk), with one iPhone and one iPad device; see Disk budget:
  - The scripts look for "iPad Air 11-inch (M3)" or "iPad (A16)", "iPhone 16e"/"iPhone 17", and "iPad Pro …" for the typing shots.
  - If none of those exist, they fall back to the first iPad or iPhone.
- Homebrew in `/usr/local`, with `xcodegen` and `jq`.
- rustup in the runner user's home (only the binary is used; toolchains and targets go to the per-runner `RUSTUP_HOME`, see Rust on self-hosted runners).
- XCUITest and BDD need an interactive session and macOS UI-automation permission; host settings are kept outside this repository.
- No signing identities need to be in the login keychain: every signing job imports its own.

**notivelo-win-release / notivelo-win-ui (Windows 11 x64)**
- Git for Windows (Git Bash as `bash`), PowerShell 7 (`pwsh`).
- Visual Studio 2022 Build Tools with the C++ workload and Windows 11 SDK (signtool, MSVC for Rust). WinAppSDK
  builds also need the Windows App SDK workload.
- Inno Setup 6 at `C:\Program Files (x86)\Inno Setup 6` (or choco with admin rights).
- Everything `scripts/ci/check-windows-runner.ps1` checks (table under "Windows = the Windows runner PC"), incl. Smart App Control off.
- The actions install .NET 8, Node 22 and Rust 1.99.1.
- notivelo-win-ui: the runner is started in the logged-in user session (not as a service), the desktop is unlocked, and
  the resolution is at least 1440×900 (1920×1080 preferred).
- notivelo-win-ui is switched on with repository variable `NV_WIN_UI_RUNNER`: bdd.yml's `windows` job runs only while it
  is `true`. Set it when a runner gets the label (`gh variable set NV_WIN_UI_RUNNER --body true`) and remove it with
  the label (`gh variable delete NV_WIN_UI_RUNNER`). Unset, the job is skipped rather than queued for a runner that
  does not exist (GitHub would cancel it after 24 hours, and a Store release would wait for it that long).
- Windows UI jobs run on real PCs and the repository is public: they upload test result files only, never screenshots or
  anything from %TEMP% (bdd.yml, "Test results to upload"). To see a failure, look on the PC or reproduce it elsewhere.

## Disk budget (the Mac)

The build Mac (an older Intel Mac, macOS 15, Xcode 26.3) has a small disk that **two runners share**. Every macOS job
(apple-checks, apple-release build, bdd apple, mac-app-store, mobile ios, desktop macOS):

- **First step: `Check free disk`.** `df -g` on the work volume (`RUNNER_TEMP`); below **20 GB** the job fails at once with
  an error that says what to clear (old DerivedData, Xcode archives, the other runner's `_work` folder).
- **Last step (`if: always()`): `Clean up`.** It removes what the job wrote: DerivedData (`dd-*`), `.xcarchive`s, exported
  IPAs/pkgs (`export*`, `upload*`, `ipa`, `out`), `.xcresult` bundles, screenshots, Tauri `bundle/` folders. It also runs
  `xcrun simctl shutdown all` and `xcrun simctl delete unavailable`, and deletes Rust `incremental` dirs.
  - Everything sits under `RUNNER_TEMP` (per runner, wiped by the runner itself) or the workspace, never in `~/Library`.
  - Rust `target/` (inside the workspace) stays until the next checkout cleans it, so rust-cache can still save it.
- **Simulators:** no job creates any. Use only the one iOS simulator runtime that Xcode 26.3 ships, with one iPad and one
  iPhone device. Jobs pick the device by name and fall back to the first iPad/iPhone of the iOS runtime
  (bdd apple, apple-checks iPad typing shots). Do not install extra runtimes on this Mac. The scripts under
  `apps/apple/scripts` (UI tests, scroll test) are owned by the app workstream, not by CI.
- BDD apple no longer uploads `.xcresult` bundles (they can be hundreds of MB); the JUnit and logs are enough.

## Artifact retention

Private-repo artifact storage on GitHub Free is **500 MB**, so every `actions/upload-artifact` step has `retention-days`:

| Kind | Days |
|---|---|
| builds passed between jobs of one run (`desktop-macOS`, `desktop-Windows`, `desktop-windows-native`, `latest-json`) | 1 |
| logs, screenshots, BDD output, Playwright reports, release notes | 5 to 7 |
| Android APKs, the Store MSIX, the Mac App Store pkg | 5 to 7 |

(Before: 14 or 30, or the 90-day default.) A step without `retention-days` should not be added.

## Windows = the Windows runner PC

The release builds run on the Windows runner PC (label `notivelo-win-release`; it sleeps). The label is fixed to that PC because
it has the tools these builds need (PowerShell 7, the MSVC ARM64 tools); `notivelo-win` moves between PCs, so no
release job may ask for it. Therefore **every Windows job runs
only on a tag, a release, `workflow_dispatch` or `workflow_call`, never on push or pull request**:

- desktop.yml (`build` Windows leg, `windows-native`, `windows-store`): triggers are `v*.*.*` tags and `workflow_dispatch`
  (release.yml starts it by tag or dispatch). Checked: no `push` to a branch, no `pull_request`.
- bdd.yml `windows`: `workflow_dispatch` and `workflow_call` only.
- Keep it so: a new Windows job needs one of those triggers. A queued run waits until the PC is awake.

**Check step.** Each of those jobs runs `scripts/ci/check-windows-runner.ps1` right after its checkout (the script is
in the repo, so a checkout comes first; the native-source jobs fetch just `scripts/ci` of the run's own commit). It
installs nothing. It lists **everything** that is missing, then fails. `-Need` picks the checks (default all except `inno`):

| Check | Requirement |
|---|---|
| git | Git for Windows; `git config --global core.longpaths` = `true` |
| vs | VS 2022 Build Tools (via `vswhere`): C++ x64 tools, and ARM64 tools when `-RustTargets` has aarch64 |
| sdk | Windows 11 SDK 22621 and 26100 |
| rust | rustup, toolchain 1.99.1 (`-RustToolchain any`: only rustc), targets x86_64 and aarch64 `-pc-windows-msvc` (`-RustTargets`) |
| dotnet | .NET 8 SDK |
| node | Node 22 or newer |
| gh | GitHub CLI |
| makeappx, signtool | Windows SDK `bin\*d` (or PATH) |
| inno | Inno Setup 6 (`ISCC.exe`), only where the job builds the installer (windows-native) |
| sac | Smart App Control off: `HKLM\SYSTEM\CurrentControlSet\Control\CI\Policy` `VerifiedAndReputablePolicyState` = 0 |

What each job asks for: desktop `build` (Windows leg) git, vs (x64), node, rust (any), sac; windows-native git, vs, sdk, rust,
dotnet, node, signtool, inno, sac; windows-store the same without inno, with makeappx; bdd windows git, vs, sdk, rust (x64),
dotnet, node, sac. Fix a failure on the PC (scripts/ci/windows-runner-tools.ps1 on rewrite/native installs most of this) and re-run.

## Not moved / open risks

- **verify-deploy** (ci.yml) and **verify** (release.yml) curl `app.notiveloapp.com` / `staging.notiveloapp.com`
  from the homelab. If the homelab cannot reach its own public hostnames (hairpin NAT), these fail even though the
  deploy worked.
- **e2e shards** run in parallel only if there are several notivelo-linux runners. With one runner they run one after
  another (about 4× longer).
- **BDD windows**:
  - The earlier self-hosted Windows PCs failed FlaUI modifier/hotkey input, which is why it used to run on hosted runners.
  - On notivelo-win-ui this needs checking, and the BDD summary may show failures that come from the host, not the app.
  - A sleeping the Windows runner PC blocks release runs that call BDD with `windows`.
- **Apple on an Intel 2014 Mac with Xcode 26.3**:
  - Nothing has been run there yet.
  - apple-checks may be slower than its 150-minute timeout allows.
  - Simulator device names differ between Xcode versions.
  - Cloud-managed distribution signing (`-allowProvisioningUpdates`) stores downloaded profiles in the user's
    `~/Library/Developer/Xcode/UserData/Provisioning Profiles` (as on any developer Mac).
- **Only one Apple job at a time**: the callers' `needs:` and concurrency groups already serialise them. desktop.yml's
  macOS bundle and apple-release share the same Mac.
- **actions/cache** keeps working while the repo is private (10 GB, no minutes). Artifact storage counts against the
  private-repo storage quota (500 MB free on the Free plan). Retention days are set on every upload (see Artifact retention).
- Not validated with real runs: this branch only passed a YAML parse (`python -c "import yaml"`). actionlint was
  not available.
