# Fewer hosted CI minutes: prebuilt Apple core, Xcode Cloud, self-hosted runners

Why (2026-12-14): NoteApp is to go private. Last month used about 108,700 billed minutes (audit: ubuntu 19,381; windows
13,734 × 2; macos-15 6,185 × 10; plus 11,457 minutes on GitHub's hosted Xcode 27 macOS image (not a larger runner: free while
public, ×10 = ~114,600 more once private). Free = 2,000, Pro = 3,000. That image is no longer used: Apple builds run on the
self-hosted Mac. This page is what changed on `rewrite/native` (test branch `ci/apple-core-test`), what still
needs Devon or the homelab, and where every job could run.

> **Status:** since 2026-12-15 (docs/ci/self-hosted-rewrite.md) no job on `rewrite/native` uses a hosted runner by default, and
> `windows.yml` / `windows-core.yml` run only by `workflow_dispatch` / `workflow_call`. Sections 2 onwards are the
> 2026-12-14 analysis and are history.

## 1. Prebuilt Apple core

The Rust core for Apple (the `NotiveloCore` Swift package: `nv_coreFFI.xcframework` + uniffi bindings, from
`crates/nv-core/build-xcframework.sh`) used to be compiled in every Apple job: about 12 min of each `apple-native` run, 13 of
`bdd`'s Apple job, 17 of `apple-release`. Now it is built **once per key** and downloaded.

