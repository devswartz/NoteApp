# Zero GitHub-hosted minutes: plan for making devswartz/NoteApp private

Status: **plan only** (2026-12-10). No workflow is changed by this document.

> **Update 2026-12-10 (agreed with Devon and the Homelab manager): runners and core packages live in a separate private repo,
> `devswartz/apple-artifacts`.** The self-hosted runners are registered **there**, not on NoteApp: `buildmac2014` (Mac mini,
> `self-hosted, macOS, notivelo-rust`) and `gh-runner-ct127` (Linux, `self-hosted, linux, notivelo-linux`). The core
> workflow moved there too (`notivelo-core.yml`, source copy in NoteApp `ci/apple-artifacts/`; NoteApp's
> `core-xcframework.yml` is gone), and Xcode Cloud downloads the core from that repo's prerelease `notivelo-core` with the
> secret `NV_GITHUB_TOKEN` (docs/rewrite/xcode-cloud.md on `rewrite/xcode-cloud`). Because apple-artifacts is already
> private, fork PRs cannot reach these runners, so they could be registered before NoteApp's flip. **Before the flip, the
> per-push hosted macOS runs must stop**: `apple-native.yml` on every `rewrite/**` push (`xcode-27`, about 25k min/month)
> and `rust.yml`'s `apple` job (`macos-15`). On a private repo they would bill at 10x or stop at the $0 budget. The rows
> and steps below are updated for this; see Q8 for NoteApp's own jobs, which have no runner on NoteApp yet.

Goal: the repo goes private and uses **no GitHub-hosted Actions minutes**. Work moves to:

| Target | What it is | Labels / notes |
|---|---|---|
| **Linux runner** | Homelab container `gh-runner-ct127` | `self-hosted, linux, notivelo-linux`. **Registered on `devswartz/apple-artifacts`**, not on NoteApp (Q8). |
| **Mac mini** | Homelab `buildmac2014`, Intel, macOS Sequoia, Xcode 26.3 | `self-hosted, macOS, notivelo-rust`. **Registered on `devswartz/apple-artifacts`**, not on NoteApp (Q8). Builds the Rust core and the xcframework. It **cannot** compile the app's Swift because of the Xcode 26.3 type-check timeout. It cannot run Xcode 27: macOS 26 does not support an Intel Mac mini. |
| **Xcode Cloud** | Apple's service, 25 free compute hours/month | Builds, archives, signs and uploads the Swift apps to TestFlight (`apps/apple/ci_scripts`, branch `rewrite/xcode-cloud`). Downloads the core package that the Mac mini builds (`notivelo-core.yml` in apple-artifacts, prerelease `notivelo-core`) with the secret `NV_GITHUB_TOKEN`. |
| **Windows runner** | Not there yet | Proposed: a **Windows 11 VM on Devon's Home PC** (Hyper-V), labels `self-hosted, windows, notivelo-windows`. Not the Work PC: its endpoint security kills ad-hoc build and test processes. |

Sources read: every file in `.github/workflows` on `origin/main` (c0b0c8b0) and `origin/rewrite/native` (6347903a), plus `scripts/release.sh` (main only).

> **Finding: `xcode-27` is a GitHub-hosted runner with a custom label.** Its jobs report runner group "GitHub Actions" and a runner named "GitHub Actions 1000011374". A custom label on a hosted runner is how GitHub's *larger runners* work, and **larger runners are billed even on public repos**. Check Settings → Billing → Usage now. If `xcode-27` is billing, the $0 limit in step 3 will also stop `apple-native.yml`, `apple-release.yml` and `apple-dev-cert.yml`. So set the limit only after Xcode Cloud has taken over the Apple builds, or accept that those workflows stop.

## 1. Inventory and target per job

M = file on main, N = file on rewrite/native, M+N = on both (some content differs). **Legacy** = Tauri desktop, Capacitor mobile and Tauri Mac App Store (`apps/desktop`, `apps/mobile`). These go away after 2.0, so they get no new home.

