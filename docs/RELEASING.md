# Releasing NoteApp

Images live at `ghcr.io/devswartz/noteapp`. The homelab pulls them itself (see `deploy/README.md`).

| Event | Image tags | Who runs it |
|---|---|---|
| Merge to `main` (CI `check` + `docker` pass) | `:staging`, `:sha-<7-char sha>` | staging (homelab timer) |
| **Release** workflow (`scripts/release.sh`) | `:vX.Y.Z`, `:prod` = the same digest as `:sha-<sha>` | prod (homelab timer) |
| Tag `vX.Y.Z` pushed by hand (fallback) | `:vX.Y.Z`, `:prod`, rebuilt by CI | prod |
| Tag `vX.Y.Z-rc.N` pushed by hand | `:vX.Y.Z-rc.N` only (never `:prod`) | nobody, unless pinned |

`GET /api/health` reports the git SHA the running image was built from.

## How a release works

One pull request per release, one command after it:

```sh
# 1. In the PR that ships the change (or the last of several already on main):
node scripts/release-prep.mjs patch      # or minor / major / 1.6.0
#    -> bumps package.json + package-lock.json, adds "## vX.Y.Z" to CHANGELOG.md (fill in its TODO,
#       or name an existing "## Unreleased" section; that section becomes the release notes)
git commit -am "Release vX.Y.Z" && git push

# 2. With the owner's OK to merge and release:
scripts/release.sh <PR number>            # ordinary release: web + whatever changed, native builds to TestFlight
scripts/release.sh <PR number> --store    # STORE release: also App Store (iOS + Mac) and Microsoft Store
```

`scripts/release.sh` waits for the PR's required checks (`check`, `docker`, `e2e`; on pull requests these are the fast
checks only, `e2e` passes at once), merges it (a normal merge: the ruleset applies, never `--admin`), starts the **Release**
workflow (`.github/workflows/release.yml`) for the merge commit and follows it. The Release run runs the full Playwright e2e
suite and the web BDD scenarios first and only promotes if both pass (native BDD runs after the promote, below); the script prints each job's result and says `RELEASE STOPPED` if the tests
failed. **Test policy** (what runs on push/PR, on demand and on releases): `docs/ci/test-policy.md`. `scripts/release.sh` with no PR releases `main`'s HEAD. Options: `--store`, `--targets
auto|all|none|web,windows,apple` (override the automatic choice), `--no-watch`.
Without the script: merge, then `gh workflow run release.yml -f store=false` (optional `-f sha=<commit> -f targets=...`).

### Targets: only what changed is built

Each target is decided on its own (`scripts/release-plan.mjs`; the plan is the first thing in the run summary):

| Target | Builds when, since what | Workflow | Ships |
|---|---|---|---|
| **web** | always promoted (the plan says whether `src/`, `server/`, `shared/` … changed) | release.yml `promote` | prod image |
| **windows** | `apps/windows/` or `crates/` of the native source changed since the native commit the last Windows build shipped (tag `native-windows-vX.Y.Z`); or `desktop.yml` on main | `desktop.yml` | native Windows installer (x64, arm64) + portable, `latest.json` (auto-update). The Tauri macOS/Windows wrapper bundles are retired (only with `-f tauri=true` by hand) |
| **apple** | `apps/apple/` or `crates/` of the native source since tag `native-apple-vX.Y.Z`; or `apple-release.yml` on main | `apple-release.yml` | native iPhone/iPad + Mac to TestFlight at the release version |
| ~~android~~ | **retired** (Devon, 2026-12-16): the Capacitor web wrapper (`mobile.yml`) is no longer released; the native Android app replaces it. The plan always says `android: false` (a `--targets android` only warns) | — | — (the last `Notivelo.apk` is carried over from the previous Latest release) |

- The **native source** is `rewrite/native` (repository variable `NATIVE_REF`) until it is merged into `main`, then the
  release commit itself. The plan pins its commit (`native_sha`) and every native build of the release uses exactly that
  commit; when a build succeeds, **Release results** records it as the tag `native-<target>-vX.Y.Z`, so the next release compares exactly.
  A target without such a tag yet: Apple builds; Windows falls back to "native commits since the previous
  release's date".
- `crates/` changes count for every native target.
- Web UI changes (`src/`) never rebuild an app: the native apps don't contain the web UI, and the web-wrapper apps (Tauri
  macOS/Windows bundles, the Capacitor Android app) are retired (Devon, 2026-12-16).
- A **server-only** fix only promotes the image: no Windows or Apple build and no native BDD, and the GitHub release is published at once
  (not "Latest", so downloads don't change). An **Apple-only** change builds TestFlight only; a **Windows-only** change builds
  Windows only.
- `--targets` overrides the choice (`all`, `none`, or a list). Web is promoted either way.

### Store releases

A release run with `--store` (`release.yml` input `store: true`) is a STORE release. The owner decides which releases are
store releases (every few days, or for an important fix). On a store release:

- **App Store (iOS + Mac)**: `apple-release.yml` uploads the native builds and then submits both versions for review
  (`store-submit.yml`), released automatically after approval. See `docs/STORE_RELEASES.md`.
- **Microsoft Store**: `desktop.yml` builds the Store MSIX and `microsoft-store.yml` makes the submission and **commits** it
  (sends it to certification), following it to PreProcessing. **Only after the Windows BDD passed**: when Windows builds,
  **Release results** runs `bdd windows` (the app's UI scenarios) first. That needs an online runner labelled
  `notivelo-win-ui` in a logged-in, unlocked session (`docs/ci/self-hosted-main.md`), and it takes over that PC's screen;
  add the label before the release. Without one the job stays queued, and so do the Windows installers, until a runner
  takes it or GitHub cancels it (24 hours). If the BDD does not pass, or the submission fails or never runs, the installers
  are still built but **Release results fails** and its Microsoft Store row says `❌ not submitted`. To recover: fix the
  cause, then re-run the failed jobs of that run (this repeats the BDD and builds the installers again), or, if only the
  submission itself failed, the failed jobs of the Desktop run first.
- **What's New** for each store is every CHANGELOG section since that store's last submission (tag `store-<target>-vX.Y.Z`),
  combined (same headings merged, duplicates dropped) and cut to the store's limit (App Store 4000, Microsoft Store 1500
  characters; `scripts/store-whats-new.mjs --since`). A `## vX.Y.Z` section in `docs/store/whats-new.md` wins when there is one.
