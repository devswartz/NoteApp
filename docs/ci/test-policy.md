# CI test policy: slow suites run on demand or on full releases only

Decisions (Devon, 2026-12-12): *"Tests should only run on demand or on full releases - I want to keep development cycles fast."*
Then: **TestFlight is the dev-testing loop and must stay fast**, so a TestFlight run is not a release gate.

- **Ordinary pushes and pull requests** run only the fast checks: builds, unit tests (Rust, JVM, .NET, Swift), the
  corpus/editor suites, and the i18n and licence lint.
- **TestFlight runs** (a push whose head commit message contains **`[testflight]`**, or `apple-native.yml` run by hand with
  `testflight` ticked) = **build + unit tests + upload only**. No slow suite runs on any platform, and the upload waits for
  nothing. `[testflight]` does not start the Windows FlaUI tests or the Android look shots / emulator tests either.
- **Slow suites** (UI tests driving a real app, emulator tests, look screenshots and side-by-sides, the web Playwright e2e,
  later BDD) run **only**
  1. **on demand**: a manual run (`workflow_dispatch`) with the input `run_ui_tests` (default `true`), or
  2. **on a full release**, where they run in full and the release job `needs:` them, so a failure stops the release:
     - **web/server release** on `main`: `scripts/release.sh` → `release.yml`, whose `promote` needs `e2e` (the reusable
       `e2e.yml`) and `bdd` (calls `bdd.yml`; PR #318). See `main`'s copy of this page.
     - **store releases**: `scripts/release.sh --store` → `release.yml` (`store=true`) → `apple-release.yml` with `submit=true`
       (App Store + Mac App Store). Its `checks` job (the reusable `apple-checks.yml`, the same suite as `apple-native.yml`'s
       `checks`) runs first, and `build` (archive, upload, then submit) needs it.
     - **Windows Store package** built here: `windows.yml` with `store_package=true`; `windows-store` needs `windows-uitest` and `bdd`
       (the Windows BDD scenarios through `bdd.yml`).
- The commit tags **`[checks]`, `[looks]` and `[uitests]` are removed**: they start nothing. Slow suites are dispatch only
  (below). The last run of a batch is a plain `[testflight]` run (it was `[checks] [testflight]`); to check a batch, dispatch
  the slow suites before or after it.
- **One Apple job at a time** (NOTES.md: parallel macOS jobs get dropped). In `apple-native.yml` `checks` only runs on a manual
  run with `testflight` off, and `apple` has `needs: checks` with `if: !cancelled()`: ordering only, never a gate. On pushes and
  TestFlight runs `checks` is skipped, so `apple` starts at once. Runs of one ref queue in the concurrency group
  `apple-native-<ref>`. In `apple-release.yml` `checks` and `build` are serial too (`needs`), inside the `apple-release`
  concurrency group. For UI checks *and* a TestFlight upload of one commit, dispatch twice; the group queues the runs.
- **Since `rewrite/ci-self-hosted` (2026-12-15) every job is self-hosted** (docs/ci/self-hosted-rewrite.md): Linux on
  `notivelo-linux` (no `NV_RUNNER_LINUX` variable any more), Apple on the build Mac (Xcode 26.3), Windows on the Windows runner PC only and
  only through `workflow_dispatch`/`workflow_call` (no push or pull request). The two notes below describe the state before.
- Self-hosted runners: unchanged. `windows` (x64) and `windows-core` run on `[self-hosted, Windows, notivelo-win]` only for
  `push`, `workflow_dispatch` and pull requests from branches of this repo; fork PRs get `windows-latest`; no
  `pull_request_target`. The UI tests stay GitHub-hosted (`windows-latest`, hosted Ubuntu emulator, `xcode-27`).
  `apple-checks.yml` has only `workflow_call` (no `pull_request`), on the hosted `xcode-27` label.
- **Hosted-minute budget (2026-12-14, before the repo goes private; docs/ci/apple-core-prebuilt.md)**: feature-branch
  pushes (`rewrite/*` other than `rewrite/native`) no longer start hosted macOS or the hosted Windows packaging:
  `apple-native.yml` builds on such a push only if the head commit message has **`[apple]`** or `[testflight]`; `windows.yml`
  builds x64 only (self-hosted), arm64 + installers only on `rewrite/native`, manual runs, PRs into `main` and pushes with
  **`[packages]`** or `[testflight]`; `windows-core.yml`'s hosted `windows-package` only on `main`, `rewrite/native`, manual runs
  and PRs into `main`; `licences.yml` on feature-branch pushes only when a self-hosted Linux runner exists (`NV_RUNNER_LINUX`).
  Pull requests start `rust`, `windows-core`, `android-core` and `licences` only when they touch those workflows' paths.
  A plain push to a ref cancels that ref's older `apple-native` run, even a running one (TestFlight and manual runs are in
  their own groups and are never cancelled by a push). The Rust core for Apple is built once per key (`apple-core.yml`)
  and downloaded by every Apple build.

