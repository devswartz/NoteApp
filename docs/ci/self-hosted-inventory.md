# Self-hosted CI inventory (repo goes private, Actions at $0)

Surveyed 2026-12-15 from `origin/main`, `origin/rewrite/native`, `origin/ci/apple-core-test`, `origin/rewrite/mac-runner`
(+ `docs/ci/apple-core-prebuilt.md`, `docs/ci/local-runners.md`, `docs/ci/mac-runner.md`, `docs/handoff-2026-12-01.md`).
Read-only survey; no workflow was changed. `docs/ci-runners.md` (the VM132 doc) is on no branch of this repo; Linux facts below come from the homelab team.

## 0. State today (gh api, 2026-12-15)

| Item | Value |
|---|---|
| Registered runners | `homepc` online, idle, labels `self-hosted, Windows, X64, notivelo-win`; `workpc` online, idle, labels `self-hosted, Windows, X64` (the CI router moves `notivelo-win` between the two **by runner name**). **No Linux and no Mac runner is registered** (VM132 `homelab-linux-1` and buildmac2014 `ghrunner` exist on the hosts but are not on this repo yet). |
| Repo variables (names) | `APPLE_DEV_CERTIFICATE_SERIAL`, `LEGACY_PROD_HOSTS`, `TAURI_UPDATER_PUBKEY`. **None of `NV_RUNNER_LINUX`, `NV_RUNNER_APPLE_CORE`, `NV_APPLE_CORE_VIA`, `NV_WIN_ARM64_SELF_HOSTED` is set.** |
| Repo secrets (names) | APPLE_API_ISSUER, APPLE_API_KEY, APPLE_API_KEY_P8, APPLE_CERTIFICATE, APPLE_CERTIFICATE_PASSWORD, APPLE_DEV_CERTIFICATE, APPLE_DEV_CERTIFICATE_PASSWORD, APPLE_MAS_APP_CERTIFICATE(+_PASSWORD), APPLE_MAS_INSTALLER_CERTIFICATE(+_PASSWORD), APPLE_MAS_PROVISION_PROFILE, APPLE_TEAM_ID, ASC_ISSUER_ID, ASC_KEY_ID, ASC_KEY_P8, MS_STORE_APP_ID/CLIENT_ID/CLIENT_SECRET/TENANT_ID, TAURI_SIGNING_PRIVATE_KEY(+_PASSWORD). Used by workflows but **not** in the list (so unset or at another level): APPLE_ID, APPLE_PASSWORD, ANDROID_KEYSTORE_BASE64/_PASSWORD, ANDROID_KEY_ALIAS/_PASSWORD, FIREBASE_GOOGLE_SERVICES_JSON, AZURE_CLIENT_ID/_SECRET/_TENANT_ID, TRUSTED_SIGNING_ACCOUNT/_ENDPOINT/_PROFILE, WINDOWS_CERT_PFX_BASE64/_PASSWORD, APPLE_ARTIFACTS_DISPATCH_TOKEN. |

## 1. Prerequisites and rules

1. **Runners are registered only once the repo is private** (or "Require approval for all outside collaborators" is on). Until then nothing below may be registered.
2. Triggers that must never reach a self-hosted runner: `pull_request_target` (none exist today) and fork `pull_request`. Existing workflows already gate self-hosted `runs-on` on `head.repo.full_name == github.repository`; once private, fork PRs vanish, so those guards can stay or go.
3. Mac runner rules from `mac-runner.md` (no `pull_request`, job guard, no untrusted refs) **conflict with the new plan**: archive/sign/upload jobs need the ASC key, so the `buildmac2014-ui` runner will now see secrets. Fine only because the repo is private; keep "no PR events" on every `notivelo-mac` job.
4. Reusable-workflow `runs-on` can take variables: the existing `NV_RUNNER_LINUX` / `NV_RUNNER_APPLE_CORE` (JSON arrays) mechanism is how the workers can switch jobs without editing each file twice.

## 2. Target labels