- A store target that didn't change in this release is still built and submitted if it changed since its last store
  submission (so the store catches up with TestFlight / the website); unchanged since then: not submitted.
- When a submission succeeds, **Release results** records `store-<target>-vX.Y.Z`.

Ordinary releases never submit to any store. A Microsoft Store draft without committing it (prepare-only) is still possible
by hand: `microsoft-store.yml` with `action=prepare-draft` and `commit=false` (`docs/store/windows-store-updates.md`).

### The Release workflow, step by step

**The prod path** is only the web/server gates. Nothing native (no Mac, Windows or Android runner) is on it, so prod never
waits for one; those run after the promote, in **Release results**.

1. **plan**: reads the version from `package.json` at the commit, refuses if `vX.Y.Z` already exists on another commit
   or `CHANGELOG.md` has no finished `## vX.Y.Z` section, and decides the targets (above). Last, it creates the branch
   `release-hold/vX.Y.Z` on the release commit, so that the tag can still be created later (below).
2. **e2e** and **bdd** (the release gates, in parallel): the Playwright suite (`e2e.yml`, four shards) and the shared BDD
   scenarios on **web only** (`bdd.yml`, `platforms: web`), both on the release commit, in parallel with the wait below.
   Nothing after them runs unless both pass (`docs/ci/test-policy.md`).
3. **promote**: waits for `main`'s CI to publish `:sha-<sha>` (so it can be started right after the merge), creates the
   annotated git tag `vX.Y.Z` (REST API, `scripts/ci/release-tag.sh`), and only then copies the image tag to `:vX.Y.Z` and
   `:prod` in the registry (`crane tag`, same digest). Nothing is rebuilt: prod runs exactly the image staging ran. A tag
   that cannot be created fails the job **before prod moves**.