## Per workflow and job

"push/PR" = an ordinary push or pull request. "TestFlight" = a `[testflight]` push or `apple-native.yml` with `testflight`
ticked. Path filters still apply: a workflow only starts if the push touches its paths.

### Native track (`rewrite/native`)

| Workflow | Job | push / PR | TestFlight | dispatch (on demand) | store release (gate) |
|---|---|---|---|---|---|
| `apple-native.yml` | `checks` → `apple-checks.yml` (XCUITests incl. scroll test; with `looks`: Mac screenshots, look side-by-sides, iPad typing shots; 30–115 min) | never | **never** (was: always, and gated the upload) | if `run_ui_tests` (default on) and `testflight` off; `looks` (default on) adds the screenshots | – (the store gate is `apple-release.yml`) |
| | `apple` (Swift unit tests as a macOS bundle, iPad/iPhone + Mac build over the prebuilt core; TestFlight upload, only if all of that passed) | `rewrite/native`; other branches only with `[apple]` (PRs: none, push only) | runs at once and uploads; **no gate** (was: `needs: checks`, skipped unless it passed) | runs after `checks` whatever its result (ordering only); uploads only with `testflight` | – |
| `windows.yml` | `windows` (x64 self-hosted / arm64 hosted: build, unit tests, portable, MSIX) | x64 always; arm64 on `rewrite/native`, PRs into `main`, `[packages]` | runs (it is a push) | runs (not with `store_package`/`store_shots`) | – |
| | `windows-installer` (installers, test-signed MSIX, smoke test) | as arm64 | as `windows` | as `windows` | – |
| | `windows-uitest` (FlaUI UI tests + LookShots) | never | **never** (was: always) | if `run_ui_tests` (default **off**), with `ui_tests_only` = one test class or `all` | always with `store_package=true` |
| | `bdd` (calls `bdd.yml`, platforms `windows`) | never | never | `store_package=true` only | gate of `windows-store` |
| | `windows-store` (Store-submission package) | never | never | `store_package=true` only | `needs: [windows-uitest, bdd]`: not built unless the UI tests and the BDD scenarios passed |
| | `windows-store-shots` (Store screenshots) | never | never | `store_shots=true` only (a deliverable, not a test) | – |
| `android-native.yml` | `android`: build, JVM unit tests, notices/licence check | runs | runs | runs | – |
| | `android` steps: Paparazzi look shots + side-by-sides | skipped | **skipped** (was: always) | if `run_ui_tests` (default on) | – |
| | `ui-tests` (emulator UI tests) | never | **never** (was: always) | if `run_ui_tests` (default on) | – |
| | (store release/upload job) | – | – | – | none exists yet; a future one must run and `needs: [android, ui-tests]` (hook comment at the end of the file) |

`microsoft-store.yml` (`prepare-draft`) takes the artifacts of a successful `windows.yml` Store run, which only exists if
`windows-uitest` passed, so Partner Center drafts made from this branch are gated too.

### Store and web releases (`main`)