| Pool | Labels (exact) |
|---|---|
| Linux homelab (VM132 `homelab-linux-1`, 192.168.x.185) | `[self-hosted, Linux, X64, notivelo-linux]` |
| Linux Android emulator / KVM | `[self-hosted, Linux, X64, notivelo-linux, kvm]` (only if the VM has /dev/kvm; else open gap) |
| buildmac2014 `ghrunner` (LaunchDaemon, user `ghrunner`) **Rust core prebuild only** | `[self-hosted, macOS, notivelo-mac-build]` |
| buildmac2014 `buildmac2014-ui` (LaunchAgent, GUI session of `devonswartzentruber`): XCUITest/BDD/looks **and archive, sign, TestFlight/App Store upload** (the ASC key lives in that user's account) | `[self-hosted, macOS, notivelo-mac, xcode-26]` |
| Windows build/package | `[self-hosted, Windows, X64, notivelo-win]` |
| Windows UI tests / Store screenshots / BDD (interactive desktop) | `[self-hosted, Windows, X64, notivelo-win-ui]` |

`rewrite/mac-runner` uses `[self-hosted, macOS, notivelo-mac, xcode-26]` for `buildmac2014-ui` (apple-bdd.yml, mac-runner.yml): **identical to the target**, no difference. It says the existing `buildmac2014` runner keeps "its own" labels and does the core prebuild; apple-core-prebuilt.md proposes `NV_RUNNER_APPLE_CORE=["self-hosted","macOS","notivelo-mac"]`, which would now land on the **UI** runner: it must be set to `["self-hosted","macOS","notivelo-mac-build"]` instead. `mac-runner.yml`'s `cleanup` also runs on `-ui`.

## 3. Per-branch job tables

Legend: P = per push/PR, R = release/tag/dispatch only. "Now" = current `runs-on`. `uses:` jobs call reusable workflows (their jobs are listed in their own row). "Secrets" = names only.

### 3.1 `main`

| Workflow | Job | Triggers | Now | Target | Secrets | Special needs |
|---|---|---|---|---|---|---|
| ci.yml | changes | pull_request, push main, dispatch (P) | ubuntu-latest | notivelo-linux | – | git only |
| ci.yml | check | same (P) | ubuntu-latest | notivelo-linux | – | Node 22, npm, native modules (better-sqlite3) |
| ci.yml | check-pg | same (P) | ubuntu-latest | notivelo-linux | – | Postgres 17 service container → **Docker** |
| ci.yml | docker | same (P) | ubuntu-latest | notivelo-linux | – | Docker build/compose (cutover tool runs in image) |
| ci.yml | e2e / (e2e.yml) e2e-shards | PR, push, workflow_call (P) | ubuntu-latest | notivelo-linux | – | Playwright chromium + system deps, **matrix of shards** (parallelism), artifacts, no `--with-deps` (apt hang): deps must be preinstalled |
| ci.yml | publish (uses publish.yml), verify-deploy | push main (R-ish, per merge) | ubuntu-latest | notivelo-linux | GITHUB_TOKEN | push image to GHCR, **waits** on prod deploy (long poll) |
| publish.yml | publish | workflow_call/dispatch | ubuntu-latest | notivelo-linux | GITHUB_TOKEN | Docker buildx, GHCR login, packages:write |
| rust.yml | rust, ink-wasm | pull_request, push (P) | ubuntu-latest | notivelo-linux | – | Rust 1.99.1, wasm32-unknown-unknown, wasm-pack |
| site.yml | site | PR, push main, dispatch (P) | ubuntu-latest | notivelo-linux | GITHUB_TOKEN | Node, deploys site (check what it deploys to) |
| flow-ci.yml | check, e2e-flow | push feat/flow, dispatch | ubuntu-latest | notivelo-linux | – | Node 22, Playwright |
| bdd.yml | web, android, summary | dispatch, workflow_call (R) | ubuntu-latest | notivelo-linux (android: **+kvm**) | – | web: Playwright; android: emulator API 34, KVM, JDK 17, Rust+cargo-ndk, AVD cache |
| bdd.yml | windows | dispatch/call (R) | windows-latest | **notivelo-win-ui** | – | FlaUI, interactive desktop, Rust x64 + uniffi-bindgen-cs, .NET 8 |
| bdd.yml | apple | dispatch/call (R) | xcode-27 | **notivelo-mac, xcode-26** | – | XCUITest iPad sim + Mac app, Xcode 26.3, 90–100 min |
| apple-release.yml | source | dispatch (R) | ubuntu-latest | notivelo-linux | – | – |
| apple-release.yml | build | dispatch (R) | xcode-27 | **notivelo-mac, xcode-26** (archive+upload, not ghrunner) | APPLE_DEV_CERTIFICATE(+_PASSWORD), APPLE_TEAM_ID, ASC_ISSUER_ID, ASC_KEY_ID, ASC_KEY_P8 | signing keychain, Xcode, Rust targets ios/ios-sim/darwin, xcodegen, 90 min |
| apple-checks.yml | checks | workflow_call (R) | xcode-27 | notivelo-mac, xcode-26 | – | UI tests + looks, up to 150 min; look references from hosted images |
| mac-app-store.yml | mas | dispatch (R) | macos-15 | notivelo-mac, xcode-26 | APPLE_MAS_APP_CERTIFICATE(+_PASSWORD), APPLE_MAS_INSTALLER_CERTIFICATE(+_PASSWORD), APPLE_MAS_PROVISION_PROFILE, APPLE_TEAM_ID, ASC_* | signing keychain, Node 22, darwin x2 targets (legacy web build) |
| desktop.yml | build (matrix os) | push, dispatch (**push = P!**) | `matrix.os` (windows + macos-15) | win: notivelo-win; mac: notivelo-mac,xcode-26 (or retire) | APPLE_API_*, APPLE_CERTIFICATE(+_PASSWORD), APPLE_ID, APPLE_PASSWORD, APPLE_TEAM_ID, TAURI_SIGNING_PRIVATE_KEY(+_PASSWORD), TAURI_UPDATER_PUBKEY | legacy Tauri; matrix; notarisation; x64+arm64 MSVC, aarch64+x86_64 darwin |
| desktop.yml | windows-native | push/dispatch | windows-latest | notivelo-win | AZURE_CLIENT_ID/_SECRET/_TENANT_ID, TRUSTED_SIGNING_ACCOUNT/_ENDPOINT/_PROFILE, WINDOWS_CERT_PFX_BASE64/_PASSWORD, TAURI_SIGNING_PRIVATE_KEY(+_PASSWORD) | MSVC x64+arm64, .NET 8, signing |
| desktop.yml | windows-store | dispatch/tag | windows-latest | notivelo-win | – | MSIX tools, Windows SDK |
| desktop.yml | release | tags | ubuntu-latest | notivelo-linux | – | – |
| mobile.yml | android | push, PR, dispatch (P) | ubuntu-latest | notivelo-linux (no emulator) | ANDROID_KEYSTORE_BASE64/_PASSWORD, ANDROID_KEY_ALIAS/_PASSWORD, FIREBASE_GOOGLE_SERVICES_JSON | legacy Capacitor; JDK 21, Android SDK, Gradle |
| mobile.yml | ios | same (P) | macos-15 | notivelo-mac, xcode-26 (or retire) | – | legacy; skip on tags |
| release.yml | plan, promote, tag, apps, verify, finish | dispatch only, main (R) | ubuntu-latest | notivelo-linux | GITHUB_TOKEN | `gh`, git push tags; `apps` dispatches the platform workflows; **long waits** (polls) |
| release-finish.yml | finish | dispatch (R) | ubuntu-latest | notivelo-linux | – | – |
| store-submit.yml | whats-new, submit (matrix ios/macos) | dispatch, workflow_call (R) | ubuntu-latest | notivelo-linux | ASC_ISSUER_ID, ASC_KEY_ID, ASC_KEY_P8 | Node 22, ASC API, up to 120 min waiting for App Review state |
| store-screenshots.yml | screenshots (matrix) | dispatch (R) | ubuntu-latest | notivelo-linux | ASC_* | Node 22, uploads screenshots |
| microsoft-store.yml | store | dispatch/call (R) | ubuntu-latest | notivelo-linux | MS_STORE_APP_ID/_CLIENT_ID/_CLIENT_SECRET/_TENANT_ID | Node, Partner Center API |

### 3.2 `rewrite/native` (and `ci/apple-core-test`, which is the same set of 22 workflows plus the NV_RUNNER_* variables)

| Workflow | Job | Triggers | Now | Target | Secrets | Special needs |
|---|---|---|---|---|---|---|
| apple-core.yml | key, publish, dispatch | workflow_call | `NV_RUNNER_LINUX` or ubuntu-latest | notivelo-linux | APPLE_ARTIFACTS_DISPATCH_TOKEN (dispatch) | `gh` + token; dispatch job unneeded once private |
| apple-core.yml | build | workflow_call | `NV_RUNNER_APPLE_CORE` or macos-15 | **notivelo-mac-build** (ghrunner) | – | Rust 1.99.1 + 5 Apple targets, 90 min, runs Swift tests on corpus |
| apple-native.yml | core | push rewrite/** (filtered), dispatch (P) | uses apple-core | see above | APPLE_ARTIFACTS_DISPATCH_TOKEN | |
| apple-native.yml | apple | push rewrite/** (native, `[apple]`/`[testflight]`), dispatch (P) | xcode-27 | **notivelo-mac, xcode-26** | APPLE_DEV_CERTIFICATE(+_PASSWORD), APPLE_TEAM_ID, ASC_ISSUER_ID, ASC_KEY_ID, ASC_KEY_P8 | **Xcode 27 today** (TestFlight 1.99.x built with 27); iPad/iPhone sim + Mac builds, signing keychain, TestFlight upload; 143 runs/30 d × ~30 min |
| apple-native.yml | checks | dispatch (R) | uses apple-checks | notivelo-mac, xcode-26 | – | |
| apple-checks.yml | checks | workflow_call (R) | xcode-27 | notivelo-mac, xcode-26 | – | UI tests + looks, 150 min |
| apple-dev-cert.yml | create | dispatch; push rewrite/ci-dev-cert-job | xcode-27 | notivelo-mac, xcode-26 | APPLE_DEV_CERTIFICATE, ASC_* | keychain; one-off, could be retired |
| mac-app-store.yml | mas | push, dispatch (**push = P**) | macos-15 | notivelo-mac, xcode-26 | as main + ASC_* | restrict to dispatch/tag |
| android-core.yml | android, jvm | push, PR (core paths), dispatch (P) | ubuntu-latest | notivelo-linux | – | JDK 17, Android SDK + NDK (`ANDROID_NDK_LATEST_HOME`), cargo-ndk, rust targets aarch64/armv7/x86_64-linux-android |
| android-native.yml | android | push rewrite/**, dispatch (P) | ubuntu-latest | notivelo-linux | – | JDK 17, Gradle, SDK/NDK, cargo-ndk |
| android-native.yml | ui-tests | dispatch (R) | ubuntu-latest | **notivelo-linux, kvm** | – | emulator API 34, `/dev/kvm`, cached AVD |
| bdd.yml | web / android / summary / windows / apple | as main (R) | as main | as main | – | |
| ci.yml | check, docker, e2e-shards, e2e, publish, verify-deploy | pull_request, push main | ubuntu-latest | notivelo-linux | GITHUB_TOKEN | as main (older copy) |
| desktop.yml | build, release | push, dispatch | matrix | as main | as main | legacy |
| licences.yml | cargo-deny, i18n-native, bdd-lint | push rewrite/**+main, PR, dispatch (P) | `NV_RUNNER_LINUX` or ubuntu-latest | notivelo-linux | – | cargo-deny, Node 22 |
| mobile.yml | android, ios | push, PR, dispatch (P) | ubuntu / macos-15 | as main | APPLE_DEV_CERTIFICATE..., ASC_*, ANDROID_* | legacy |
| publish.yml | publish | call/dispatch | ubuntu-latest | notivelo-linux | GITHUB_TOKEN | Docker |
| rewrite.yml | editor-suite | push/PR rewrite/**, dispatch (P) | ubuntu-latest | notivelo-linux | – | Node 22, Playwright chromium |
| rust.yml | rust, ink-wasm | PR, push, dispatch (P) | `NV_RUNNER_LINUX` or ubuntu | notivelo-linux | – | Rust 1.99.1 + wasm32 |
| rust.yml | apple | PR/push, uses apple-core (P) | see apple-core | notivelo-mac-build | APPLE_ARTIFACTS_DISPATCH_TOKEN | |
| site.yml | site | PR, push main, dispatch | ubuntu-latest | notivelo-linux | GITHUB_TOKEN | |
| store-screenshots.yml | apple | dispatch; push rewrite/store-screenshots (R) | xcode-27 | notivelo-mac, xcode-26 | – | simulators, 120 min, look refs |
| store-screenshots.yml | windows | dispatch/push (R) | windows-latest | **notivelo-win-ui** | – | interactive desktop, FlaUI |
| store-submit.yml | whats-new, submit | push (tag), dispatch (R) | ubuntu-latest | notivelo-linux | ASC_* | 120 min waits |
| microsoft-store.yml | store | dispatch; push rewrite/windows-store-api | ubuntu-latest | notivelo-linux | MS_STORE_* | |
| windows.yml | windows (matrix x64/arm64) | push rewrite/**, PR, dispatch (**P**) | self-hosted notivelo-win for x64 (push/dispatch/same-repo PR), else windows-latest; arm64 hosted unless `NV_WIN_ARM64_SELF_HOSTED=true` | notivelo-win (x64 **and arm64**) | – | MSVC x64+ARM64, Windows SDK 22621/26100, .NET 8, Node 22, Rust x64+aarch64 msvc, uniffi-bindgen-cs, MSIX (makeappx), artifacts; Smart App Control blocked cargo build scripts on homepc |
| windows.yml | windows-installer | push native / PR→main / dispatch | windows-latest | notivelo-win (R-only) | AZURE_CLIENT_ID/_SECRET/_TENANT_ID, TRUSTED_SIGNING_ACCOUNT/_ENDPOINT/_PROFILE, WINDOWS_CERT_PFX_BASE64/_PASSWORD | Inno/installer smoke **installs into the user's profile** → needs a clean/VM host; Trusted Signing client |
| windows.yml | windows-store | dispatch (R) | windows-latest | notivelo-win | – | MSIX, SDK |
| windows.yml | windows-uitest | dispatch (R) | windows-latest | **notivelo-win-ui** | – | FlaUI, 203 tests, 25 min step overran on workpc |
| windows.yml | windows-store-shots | dispatch (R) | windows-latest | **notivelo-win-ui** | – | interactive desktop |
| windows.yml | bdd | dispatch (R) | uses bdd.yml | – | – | |
| windows-core.yml | windows | push, PR, dispatch (P) | notivelo-win (same-repo) | notivelo-win | – | x64 core + C# smoke test |
| windows-core.yml | windows-package | main/native/dispatch/PR→main (R-ish) | windows-latest | notivelo-win | – | x64+arm64 core, NuGet layout |
| xcode-cloud.yml | xcode-cloud | dispatch, call, push ci/** | `NV_RUNNER_LINUX` or ubuntu | notivelo-linux | ASC_ISSUER_ID, ASC_KEY_ID, ASC_KEY_P8 | Node 22, ASC API; polls up to hours |

### 3.3 `rewrite/mac-runner` (diff vs native: 3 files)

| Workflow | Job | Triggers | runs-on | Notes |
|---|---|---|---|---|
| apple-bdd.yml | calls bdd.yml `runner=self` | push rewrite/native, dispatch | `[self-hosted, macOS, notivelo-mac, xcode-26]` | builds with 26.3 on the Mac; hosted fallback `runner=hosted` |
| mac-runner.yml | smoke, cleanup | dispatch, weekly schedule | `[self-hosted, macOS, notivelo-mac, xcode-26]` | cleanup shares concurrency group `apple-bdd-self-hosted-mac` |
| bdd.yml (apple job) | apple | | self or `xcode-27` | step timeouts 90 min |

## 4. Runner requests for homelab (copy-paste)

### R1. Linux: VM132 `homelab-linux-1` (192.168.x.185, already exists)
- Register on `devswartz/NoteApp` (after repo is private) with `--labels notivelo-linux` (self-hosted, Linux, X64 are automatic). Add `kvm` only if `/dev/kvm` exists (`ls -l /dev/kvm`; Proxmox needs nested virt / CPU type `host`); otherwise Android emulator jobs (`android-native` ui-tests, `bdd` android) stay a gap.
- Run as a systemd service, user `runner`, in the `docker` group; concurrency: **4 jobs** (e2e shards are parallel; use 2–4 runner instances of the same label on the VM, each `_work` dir separate) .
- Software beyond what docs/ci-runners.md lists (not visible to me; verify each):
  - Node **22** + npm (build deps for better-sqlite3: `build-essential python3`), git, `gh` CLI, jq, curl, unzip, zip
  - Docker Engine + compose plugin + buildx (Postgres 17 service container, image build, GHCR push)
  - Playwright chromium and its system libs preinstalled (`npx playwright install chromium && npx playwright install-deps chromium` as root once; the workflow's `--with-deps` apt run hung hosted) ; fonts
  - Rust **1.99.1** via rustup (`--profile minimal`) + targets `wasm32-unknown-unknown`, `aarch64-linux-android`, `armv7-linux-androideabi`, `x86_64-linux-android`; `wasm-pack`; `cargo-ndk`; `cargo-deny`; build-essential, pkg-config, libssl-dev
  - JDK **17** and **21**; Android SDK (cmdline-tools, platform-tools, platforms;android-34 (+ 35/36 if Gradle asks), build-tools) + NDK (set `ANDROID_NDK_LATEST_HOME`, `ANDROID_HOME`); Gradle comes via wrapper
  - Emulator (kvm label only): `emulator`, system image `google_apis;x86_64` API 34, qemu/kvm access for the runner user
  - Actions' own hosted-image helpers these workflows rely on: `actions/setup-node`, `setup-java`, `rust-toolchain`, `cache` need the tool cache dir `RUNNER_TOOL_CACHE` writable and outbound internet; no sudo needed if everything above is preinstalled (workflows call `sudo` for KVM udev only).
- Disk: **150 GB** free (Docker layers, cargo target, Gradle, AVD ~10 GB); RAM 16 GB / 8 vCPU for 4 parallel; 
- Outbound: github.com, ghcr.io, crates.io, npm, dl.google.com, playwright CDN.

### R2. buildmac2014 `ghrunner` (existing LaunchDaemon): Rust core prebuild only
- Labels: `notivelo-mac-build` (self-hosted, macOS automatic; arch is X64 on the 2014 Mac). Register on NoteApp after private.
- Software: Rust **1.99.1** + targets `aarch64-apple-ios`, `aarch64-apple-ios-sim`, `x86_64-apple-ios`, `aarch64-apple-darwin`, `x86_64-apple-darwin`; Xcode 26.3 CLT (for the XCFramework step `crates/nv-core/build-xcframework.sh`, needs `xcodebuild -create-xcframework`), swift toolchain (to run the Swift tests on the corpus), Node 22, jq, `gh`, git, xcodegen. Variable to set afterwards: `NV_RUNNER_APPLE_CORE=["self-hosted","macOS","notivelo-mac-build"]`.
- Disk 60 GB free; concurrency 1; a core build is ~15–40 min (the Mac is slow).

### R3. buildmac2014 `buildmac2014-ui` (LaunchAgent, GUI session of `devonswartzentruber`, auto-login, FileVault off, never sleeps/locks)
- Labels `notivelo-mac,xcode-26`; registered with `./config.sh --labels notivelo-mac,xcode-26` and `./svc.sh install` **without sudo** (per `docs/ci/mac-runner.md`).
- Now also does **archive, sign, TestFlight/App Store upload** (the ASC key and signing identities live in that user's keychain): confirm APPLE_DEV_CERTIFICATE / MAS certs are importable into a temp keychain (workflows import from secrets) or present in the login keychain, and that the keychain is unlocked at job time.
- Software: Xcode **26.3** at `/Applications/Xcode.app` (licence accepted, `-runFirstLaunch`), iOS 26 simulator runtime, iPad Air 11-inch (M3) (or any iPad) simulator booted once, macOS 15; Homebrew `node@22 jq xcodegen git`; Rust 1.99.1 + the 5 Apple targets (user-level rustup); `gh`; Ruby/fastlane and CocoaPods are **not** used by any workflow (checked): not needed. PATH incl. `/opt/homebrew/bin`.
- Disk **150 GB** free (DerivedData, simulators); concurrency 1; weekly cleanup via mac-runner.yml.
- **Open question for homelab**: Xcode 26.3 cannot produce a TestFlight build that uses iOS 27 SDK. If App Store Connect now requires the iOS 27 SDK for uploads (Apple's rule is "newest SDK from April"), apple-native/apple-release archives must stay on `xcode-27` hosted or Xcode Cloud. Check before moving.

### R4. Windows
Two runner identities, same machine pair or VM:
- `notivelo-win` (build/package): runs as a **scheduled task** `notivelo-runner` (current design) or a service; no desktop needed for builds, but the installer smoke test installs software, so use a throwaway/VM host for that.
- `notivelo-win-ui` (UI tests): **must be an interactive logged-in session** (auto-logon, no screensaver/lock, no Parsec/TeamViewer/Logi hooks: they broke Shift input in FlaUI on workpc).
- Software (from `scripts/ci/homepc-tools.ps1`): Git for Windows (+`core.longpaths`, `core.autocrlf=false` set by bootstrap), VS 2022 Build Tools with `Microsoft.VisualStudio.Workload.VCTools`, `VC.Tools.x86.x64`, **`VC.Tools.ARM64`**, `Windows11SDK.22621`, `Windows11SDK.26100`, `ManagedDesktopBuildTools`; Rust **1.99.1** with `x86_64-pc-windows-msvc`, `aarch64-pc-windows-msvc`; `cargo install uniffi-bindgen-cs --locked --git https://github.com/NordSecurity/uniffi-bindgen-cs --tag "v0.12.0+v0.32.0"`; .NET SDK **8.0.x** (+10 present); Node 22/24; `gh`; `makeappx` and `signtool` (from the SDK); Inno Setup if the installer job moves; Azure Trusted Signing client only if signing moves. Smart App Control **must be off** (it blocked cargo build scripts on homepc, os error 4551). No `pwsh` needed (workflows use `powershell`/`cmd`).
- Disk 120 GB free; concurrency 1 per runner identity.

#### Host options
| | Devon's Home PC `homepc` | Dedicated Windows 11 VM on pve-new (auto-logon) |
|---|---|---|
| Pros | Already runs `notivelo-win`, toolchain mostly installed, ARM64 tools requested, router wakes it | Always on, isolated from Devon's desktop, can be reset/snapshotted, safe for installer smoke tests, UI tests get a stable desktop |
| Cons | Sleeps (jobs queue until woken), it is Devon's desktop (UI tests steal focus/keyboard), Smart App Control, runs private code as Devon | Needs a Windows licence/ISO, 8 vCPU/16 GB/150 GB, VS+SDK install (~1 h), Windows ARM64 tools fine; VM has no GPU (FlaUI works without) |
| Fit | Release/dispatch jobs, non-UI builds | Everything per-push and all UI tests |

**Recommendation:** dedicated Win11 VM on pve-new with auto-logon hosting both `notivelo-win` and `notivelo-win-ui` (two runner folders; or one runner with both labels). Keep homepc as the fallback/second `notivelo-win` runner; while only homepc exists, run **only release/dispatch Windows jobs** on it and let per-push jobs queue (acceptable) or be limited to `[windows]`-tagged pushes.

Windows jobs by cadence:
| Job | Cadence | Where while only homepc exists |
|---|---|---|
| windows.yml `windows` x64 (build, unit, MSIX) | **per push** rewrite/** + PRs | queue on homepc, **or** restrict to `rewrite/native` pushes + `[windows]` commits |
| windows.yml `windows` arm64 | per push on native/PR→main, dispatch | **release/dispatch only** (needs ARM64 tools) |
| windows-core.yml `windows` | per push + PR | per-push light job; acceptable on homepc |
| windows-core.yml `windows-package` | main/native/dispatch | **release/dispatch only** |
| windows.yml `windows-installer` (signing, smoke install) | native push + dispatch | **release/dispatch only** (installs into profile) |
| windows.yml `windows-store`, `windows-store-shots`, `windows-uitest`, bdd windows, store-screenshots windows | dispatch | release/dispatch only (`notivelo-win-ui`) |
| desktop.yml `windows-native`, `windows-store` | push (legacy) / tags | release only; or retire |

## 5. Cannot move or risky

1. **Xcode 27-only steps.** apple-native `apple` (TestFlight 1.99.x), apple-release `build`, apple-checks, store-screenshots apple, apple-dev-cert run on `xcode-27` (hosted macOS image, free only while public). buildmac2014 maxes out at Xcode 26.3 (macOS 15 via OCLP). If the App Store needs an Xcode 27/iOS 27 SDK build, these must go to **Xcode Cloud** (25 free hours/month; `xcode-cloud.yml` + `ASC_*` already work) or hosted paid minutes. Decide before cutting over `apple-native` push builds (143/month).
2. **Look/screenshot references made on hosted images** (apple-checks looks, store screenshots, FlaUI LookShots): moving to buildmac2014 (old GPU, OCLP, different font rendering) or a Windows VM changes pixels; references need regenerating on the new host.
3. **macOS-hosted-only / action assumptions:** `macos-15` stays arm64 while buildmac2014 is **x86_64 (2014 Mac)**: the core is built for both, fine, but anything assuming Apple Silicon (arm64 simulators, `aarch64-apple-darwin` smoke runs, `xcrun simctl` arm64 runtime) will be slow or fail; iOS 26 simulators on OCLP are slow (3-min boot wait). Hosted images ship Xcode, Homebrew packages, Android SDK/NDK, Docker, Playwright deps that self-hosted runners must have installed explicitly (see R1–R4).
4. **Matrix jobs on hosted OS labels:** `desktop.yml` build (`matrix.os`, windows+macos-15 legacy Tauri, notarisation with APPLE_ID/APPLE_PASSWORD), `windows.yml` arch matrix, `store-submit`/`store-screenshots` matrices (runner-agnostic, Linux). Matrix + concurrency 1 per Mac/Windows runner serialises them. Recommend retiring `desktop.yml`/`mobile.yml` builds (legacy) rather than moving.
5. **Android emulator/KVM** (`android-native ui-tests`, `bdd` android): depends on VM132 having /dev/kvm; the workflow runs `sudo udevadm` for KVM, which fails without passwordless sudo (guard it for self-hosted).
6. **Secrets on self-hosted:** moving signing/upload jobs to the Mac means the ASC key and certs run on a Mac that Devon uses; keep no `pull_request` triggers; Windows signing secrets (Azure Trusted Signing) likewise.
7. **Per-push load vs sleeping Home PC:** windows.yml/windows-core.yml on push; if homepc sleeps jobs queue (GitHub keeps queued jobs 24 h, then cancels).
8. **Router label moving:** `notivelo-win` is moved between `homepc` and `workpc` by name by the CI router; a dedicated VM must not be touched by it, and `workpc` has no label today (`workpc` is "Devon-home" fallback).
9. **Concurrency:** one Mac UI runner and one Windows UI runner serialise `bdd`, `apple-checks`, store screenshots; release gates that run Apple + Windows BDD in parallel will queue (each up to 100+ min).
10. `apple-core.yml` `dispatch`/`APPLE_ARTIFACTS_DISPATCH_TOKEN` and the `apple-artifacts` private-repo trick become unnecessary once private.
11. Jobs that are mostly **waiting** (verify-deploy, store-submit 120 min, xcode-cloud polling, release `apps`): fine on Linux but they occupy a runner slot; give Linux enough instances.