4. **GitHub release**: the release with the CHANGELOG section as notes: a **draft** when Windows builds (it uploads into
   it), otherwise published at once, not marked Latest. It keeps the five newest `release-hold/*` branches and deletes older
   ones. If it fails, prod is out and tagged: re-run the failed jobs.
5. **verify prod**: polls `https://app.notiveloapp.com/api/health` until it reports the commit.
6. **hand over**: starts **Release results** (`release-finish.yml`, run name "Release vX.Y.Z results") with the plan, so
   this run ends minutes after the promote and the next release isn't held up by native work.

**Release results** (`release-finish.yml`), after the promote:

1. **native BDD, per changed platform** (`bdd windows`, `bdd apple`; each its own `bdd.yml` call, in
   parallel): only for the targets the plan builds, so a **server-only release runs no native BDD at all**. `bdd windows`
   tests something only on a Store release (above); otherwise its Windows job is skipped. Not `bdd apple` on an Apple store
   release: `apple-release.yml` (`submit=true`) runs the Apple BDD itself against the commit it uploads and gates its build
   on it.
2. **start builds, per platform** (`start windows build`, `start apple build`): each waits only for its own BDD, then
   dispatches `desktop.yml` / `apple-release.yml` on the tag, pinned to the native commit (with the store inputs on a store
   release). The BDD reports, it gates nothing (`docs/ci/test-policy.md`), except the Microsoft Store submission above.
3. **follow, publish, record** (`scripts/release-finish.sh`) follows the builds for up to 5 hours; once the installers are in, copies its downloads to
   **https://downloads.notiveloapp.com** and then **publishes the release as Latest** (files the release lacks, such as `Notivelo.apk` on a Windows-only release, are copied over from the previous
   Latest release first, so downloads and the updater always see a full set); records the `native-*`/`store-*` tags; and adds
   a **results table** to the summary: web, Windows installer + portable, desktop auto-update, Microsoft Store, TestFlight iOS
   and Mac, App Store iOS and Mac, GitHub release + downloads. It fails if a planned target failed.

The tag is created with `GITHUB_TOKEN` (REST API, not `git push`), which starts **no** tag-triggered workflow: no second CI run, no
duplicate app builds. Builds can be started later by hand on the tag:
`gh workflow run desktop.yml --ref vX.Y.Z -f native_ref=<sha>`, `gh workflow run apple-release.yml --ref vX.Y.Z`
(store: `-f submit=true -f since=vA.B.C`). A build started by hand does not record
`native-*` tags (create one with `gh api -X POST repos/{owner}/{repo}/git/refs -f ref=refs/tags/native-apple-vX.Y.Z -f sha=<native sha>`
if the next plan should compare against it).

### The tag step failed with 403, or the push was refused

`GITHUB_TOKEN` can never hold the Workflows permission, and GitHub limits what it may tag without it:

- A `git push` from the shallow checkout re-sends the commit's tree and is refused ("refusing to allow a GitHub App to
  create or update workflow ... without workflows permission"). That is why the tag is created through the API.
- **The API needs the permission too** (403 "Resource not accessible by integration", with `contents: write` granted) when
  no branch head in the repository has the release commit's `.github/workflows`. This happens when a pull request that
  changes a workflow is merged while the release runs (v1.5.118). Job *plan* prevents it with the branch
  `release-hold/vX.Y.Z`, which keeps those files on a branch head.

If the step **Push git tag** of job *promote* still fails this way (the branch could not be created because the commit's
workflows had already left every branch head, or somebody deleted it), the run is red and **prod is unchanged**: nothing
was promoted, and no native build was started. Create the branch with your own login, then re-run the failed jobs, which
tags, promotes and goes on:

```sh
git fetch origin main
git push origin <release sha>:refs/heads/release-hold/vX.Y.Z     # starts no release, build or deploy
gh run rerun <Release run id> --failed                           # within 7 days (the release notes artifact)
```

**Do not just push the missing `vX.Y.Z` tag yourself**: a tag pushed with your own login starts the tag workflows (CI
rebuilds and deploys `:prod`, `desktop.yml` builds and drafts a Microsoft Store submission).

If a GitHub App or PAT is ever used to create the tag instead, it needs Workflows: Read & write, and its tags start those
workflows too.

### Expected time per target