| Piece | What it does |
|---|---|
| `scripts/ci/apple-core-key.sh` | Key `nvcore1-<20 hex>`: hash of `crates/`, `tests/corpus`, `Cargo.*`, `scripts/ci/apple-core.env` (toolchain 1.99.1) and the notices inputs. |
| `.github/workflows/apple-core.yml` (reusable) | `key` (Linux): is the key published? `build` (the build Mac, only if not): builds and runs the Swift tests on the corpus; `publish` (Linux) uploads. |
| GitHub release `apple-core-prebuilt` | Prerelease, never "latest" (the updaters' `releases/latest/download/latest.json` is untouched). Assets `NotiveloCore-<key>.tar.gz` + `.sha256`. |
| `scripts/ci/apple-core-fetch.sh [--wait S] [--check]` | Downloads through the GitHub API with a token (`NV_CORE_TOKEN`, `GH_TOKEN` or `GITHUB_TOKEN`), so it works with a private repo. Exit 3 = not published. |
| Callers | `rust.yml` (job `apple`), `apple-native.yml` (job `core`, then `apple` fetches), `apple-checks.yml`, `bdd.yml` (Apple), `store-screenshots.yml`, Xcode Cloud (`apps/apple/ci_scripts/ci_post_clone.sh`). If the download fails they build the core as before: never worse than today. |

Where the core is built (since `rewrite/ci-self-hosted`, 2026-12-15; docs/ci/self-hosted-rewrite.md): no repository variable
any more and no hosted fallback. `key` and `publish` run on `[self-hosted, Linux, X64, notivelo-linux]`, `build` on
`[self-hosted, macOS, notivelo-mac-build]` (the build Mac, user `<service-user>`; Xcode 26.3, target dir capped by `NV_TARGET_CAP_GB`).
The old variables `NV_RUNNER_APPLE_CORE` (it had to be `["self-hosted","macOS","notivelo-mac-build"]`, not `notivelo-mac`),
`NV_RUNNER_LINUX`, `NV_APPLE_CORE_HOSTED` and `NV_APPLE_CORE_VIA` (the `apple-artifacts` dispatch) are no longer read; the
tables below that mention them and hosted minutes are history.

Xcode version: the XCFramework is static libraries + Swift sources, so any Xcode that builds the app can consume one built by
`macos-15`'s default Xcode or the build Mac's Xcode 26.3, as long as `swiftc` of the consumer is not older than the producer's
(Swift module interfaces are compiled from source on the consumer side; uniffi emits plain `.swift`). If a mismatch ever shows,
add the Xcode major version to `scripts/ci/apple-core.env` (it is part of the key).

Proven on `ci/apple-core-test` (2026-12-14): `rust.yml` run 49341728718 computed the key, found it unpublished and queued the
`macos-15` build (macOS queue was full with the v1.5.88 Apple release); `xcode-cloud.yml list` (run 49341918323) authenticated
against App Store Connect with the existing `ASC_*` secrets and found 0 Xcode Cloud products. Hosted `macos-15` (arm64) had no
capacity that afternoon: the build job was cancelled after 15 min with "The job was not acquired by Runner of type hosted even
after multiple attempts" (GitHub: "capacity constraints ... macOS arm64"). Another reason to build the core on the build Mac;
the app builds do not depend on it (they build the core themselves when it is missing).

Then `macos-15-intel` (`NV_APPLE_CORE_HOSTED`) built, tested and published `nvcore1-f99cc4ae63f26b233125` in 39 min (run
49351957901). On `rewrite/ci-apple-core-test`, apple-native run 49361583094 found it published and skipped the core build,
but the download got the asset's JSON metadata (two `Accept` headers), so the checksum failed and the job built the core
itself. After the fix (one `Accept` per call), run 49368452576 installed the prebuilt core, skipped the Rust build, and the
iPad/iPhone simulator and Mac builds passed against it: the apple job took 7 min (run 49361583094, which built the core, took 31 min).

## 2. Fewer runs (trigger changes, on `rewrite/native` once merged)

| Workflow | Before | Now |
|---|---|---|
| `apple-native.yml` | every push to `rewrite/**` touching Apple/core paths, on hosted macOS; runs of a ref queued | `rewrite/native`, manual runs, and feature-branch pushes whose head commit has `[apple]` or `[testflight]`. A plain push cancels the ref's older run (TestFlight/manual runs have their own groups and are never cancelled by a push). Core prebuilt (−12 min/run). |
| `rust.yml` | every PR; job `apple` on `macos-15` every run | PRs only with core paths; Swift tests once per key. |
| `windows.yml` | x64 self-hosted + arm64 hosted + hosted installers on every push | feature-branch pushes: x64 self-hosted only. arm64 + installers on `rewrite/native`, PRs into `main`, manual runs, `[packages]`/`[testflight]`. `NV_WIN_ARM64_SELF_HOSTED=true` moves arm64 to `notivelo-win` too. |
| `windows-core.yml` | hosted `windows-package` on every run, every PR | `windows-package` on `main`, `rewrite/native`, PRs into `main`, manual runs; PRs only with core paths. |
| `android-core.yml` | every PR | PRs only with core paths. |
| `licences.yml` | every PR, every `rewrite/**` push | PRs and pushes only with licence paths; feature-branch pushes only with `NV_RUNNER_LINUX` (else checked on `rewrite/native`/`main`). |

Self-hosted runners and forks: every self-hosted `runs-on` is chosen only for `push`, `workflow_dispatch` and pull requests
whose head repo is NoteApp itself; fork PRs always get hosted runners; no `pull_request_target`. Also set
Settings → Actions → General → "Require approval for all outside collaborators" (Devon, one click) while the repo is public.

## 3. Xcode Cloud

Included with the Apple Developer Program: **25 compute hours a month**. Paid tiers (Apple's list, check at purchase): 100 h
$49.99, 250 h $99.99, 500 h $199.99, 1000 h $399.99 per month.

### What it runs

- `apps/apple/ci_scripts/ci_post_clone.sh` (Xcode Cloud runs it from `ci_scripts/` next to the project): downloads the
  prebuilt core from the downloads host, checked against the SHA-256 pinned in `scripts/ci/apple-core.pin` (no token;
  `NV_CORE_WAIT` seconds to wait for it; see docs/ci/self-hosted-rewrite.md, "Private flip: Xcode Cloud core fetch"), for a workflow whose name contains `BDD` also
  generates the BDD tests and fixtures (`node`, `BDD_TAGS`), then `xcodegen generate`.
- Schemes: `Notivelo` / `NotiveloMac` (build), `NotiveloBdd` / `NotiveloMacBdd` (BDD XCTest).

### Devon's clicks (once; on the build Mac, Xcode 26.3)

1. On the build Mac: `cd apps/apple && xcodegen generate`, open `Notivelo.xcodeproj` in Xcode, sign in with the Apple ID of
   team `APPLE_TEAM_ID` (Xcode → Settings → Accounts).
2. Report navigator (⌘9) → **Cloud** → **Get Started** (or Product → Xcode Cloud → Create Workflow). Pick the product
   `Notivelo` (the existing iOS + Mac app record). Xcode proposes a default workflow: **edit before saving**:
   - Name: **`BDD`**. Start Conditions: delete "Branch Changes", add **"Manual Start"**, any branch or tag (the GitHub gate
     starts it through the API; nothing starts on its own, so no hours burn on pushes).
   - Environment: Xcode = the newest release Xcode (same rule as the GitHub jobs: newest non-beta); macOS = latest.
     Environment variables: `NV_CORE_WAIT` = `1800`. (No token needed: the core comes from the downloads host.)
   - Actions: **Test** with scheme `NotiveloBdd`, destination iPad (newest iPad simulator); a second **Test** with scheme
     `NotiveloMacBdd`, platform macOS. No Archive.
3. **Grant access to source code**: Xcode opens App Store Connect → "Connect to GitHub" → install the **Xcode Cloud** GitHub
   App on `devswartz` with **Only select repositories → NoteApp**. Works for public and private repos.
4. Optional, not recommended (only to read the GitHub release instead of the downloads host): a token for a secret
   `NV_CORE_TOKEN`: github.com → Settings → Developer settings → Fine-grained tokens → Generate: resource owner
   `devswartz`, repository `NoteApp` only, permission **Contents: Read-only**, expiry 1 year. Paste it only into Xcode Cloud.
5. Optional second workflow **`Build`** (Manual Start, actions: Build `Notivelo` iOS + Build `NotiveloMac`) for an
   on-demand build check that costs no GitHub minutes.
6. Check from GitHub: `gh workflow run xcode-cloud.yml -f command=list` (or push to a `ci/**` branch): it prints the product,
   the workflow ids and the repository.

Caveats (not yet tried): Xcode Cloud may insist on the `.xcodeproj` being in the repository when the workflow is created;
generating it in `ci_post_clone.sh` is the usual XcodeGen setup, but if Xcode refuses, commit the generated project (or just
its `xcshareddata/xcschemes`) on the branch the workflow uses. Xcode Cloud has no `cargo`: that is why the core must be
published first (`NV_CORE_WAIT` covers a core still building).

### How a GitHub gate reads the result

`.github/workflows/xcode-cloud.yml` (dispatch, `workflow_call`, and `list` on pushes to `ci/**`) runs
`scripts/ci/xcode-cloud.mjs` with the existing secrets `ASC_KEY_P8`, `ASC_KEY_ID`, `ASC_ISSUER_ID` (the key needs App
Manager or Admin to start builds):

- `start`: finds the workflow by name, finds the git ref in the repository Xcode Cloud sees (retries ~5 min for a fresh
  ref), `POST /v1/ciBuildRuns`.
- `wait`: polls `GET /v1/ciBuildRuns/{id}` every 60 s until `executionProgress=COMPLETE`, prints every action
  (`/actions`, with issue counts), fails unless `completionStatus=SUCCEEDED`, and with `--sha` fails if the built commit is not
  the one the gate checked.
- Xcode Cloud builds branches and tags, not commits, so a gate first pushes a tag `xc/<sha>` at its commit (needs
  `contents: write`), then calls `xcode-cloud.yml` with `workflow: BDD`, `ref: xc/<sha>`, `sha: <sha>`, and deletes the tag
  afterwards.

Proposed gate change (on `main`, **not made**: the release gate is Devon's): in `apple-release.yml`, the `bdd` job (Apple)
becomes a call to `xcode-cloud.yml` with the native commit; `build` keeps `needs: [source, checks, bdd]`. Same for the `bdd`
job of `release.yml` for the Apple platforms. Fallback: a variable `NV_APPLE_BDD_VIA=xcode-cloud`, so the hosted path stays
until Xcode Cloud has passed a few times.

### Hours

| Use | Per run | Runs/month (last 30 days) | Hours |
|---|---|---|---|
| BDD gate (iPad + Mac BDD) per release | ~25 min | ~16 | ~7 |
| UI tests + looks (`apple-checks`) on store releases | ~45 min | ~8 | ~6 |
| Manual BDD / build checks | ~20 min | ~15 | ~5 |
| **Gates + on-demand: fits in 25 h** | | | **~18** |
| Every `apple-native` push build (if moved too) | ~18 min | ~143 | ~43 → needs the 100 h tier ($49.99) |

So: gates and on-demand suites on Xcode Cloud (free); per-push builds on the build Mac (free) or, with `[apple]` opt-in, few
enough to stay on hosted macOS.

## 4. Inventory: every workflow, where it runs, where it could run

Measured last 30 days (average job minutes × runs). "Billed" = quota minutes (Windows ×2, macOS ×10; the hosted Xcode 27 image was a standard hosted macOS
image, ×10 like `macos-15`; free while the repo is public).

| Workflow (branch) | Runs on now | Runs/30 d, min/run | Cheapest place | Saving |
|---|---|---|---|---|
| `apple-native` (native) | the self-hosted Mac (was hosted) | 143 × 30.5 | done: the self-hosted Mac, with `[apple]` opt-in + prebuilt core | −12 min/run from the core; opt-in roughly halves runs; the build Mac → 0. ~4,400 macOS min (×10 once private) → ~1,300 or 0 |
| `apple-checks` / `bdd` Apple / `store-screenshots` | the self-hosted Mac (was hosted) | ~95 runs, 10–115 | done: the self-hosted Mac (Xcode Cloud stays an option for the gates) | ~1,800 macOS min → 0 |
| `apple-release` (main) | the self-hosted Mac (was hosted) | 16 × 36 | done: the self-hosted Mac, core prebuilt | −17 min/run (~270 min) |
| `rust` (native+main) | ubuntu + `macos-15` | 93 × (1.5 + 2.2) | homelab Linux; macOS once per key | ~2,000 billed (macOS) + ~140 Linux |
| `windows` (native) | self-hosted x64 + hosted arm64/installers | 108 × 9.9 hosted | `notivelo-win` (the Windows runner PC) for all, after ARM64 build tools | ~2,100 raw → ~600 (packages set) → 0 (`NV_WIN_ARM64_SELF_HOSTED`) = up to ~4,200 billed |
| `windows-core` (native) | self-hosted + hosted package | 47 × 9.0 | package on native/main only; later `notivelo-win` | ~600 billed |
| `bdd` Windows / `windows-uitest` / Store shots | `windows-latest` | dispatch/release | stay hosted (FlaUI needs an interactive desktop; failed on the development PC) | – |
| `ci` (main, required checks) | ubuntu | 134 × 27.4 | homelab Linux runner (Docker) | ~3,700 |
| `android-native`, `android-core` | ubuntu | 79 × 9.3, 42 × 13.3 | homelab Linux with the Android SDK/NDK | ~1,300 |
| `desktop` (main, legacy Tauri) | windows + macos-15 on tags | 20 × (23.3 + 12.5) | retire with the native apps; meanwhile tags only | ~3,400 billed |
| `mobile` (main, legacy Capacitor) | ubuntu + macos-15 | 43 × (2.5 + 1.8) | retire; PR paths already filtered | ~880 billed |
| `licences` | ubuntu | 145 × ~1 | paths + `rewrite/native`/`main` only; homelab | ~100 |
| `release`, `release-finish`, `publish`, `site`, `microsoft-store` | ubuntu (mostly waiting) | 20–40 | homelab Linux | ~1,000 |

Biggest wins in order: (1) hosted macOS → prebuilt core + Xcode Cloud + the build Mac (Apple jobs have moved); (2) a homelab Linux runner
(`NV_RUNNER_LINUX`) for `ci`/`rust`/`licences`/`release*`, then Android; (3) Windows arm64 + packaging on the Windows runner PC;
(4) retire `desktop`/`mobile` builds once the native apps replace them.

Main-only suggestions (not changed here, `main` is not this branch): `ci.yml` path filters for PRs that touch only
`apps/`/`docs/` (keep the required check names by a skip job), and `NV_RUNNER_LINUX` in `ci.yml`, `release*.yml`.

## 5. Homelab / the build Mac work

Listed for the homelab manager in `.casa-out/relay-homelab-apple-ci.md` (not committed): Rust + targets on the build Mac, the
`apple-artifacts` workflow (`docs/ci/apple-artifacts-core.yml`), a Linux runner, Windows ARM64 build tools on the Windows runner PC, and which
variables to set when.