| Workflow | Job | Gate |
|---|---|---|
| `release.yml` (via `scripts/release.sh [--store]`) | `plan` → `e2e` (calls `e2e.yml`) → `promote` → `tag` → `apps` (starts the builds) | `bdd` (calls `bdd.yml`: web + each native platform released) next to `e2e`; `promote` needs `[plan, e2e, bdd]` (PR #318). Nothing is promoted, tagged or built if they fail. |
| `apple-release.yml` (started by `release.yml` on the tag) | `source` → `checks` (calls `apple-checks.yml` with the native commit) → `build` (archive, upload) → `submit` | `checks` runs on a STORE release (`submit=true`) or by hand (`run_ui_tests`); `build` needs it and is skipped if it fails or is cancelled, so nothing is uploaded or submitted. A non-store release upload (TestFlight at the release version, `submit=false`) does not run `checks`. |
| `desktop.yml` `windows-store` (Store MSIX on a store release) | – | **Not gated by FlaUI yet**: the FlaUI suite lives in `windows.yml` on the native branch. Follow-up: a reusable `windows-uitest` (like `apple-checks.yml`) that `desktop.yml`'s `windows-store` needs. |

### Fast checks (unchanged, run on push/PR)

| Workflow | Jobs | Triggers |
|---|---|---|
| `rust.yml` | `rust`, `ink-wasm` (self-hosted Linux), `apple` (calls `apple-core.yml`: builds + Swift-tests the core once per key, macOS only if the key is new) | PR + push (core paths), dispatch |
| `windows-core.yml` | `windows`, `windows-package` (the Windows runner PC) | dispatch, workflow_call only |
| `android-core.yml` | `android`, `jvm` | PR + push (core paths), dispatch |
| `licences.yml` | `cargo-deny`, `i18n-native`, `bdd-lint` | PR + push (licence paths), push to `main`/`rewrite/native`, dispatch |
| `rewrite.yml` | `editor-suite` | PR into `rewrite/**`, push (editor paths), dispatch |

## How to run the slow suites on demand

```sh
# Apple: UI tests + screenshots (default), or UI tests only. Never together with testflight (that run is build + upload only).
gh workflow run apple-native.yml --ref <branch>
gh workflow run apple-native.yml --ref <branch> -f looks=false
gh workflow run apple-native.yml --ref <branch> -f testflight=true        # TestFlight: build + upload, no slow suites
# Apple, the store-release suite against a given native commit, from main (no upload):
gh workflow run apple-release.yml --ref main -f version=1.5.99 -f native_ref=<sha> -f run_ui_tests=true -f upload=false

# Windows: build only (default), one FlaUI UI test class, the whole FlaUI suite (nobody may be using the PC), or the Store package (UI tests first, then the package)
gh workflow run windows.yml --ref <branch>
gh workflow run windows.yml --ref <branch> -f run_ui_tests=true -f ui_tests_only=SingleInstanceTests
gh workflow run windows.yml --ref <branch> -f run_ui_tests=true -f ui_tests_only=all
gh workflow run windows.yml --ref <branch> -f store_package=true -f store_version=1.0.0.0

# Android: look shots + emulator UI tests (default on), or build only
gh workflow run android-native.yml --ref <branch>
gh workflow run android-native.yml --ref <branch> -f run_ui_tests=false
```

`gh workflow run` needs the workflow file (with these inputs) on the default branch for GitHub to offer the inputs; on a branch
whose file differs, the branch's version is what runs. Run one Apple run at a time (macOS concurrency limits drop jobs).

## How the release gates work

- **Web/server (`main`)**: `release.yml`'s `promote` has `needs: [plan, e2e]`; `tag`, `apps` (the app builds) and `verify`
  come after it. Details in `main`'s copy of this page.
- **App Store + Mac App Store**: `apple-release.yml`: a small `source` job picks the native commit (the run commit if it has
  `apps/apple`, else `native_ref`, `vars.NATIVE_APPLE_REF`, `rewrite/native`), `checks` calls `apple-checks.yml` with that
  commit and `looks: true`, and `build` has `needs: [source, checks]` with
  `if: !cancelled() && source succeeded && (checks succeeded || (checks skipped && not a store release))`. A failed or
  cancelled `checks` on a store release skips `build`, so `submit` (which needs `build`'s uploads) never runs. The Mac
  screenshot, look and iPad typing steps are `continue-on-error` (evidence, not pass/fail); the builds and the XCUITests
  (scroll test) are what can fail `checks`. A store release takes up to ~115 min longer.
- **Windows Store (from `rewrite/native`)**: `windows-store` has `needs: windows-uitest`; `windows-uitest` always runs with
  `store_package=true`. The FlaUI step fails the job; the LookShots step is `continue-on-error`.
- **TestFlight**: not gated, on purpose.
- **Android**: no store job yet; a future one must `needs:` the slow suites.

## Hook for BDD (`.github/workflows/bdd.yml`)

`bdd.yml` (`workflow_dispatch` + `workflow_call`, docs/testing/bdd.md §12) exists; run it on demand with
`gh workflow run bdd.yml --ref <branch> [-f platforms=windows] [-f suite=smoke]`. Its release gates:

- **Done (PR #318, 2026-12-13)** `release.yml` (`main`): a `bdd` job next to `e2e` (both `needs: plan`; `release.yml` calls `e2e.yml` and `bdd.yml`
  separately), and `promote`'s `needs: [plan, e2e, bdd]`.
- **Done (PR #318)** `apple-release.yml` (`main`, store releases): a `bdd` job (after `checks`, never beside it) (Apple platforms, same `if:` as `checks`) and `build`'s
  `needs: [source, checks, bdd]` with the same success condition (comment at `build`).
- `windows.yml` (`rewrite/native`): **done**: job `bdd` (calls `bdd.yml` with `platforms: windows` on `store_package=true`) and `windows-store`'s `needs: [windows-uitest, bdd]`.
- `android-native.yml`: the future store job (comment at the end of the file).

`apple-native.yml` gets at most a dispatch-only `bdd` job (same `if:` as `checks`) in `apple`'s ordering `needs`; it is not a
gate there, because TestFlight is not gated.
