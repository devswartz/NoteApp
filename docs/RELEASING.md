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
#    App Store release too? Add "## vX.Y.Z" to docs/store/whats-new.md (docs/STORE_RELEASES.md).
git commit -am "Release vX.Y.Z" && git push

# 2. With the owner's OK to merge and release:
scripts/release.sh <PR number>
```

`scripts/release.sh` waits for the PR's required checks (`check`, `docker`, `e2e`), merges it (a normal merge: the
ruleset applies, never `--admin`), starts the **Release** workflow (`.github/workflows/release.yml`) for the merge commit
and follows it. `scripts/release.sh` with no PR releases `main`'s HEAD; `--apps all|none` overrides the app selection.
Without the script: merge, then `gh workflow run release.yml` (on `main`; optional `-f sha=<commit> -f apps=auto|all|none`).

The Release workflow:
1. **plan**: reads the version from `package.json` at the commit, refuses if `vX.Y.Z` already exists on another commit
   or `CHANGELOG.md` has no finished `## vX.Y.Z` section, and works out which apps changed since the previous release
   tag (`scripts/release-plan.mjs`, rules in its header). Web UI changes (`src/`, `shared/`, `public/`, ...) count for
   the apps, because they bundle the web app; server, docs and CI changes don't. A version-only `package.json` change
   doesn't.
2. **promote**: waits for `main`'s CI to publish `:sha-<sha>` (so it can be started right after the merge), then
   copies that tag to `:vX.Y.Z` and `:prod` in the registry (`crane tag`, same digest). Nothing is rebuilt or
   re-tested: prod runs exactly the image staging ran.
3. **tag and release**: pushes the annotated git tag and creates the GitHub release with the CHANGELOG section as notes.
   - With a Desktop build: a **draft**; Desktop uploads the installers and `latest.json` into it. **Publish it** once
     the builds are in (as before): publishing makes it *Latest*, which the desktop updater
     (`releases/latest/download/latest.json`), the README links and the site's download mirror follow.
   - Without: a published release that is **not** marked Latest, so the updater and downloads stay on the last app release.
4. **start app builds**: runs Desktop, Mobile (TestFlight), Mac App Store and Store submit on the tag
   (`workflow_dispatch --ref vX.Y.Z`), only those whose code changed. Store submit still submits only when
   `docs/store/whats-new.md` has a section for the tag, and only for the platforms built.
5. **verify prod**: polls `https://app.notiveloapp.com/api/health` until it reports the commit (informational; prod is
   already released once `promote` is done).

The tag is pushed with `GITHUB_TOKEN`, which starts **no** tag-triggered workflow: no second CI run, no
duplicate app builds. App builds can be started later by hand on the tag:
`gh workflow run desktop.yml --ref vX.Y.Z` (Mobile: `-f testflight=true`; Store submit: `-f tag=vX.Y.Z -f platforms=both`).
If a release used `--apps none` while app code changed, the next `auto` release won't see that change (it compares with
the previous tag): use `--apps all` then.

Timing (measured on v1.5.15–v1.5.17, old flow): feature PR CI ~5 min, release PR CI ~5 min, main CI ~5 min, then the
tag run waited for main's run (~5 min) before rebuilding, publishing and waiting for the homelab (1–5 min): **~21 min
from merging the change to prod, ~25 min from opening its PR**, plus the human gaps between steps. New flow: PR CI
~3 min, merge, main CI ~3.5 min (check + publish `:staging`), promote <1 min, homelab pickup ≤1 min with a 1-minute
timer: **~5–6 min from merge to prod, ~10 min from opening the PR.**

Re-running: the workflow can be run again for the same commit (an existing tag on that commit is fine; the image is
re-promoted). A release whose `promote` failed left nothing behind.

### Fallback: tag by hand
The old way still works and is the fallback if the Release workflow can't run:
```sh
git fetch origin main
git tag -a v1.2.3 -m "v1.2.3" <sha>    # usually origin/main
git push origin v1.2.3
```
CI then rebuilds the image for the tag (`docker` -> `publish` -> `verify deploy`) and every app workflow runs, as before.

### Staging
Merge a PR into `main`. CI publishes `:staging`, and the homelab timer (`noteapp-update@staging.timer`) pulls it.
Check: `curl -s https://staging.notiveloapp.com/api/health`.

### Pull requests: what CI runs
`check` ∥ `docker` ∥ `e2e` (four Playwright shards). A docs-only PR (only `docs/`, `site/`, `deploy/` or Markdown
outside the app's folders) skips all three; skipped counts as passed for the required checks. Rust, Mobile and the
site have their own path-filtered workflows.

### After the release
- Prod: `curl -s https://app.notiveloapp.com/api/health` (the Release run's **verify prod** job does this).
  Faster than the timer: `sudo systemctl start noteapp-update@prod.service` on the homelab.
- Desktop: review the draft release and **publish** it (only when the release built Desktop).
- App Store (iOS and macOS): with a `## vX.Y.Z` section in `docs/store/whats-new.md`, **Store submit** submits the
  built platforms for review; they release automatically once Apple approves. See `docs/STORE_RELEASES.md`.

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
