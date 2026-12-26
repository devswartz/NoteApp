# CI test policy (`main`): slow suites run on demand or on releases only

Decision (Devon, 2026-12-12): *"Tests should only run on demand or on full releases - I want to keep development cycles fast."*

Then: **TestFlight is the dev-testing loop and must stay fast**, so a TestFlight upload is never gated on the slow suites
(the native track's `[testflight]` runs are build + unit tests + upload only).

This page covers `main` (today's shipping web/server app and its release flow). The native track (`rewrite/native`) has its
own version of this page with the same rule.

- **Ordinary pushes and pull requests** run only the fast checks: build, typecheck, the vitest unit/API suite (SQLite and
  Postgres), the i18n and licence lint, the Docker image build, and the per-area workflows (Rust, Mobile, Site) as before.
- **Slow suites** (the Playwright e2e suite in `tests/e2e/`; the BDD scenarios; the Flow screenshot spec) run **only**
  1. **on demand** (`workflow_dispatch`, see below), or
  2. **on a release run**: `release.yml` (what `scripts/release.sh` starts) runs the full e2e suite for the release commit,
     and the shared BDD scenarios on web (`bdd.yml`, below), and its `promote` job `needs:` both. A failed suite stops the
     release before anything is tagged, promoted or built. The native BDD runs after the promote in Release results and
     gates only that platform's build. The
     fallback release (a `vX.Y.Z` tag pushed by hand) runs it too: `ci.yml`'s `publish` needs it on tags.
  3. **on a store release** (`scripts/release.sh --store` → `release.yml` `store=true` → `apple-release.yml` `submit=true`):
     `apple-release.yml` runs the slow Apple suites (`checks`, the reusable `apple-checks.yml`: XCUITests incl. the scroll
     test, Mac/iPad look shots, against the release's native commit) and its `build` (archive, upload, then `submit`) needs
     them. A failure uploads and submits nothing. The Windows Store MSIX (`desktop.yml` `windows-store`) has no UI-test gate
     yet: the FlaUI suite lives in `windows.yml` on the native track (follow-up: make it reusable like `apple-checks.yml`).
- The only desktop/mobile UI-test suite on `main` is `apple-checks.yml` (shared with the native track's `apple-native.yml`,
  which runs it on dispatch only), used as the store-release gate above. The app builds in `desktop.yml`, `mobile.yml` and
  `apple-release.yml` keep their triggers.
- Self-hosted runners: Apple jobs (`apple-release.yml`, the `apple-checks.yml` it calls, the Apple job of `bdd.yml`) run on the
  self-hosted Mac, `[self-hosted, macOS, notivelo-mac, xcode-26]`. The labels of every other job, and the
  repository variables that can put some Linux jobs back on GitHub-hosted runners, are in
  [self-hosted-main.md](self-hosted-main.md).
  Nothing uses `pull_request_target`. A self-hosted job in a workflow with a `pull_request` trigger must keep the fork guard:
  it runs for a pull request only if `head.repo.full_name == github.repository`.

## Per workflow and job

| Workflow | Job | push to `main` | pull request | `workflow_dispatch` | release run |
|---|---|---|---|---|---|
| `ci.yml` | `changes` | runs | runs | runs | (tag push) runs |
| | `check shard 1/2…2/2` → `check` (typecheck, licences, i18n and build on shard 1; vitest split in 2) | runs | runs (skipped if docs-only) | runs | skipped on a tag (main ran it) |
| | `check (postgres) shard 1/4…4/4` → `check (postgres)` (vitest on Postgres in 4; TLS + cutover rehearsal on shard 1) | runs | runs (skipped if docs-only) | runs | skipped on a tag |
| | `docker` (image build, no push) | runs | runs (skipped if docs-only) | runs | runs on a tag |
| | `e2e suite` (calls `e2e.yml`) | — | **— (was: 4 shards on every PR)** | runs | runs on a tag; `publish` needs it |
| | `e2e` (the required status) | — | **passes at once** (notice only) | the suite's result | the suite's result |
| | `publish` → `verify deploy` | runs (`:staging`) | — | — | tag: `:prod`, only if e2e passed |
| `e2e.yml` (new) | `e2e shard 1/4…4/4`, `e2e` | — | — | runs | called by `release.yml` (`promote` needs it) and by `ci.yml` on a tag |
| `release.yml` | `plan` → `e2e` + `bdd` (web) → `promote` → `tag` → `verify prod` / `finish` (hands over) | — | — | it **is** the release run | `promote` needs `[plan, e2e, bdd]` |
| `release-finish.yml` | `bdd windows` / `bdd apple` → `start windows build` / `start apple build` → `follow, publish, record` | — | — | runs (follow only, or with `start`) | dispatched by `release.yml` after the promote; native BDD reports, it gates nothing (only a Microsoft Store submission needs a passed Windows BDD, run here on Store releases) |
| `bdd.yml` (reusable) | `web`, `windows`, `apple`, `android`, `summary` | — | — | runs (`platforms`, `suite`) | called by `release.yml` (web), `release-finish.yml` (windows, apple) and `apple-release.yml` on a store release |
| `flow-ci.yml` | `check` | push to `feat/flow` | — | runs | — |
| | `e2e-flow` (Playwright Flow spec + screenshots) | **— (was: every push to `feat/flow`)** | — | runs | — |
| `rust.yml` | `rust` (fmt, clippy, cargo test), `ink-wasm` | push (core paths) | runs | — | — |
| `mobile.yml` | `android`, `ios` (builds of the retired Capacitor wrapper) | `mobile-v*` tags only | PR (mobile paths) | runs | — (retired 2026-12-16) |
| `desktop.yml` | native Windows installer, Store package, draft release (Tauri bundles retired: `tauri=true` by hand only) | tags | — | runs | started by `release-finish.yml` after Windows BDD |
| `apple-release.yml` | `source` (pins the native commit) | — | — | runs | started by `release-finish.yml` after Apple BDD (store: after the promote, its own BDD) |
| | `checks` (calls `apple-checks.yml`: XCUITests, scroll test, Mac/iPad look shots; up to ~115 min) | — | — | if `run_ui_tests` | **store release (`submit=true`) only**; `build` needs it |
| | `build` (native archive + upload, self-hosted Mac) → `submit` | — | — | runs (after `checks` if it ran; skipped if it failed) | runs; on a store release only after `checks` passed |
| `apple-checks.yml` (new, reusable) | the slow Apple suites | — | — | via callers | called by `apple-release.yml` (here) and `apple-native.yml` (native track, dispatch only) |
| `site.yml` | build + container smoke test (seconds) | push (site paths) | PR (site paths) | runs | — |
| `publish.yml`, `store-submit.yml`, `microsoft-store.yml`, `mac-app-store.yml` | (no tests) | unchanged | | | |

Branch protection: the ruleset still requires `check`, `docker` and `e2e`. On pull requests `e2e` is now an instant pass with a
notice (the real suite runs on dispatch and on releases), so the ruleset needed no change. It can be dropped from the required
checks later; then the stub job can go too.

## Run the slow suites on demand

```sh
gh workflow run e2e.yml --ref <branch>                 # the Playwright suite (4 shards) on a branch
gh workflow run e2e.yml --ref main -f ref=<sha>        # ... on a given commit
gh workflow run ci.yml --ref <branch>                  # everything that tests: check, check (postgres), docker, e2e (publishes nothing)
gh workflow run flow-ci.yml --ref feat/flow            # Flow checks + the Flow Playwright spec and its screenshots
gh workflow run apple-release.yml --ref main -f version=1.5.99 -f native_ref=<sha> -f run_ui_tests=true -f upload=false   # Apple suites, no upload
gh run watch "$(gh run list --workflow e2e.yml --limit 1 --json databaseId -q '.[0].databaseId')"
```

`gh workflow run` uses the workflow file of the branch it runs on; a branch created before this change has no `e2e.yml` (merge
`main` first, or use `--ref main -f ref=<sha>`). Locally: `npm run test:e2e` (docs/QA.md).

## How the release gate works

1. `scripts/release.sh <PR>` waits for the PR's required checks (the fast ones; `e2e` passes at once), merges it and starts
   `release.yml` for the merge commit.
2. In the Release run, `plan` validates the version, then **`e2e`** (`e2e.yml`, called with `ref: <release sha>`) runs the full
   suite while main's CI is still building and publishing the image, and **`bdd`** the shared scenarios **on web only**
   (section BDD below). `promote` has `needs: [plan, e2e, bdd]`, and `tag`, `verify prod` and the hand-over to **Release
   results** (`release-finish.yml`: native BDD, then the app builds) all come after `promote`. Nothing native gates prod. A failed or cancelled e2e therefore
   leaves prod, the tags, the GitHub release and the app builds untouched. The merge itself is already on `main` (and on
   staging); fix forward and release again (the version was never tagged, so it can stay).
3. `scripts/release.sh` follows the run (`gh run watch --exit-status`), then prints every job's result, the gate jobs
   (`e2e / e2e shard N/4`, `e2e / e2e`, `bdd / …`) first. If the gate failed it says `RELEASE STOPPED`, points at
   `gh run view <id> --log-failed` and the `playwright-report-shard-*` artifacts, and exits non-zero. With `--no-watch` it
   only starts the run; the gate applies all the same.
4. Cost: the suite (~4–5 min) runs in parallel with the wait for main's CI, so tag-to-prod is ~8–10 min (docs/RELEASING.md,
   "How long until it's out"). Main's `check` runs as 2 shards and `check (postgres)` as 4, so the image is published in
   ~6–8 min after the merge instead of 12–20.
5. **Store release (`--store`)**: after `promote`/`tag`, Release results' `start apple build` dispatches `apple-release.yml` with `submit=true`. There
   `source` pins the native commit, `checks` (`apple-checks.yml`, `looks: true`) runs, and `build` has `needs: [source, checks]`
   with `if: !cancelled() && source succeeded && (checks succeeded || (checks skipped && not submit && not run_ui_tests))`, so
   a failed or cancelled `checks` skips `build` and `submit`: nothing reaches App Store Connect or App Review. **Release
   results** (`release-finish.yml`) reports the Apple row as failed. This adds up to ~115 min to the Apple leg of a store
   release; `release-finish.sh` follows builds for 300 min (`TIMEOUT_MIN`), which should still cover checks + build, but a
   slow submit could pass it (raise `TIMEOUT_MIN` if that happens). The web is already in prod by then (store builds start
   after `promote`).

## BDD (`.github/workflows/bdd.yml`)

The shared plain-English scenarios (`features/*.feature`, docs/testing/bdd.md) run on web, Windows, Mac, iPad and Android
from one reusable workflow, `bdd.yml` (`workflow_dispatch` and `workflow_call`; never on push or pull request; self-hosted
runners, except that `release.yml` can put its web gate on GitHub-hosted with `NV_RELEASE_GATES_HOSTED=true`). Only its `summary` job decides: a failed scenario, or a platform that produced no results, fails it; pending,
known gap, n/a and flaky (passed on retry) do not. One exception: the Windows job runs only on a manual BDD dispatch and on
a Microsoft Store release (`windows_in_release`; it takes over a real PC's screen, and the `notivelo-win-ui` label is added
by hand for approved sessions), and only while repository variable `NV_WIN_UI_RUNNER` is `true` (set it while a runner
carries that label, remove it with the label; unset, the job is skipped instead of waiting in the queue). When it is skipped, the
summary reports Windows as skipped, not tested, and does not fail for it (`scripts/ci/bdd-summary.sh`; check it with
`bash scripts/ci/bdd-summary-test.sh`). A Windows job that did run fails the summary as any other.

- **Prod gate (`release.yml`)**: job `bdd` next to `e2e` (both `needs: plan`), `platforms: web`, `web_ref` = the release
  commit, `ui_suites: false`. `promote` has `needs: [plan, e2e, bdd]`, so nothing is promoted or tagged unless both pass
  (~2 min, in parallel with e2e).
- **App BDD (`release-finish.yml`, after the promote): reports, doesn't gate** (Devon, 2026-12-17: Apple, Windows and
  Android tests never block a release). `bdd windows` / `bdd apple` (`bdd.yml` with that one platform, `native_ref` and
  `features_ref` = the plan's `native_sha`, own summary artifact) run only for the targets the plan builds, so a
  server-only release runs none. A failed BDD, or one whose platform runner never came, makes its bdd jobs red and
  `start windows build` / `start apple build` add a `⚠️` warning; the builds, TestFlight upload, installers and the
  GitHub release go ahead. One exception: a Microsoft Store submission is only made when the Windows BDD passed (the
  installers are built without it). The Windows job runs in a release only when a Store submission is planned (it needs a
  `notivelo-win-ui` runner and `NV_WIN_UI_RUNNER=true`; the installers then start after it; without the variable the job is
  skipped, the installers are built and the submission is not made); otherwise `bdd windows` is green with "skipped". A planned
  submission that the BDD blocks, or that fails, turns Release results red. `start windows build` reads the call's
  `windows_result` output, not just its success. The Apple build still starts after the Apple BDD (one Apple job at a time on the
  Mac), but `follow, publish, record` doesn't wait for it: it publishes once the Windows build is in, and a separate job,
  `Apple build results`, follows the Apple build to TestFlight afterwards (the release runner is a single runner, so
  `start apple build` can only run once `follow, publish, record` has let go of it). Prod never waits on any of this. Android (the Capacitor wrapper) is retired and not released.
- **Store release (`apple-release.yml`)**: job `bdd` (`platforms: apple`, same commit as `checks`) after `checks` (one Apple
  job at a time), when `submit` or `run_ui_tests`; `build` has `needs: [source, checks, bdd]` and runs on a store release
  only if both succeeded. On a store release Release results skips its own `bdd apple` and leaves the Apple BDD to this job.
- **Web driver**: `tests/bdd/web/steps.ts` + `runtime.ts`, config `playwright.bdd.config.ts`. Its server runs with
  `NODE_ENV=test` and `E2E_TEST_HOOKS=1`, which mount the test-only `POST /api/__test/bdd-fixture` (a fresh account with the
  sample data per scenario) and `GET /api/__test/bdd-page/:id` (counts from a page's doc), `server/bddFixture.ts`. They are
  never mounted in production: `testHooksEnabled()` needs both variables and `NODE_ENV !== 'production'`, is checked when the
  app is built and again on every request (tests/bdd-fixture.test.ts).
- **Not gated yet**: the fallback release (a `vX.Y.Z` tag pushed by hand) runs `e2e` in `ci.yml` but not BDD.

```sh
gh workflow run bdd.yml --ref main                                   # every platform, web from main, native from main's ref (web only is meaningful here)
gh workflow run bdd.yml --ref main -f platforms=web                   # web only
gh workflow run bdd.yml --ref rewrite/native                          # native apps from rewrite/native, web from main
gh workflow run bdd.yml --ref main -f platforms=web -f suite=smoke    # the @smoke scenarios only
```

`scripts/release.sh` lists the `e2e …` and `bdd …` jobs as the gate (a BDD platform the release does not build shows as
`skipped`, which is not a failure).
