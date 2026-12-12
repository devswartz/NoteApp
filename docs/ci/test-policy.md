# CI test policy: slow suites run on demand or on releases only

Decision (Devon, 2026-12-12): *"Tests should only run on demand or on full releases - I want to keep development cycles fast."*

- **Ordinary pushes and pull requests** run only the fast checks: builds, unit tests (Rust, JVM, .NET, Swift build), the
  corpus/editor suites, and the i18n and licence lint. None of these were removed.
- **Slow suites** (UI tests driving a real app, emulator tests, look screenshots and side-by-sides) run **only**
  1. **on demand**: a manual run (`workflow_dispatch`) with the input `run_ui_tests` (default `true`), or
  2. **on a release run**, where they always run in full and the release/upload job `needs:` them, so a failure stops the release.
- **Release run** (native track) = a push whose head commit message contains **`[testflight]`**, a manual Apple run with
  `testflight` ticked, or a Windows Store-submission build (`store_package=true`).
- The old commit tags **`[checks]`, `[looks]` and `[uitests]` no longer start anything.** For checks without a release,
  dispatch the workflow (below). `[testflight]` alone is now the "final checked run" of a batch (it was `[checks] [testflight]`).
- Self-hosted runners: unchanged. `windows` (x64) and `windows-core` run on `[self-hosted, Windows, notivelo-win]` only for
  `push`, `workflow_dispatch` and pull requests from branches of this repo; fork PRs get `windows-latest`; no
  `pull_request_target`. The UI tests stay GitHub-hosted (`windows-latest`, hosted Ubuntu emulator, `xcode-27`).

## Per workflow and job

"push/PR" = an ordinary push or pull request (no `[testflight]`). Path filters still apply: a workflow only starts if the push
touches its paths, so a `[testflight]` commit that only changes `apps/apple/**` runs no Windows or Android UI tests. Before a
release that should cover every platform, dispatch the other workflows too.

### Native track (slow suites changed)

| Workflow | Job | push / PR | dispatch | release run |
|---|---|---|---|---|
| `apple-native.yml` | `checks` (XCUITests incl. scroll test; with `looks`: Mac screenshots, look side-by-sides, iPad typing shots; 30–115 min) | never | if `run_ui_tests` (default on); `looks` (default on) adds the screenshots | always, full set (`[testflight]` push or `testflight` ticked) |
| | `apple` (core, iPad/iPhone + Mac build; TestFlight upload) | runs (no `checks` to wait for) | runs after `checks` whatever its result; uploads only with `testflight` | `needs: checks`; skipped (no upload) unless `checks` succeeded |
| `windows.yml` | `windows` (x64 self-hosted / arm64 hosted: build, unit tests, portable, MSIX) | runs | runs (not with `store_package`/`store_shots`) | runs on a `[testflight]` push |
| | `windows-installer` (installers, test-signed MSIX, smoke test) | runs | as `windows` | as `windows` |
| | `windows-uitest` (FlaUI UI tests + LookShots, hosted) | never | if `run_ui_tests` (default on) | always: `[testflight]` push or `store_package=true` |
| | `windows-store` (Store-submission package) | never | `store_package=true` only | `needs: windows-uitest`: not built unless the UI tests passed |
| | `windows-store-shots` (Store screenshots) | never | `store_shots=true` only (a deliverable, not a test) | – |
| `android-native.yml` | `android`: build, JVM unit tests, notices/licence check | runs | runs | runs |
| | `android` steps: Paparazzi look shots + side-by-sides | skipped | if `run_ui_tests` (default on) | always (`[testflight]` push) |
| | `ui-tests` (emulator UI tests) | never | if `run_ui_tests` (default on) | always (`[testflight]` push) |
| | (release/upload job) | – | – | none exists yet; a future one must `needs: [android, ui-tests]` (hook comment at the end of the file) |

`microsoft-store.yml` (`prepare-draft`) takes the artifacts of a successful `windows.yml` Store run, which only exists if
`windows-uitest` passed, so Partner Center drafts are gated too.

### Fast checks (unchanged, run on push/PR)

| Workflow | Jobs | Triggers |
|---|---|---|
| `rust.yml` | `rust`, `ink-wasm`, `apple` (Swift binding build) | PR, push (core paths), dispatch |
| `windows-core.yml` | `windows` (self-hosted x64 / hosted for forks), `windows-package` | PR, push (core paths), dispatch |
| `android-core.yml` | `android`, `jvm` | PR, push (core paths), dispatch |
| `licences.yml` | `cargo-deny`, `i18n-native` | PR, push (`rewrite/**`, `main`), dispatch |
| `rewrite.yml` | `editor-suite` | PR into `rewrite/**`, push (editor paths), dispatch |

### `main` track (today's app; not changed here)

`ci.yml` (incl. the Playwright `e2e` shards on pull requests), `desktop.yml`, `mobile.yml`, `mac-app-store.yml`,
`store-submit.yml`, `publish.yml`, `site.yml`. They belong to the shipping app on `main` and were left as they are; `ci.yml`'s
PR e2e run is the one remaining slow suite on PRs if the rule is to cover `main` too.

## How to run the slow suites on demand

```sh
# Apple: UI tests + screenshots (default), UI tests only, or a TestFlight release run (full set, gates the upload)
gh workflow run apple-native.yml --ref <branch>
gh workflow run apple-native.yml --ref <branch> -f looks=false
gh workflow run apple-native.yml --ref <branch> -f testflight=true

# Windows: FlaUI UI tests (default on), build only, or the Store package (UI tests first, then the package)
gh workflow run windows.yml --ref <branch>
gh workflow run windows.yml --ref <branch> -f run_ui_tests=false
gh workflow run windows.yml --ref <branch> -f store_package=true -f store_version=1.0.0.0

# Android: look shots + emulator UI tests (default on), or build only
gh workflow run android-native.yml --ref <branch>
gh workflow run android-native.yml --ref <branch> -f run_ui_tests=false
```

`gh workflow run` needs the workflow file (with these inputs) on the default branch for GitHub to offer the inputs; on a branch
whose file differs, the branch's version is what runs. Run one Apple run at a time (macOS concurrency limits drop jobs).

## How the release gate works

- **Apple**: `checks` runs first; `apple` has `needs: checks` and
  `if: !cancelled() && (not a release run || checks succeeded)`. On a release run a failed or cancelled
  `checks` therefore skips `apple` and nothing is uploaded. Serialising the two jobs also keeps to one macOS job at a time.
  A release run takes `checks` (up to ~115 min) plus the build/upload (~10–60 min). Note: the Mac screenshot, look and iPad typing
  steps are `continue-on-error` (evidence, not pass/fail); the builds and the XCUITests (scroll test) are what can fail `checks`.
- **Windows**: `windows-store` has `needs: windows-uitest`; `windows-uitest` always runs with `store_package=true`. The FlaUI
  step fails the job; the LookShots step is `continue-on-error`.
- **Android**: no release job yet; on a `[testflight]` push the slow suites run, and a future release job must `needs:` them.

## Hook for BDD (`.github/workflows/bdd.yml`)

A reusable `bdd.yml` (`on: workflow_call`) is planned. To wire it into a release gate, add to the calling workflow:

```yaml
  bdd:
    if: <same condition as the slow suite of that workflow>
    uses: ./.github/workflows/bdd.yml
```

and add `bdd` to the release job's `needs:` (comments mark the places: `apple` in `apple-native.yml`, `windows-store` in
`windows.yml`, the end of `android-native.yml`). In `apple-native.yml` also add `&& needs.bdd.result == 'success'` after
`needs.checks.result == 'success'` in the `apple` job's `if`.
