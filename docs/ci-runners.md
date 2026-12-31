# Self-hosted Linux runners: disk and capacity

Written 2026-12-18 after the runner VM's disk grew from 55 GB to 195 GB in a day (4 → 12 runners) and filled the host
storage. Companion to docs/ci/self-hosted-main.md (labels, what runs where).

## What the jobs keep on a runner

All jobs use hard-coded self-hosted labels (`notivelo-linux`, or `notivelo-light` through repo variable `NV_LINUX_LABEL`).
There is no hosted fallback: with no free runner a job only **queues**. Pushes to main and tags are on these runners while
`NV_PUSH_CI_SELF_HOSTED=true`; delete that variable to send ci.yml and publish.yml back to GitHub-hosted.

| Workflow / job | Builds or caches | Left behind on the runner |
|---|---|---|
| ci.yml check-shards ×2 | `npm ci` (node_modules), setup-node npm cache (`~/.npm`), `npm run build` | workspace until the next checkout on that runner |
| ci.yml check-pg-shards ×6 | node_modules, **Postgres container** started by a step on the host's network (`scripts/ci/pg-test-db.sh`, anonymous data volume) | workspace; container and volume only when the job is killed (an `always()` step removes both) |
| ci.yml docker | buildx docker-container builder (gha cache on GitHub-hosted runners only, `--load` image `noteapp:ci-*`) | builder removed by setup-buildx post, image by an `always()` step; leaks only when a job is killed |
| publish.yml publish | buildx builder, gha cache on GitHub-hosted runners only, push (no `--load`) | builder, checkout |
| e2e.yml shards ×4 | node_modules, Playwright Chromium (`~/.cache/ms-playwright`, per version), `npm run build`, report artifact | workspace, old browser versions (unbounded across upgrades) |
| rust.yml rust, ink-wasm | rustup toolchain + `CARGO_HOME` in `_work/_nv-rust` (per runner), rust-cache, `target/` | **`target/` (GBs) until the next checkout**; registry and git caches grow without limit |
| site.yml | `docker build` on the local daemon (not buildx), smoke container, ghcr push | daemon build cache grows; tags/containers are removed in `always()` |
| desktop-linux.yml | ubuntu:22.04 job container, tauri `target/`, AppImage/deb | root-owned workspace (chowned back), `target/`, pulled image |
| mobile.yml android | node_modules, Gradle (`~/.gradle`, persistent by design), APK/AAB | `~/.gradle/caches` grows |
| flow-ci.yml ×2, bdd.yml web/android, apple-release source, store-*, microsoft-store, actions-storage-janitor | node_modules, Playwright (flow, bdd web), android SDK/AVD/cargo-ndk (bdd android) | workspace; bdd android AVD cache |
| release.yml, release-finish.yml | no Docker; `notivelo-release` runner | small |

Artifacts are uploaded to GitHub (not kept on the runner); the Actions cache is on GitHub too (janitor workflow caps it).

**Cleanup before this change:** only the ci `docker` image removal, site's container/tag removal and a few Apple/Windows
steps. Nothing cleaned `_work`, `/tmp`, `RUNNER_TEMP` (the runner clears it only at the next job start), Docker
volumes, the daemon build cache or dangling layers.

**Accumulates without limit:** each runner's last workspace (`target/` and node_modules, several GB × 12 runners); per-runner
`_nv-rust` (toolchain 0.5–1.5 GB, plus registry); orphaned Postgres volumes (6 per CI run); daemon build cache from site
builds; builders and containers of killed or cancelled jobs (PR runs are cancelled on every push); npm and Gradle caches;
old Playwright browsers; runner `_diag` logs and `_work/_tool`.

## Fix in this repo (CI only)

`.github/actions/runner-cleanup` is a node action whose **post step runs last** (it is registered right after checkout, and
post steps run in reverse order, so after rust-cache and setup-node have saved their caches). On self-hosted Linux it:

