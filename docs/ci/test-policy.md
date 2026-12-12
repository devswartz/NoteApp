# CI test policy (`main`): slow suites run on demand or on releases only

Decision (Devon, 2026-12-12): *"Tests should only run on demand or on full releases - I want to keep development cycles fast."*

Then: **TestFlight is the dev-testing loop and must stay fast**, so a TestFlight upload is never gated on the slow suites
(the native track's `[testflight]` runs are build + unit tests + upload only).

This page covers `main` (today's shipping web/server app and its release flow). The native track (`rewrite/native`) has its
own version of this page with the same rule.

- **Ordinary pushes and pull requests** run only the fast checks: build, typecheck, the vitest unit/API suite (SQLite and
  Postgres), the i18n and licence lint, the Docker image build, and the per-area workflows (Rust, Mobile, Site) as before.
- **Slow suites** (the Playwright e2e suite in `tests/e2e/`; the Flow screenshot spec) run **only**
  1. **on demand** (`workflow_dispatch`, see below), or
  2. **on a release run**: `release.yml` (what `scripts/release.sh` starts) runs the full e2e suite for the release commit,
     and its `promote` job `needs:` it. A failed suite stops the release before anything is tagged, promoted or built. The
     fallback release (a `vX.Y.Z` tag pushed by hand) runs it too: `ci.yml`'s `publish` needs it on tags.
  3. **on a store release** (`scripts/release.sh --store` → `release.yml` `store=true` → `apple-release.yml` `submit=true`):
     `apple-release.yml` runs the slow Apple suites (`checks`, the reusable `apple-checks.yml`: XCUITests incl. the scroll
     test, Mac/iPad look shots, against the release's native commit) and its `build` (archive, upload, then `submit`) needs
     them. A failure uploads and submits nothing. The Windows Store MSIX (`desktop.yml` `windows-store`) has no UI-test gate
     yet: the FlaUI suite lives in `windows.yml` on the native track (follow-up: make it reusable like `apple-checks.yml`).
- The only desktop/mobile UI-test suite on `main` is `apple-checks.yml` (shared with the native track's `apple-native.yml`,
  which runs it on dispatch only), used as the store-release gate above. The app builds in `desktop.yml`, `mobile.yml` and
  `apple-release.yml` keep their triggers.
- Self-hosted runners: none of `main`'s workflows runs on a self-hosted Windows runner. The only non-GitHub-hosted label is
  `xcode-27` in `apple-release.yml` and the `apple-checks.yml` it calls, which only run on `workflow_dispatch` /
  `workflow_call` (never on pull requests, so never on fork code).
  Nothing uses `pull_request_target`. Any future self-hosted job must keep the guard used on the native track: self-hosted only
  for `push`, `workflow_dispatch` and pull requests whose `head.repo.full_name == github.repository`.

## Per workflow and job

| Workflow | Job | push to `main` | pull request | `workflow_dispatch` | release run |
|---|---|---|---|---|---|
| `ci.yml` | `changes` | runs | runs | runs | (tag push) runs |
| | `check` (typecheck, licences, i18n, vitest, build) | runs | runs (skipped if docs-only) | runs | skipped on a tag (main ran it) |
| | `check (postgres)` (vitest on Postgres + cutover rehearsal) | runs | runs (skipped if docs-only) | runs | skipped on a tag |
| | `docker` (image build, no push) | runs | runs (skipped if docs-only) | runs | runs on a tag |
| | `e2e suite` (calls `e2e.yml`) | — | **— (was: 4 shards on every PR)** | runs | runs on a tag; `publish` needs it |
| | `e2e` (the required status) | — | **passes at once** (notice only) | the suite's result | the suite's result |
| | `publish` → `verify deploy` | runs (`:staging`) | — | — | tag: `:prod`, only if e2e passed |
| `e2e.yml` (new) | `e2e shard 1/4…4/4`, `e2e` | — | — | runs | called by `release.yml` (`promote` needs it) and by `ci.yml` on a tag |
| `release.yml` | `plan` → `e2e` → `promote` → `tag` → `start builds` / `verify prod` → `finish` | — | — | it **is** the release run | `e2e` is new; `promote` needs `[plan, e2e]` |
| `flow-ci.yml` | `check` | push to `feat/flow` | — | runs | — |
| | `e2e-flow` (Playwright Flow spec + screenshots) | **— (was: every push to `feat/flow`)** | — | runs | — |
| `rust.yml` | `rust` (fmt, clippy, cargo test), `ink-wasm` | push (core paths) | runs | — | — |
| `mobile.yml` | `android`, `ios` (builds) | tags | PR (mobile paths) | runs | started by `release.yml` |
| `desktop.yml` | builds, installers, Store package | tags | — | runs | started by `release.yml` |
| `apple-release.yml` | `source` (pins the native commit) | — | — | runs | started by `release.yml` |
| | `checks` (calls `apple-checks.yml`: XCUITests, scroll test, Mac/iPad look shots; up to ~115 min) | — | — | if `run_ui_tests` | **store release (`submit=true`) only**; `build` needs it |
| | `build` (native archive + upload, `xcode-27`) → `submit` | — | — | runs (after `checks` if it ran; skipped if it failed) | runs; on a store release only after `checks` passed |
| `apple-checks.yml` (new, reusable) | the slow Apple suites | — | — | via callers | called by `apple-release.yml` (here) and `apple-native.yml` (native track, dispatch only) |
| `site.yml` | build + container smoke test (seconds) | push (site paths) | PR (site paths) | runs | — |
| `publish.yml`, `release-finish.yml`, `store-submit.yml`, `microsoft-store.yml`, `mac-app-store.yml` | (no tests) | unchanged | | | |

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
   suite while main's CI is still building and publishing the image. `promote` has `needs: [plan, e2e]`, and `tag`, `start
   builds`, `verify prod` and the hand-over to **Release results** all come after `promote`. A failed or cancelled e2e therefore
   leaves prod, the tags, the GitHub release and the app builds untouched. The merge itself is already on `main` (and on
   staging); fix forward and release again (the version was never tagged, so it can stay).
3. `scripts/release.sh` follows the run (`gh run watch --exit-status`), then prints every job's result, the gate jobs
   (`e2e / e2e shard N/4`, `e2e / e2e`, later `bdd …`) first. If the gate failed it says `RELEASE STOPPED`, points at
   `gh run view <id> --log-failed` and the `playwright-report-shard-*` artifacts, and exits non-zero. With `--no-watch` it
   only starts the run; the gate applies all the same.
4. Cost: the suite (~4–5 min) runs in parallel with the wait for main's CI (~3.5 min), so a release takes about 1–2 minutes
   longer to reach prod than before.
5. **Store release (`--store`)**: after `promote`/`tag`, `start builds` dispatches `apple-release.yml` with `submit=true`. There
   `source` pins the native commit, `checks` (`apple-checks.yml`, `looks: true`) runs, and `build` has `needs: [source, checks]`
   with `if: !cancelled() && source succeeded && (checks succeeded || (checks skipped && not submit && not run_ui_tests))`, so
   a failed or cancelled `checks` skips `build` and `submit`: nothing reaches App Store Connect or App Review. **Release
   results** (`release-finish.yml`) reports the Apple row as failed. This adds up to ~115 min to the Apple leg of a store
   release; `release-finish.sh` follows builds for 300 min (`TIMEOUT_MIN`), which should still cover checks + build, but a
   slow submit could pass it (raise `TIMEOUT_MIN` if that happens). The web is already in prod by then (store builds start
   after `promote`).

## Hook for BDD (`.github/workflows/bdd.yml`)

A reusable `bdd.yml` (`on: workflow_call`, input `ref`) is planned. Comments marked `FUTURE (BDD)` show where it goes:

- `release.yml`: a `bdd` job next to `e2e` (`needs: plan`, `uses: ./.github/workflows/bdd.yml`, `with: ref: ${{ needs.plan.outputs.sha }}`),
  and `promote`'s `needs: [plan, e2e, bdd]`.
- `ci.yml`: a `bdd` job next to `e2e-suite` (same `if:`: dispatch or tag), and on tags `publish` requires its success.
- `apple-release.yml`: a `bdd` job next to `checks` (`platforms: apple`, same `if:`), and `build`'s `needs: [source, checks, bdd]`.

`release.yml` calls `e2e.yml` and `bdd.yml` as two separate jobs; `bdd.yml`'s `ui_suites` input (the platforms' own slow suites
in the same job) is optional and only meant for dispatch (docs/testing/bdd.md §12 on the native track).

`scripts/release.sh` already lists jobs named `bdd…` with the gate.