| Workflow (branch) | Job | Trigger | runs-on today | Needs | Target |
|---|---|---|---|---|---|
| release.yml (M) | plan, promote, tag, apps, verify, finish | `workflow_dispatch` from `scripts/release.sh` | ubuntu-latest | node, gh, jq, crane, GHCR write (`GITHUB_TOKEN`), curl to prod `/api/health` | **Linux**. The `apps` job must start the native builds instead of desktop.yml, mobile.yml and apple-release.yml (see 2.1). |
| release-finish.yml (M) | finish | dispatch from release.yml | ubuntu-latest | gh, polls builds for up to 5 h | **Linux**. For Apple it must follow Xcode Cloud through the ASC API (`ciBuildRuns`), not through a GitHub run id. |
| ci.yml (M+N) | changes (M only), check |  PR, push main, tags | ubuntu-latest | node, tests | **Linux** |
| ci.yml (M) | check-pg | PR, push main | ubuntu-latest | `services:` postgres → **Docker** | **Linux** (Docker) |
| ci.yml (M+N) | docker | PR, push | ubuntu-latest | Docker buildx | **Linux** (Docker) |
| ci.yml (M+N) | e2e-shards (2), e2e | PR | ubuntu-latest | Playwright + browsers | **Linux** (2 runner instances, so the shards stay parallel) |
| ci.yml (M+N) → publish.yml | publish | push main, tags | ubuntu-latest | buildx, GHCR push | **Linux**. This is the **prod/staging deploy**: the homelab pulls `:staging`/`:prod` with `noteapp-update@*.timer`. |
| ci.yml (M+N) | verify-deploy | push | ubuntu-latest | curl to staging/prod | **Linux** |
| site.yml (M+N) | site | PR/push `site/**`, `site-v*` | ubuntu-latest | node, Docker, GHCR push | **Linux** |
| rust.yml (M+N) | rust, ink-wasm | PR, push | ubuntu-latest | Rust, wasm-pack | **Linux** |
| rust.yml (N) | apple (apple core) | push main/rewrite/native, PRs to/from rewrite/* | macos-15 | Rust Apple targets, `build-xcframework.sh`, `swift test` on the bindings | **Mac mini**. It runs `swift test` only on the small bindings package, which should fit within Xcode 26.3 (see risk R4). |
| ~~core-xcframework.yml~~ → **notivelo-core.yml in apple-artifacts** | core package for Xcode Cloud | every 30 min (heads of rewrite/native, main), dispatch with ref/sha | Mac mini | Rust, Xcode 26.3, `NOTEAPP_READ_TOKEN` once NoteApp is private | **Mac mini, in apple-artifacts** (removed from NoteApp) |
| licences.yml (N) | cargo-deny, i18n-native | push, PR | ubuntu-latest | cargo-deny, gradle | **Linux** |
| rewrite.yml (N) | editor-suite | push/PR rewrite/** | ubuntu-latest | Playwright | **Linux** |
| android-core.yml (N) | android, jvm | PR, push | ubuntu-latest | Java, Android SDK/NDK, cargo-ndk | **Linux** (Android SDK in the image) |
| android-native.yml (N) | android | push rewrite/** | ubuntu-latest | Android SDK/NDK, Gradle | **Linux** |
| android-native.yml (N) | ui-tests | `[checks]` or by hand | ubuntu-latest | **emulator, needs /dev/kvm** | **Linux with /dev/kvm passed through**. Without KVM: run by hand on a dev machine, or drop it. |
| apple-native.yml (N) | apple (TestFlight 1.99.x) | push rewrite/** apps/apple, dispatch | **xcode-27** | Xcode 27, ASC key, dev cert, xcframework | **Xcode Cloud** (archive + TestFlight post-action), on request only. The per-push runs (about 25k hosted macOS min/month) **must stop before the flip** (step 4a). |
| apple-native.yml (N) | checks (look shots, scroll test, typing shots, Mac shots, UI tests) | `[looks]`/`[uitests]`, dispatch | **xcode-27** | Xcode 27, **iOS simulators**, ~115 min | **Xcode Cloud Test action** for the UI tests. The look and screenshot scripts are an open question (Q3). |
| apple-release.yml (M) | build | dispatch on tag (release.yml) | **xcode-27** | Xcode 27, ASC key, dev cert, `APP_STORE` flag | **Xcode Cloud** (release workflow, tag start condition or started through the API) |
| apple-release.yml (M) | submit → store-submit.yml | after build | (reusable) | ASC API | **Linux** |
| store-submit.yml (M+N) | whats-new, submit | N: tag push; M: dispatch/`workflow_call` | ubuntu-latest | node, `scripts/store-submit.mjs`, ASC API key | **Linux**. It already runs only node and the ASC API, and needs no macOS. |
| apple-dev-cert.yml (N) | create | dispatch (one-off) | **xcode-27** | Xcode 27, ASC | **Drop.** Xcode Cloud uses cloud-managed certificates. |
| windows-core.yml (N) | windows | PR, push | windows-latest | Rust MSVC, .NET 8 SDK, C# bindings | **Windows** |
| windows.yml (N) | windows (build, installer, MSIX, signing) | push/PR `apps/windows/**`, dispatch | windows-latest | .NET 8, WinUI 3, Windows SDK (makeappx/signtool), Inno Setup, Trusted Signing (`AZURE_*`, `TRUSTED_SIGNING_*`) or a pfx (`WINDOWS_CERT_*`) | **Windows** |
| windows.yml (N) | windows-store (Store MSIX x64+arm64, unsigned) | dispatch | windows-latest | Windows SDK, arm64 Rust target | **Windows** |
| windows.yml (N) | windows-uitest (FlaUI) | push/PR | windows-latest | **an interactive desktop session** | **Windows**: the runner runs interactively in an auto-logged-on VM session (2.2) |
| windows.yml (N) | windows-store-shots | dispatch | windows-latest | an interactive session, 1920x1000 | **Windows** (same VM) |
| desktop.yml (M) | windows-native, windows-store | tag dispatch from release.yml | windows-latest | same as windows.yml | **Windows**. After 2.0, move these into a native Windows release workflow. |
| desktop.yml (M) | microsoft-store → microsoft-store.yml | after windows-store | ubuntu-latest | Partner Center API (`MS_STORE_*`) | **Linux** |
| microsoft-store.yml (M+N) | store | dispatch / `workflow_call` | ubuntu-latest | python, Partner Center API | **Linux** |
| desktop.yml (M+N) | build (macOS universal + Windows, Tauri) | tags, dispatch | macos-15 + windows-latest | Tauri, Apple notarisation, updater keys | **Legacy, drop** |
| desktop.yml (M+N) | release | after build | ubuntu-latest | gh | **Linux** while native installers still upload through it; drop its Tauri part |
| mobile.yml (M+N) | android (Capacitor) | tags, PR paths, dispatch | ubuntu-latest | Java, Gradle, keystore, Firebase | **Legacy, drop** |
| mobile.yml (M+N) | ios (Capacitor) | not on tags, PR paths, dispatch | macos-15 | Xcode, simulator, ASC | **Legacy, drop** |
| mac-app-store.yml (M+N) | mas (Tauri .pkg) | M: dispatch; N: tags | macos-15 | Xcode, MAS certificates | **Legacy, drop** |
| flow-ci.yml (M) | check, e2e-flow | push `feat/flow` (branch is gone) | ubuntu-latest | Playwright | **Drop** |

The Linux image (container) needs: Docker access (for `services:`, buildx and `docker build`), Node 22, Rust plus the wasm target and wasm-pack, Playwright browsers and their OS libraries, Java 17, the Android SDK/NDK and cargo-ndk, gh, jq, crane and python3. The workflows assume hosted-image tools such as `$ANDROID_HOME` and `sudo` without a password, so either install these or adapt the steps.

### 2.1 Hard cases

| Case | Plan |
|---|---|
| **App Store submission (store-submit)** | Keep `scripts/store-submit.mjs` (ASC API: attach build, What's New, `AFTER_APPROVAL`, submit) on the **Linux runner**. Xcode Cloud's post-actions are TestFlight internal/external and notarisation; as far as I know it cannot submit for App Review. Phased release is an ASC API call (`appStoreVersionPhasedReleases`), so it can be added to the same script. |
| **Xcode 27 work (builds, UI tests, simulator screenshots)** | Only Xcode Cloud has it once `xcode-27` is gone. Builds: Xcode Cloud. UI tests: an Xcode Cloud *Test* action on simulators, collected as test attachments. Look/scroll/typing screenshot scripts (`simctl` loops): see Q3. Budget: today's apple job takes ~42 min and checks ~115 min, so 25 h/month ≈ 20 builds plus a few check runs. Start Xcode Cloud only on tags, the release branch or by hand, never on every rewrite/** push. |
| **Release orchestration** | Xcode Cloud starts from its own start conditions (branch/tag) or from the ASC API (`POST /v1/ciBuildRuns`). release.yml (`apps` job) starts the Apple release build with that API, and release-finish.yml follows it with `GET /v1/ciBuildRuns/{id}`. Both run on Linux. |
| **Windows FlaUI UI tests** | Run them in a **Windows 11 VM on the Home PC** with a dedicated local user `ci`, auto-logon, no lock screen or screensaver, a fixed resolution of at least 1920x1080, and the runner started **interactively** (`run.cmd` from a logon task), **not as a service**: a service runs in session 0 and has no desktop. The step already logs `SESSIONNAME`; the run must show `Console`. The VM keeps the tests off Devon's own mouse and keyboard and away from the casa runner. |
| **MSIX/Store packaging and signing** | Packaging (makeappx, x64+arm64) runs on the Windows runner, which needs the Windows SDK and the .NET 8 SDK. Direct-download signing keeps Trusted Signing (Azure secrets stay in GitHub) and only needs signtool plus the Trusted Signing dlib on the runner. The Store package stays unsigned (the Store signs it). Partner Center submission (`microsoft-store.yml`) runs on Linux. |
| **Prod deploy** | No change in kind. CI/release on Linux pushes or retags the GHCR image (`crane`), the homelab timer pulls `:prod`, and verify curls `/api/health`. Check the **GHCR package visibility** (Q5): if the image goes private, the homelab pull needs a `read:packages` token and storage counts against the private quota. |
| **Secrets into Xcode Cloud** | Signing secrets are **not** moved: Xcode Cloud uses cloud-managed signing, so `APPLE_DEV_CERTIFICATE*`/serial are no longer used for Apple builds. Secret environment variables go into the Xcode Cloud workflow: a **fine-grained GitHub token** `NV_GITHUB_TOKEN` (Contents: Read-only on `devswartz/apple-artifacts`, plus NoteApp once private; optionally Actions: Read and write on apple-artifacts so a build can start a missing core build) for `ci_scripts` to download the core package, and the ASC key only if a `ci_script` calls the ASC API (for example for a build number). `ASC_KEY_ID/ISSUER_ID/P8` **stay in GitHub** for store-submit. Xcode Cloud also needs its GitHub App to have access to the private repo. |

## 3. Safety rails

1. **Actions budget $0.** github.com → avatar → Settings → **Billing and licensing → Budgets and alerts** → Actions budget (create or edit) → amount **$0** → tick **"Stop usage when budget limit is reached"**. Also check Billing → Usage: on GitHub Free, a private repo still gets about 2,000 included Linux minutes (macOS at 10x), so a stray hosted job uses those up silently before it fails. Rail 2 catches that.
2. **No hosted labels left.** Before the flip and in CI (a job on the Linux runner), fail on any hosted label. Matrix values count too: desktop.yml sets `os: macos-15` / `os: windows-latest`, and apple jobs use `xcode-27`.
   ```bash
   ! grep -RnE '(runs-on|os):\s*\[?\s*["'\'']?(ubuntu-|macos-|windows-|xcode-)' .github/workflows
   ```
   Every `runs-on` must be `[self-hosted, linux, notivelo-linux]`, `[self-hosted, macOS, notivelo-rust]` or `[self-hosted, windows, notivelo-windows]`. Never use the bare `self-hosted` label alone.
3. **Fork PRs and approvals.** Settings → Actions → General:
   - "Fork pull request workflows in private repositories": leave **Run workflows from fork pull requests unticked**.
   - Workflow permissions: **Read repository contents** by default. Untick "Allow GitHub Actions to create and approve pull requests".
   - Actions permissions: allow only actions by GitHub and verified creators, plus the few listed third-party actions (dtolnay, Swatinem, reactivecircus, imjasonh).
   - Register runners **at repository level only**, and only on private repos (a public repo would let a fork PR run code on homelab machines). apple-artifacts is private, so its runners are fine now; any NoteApp registration (Q8) waits until **after** the flip.
   - No workflow uses `pull_request_target` or `workflow_run` today. Keep it that way.
4. **Runner hygiene.**
   - Use `--ephemeral` or clean workspaces for the Linux container.
   - Mounting the Docker socket gives a job root on the host. That is acceptable only while the repo is private and you are the only writer; otherwise use a separate VM/LXC with its own Docker.
   - Use a non-admin `ci` user on the Mac mini and in the Windows VM.
5. **Storage.** On private repos, artifacts and private packages count against a small storage quota (GitHub Free: 500 MB), and with a $0 budget uploads fail when it is full. Set the repository's default artifact retention to 3–7 days and shorten the 14/30-day `retention-days` in the workflows (34 uploads use 14 or 30 days). The cache (`actions/cache`) is separate and free up to 10 GB.

## 4. Order

1. **Ship 2.0 on hosted runners** while the repo is public. If `xcode-27` turns out to be a billed larger runner, accept that cost until step 8 or move the Apple release to Xcode Cloud first.
2. **Homelab manager prepares the runners** (section 5). The Mac mini and the Linux runner are registered on the private `devswartz/apple-artifacts` (done/in progress); nothing is registered on NoteApp yet. Devon creates the Windows VM.
3. **On a branch `ci/zero-minutes`** cut from main after the 2.0 merge (main then has release.yml, release-finish.yml and apple-release.yml as well as the native workflows):
   - switch `runs-on`;
   - delete the legacy and dropped workflows (desktop Tauri build, mobile.yml, mac-app-store.yml, flow-ci.yml, apple-dev-cert.yml);
   - replace the xcode-27 Apple jobs with the Xcode Cloud trigger and follow logic (ASC `ciBuildRuns`);
   - add the rail-2 check;
   - shorten retention.

   Don't merge yet: merged into a public repo, it would queue jobs for runners that don't exist.
4. **Xcode Cloud dry run** while still public: install `notivelo-core.yml` in apple-artifacts, create `NV_GITHUB_TOKEN`, set up the workflows in App Store Connect from `rewrite/xcode-cloud` and produce one TestFlight build (internal only) with the Mac mini's core package. This works before the flip because the Mac mini is registered on apple-artifacts.
4a. **Stop the per-push hosted macOS runs** (before the flip, Devon's OK): `apple-native.yml`'s `push: rewrite/**` trigger (job `apple` on `xcode-27`, about 25k min/month) goes to `workflow_dispatch` only or the file is deleted, TestFlight comes from Xcode Cloud on request (`testflight/apple`), and `rust.yml`'s `apple` job (`macos-15`, push and PRs) moves to the Mac mini (Q8) or is dropped. Without this, the flip turns them into billed 10x minutes or failed runs at the $0 budget.
5. **Devon flips the repo private** (Settings → General → Danger Zone → Change visibility).
6. **Set the $0 budget** and the Actions settings from section 3 (Devon).
7. **Register the runners** on NoteApp (Homelab manager: Linux, Mac mini, as second runner instances next to the apple-artifacts ones, see Q8; Devon or the Homelab manager: Windows VM) with the labels above. Check that all three show Idle under Settings → Actions → Runners.
8. **Merge `ci/zero-minutes`** into main (Devon's OK). Set the repository variables for the merged branches the same way.
9. **Verify:**
   - a PR runs ci.yml, rust.yml, windows.yml (including FlaUI) and android-core;
   - a push to main publishes `:staging` and verify-deploy passes;
   - `scripts/release.sh --targets none` (server only) promotes `:prod` and verify passes;
   - a test store release (`apple-release` with `internal_only`) runs through Xcode Cloud to TestFlight, and store-submit runs as a dry run (`dry_run`);
   - Billing → Usage shows **0 hosted minutes** after a week, and the rail-2 grep is green.
10. **Rollback:** Settings → Change visibility → **Public** restores free standard hosted minutes. Revert the `ci/zero-minutes` merge, or flip `runs-on` back, to use them. **Unregister the self-hosted runners first** (or disable them), so fork PRs on the public repo can't reach them. Xcode Cloud keeps working either way. Note: the old public forks stay public, and the star/watch counts reset on the flip and do not come back.

## 5. Who does what

**Devon (clicks):**

1. Billing → Usage: confirm whether `xcode-27` minutes are billed today.
2. Decide on the Windows runner (recommended: a Hyper-V Windows 11 VM on the Home PC), create it with auto-logon user `ci`, and install the Windows SDK, the .NET 8 SDK, Rust MSVC (x64+arm64), Inno Setup and Git.
3. App Store Connect → Xcode Cloud:
   - connect the GitHub repo (and grant the Xcode Cloud GitHub App access to the private repo);
   - create the TestFlight and Release workflows;
   - add the secret environment variable for the GitHub token;
   - set the next build number above the current one (Q4).
4. Create the fine-grained GitHub token `NV_GITHUB_TOKEN` for Xcode Cloud: Contents: Read-only on `devswartz/apple-artifacts` (add `devswartz/NoteApp` after the flip), optionally Actions: Read and write on apple-artifacts; add it as a secret environment variable to both Xcode Cloud workflows (docs/rewrite/xcode-cloud.md). After the flip also add the secret `NOTEAPP_READ_TOKEN` (Contents: Read-only on NoteApp) to apple-artifacts.
5. Flip the repo private, set the $0 Actions budget, and apply the Actions settings in section 3.
6. Check the GHCR package `noteapp` visibility (keep it public, or give the homelab a pull token).
7. If on GitHub Free: confirm the plan, because rulesets on private repos need Pro (Q6).
8. OK the merge of `ci/zero-minutes`.

**Homelab manager (runners):**

1. **Linux:** build the runner container image with the toolset from section 1. Give it Docker access (separate daemon preferred), `/dev/kvm` if the emulator tests are to run, two runner instances and labels `self-hosted,linux,notivelo-linux`. `gh-runner-ct127` is registered on `devswartz/apple-artifacts`; a NoteApp registration only after the flip (step 7, Q8).
2. **Mac mini:**
   - set up a `ci` user, Xcode 26.3 selected (`xcode-select`), Rust with the Apple targets, and the runner as a launchd service;
   - labels `self-hosted,macOS,notivelo-rust`;
   - check that `bash crates/nv-core/build-xcframework.sh` and the bindings' `swift test` pass locally;
   - registered on `devswartz/apple-artifacts` (private) now, for `notivelo-core.yml`; on NoteApp only after the flip and only if Q8 says so.
3. **Windows VM** (if Devon wants the Homelab manager to do it): register the runner in interactive mode (`config.cmd` without `--runasservice`, started by a logon task) with labels `self-hosted,windows,notivelo-windows`.
4. Keep `noteapp-update@{staging,prod}.timer` pulling. Add a GHCR token if the image goes private.

## 6. Open questions and risks

| # | Question / risk |
|---|---|
| Q1 | **Is `xcode-27` billed today?** It looks like a larger runner, which bills even on public repos. This decides whether Apple moves to Xcode Cloud before or after 2.0. |
| Q2 | **App Store submission from Xcode Cloud?** As far as I know it can only post to TestFlight and notarise, so submission and phased release stay on the ASC API (store-submit.mjs) from Linux. Confirm in Apple's current Xcode Cloud docs. |
| Q3 | **Look/scroll/typing screenshots and Mac screenshots** (`apple-native.yml` checks) are shell loops over `simctl`. Options: rewrite them as XCUITests in an Xcode Cloud Test action (attachments as screenshots), run them by hand on a Mac with Xcode 27, or drop them. They take ~115 min, about 2 h of the 25 h budget per run. |
| Q4 | **Build numbers:** Xcode Cloud sets `CI_BUILD_NUMBER` (an integer). Today's scheme is 512.279.x (`apple-build-number.mjs`). Set Xcode Cloud's next build number to at least 513, or override `CFBundleVersion` in a `ci_script`, so new builds sort above all uploads. |
| Q5 | **GHCR image visibility** after the flip: if the package is private, the homelab needs a token, and storage and transfer count against the private quota. |
| Q6 | **Rulesets on a private repo** (main's "Main Protection") need GitHub Pro (or higher) for a personal account. On Free, required checks stop being enforced, which affects `release.sh`'s `gh pr checks --required`. |
| Q7 | **Android 2.0 release:** main's release path for Android is still Capacitor `mobile.yml` (legacy). Which native Android release workflow replaces it, and does it need Play signing secrets? |
| Q8 | **NoteApp's own jobs have no runner yet.** The runners are registered on apple-artifacts, and on a personal account a runner serves one repository (sharing needs an organisation runner group). So NoteApp's Linux/Mac mini jobs in section 1 need either a **second runner instance** on each machine registered on NoteApp after the flip, or NoteApp moving to an organisation. Until then, every NoteApp job mapped to Linux or the Mac mini has nowhere to run once hosted minutes are $0. |
| R1 | Self-hosted runners are single points of failure (homelab outage = no CI or releases). Rollback (step 10) is the escape hatch. |
| R2 | Docker socket in the Linux container = root on its host. |
| R3 | The Android emulator tests need KVM inside the container; without it they are manual. |
| R4 | The Mac mini's Xcode 26.3 must compile the bindings' `swift test` and produce an xcframework that Xcode 27 in Xcode Cloud accepts (Swift module stability). Check this in step 4. |
| R5 | Xcode Cloud's 25 h/month: on every push today's apple job would use it up in about 35 runs. Keep start conditions narrow. |
| R6 | Hosted-image assumptions in the steps (`sudo xcode-select` on `/Applications/Xcode_*.app`, preinstalled SDKs) break on self-hosted machines. Rail 2 does not catch these; step 9 does. |
| R7 | FlaUI in a VM: a lock screen, RDP disconnect or resolution change breaks the tests. Use auto-logon and a console session, not RDP. |