- empties the checkout (keeps `.git`) and `RUNNER_TEMP` (keeps the runner's own `_*` entries);
- Docker (one daemon shared by all runners of the host): removes leftovers **one by one, by id or name**, once they are too old to
  belong to a running job: unused anonymous volumes (the Postgres leak) after 10 min; stopped containers, killed builders, empty job
  networks, untagged images and CI's own images after 3 h; build cache older than 24 h beyond 8 GB. If the Docker disk is ≥ 70 %
  full, also the other unused images and more build cache. Details, and why it never runs `docker image prune`:
  docs/ci/runner-cleanup.md;
- npm's cache (`~/.npm/_cacache`) above 3 GB: deletes the oldest content files. Per-runner cargo registry/git above 4/2 GB: wiped.

It is a no-op on GitHub-hosted and Apple/Windows runners, never fails a job, and is used by ci (check, check-pg, docker),
publish, rust, site, e2e, flow-ci, bdd web, mobile android and desktop-linux. Fork guards are untouched. Not covered
(different checkout per job): bdd android.

## Runner-host recommendation (homelab)

- **Runner count: 8, not 12** (4 is too small, see below). The VM's 20 vCPU are the real limit: the test jobs are CPU-bound,
  so more runners mostly add queue-free but slower jobs, and disk.
- **Disk: hard cap, no growth.** Fix the VM disk at 128 GB (no thin-provision overcommit on the host pool; alert at 70 %).
  Budget: OS and tools 20 GB, Docker 25 GB, shared caches 15 GB, 8 runners × 8 GB work dir. Per runner, cap `_work` at
  8 GB: the job-completed hook below empties the workspace after every job.
- **Runner hook:** set `ACTIONS_RUNNER_HOOK_JOB_COMPLETED` in each runner's `.env` to a script that removes the job's
  `_work/<repo>/<repo>` contents and `_work/_temp`; it also covers jobs killed before post steps run.
- **Backstop (hourly, as the runner user), safe while jobs run:** `node <dir>/docker-sweep.cjs --ci-host`. It applies the rules above
  and goes harder by itself from 70 % disk use. Install `docker-sweep.cjs` and `host.cjs` from main's
  `.github/actions/runner-cleanup` in a directory of the host (Node 20 or newer), and copy them again when they change. Do not run
  them from a runner's `_work`: that holds whatever branch ran last. The same job may delete `/tmp/notivelo-e2e-ports-*` and `/tmp`
  files older than 2 days, and truncate `_diag` logs older than 3 days. Page when usage stays above 85 %.
- **Never in that job: `docker image prune` or `docker system prune`, at any filter.** They break the pulls and loads of running
  jobs ("lease does not exist"; an earlier version of this page recommended them). "No job is running" is no safe condition either:
  the next job can start pulling a second later.
- **Disk still too full after a sweep (by hand):** stop the runner services, wait until no `Runner.Worker` process is left, then
  `docker system prune -af --volumes` and delete `_work/*/*` and `_work/_temp/*`; start the runners again.

## Are 4 runners enough?

No. Per push to main or per pull request the jobs that need a Linux runner at once are: `changes` (first), then 2 check shards
+ 6 check-pg shards + 1 docker = **9 in parallel** (12 with rust, ink-wasm and site when a PR touches them), then `check`,
`check-pg` (seconds), `publish`, and `verify deploy` (holds a runner, polling up to 25 min). On 4 runners one run is about
three waves, 20–25 min, and a second PR or a push waits behind it. Main's `docker` job (publish needs its image) is one of nine
queued jobs, so release's promote waits for it. With 8 runners one run fits in about two waves and a second pull request still
shares the pool; 12 runners give no more speed on 20 vCPU. When no self-hosted runner is free, a job only queues; none falls
back to GitHub-hosted (the exceptions are the explicit switches: `NV_PUSH_CI_SELF_HOSTED`, `NV_RELEASE_GATES_HOSTED`,
`NV_RELEASE_HOSTED`).