From the merge (`scripts/release.sh` starts the Release run right after it, while main's CI is still building the image).

**Tag-to-prod** is the longer of the two parallel legs, plus the promote and the homelab's pickup:

| Leg | Before (Dec 2026) | Now |
|---|---|---|
| main's CI until `:sha-<short>` is published | 12–20 min: `check (postgres)` ran the whole vitest suite in one job (15–18 min), `publish` waited for it | ~6–8 min: `check` in 2 shards, `check (postgres)` in 4 shards (one status each), then `publish` (~1 min) |
| release gates | e2e ~4–5 min ∥ web BDD ~2 min ∥ **native BDD when a native target changed: Windows ~11, Android ~10–16, Apple 25–40+ min** | e2e ~4–5 min ∥ web BDD ~2 min. Native BDD is no longer a gate for prod |
| promote + homelab pickup | <1 + ≤1 min | <1 + ≤1 min |
| **Tag-to-prod** | **~17–22 min server-only; 35–60 min when Apple changed** (v1.5.98–v1.5.101) | **~8–10 min, whatever changed** |

Native targets, after the promote (Release results run):

| Target | Time | Measured on |
|---|---|---|
| Web / server (prod) | ~8–10 min (above) | v1.5.98–v1.5.101 job timings, minus the moved/sharded jobs |
| Native BDD (before each build) | Windows ~11 min, Apple ~25–40 min (skipped on server-only releases) | Release v1.5.101 |
| Windows (installer, portable, auto-update) | ~15 min after the start (native installer ~14, draft ~1) | desktop.yml v1.5.32 |
| Microsoft Store (store releases) | +~15 min for the Store package, then the commit reaches PreProcessing in minutes; certification hours to 3 days | desktop.yml / microsoft-store.yml |
| Apple TestFlight (iOS + Mac) | ~30–55 min (Mac queue, core build, two archives) | apple-native.yml TestFlight runs, 2026-12-08, then on a hosted Mac; now the self-hosted Mac (`notivelo-mac`, `xcode-26`), not re-measured |
| App Store (store releases) | + Apple's build processing (10–30 min), then submitted; review usually within 1–2 days, released on approval | store-submit.yml |
| Downloads host + website | ~1–3 min after Windows finished (copy to R2, then published as Latest) | — |

A web-only release is in prod in ~8–10 minutes, and so is the web part of every other release. Windows installers follow
~25–30 minutes after the merge (promote, Windows BDD, build); TestFlight ~60–100 minutes (Apple BDD, then the build).

### Website downloads

Installers and the updater feed live on our own download host, **https://downloads.notiveloapp.com** (Cloudflare R2
bucket `notivelo-downloads`; layout, credentials and the move away from GitHub Releases in `docs/DOWNLOADS.md`).
**Release results** copies a release there (`scripts/publish-downloads.sh`: every file under `releases/vX.Y.Z/`, the
newest installers under stable names in `latest/`, `latest/version.json`, and `latest/latest.json` last), checks that the
public `latest/latest.json` answers the new version, and only then publishes the GitHub release as Latest; its log says
`RELEASE PUBLISHED: vX.Y.Z is Latest`. If the copy fails (or `DOWNLOADS_*` isn't set), the release stays a draft and the
results row says `NOT published: downloads host ...`: fix it and re-run Release results. The website's download page links
to `latest/` directly, and `notiveloapp.com/download/<file>` redirects there, so the homelab's `sync-downloads.sh` mirror
is no longer needed. Releases without installers are never Latest, so they don't change the downloads.

Re-running: the workflow can be run again for the same commit (an existing tag on that commit is fine; the image is
re-promoted). A release whose `promote` failed did not move prod, but may have left the git tag `vX.Y.Z` (made just
before the image tags move). A re-run for the same commit accepts it; to release another commit, bump the version.

### Fallback: tag by hand
The old way still works and is the fallback if the Release workflow can't run:
```sh
git fetch origin main
git tag -a v1.2.3 -m "v1.2.3" <sha>    # usually origin/main
git push origin v1.2.3
```
CI then rebuilds the image for the tag and runs the e2e suite (`docker` ∥ `e2e` -> `publish` -> `verify deploy`) and the tag-triggered workflows run
(`desktop.yml`: the native installers + an uncommitted Microsoft Store draft; `mobile.yml` no longer builds on release tags). Apple builds, store submissions,
publishing and the `native-*` records are NOT done on this path: start `apple-release.yml` by hand and publish the draft.

### Staging
Merge a PR into `main`. CI publishes `:staging`, and the homelab timer (`noteapp-update@staging.timer`) pulls it.
Check: `curl -s https://staging.notiveloapp.com/api/health`.

### Pull requests: what CI runs
`check` ∥ `check (postgres)` ∥ `docker`, and an `e2e` status that passes at once: the Playwright suite runs only on demand
(`gh workflow run e2e.yml --ref <branch>`) and on release runs (`docs/ci/test-policy.md`). A docs-only PR (only `docs/`,
`site/`, `deploy/` or Markdown outside the app's folders) skips the checks; skipped counts as passed for the required
checks. Rust, Mobile and the site have their own path-filtered workflows.

### After the release
- Prod: `curl -s https://app.notiveloapp.com/api/health` (the Release run's **verify prod** job does this).
  Faster than the timer: `sudo systemctl start noteapp-update@prod.service` on the homelab.
- The plan is in the Release run's summary; the results per target are in the **Release results** run it links to.
  Nothing needs publishing by hand: that run publishes the release when its installers are in.
- Store releases: App Review questions and rejections, and Microsoft Store certification failures, still need a person
  (`docs/STORE_RELEASES.md`, `docs/store/windows-store-updates.md`).

Versions follow semver: `vMAJOR.MINOR.PATCH`. Never re-push an existing tag.
The first release, with every one-time setup step, is walked through in `docs/LAUNCH_CHECKLIST.md`.

## App builds are locked to the production server
Release builds of the iPhone, Android and desktop apps always talk to
`https://app.notiveloapp.com` (`src/platform/serverUrl.ts`, `apps/desktop/src-tauri/src/config.rs`).
Only debug builds and internal builds have a hidden **Change server…**: mobile with the
Mobile workflow's **allow_server_switch** input (`MOBILE_ALLOW_SERVER_SWITCH=1`), desktop when
compiled with `NOTEAPP_ALLOW_SERVER_SWITCH=1`. Never ship an internal build to the stores.

Older versions let people pick a server and saved it. On its first start a release build
forgets that choice. If the saved server was production under one of its *old* host names,
the sign-in is kept; for any other server the app signs out. The old names are not in the
code: set the repository variable (or secret) **`LEGACY_PROD_HOSTS`** to a comma-separated list
of host names (no scheme or path) before building. The Mobile and Desktop workflows pass it to
the build (`VITE_LEGACY_PROD_HOSTS` for mobile, compiled into the desktop app). Empty means
nobody's sign-in is kept: everyone who upgrades signs in once. See `docs/DOMAIN_MOVE.md`.

## Roll back
On the homelab, pin the previous good tag for that environment:
```sh
cd /opt/noteapp/prod                       # or staging
sudoedit .env                              # NOTEAPP_TAG=v1.2.2  (staging: e.g. sha-abc1234)
docker compose pull && docker compose up -d
```
While a tag is pinned, the timer keeps the environment on it. To resume
tracking, set `NOTEAPP_TAG` back to `prod` / `staging` once the fix is released.

Rollback restores the code only. If the bad release ran a DB migration,
restore `/data` from the backup taken before it (see the homelab docs). New
migrations should stay backward compatible for one release so that a code
rollback alone is safe.

## Run the image locally
```sh
docker run --rm -p 3001:3001 -v noteapp-dev:/data \
  -e JWT_SECRET=dev-only -e PUBLIC_URL=http://localhost:3001 -e SEED_DEMO=1 \
  ghcr.io/devswartz/noteapp:staging
# open http://localhost:3001
```
Build it from source instead:
```sh
docker build --build-arg GIT_SHA=$(git rev-parse --short HEAD) -t noteapp:local .
docker run --rm -p 3001:3001 -v noteapp-dev:/data -e JWT_SECRET=dev-only noteapp:local
```
If the package is private, run `docker login ghcr.io` first with a token that has `read:packages`.
