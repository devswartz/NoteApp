# Private flip: go / no-go (devswartz/NoteApp)

Compiled 2026-12-15 from the audits and the live repo state (read-only; nothing was changed, dispatched or cancelled).
**Re-checked 2026-12-16 (about 01:00 UTC)** against the live repo, the downloads host and new CI runs; see "Update
2026-12-16". **Updated again 2026-12-17** (morning and afternoon), **2026-12-22** and **2026-12-26**: see the updates right below; the newest update wins.
Target: `devswartz/NoteApp` private by 2026-12-24 (was 2026-12-22), GitHub Actions at $0, every CI job on self-hosted runners (homelab
the Linux runner VM, the build Mac, the Windows runner PC). Xcode Cloud free tier is the fallback. Prod is on v1.5.93.

Sources (short names used in the Evidence column):

| Short | File |
|---|---|
| audit-A | `docs/ci/private-audit-a.md` (branch `ci/private-audit-a`) |
| audit-B | `docs/ci/private-audit-b.md` (`ci/private-audit-b`) |
| facts | `docs/ci/private-flip-facts.md` (`ci/private-flip-facts`) |
| consumers | `docs/ci/releases-consumers.md` (`ci/releases-consumers`) |
| sh-main | `docs/ci/self-hosted-main.md` (`ci/self-hosted`) |
| sh-rewrite | `docs/ci/self-hosted-rewrite.md` (`rewrite/ci-self-hosted`) |
| inventory | `docs/ci/self-hosted-inventory.md` (`ci/inventory`) |
| DOWNLOADS | `docs/DOWNLOADS.md` (PR #334, branch `downloads-host`, merged 2026-12-15 15:16 UTC) |

Status key: OK, BREAKS→fix in place (a fix exists on a branch or is done), BREAKS→fix needed, ACCEPTED, UNKNOWN,
PENDING-VERIFY.

## Update 2026-12-26: release gates self-hosted, Windows UI jobs gated; still NO-GO

**Verdict: NO-GO until Devon's items below are closed.** With the repository variables as they are now, no workflow path on `main` or `rewrite/native` asks for a
GitHub-hosted runner any more, apart from the spike-branch jobs listed under 2026-12-22. The repository is still public;
nobody flips it without Devon's explicit OK.

### What changed

| # (12-22) | Blocker | Now |
|---|---|---|
| 1 | Release gates on GitHub-hosted runners | **Done, one real release still to prove it.** `NV_RELEASE_GATES_HOSTED=false` since 2026-12-26 14:13 UTC. The gates (e2e, 4 shards and summary; bdd web and summary) run on the `NV_LINUX_LABEL` runners (`notivelo-light`, 4 online). The 8 offline light runners were **not** brought back and stay off. |
| 2 | `apple-artifacts` reads this repo without a token | **Open (Devon).** The built-in `GITHUB_TOKEN` cannot do it: both readers are workflows of another repository (`devswartz/apple-artifacts`), and a workflow's own token only reaches its own repository. See "The read token" below. |
| 3 | Billing not verified | Open (Devon), unchanged. |
| 4 | Soak of the downloads bridge | 11 days on 2026-12-26; the 2-week mark is 2026-12-29. Devon decides. |
| 5 | Explicit OK to flip | Open (Devon). |
| new | Jobs that ask for the label `notivelo-win-ui`, which no runner has, would wait in the queue | **Fixed in the workflows** (no runner setup changed): they need repository variable `NV_WIN_UI_RUNNER=true` and are skipped without it. main: `bdd.yml` `windows`. rewrite/native: `bdd.yml` `windows`, `windows.yml` `windows-uitest` and `windows-store-shots`, `store-screenshots.yml` `windows`. |

### Gate dry run on the self-hosted runners

`release.yml` run 51954666002 (`dry_run=true`, `targets=none`, `main` at `72388d58`, dispatched 13:30 UTC with the variable
at `false`): **green**. Every job ran self-hosted; nothing was tagged, promoted or released.

| Job | Waited for a runner | Ran |
|---|---|---|
| plan (release runner) | 3 s | 17 s |
| bdd web | 3m24s | 12m38s |
| bdd summary | 2m01s | 22 s |
| e2e shard 1/4 | 13m29s | 4m32s |
| e2e shard 2/4 | 6m15s | 3m34s |
| e2e shard 3/4 | 16m12s | 5m16s |
| e2e shard 4/4 | 9m51s | 3m37s |
| e2e (the one-line summary job) | 11m01s | 4 s |
| promote check, verify prod (release runner) | 1–2 s | 10 s, 5 s |

Dispatch to end: **33m13s** (hosted gates: about 7m30s for a dry run, 8–10 min for a release). No shard failed and none
needed a retry. The tests themselves are as fast as on 2026-12-17 or faster (shards 3m34s–5m16s; hosted 4m17s); the time
goes to **waiting**: all four light runners were busy with pull-request CI for the whole run, so the nine gate jobs were
handed out one at a time, and bdd web ran slowly beside them (12m38s; 2m43s on a quiet host on 2026-12-17).

What this means for releases: with four light runners a web release takes about 10 minutes when the runners are idle and
30 minutes or more when pull requests are running. That is the price of $0. Ways to shorten it, none of them done here:
more light runners (Devon's decision of 2026-12-24 keeps the 8 offline ones off), or fewer pull-request jobs at once.

If a release fails in the gates because of the runners and cannot wait: `gh variable set NV_RELEASE_GATES_HOSTED --body true`
puts the gates back on GitHub-hosted runners (billed minutes once the repository is private), then re-run the failed jobs.

**Not yet proven:** a real release with the gates self-hosted. `main` had no unreleased change on 2026-12-26 (its head was
the `v1.5.123` tag), so none was made for this; the next web release is the proof.

### The read token (blocker 2)

Two workflows in the private repository `apple-artifacts` read this repository:

| Workflow | What it reads here | How today |
|---|---|---|
| `notivelo-core.yml` (every 30 min and on demand) | `git fetch` of a branch, tag or commit | secret `NOTEAPP_READ_TOKEN` if set, else anonymously. The secret is not set (that repository has no secrets), so it works only while this repository is public |
| `notivelo-shot.yml` (by hand) | lists the `notivelo-mac-release` artifacts and downloads one | `apple-artifacts`' own `GITHUB_TOKEN`, which has no access here once this repository is private |

`permissions:` in a workflow only narrows what its token may do in its own repository; it cannot add another repository.
So a token made by Devon is needed (or a GitHub App, which is more setup for the same result):

- Type: fine-grained personal access token, resource owner `devswartz`.
- Repository access: **Only select repositories** → `NoteApp` (not "Public repositories", which stops working at the flip).
- Repository permissions: **Contents: Read-only** (the fetch) and **Actions: Read-only** (artifact list and download).
  Metadata: Read-only is added automatically. Nothing else, and no account permissions.
- Store it as Actions secret `NOTEAPP_READ_TOKEN` in `apple-artifacts`. Give it an expiry and note the date.
- `notivelo-core.yml` then uses it as it is. `notivelo-shot.yml` must be changed to use it for its two calls to this
  repository (the artifact list and `gh run download`); until then it fails after the flip. It is run by hand only.

Without the token, after the flip: the scheduled NotiveloCore package run fails every 30 minutes and Xcode Cloud builds
get no new core package. The release builds on the self-hosted Mac do not use it.

### Windows UI jobs

No runner has the label `notivelo-win-ui` (the Windows PCs are desktops in daily use). A job that asks for a label no
runner has waits in the queue until GitHub cancels it after 24 hours, and a Microsoft Store release would wait with it.
Each such job now also needs repository variable `NV_WIN_UI_RUNNER` to be `true`; unset (today) it is skipped:

- main `bdd.yml` `windows`: the summary says "skipped, not tested". On a Store release with Windows changes the installers
  are built, nothing is submitted to the Microsoft Store and Release results turns red for that row, as before for a
  Windows BDD that did not pass.
- rewrite/native: a skipped `windows-uitest` on a `store_package` run also skips `windows-store`.

To use them: give a runner in a logged-in, unlocked session the label, then `gh variable set NV_WIN_UI_RUNNER --body true`;
remove the variable with the label. No Windows UI job was dispatched for this change.

### Left for Devon

1. Create the read token and set `NOTEAPP_READ_TOKEN` in `apple-artifacts` (above), or decide that Xcode Cloud and the
   screenshot helper are not needed and switch those two workflows off.
2. Billing page: plan Free, no payment method or a $0 budget with stop-usage, no larger runners.
3. Soak: flip now or after 2026-12-29.
4. A Windows UI runner (label and `NV_WIN_UI_RUNNER=true`) before the next Microsoft Store submission of a Windows change.
5. The explicit OK to flip, after one real release has passed the self-hosted gates.

## Update 2026-12-22: audit of every job, NO-GO

**Verdict: NO-GO.** One workflow path still bills hosted minutes (the release gates), and a cross-repo reader would break.
Audited read-only about 01:00–01:40 UTC at `main` `d1a16681` and `rewrite/native` `64407dd9`. Nothing was dispatched,
changed or flipped.

### Remaining blockers

| # | Blocker | One-line fix |
|---|---|---|
| 1 | Release gates (`release.yml` → e2e and bdd web) run on GitHub-hosted: `NV_RELEASE_GATES_HOSTED=true` | Bring the offline light runners back, set the variable to `false`, watch one dry run and one release. |
| 2 | `apple-artifacts` reads this repo without a token (`NOTEAPP_READ_TOKEN` not set): the NotiveloCore package build will fail once private | Devon creates a fine-grained read token (Contents and Actions: read) and sets it there; `notivelo-shot.yml` must use it too (it downloads this repo's artifacts with its own repo token). |
| 3 | Billing not verified (the API token cannot read it) | Devon: Billing page shows Free, no payment method or $0 budgets with stop-usage, no larger runners. |
| 4 | Soak of the downloads bridge: 7 days end 2026-12-22 18:11 UTC; `docs/DOWNLOADS.md` asks for 2–4 weeks | Devon decides: flip on the planned 2026-12-24 (9 days) or wait until 2026-12-29. |
| 5 | Explicit OK to flip | Devon. |

Only if used: Xcode Cloud as a store path needs its GitHub App granted to the private repo (Devon, one click). Releases
build on the self-hosted Mac today, so it does not block otherwise.

### Hosted jobs in the workflows

| Branch | Job | `runs-on` today |
|---|---|---|
| main | `release.yml` e2e (4 shards and summary) and bdd web (and summary), via `e2e.yml` / `bdd.yml` input `hosted` | **`ubuntu-latest`** (`NV_RELEASE_GATES_HOSTED=true`) |
| main | `ci.yml`, `publish.yml` on pushes to main and tags | self-hosted (`NV_PUSH_CI_SELF_HOSTED=true`); hosted again if the variable is removed |
| main | `release.yml` and `release-finish.yml` own jobs | self-hosted release runner (`NV_RELEASE_HOSTED` unset); hosted if set to `true` |
| main | everything else, including reusable workflows, the composite action and the desktop matrix | self-hosted |
| rewrite/native | `linux-uno-spike-core` (matrix `ubuntu-latest`, `ubuntu-22.04`, `ubuntu-24.04-arm`), `-draw`, `-ime` | hosted, but each is guarded to its own spike branch |
| rewrite/native | everything else | self-hosted; `xcode-cloud.yml` only starts Xcode Cloud (free tier) |

Variables: `NV_LINUX_LABEL=notivelo-light`, `NV_PUSH_CI_SELF_HOSTED=true`, `NV_RELEASE_GATES_HOSTED=true`.

**Runners** (runner API): Linux `notivelo-linux, kvm, notivelo-light` 4 online; 8 more `notivelo-light` runners **offline**;
release runner `notivelo-release` online; Mac `notivelo-mac, xcode-26` and `notivelo-mac-build` online; Windows: one Windows runner PC
has `notivelo-win`, the other is online with **no** `notivelo-*` label; **no** `notivelo-win-ui` runner.

### Hosted minutes actually billed

All runs created since 2026-12-18 00:00 UTC, all attempts, each job rounded up to a whole minute (Linux 1×):

| Job | Jobs | Minutes |
|---|---|---|
| Release e2e gate | 54 | 198 |
| Release bdd web | 10 | 27 |
| Release bdd summary | 10 | 10 |
| **Total (10 Release runs)** | **74** | **235** (149 on 12-18, 65 on 12-21, 21 on 12-22) |

No other workflow used a hosted runner. That is about 23 minutes per release run; at this rate roughly 1,700 a month
against the 2,000 included on a private Free plan, and with a $0 budget releases would stop when it runs out.

### What else the flip touches

| Area | Finding |
|---|---|
| Updaters | The Tauri build config, native Windows, Mac and Android all read `latest.json` on the downloads host, which serves 1.5.110. The GitHub `releases/latest` manifest also points at the downloads host, but after the flip it returns 404, so Tauri 0.1.0–1.5.92 installs must reinstall (blocker 4). |
| Site downloads | The mac and Windows x64 `/download/` links answer 302 to the downloads host. Old item 22 is closed. |
| Anonymous access in scripts | `apple-core-fetch.sh` uses the downloads host without a token (OK). `apple-artifacts` is blocker 2. `docs/design/core-org-import.md:122` uses an anonymous tarball URL (doc only, needs a token later). Homelab's questions were answered 2026-12-17. |
| GHCR | `noteapp` and `notivelo-site` can be pulled anonymously today (checked). |
| Release assets | Only the manifest and installers above. No other app or script link to them was found on either branch. |
| Pages, Dependabot, CodeQL, forks | No Pages, no Dependabot or CodeQL config, 0 forks. Fork approval is `all_external_contributors`. |
| Branch protection | The "Main Protection" ruleset (no delete, no force-push, required checks) stops being enforced on private Free. Accepted (item 16). Secret scanning and push protection stop too (item 17). |
| Artifacts and cache | 61 artifacts, 422 MB (cap 500 MB); cache 8.0 GB in 203 entries (cap 10 GB). Under, with little artifact headroom: re-read on flip day (`scripts/ci/flip-day-cleanup.sh`). |
| Secrets | Secrets carry over on a visibility change. None is set as an environment secret (no environments). `NOTEAPP_READ_TOKEN` is blocker 2. |
| Old branches and PRs | 161 of 165 other remote branches still hold hosted `runs-on` lines. A push to one can start its old workflow and bill minutes. PR #295 adds 17 hosted lines and PR #365 adds 1: rebase them onto the self-hosted workflows (or close) before merging. Delete merged branches. |
| Cosmetic | `legal/privacy.md:106` still says the desktop app updates from GitHub. The store listing docs still give the repo as Marketing URL / website. |

### Known issues (not flip blockers, but they stop releases)

- **Windows:** the only runner labelled `notivelo-win` (the second Windows PC) failed every job it took, at "Check the Windows runner":
  `pwsh: command not found` (v1.5.106, 107, 108, 110). The Windows runner PC built 1.5.109 and 1.5.110, then lost the label.
  Fix: install PowerShell 7 for the second PC's runner, or give the Windows runner PC `notivelo-win` again.
- **Apple release:** every recent run failed at "Import the reusable development certificate". PR #444 (manual signing) was
  open with CI and a test Apple release run still in progress at 01:35 UTC.
- **Intel Mac time limits:** no job in this window hit its timeout. The two 60-minute Apple BDD jobs were cancelled by hand.

## Update 2026-12-17 (evening): conditions 1 and 2 met

**Condition 1, main on self-hosted: met.** `NV_PUSH_CI_SELF_HOSTED=true` has been set since 2026-12-17 (Devon accepts ~11.5 min). Main push CI 50092547143 ran build, publish and verify deploy on the light runners and was green, but only after rerunning two failed shards. Two timing-sensitive Postgres tests fail under load: the 300-IP bcrypt and "login takes as long for an unknown email" tests, and the authz-audit tests (`fetch failed`, requests that stall for about 23 s). They failed on the first attempt of main CI 50092547143 and 50103487476 and of PR #413 twice, and all passed on rerun. Wall time with reruns was 38 min (queue, then a rerun). The `check (postgres)` shard 6/6 and the authz audit want a retry or a looser time limit, or a quieter VM.

**Condition 2, one release on the release runner: met.** v1.5.104 (release run 50103557451, dispatched 16:38 UTC) and v1.5.105 (run 50143315985, dispatched 19:52 UTC) were real prod releases. plan, promote, tag, verify and hand-over ran on the release runner. Both promotes first failed or waited on main's CI (the image wait gives up after about 10 min and main's CI took 15 to 30 min because the light runners were saturated by PR runs); `gh run rerun --failed` after CI finished completed them (v1.5.105: promote 20:25:41, verify 20:25:56, tag 20:26:20 UTC, 18 s for the three jobs). Prod /api/health shows the new version (v1.5.104: `1492cbf`, v1.5.105: `bbb804b`, the commit sha). release-finish.yml started on the release runner host for both (state, start-windows, start-apple, finish jobs). It ended red for v1.5.104 because Windows BDD has no runner (`start windows build` refused) and Apple BDD failed on the Mac UI runner, so no installer was built and the GitHub release stayed a draft. Those are native failures, not the release runner host egress; **the R2 upload and downloads.notiveloapp.com steps of release-finish are still unproven on the release runner host** because no installer reached them.

**Release gates self-hosted (tried, left hosted).** release.yml now takes the gates' runner type from repo variable `NV_RELEASE_GATES_HOSTED` (`true` = GitHub-hosted, unset or `false` = `NV_LINUX_LABEL` runners). Dry run 50150056465 with it off: bdd web 2m43s (hosted 2m15s), but e2e shards took 7m21s to 8m43s (hosted 4m17s), so the gates were more than 3 min slower, and shard 4/4 failed once. The variable is left at `true` (hosted). So "0 hosted minutes for releases" is **not** met: the gates use about 10 hosted minutes per release.

**Still left (Devon):** items E, F, G, K and L; the explicit OK to flip; a decision on the gates (self-hosted needs a faster VM or more CPU, then set `NV_RELEASE_GATES_HOSTED=false`); a Windows BDD runner and a stable Apple BDD so release-finish can build installers and exercise R2 and the downloads host from the release runner host; the flaky tests above. The repo stays public until then.

## Update 2026-12-17 (afternoon): merged, soak started, capacity is the blocker

**Verdict: NO-GO. Planned flip date: Thursday 2026-12-24**, if by then (1) main's CI runs
self-hosted (proven green on 2026-12-17 in 11m23s, run 50081810906): either about 9 min with 2 more light runners or more CPU, or with Devon accepting ~11.5 min; then `NV_PUSH_CI_SELF_HOSTED=true` stays set (see "Capacity" below), (2) one release has finished on the release runner,
and (3) Devon's items E, F, G, K and L are closed. The repo stays public until then. Nobody flips without Devon's explicit OK.

**Merged today (merge commits on main / rewrite/native):**

| PR | What | Merge commit |
|---|---|---|
| #394 | `ci/self-hosted` + main. The web release path stays GitHub-hosted: release.yml's gates get `hosted: true`. ci.yml and publish.yml stay GitHub-hosted on pushes to main and tags; PRs and manual runs are self-hosted. tests/enex re-measures a failing timing once | `bb293e62` |
| #395 | `rewrite/ci-self-hosted` + rewrite/native. Linux artifact retention 14/30 → 5 days | `10d543ec` (rewrite/native) |
| #401 | Hourly storage janitor (`actions-storage-janitor.yml`, `scripts/ci/actions-storage-janitor.sh`) | `70a91087` |
| #402 | Every non-emulator self-hosted Linux job takes its label from repo variable `NV_LINUX_LABEL` (now `notivelo-light`) | `7a6f50d3` |
| #403 | release.yml's own jobs and release-finish.yml run on `notivelo-release` (the release runner host). New `dry_run` input. `NV_RELEASE_HOSTED=true` goes back to hosted. CODEOWNERS. The janitor keeps only Store packages, for 3 days | `6fcbd662` |
| #404 | `NV_PUSH_CI_SELF_HOSTED=true` moves ci.yml and publish.yml on pushes to main and tags to the light runners (unset = hosted, as before; left unset) | `50867239` |

**Runners now** (2026-12-17): Linux runners a-d `notivelo-linux, kvm` (emulator and old-label jobs), Linux runners e-l
`notivelo-light` (8 runners; the Linux runner VM at 20 vCPU; e/f/g since the morning, h/i ~13:30, j/k/l ~14:00), the release runner `notivelo-release` (job-started guard: this repo, main or v* tags,
release.yml and release-finish.yml only; outbound 443; no Docker), the Mac build and UI runners, the development PC, the Windows runner PC (offline).
Fork pull requests need approval for all outside contributors (`all_external_contributors`, read back 2026-12-17).

**Release path timing (why the gates stay hosted):**

- Hosted baseline: release run 49958530627 took ~9m45s from dispatch to the prod tag; main's hosted CI takes ~7m45s.
- On the four notivelo-linux runners, the release gates waited in the queue for more than 16 minutes behind one PR's CI
  (e2e run 50043917949, cancelled). The hosted gates took 4m17s (e2e, 50045900946) and 2m15s (bdd web, 50045905467).
- release.yml's own jobs (plan, promote, tag, verify, finish) are light (gh, crane, curl) and now run on the release runner,
  which runs nothing else, so they never queue behind CI. **Proven on main:** release.yml dry run 50064098672 (2026-12-17, right after merging #403, so it also waited for main's CI to publish) took **7m30s** and was green. plan, promote and verify ran on the release runner with ~2 s queue; the hosted gates took 4–5 min. release-finish.yml on the release runner host is unproven until the next real release; it also needs HTTPS to the R2 endpoint (`DOWNLOADS_S3_ENDPOINT`) and downloads.notiveloapp.com, and curl ≥ 7.75.

**Capacity, measured on PR #402** (CI run 50054315869, 3 light runners, also shared with that PR's Desktop Linux/Mobile/Rust runs):
wall time **about 23 minutes** (12:39:57 → 13:02:46 UTC). Jobs waited up to 17 minutes for a runner. Postgres shards took
5–11 minutes (slower while all runners were busy) and the run used about 55 runner-minutes. Hosted on main: 7m45s
(50053517730, publish and verify deploy green). Main can leave hosted when about 8 light runners are online (one per shard)
and a PR run is under ~10 minutes. Homelab has been asked for 4–5 more.

**Capacity, re-measured with 5 light runners** (Linux runners e-i, the Linux runner VM at 16 vCPU, 2026-12-17 13:37 UTC). Two PRs
were pushed together (#396 and #404), so this is the "two PRs at once" case. Each CI has 11 jobs, 7 of them in
parallel after `changes`, and both PRs' Rust workflows ran at the same time.

| Run | Wall time | Longest wait for a runner | Postgres shards | Check shards | docker |
|---|---|---|---|---|---|
| #396 CI 50065653765 (first in) | **16m27s** | 6m10s (check shard 2/2) | 7.5–9.5 min | 4.1–4.6 min | 3.6 min |
| #404 CI 50065792056 (second) | **20m06s** | 7m42s (`changes`) | 7.6–9.7 min | 4.2–4.4 min | 1.3 min |
| Hosted main push 50064088689 (13:29) | **7m45s** incl. publish + verify deploy | 0 | 4.1–6.5 min | 4.4–4.6 min | 1.8 min |

All jobs were green. Each PR CI used about 46 runner-minutes.

The finding that matters: **the Postgres shards are CPU-bound.** They take 5–6 min when the VM is quiet and 7.5–10 min when
all its runners are busy, against 4–6.5 min hosted. More runners on the same 16 vCPU VM remove the queueing but not this
slowdown.

**Measured with 8 light runners** (Linux runners e-l, the Linux runner VM at 20 vCPU, 2026-12-17 14:02–14:33 UTC). Three #396 PR
runs went one after another, each running alone with that PR's Rust workflow:

| Run | Wall time | Longest wait | Postgres shards | Check shards | docker | Result |
|---|---|---|---|---|---|---|
| 50070595843 | 9m34s | 63 s (e2e summary) | 8.3–9.3 min | 5.3–6.6 min | 2.2 min | red: enex 4 MB ceiling (5.2 s > 5 s) in 2 shards |
| 50072809762 | 9m29s | 52 s | 8.2–9.2 min | 5.8–6.3 min | 1.5 min | red: events replay-order race in 2 shards |
| 50074997872 | **9m11s** | 52 s | 8.0–8.9 min | 5.5 min | 2.1 min | **green** |

Queueing is gone: every job started within a minute. But the shards are slower than hosted, because 7 busy jobs share
20 vCPU (~3 vCPU each, against 4 on a hosted runner).

Load also exposed two timing-sensitive tests. They are fixed in this PR:

- tests/enex.test.ts now re-measures the absolute ceiling and raises it to 10 s. The ratio check still catches quadratic
  reading.
- tests/events.test.ts now checks that replayed events come before `hello`, instead of checking that `hello` is the last
  message.

**Main push, self-hosted, estimated:** 9–9.5 min of checks, plus publish (hosted takes 38 s with a warm cache; light
about 1.5–2 min), plus verify deploy (~20 s): **about 11–12 min**. Hosted takes **7m45s**, so self-hosted is about 3.5–4 min
slower, just outside the 2–3 min margin, and slower again whenever a PR runs at the same time.

The bottleneck is CPU in the Postgres shards. Either of these would close the gap:

- The Linux runner VM at ~28–32 vCPU (4 per busy job);
- or a fifth and sixth Postgres shard (more, shorter jobs).

**Six Postgres shards, and one real self-hosted main push** (2026-12-17 afternoon; #396 merge `fe2fa620` changed ci.yml from
4 to 6 Postgres shards, everywhere, with the authz slices balanced on route counts):

| Run | What | Wall time | Notes |
|---|---|---|---|
| 50079785504 | PR CI, 6 Postgres shards, 8 light runners | 8m31s | Postgres shards 6–8.3 min (were 8–9 min); total VM CPU is the limit |
| **50081810906** | **main push of `fe2fa620`, self-hosted** (`NV_PUSH_CI_SELF_HOSTED=true` for this push only) | **11m23s, green** | checks done at 9m28s; Postgres shard 3/6 waited 3.7 min for a runner (10 parallel jobs, 8 runners); publish 56 s on one of the Linux runners; verify deploy 49 s on one of the Linux runners; staging then served `fe2fa62` |
| 50069862846 | main push of #404, hosted | 8m56s | earlier hosted push today: 7m45s |

Self-hosted main works end to end (publish to GHCR, staging deploy and verify from the homelab, no hairpin problem). But it
is 2.5–3.5 min slower than hosted and over the ~9 min bar, so **the variable was deleted again** (main pushes are back on
hosted). A release check on self-hosted main was therefore not run.

What would get it to ~9 min:

- Two more light runners (10), so all 10 parallel jobs start at once. Without the 3.7 min wait, this push would have
  taken about 9.5 min.
- Or more vCPU on the Linux runner VM.
- Not tried: test sign-ups spend ~1.6 s each on bcrypt (cost 10, pure JS) under load. A lower cost in the test server only
  would cut the authz shards' CPU, but it touches auth code and needs its own review.

Before the flip, main CI must leave hosted (estimate (a) below). So the choice is: accept ~11.5 min main CI, or add the
runners/CPU first. Then set the variable, watch one main push and one release end to end, and flip.

**Main-push switch (#404, merge `50867239`):** repo variable `NV_PUSH_CI_SELF_HOSTED=true` moves ci.yml and publish.yml
on pushes to main and tags to the light runners. Unset (today) means GitHub-hosted, as before. **It stays unset** (set for one measured push only, see above),
because self-hosted is outside the 2–3 min margin. Estimate (a) below shows that main CI can't stay hosted after the flip. So
before the flip, Devon either accepts main CI at ~11.5 min self-hosted (more when a PR runs at the same time), or homelab adds CPU. Either way, flip the variable
about a day before the private flip and watch one main push (publish, then verify deploy against staging) end to end.

### Estimate (a): hosted minutes per month if main and tag CI and the release gates stay hosted

From the last 30 days (2026-11-17 → 2026-12-17), job durations rounded up per job as GitHub bills them (Linux 1×):

| What | Runs in 30 days | Minutes counted | At today's job shape |
|---|---|---|---|
| ci.yml on pushes to main (incl. publish, verify deploy) | 203 | 4,316 | ~33 min/push (8 shards + docker + publish + verify) → **~6,700** |
| ci.yml on hand-pushed tags | 16 | 86 | release tags are pushed with GITHUB_TOKEN and start no CI → ~0–100 |
| release.yml gates (e2e 4 shards + summary, bdd web + summary) | 84 (78 green) | 903 (gates existed for only part of the month) | ~21 min/release × 78 → **~1,640** |
| **Total** | | **~5,300** | **~8,400** |

The private Free plan includes **2,000 minutes/month**, so **keeping main CI hosted doesn't fit: it is 2.5–4 times the
allowance.** The release gates on their own (~1,640) would just fit at today's release rate, with nothing else hosted
and no headroom. So main CI must be self-hosted before the flip. The gates should follow once light capacity allows,
or stay hosted as the only hosted use if Devon accepts the risk of hitting the cap in a busy month (then, with $0 budget,
releases stop until the month rolls over).

### Estimate (b): can artifacts be under 500 MB at the flip?

**Yes.** Today: 1,429 artifacts / 33,982 MB at the start → 1,426 deleted by hand (33,721 MB) → the janitor (hourly since #401)
holds **880 MB / 49 artifacts** (13:15 UTC). The rest are under an hour old (PR builds: desktop-linux 123 MB per run,
Android APKs 25–34 MB) plus the protected Store run. With #403's janitor change, a dry run leaves **557 MB**.

- **The protected Store run** is Desktop run 49948055195 (workflow_dispatch on main, 2026-12-17 01:09, the v1.5.103 store
  build). It holds desktop-windows-store-msix (146 MB, the x64 + arm64 MSIX) and desktop-windows-native (101 MB, 90-day
  retention). microsoft-store.yml downloads the MSIX by run id only to upload it to Partner Center. That happened in runs
  49947052848…49950395166 (all green, 2026-12-17 01:03–01:25), and certification works from Partner Center's copy. So it
  doesn't need to move to a Release asset: it can be deleted after the upload. #403 keeps only the store-msix/store-submission
  artifacts, and only for 3 days (`STORE_KEEP_DAYS`), so they go on 2026-12-20. If certification fails, the fix is a new
  store build anyway.
- **On flip day** (after any release in flight): `KEEP_HOURS=0 MIN_HOURS=0 bash scripts/ci/actions-storage-janitor.sh --delete`
  leaves only the artifacts of runs in progress. Then re-read the total.
- **Steady state after the flip:** each PR push makes about 150–200 MB. The janitor deletes everything older than 6 hours, and
  anything older than 1 hour while over 400 MB, so a busy hour can peak above 500 MB. GitHub counts artifact storage over
  time (hourly), not as a hard instant cap. If a peak ever blocks uploads, lower `KEEP_HOURS` or stop uploading
  desktop-linux on PRs.

**Cache:** 10.9 GB / 192 entries → janitor → 7.7 GB (budget 8 GB, cap 10 GB; GitHub also evicts above 10 GB on its own).

**Retention:** every upload on main has `retention-days` of 1–7, and rewrite/native's Linux uploads went from 14/30 to 5.
The store MSIX upload is 7 days, desktop-windows-native 90 days on older runs (the janitor removes these, so retention is a
backstop, not the control).

**Soak:** started 2026-12-17 on PR and rewrite/native traffic (all self-hosted now, on notivelo-light). Main and tag CI and the
release gates stay hosted until capacity allows. Day 7 is 2026-12-24.

**Branch protection (checked 2026-12-17):** main has no classic branch protection. It has one ruleset, "Main Protection"
(active, no bypass): no deletion, no force-push, required checks `check`, `docker` and `e2e`. **Rulesets and branch
protection are not enforced on private repos on GitHub Free**, so after the flip main is unprotected unless Devon moves to Pro
($4/month) or accepts it. CODEOWNERS (#403) only asks for the owner's review; it isn't a gate.

**Left for Devon (clicks and decisions; agents do none of these):**

- E. Billing: plan Free, no payment method or $0 budgets with stop-usage, no larger runners.
- F. Soak length: is 7 days (2026-12-24) enough for the downloads bridge?
- G. `apple-artifacts`: set `NOTEAPP_READ_TOKEN` or retire it.
- K. Give the Xcode Cloud GitHub App access to the private repo.
- L. GHCR `noteapp` / `notivelo-site` stay Public; PATs not "public repositories only".
- M, N, O (cosmetic URLs, privacy wording, secret scanning): not blocking.
- New: accept that rulesets stop applying on a private Free repo (or go Pro).
- New: accept the hosted-minutes risk of the release gates (estimate (a)), or wait until they can move to light runners.
- Q. Spike branches `rewrite/linux-uno*`: delete them or leave them idle.

The rest of the table above (A, B, D) is done: A and B by #394/#395/#403, D by the cleanup and janitor. H (homelab
questions) is answered.

## Update 2026-12-17 (morning, superseded): fixes on branches, what is left

**Verdict: still NO-GO.** All CI work that could be done on branches is done, and both self-hosted branches are synced with
their bases in two PRs. The flip waits on the merges, a few release.yml lines, Devon's clicks and decisions, and the soak.
Re-read 2026-12-17 about 00:30–01:30 UTC.

**PRs (open, not merged; the manager merges on the go):**

- **#394** `casa/4bb9b214-main-ci-sync` → `main`: `ci/self-hosted` + `main` merged.
  - Conflicts in ci.yml, site.yml, mobile.yml and tests/onenote.test.ts are resolved.
  - New `desktop-linux.yml` moves to `notivelo-linux` in an `ubuntu:22.04` container (it used hosted ubuntu-22.04 and sudo apt).
  - **release.yml is left exactly as on main** (another change owns its gating). See "release.yml" below.
- **#395** `casa/4bb9b214-rewrite-ci-sync` → `rewrite/native`: `rewrite/ci-self-hosted` + `rewrite/native` merged.
  - Conflicts in apple-native.yml (manual signing and the temp keychain side by side) and mobile.yml are resolved.
  - The scroll-test watchdog is fixed, and start-hang diagnostics are added.
  - New `linux.yml` and `apple-signing-inventory.yml` move to `notivelo-linux`. linux.yml's apt jobs run in containers.
  - The `linux-uno-spike-*` jobs run only on their own spike branch.
- This update and `scripts/ci/flip-day-cleanup.sh` (artifact/cache report and flip-day delete) are on `casa/4bb9b214-flip-checklist`.

Hosted `runs-on` lines (grep for ubuntu-/macos-/windows-/xcode-27 and matrix os/runner):

| Branch | Hosted lines |
|---|---|
| main | 42 |
| rewrite/native | 55 |
| #394 | 6, all in release.yml |
| #395 | 2 + a matrix, the spike workflows, guarded to their own spike branches |

**release.yml (not edited here; needed before the flip).** Six jobs still say `runs-on: ubuntu-latest`: plan (l.59), promote
(l.175), tag (l.229), apps "start builds" (l.280), verify (l.338) and "hand over to Release results" (l.362), line numbers on
#394. Each needs:

- `runs-on: [self-hosted, Linux, X64, notivelo-linux]`.
- In **promote**, before `imjasonh/setup-crane`, a step that sets a per-job `DOCKER_CONFIG`, so registry logins never land in
  the shared `~/.docker`:
  `mkdir -p "$RUNNER_TEMP/docker-config"; echo "DOCKER_CONFIG=$RUNNER_TEMP/docker-config" >> "$GITHUB_ENV"`

`ci/self-hosted` had exactly this as 18 lines of diff. Whoever owns the release gating change (worker c62d43e2) applies it, or
the manager applies it after that change merges.

**Items left, with owners:**

| # | Item | Owner | Blocks flip? |
|---|---|---|---|
| A | Merge #394 and #395 (then grep: only the guarded spike lines may stay) | manager (us) | yes |
| B | release.yml: the 6 runs-on lines and the promote DOCKER_CONFIG step above | us (c62d43e2 / manager) | yes |
| C | apple-native checks green on the Intel Mac: watchdog fix in #395 (run 49946811693); `LegacyIDBTests.testPlantedPageDatabasesAreReadAndDeleted` fails on the iOS 26.2 x86_64 simulator (app code, `apps/apple`) | us (apple owner) | only if Devon wants a green Mac check before the flip; the store path does not depend on it |
| D | Artifacts **34,243 MB in 1,375 live artifacts** (cap 500 MB; was 10,434 MB on 12-16; mostly rewrite/native Windows builds of 12-16 with 14–90 day retention) and cache **10.72 GB / 171 entries** (cap 10 GB). Flip day, after A: `bash scripts/ci/flip-day-cleanup.sh --delete-artifacts` then `--delete-caches`, then re-read | us (manager/CI) | yes (flip day) |
| E | Billing: plan Free, no payment method or $0 budgets with stop-usage, no larger runners | Devon (click) | yes |
| F | Soak length for the bridge (Latest since 2026-12-15 18:11Z): 7 days = 12-22, 2 weeks = **12-29**, 4 weeks = 2027-01-12 | Devon (decision) | yes |
| G | `apple-artifacts`: `NOTEAPP_READ_TOKEN` still not set (secret list empty 2026-12-17); its daily package workflow will fail once private. Retire it or set the token | manager + Devon | yes (or accept the failure) |
| H | Five homelab questions (item 15: anonymous ghcr pull, ghcr login, git clones, raw/release downloads, `sync-downloads.sh`) | homelab | yes |
| I | the Windows runner PC 0.0.1.497 removed, Devon's own install intact (6c / 19f) | homelab | no |
| J | the Linux runner VM 22 GB restart (19d) | homelab | no |
| K | Xcode Cloud GitHub App access to the private repo (item 13) | Devon (click) | yes if Xcode Cloud is the store path |
| L | GHCR packages `noteapp`/`notivelo-site` Public; PATs not "public repositories only" (item 12) | Devon (click) | yes |
| M | ASC Marketing URL / Partner Center website not the repo URL (9c) | Devon (click) | no (cosmetic 404) |
| N | `legal/privacy.md:106` wording (9b) | Devon + manager | no |
| O | Secret scanning mitigation (gitleaks hook or self-hosted job) or accept (17) | Devon (decision) | no |
| P | MS Store gating on win-ui (19c), verify-deploy hairpin (25), docs/design/core-org-import.md:122 (23) | us | no |
| Q | Spike branches `rewrite/linux-uno*` carry their own hosted workflow copies: delete the branches or leave them idle (a push there after the flip bills hosted minutes) | Devon/manager | no (just don't push) |
| R | After the flip: anonymous checks and one job per runner pool (go/no-go step 20) | us + homelab | after |

**Closed since 12-16:**

- **Site downloads (item 22, old blocker 5).** `notiveloapp.com/download/Notivelo-mac.dmg` and `/Notivelo-Setup-x64.exe` now answer
  **302 → downloads.notiveloapp.com/latest/...** (checked 2026-12-17), and `downloads.notiveloapp.com/latest/latest.json` is 1.5.93.
- **Scroll test hang, root cause in CI.** In run 49712628228 (2026-12-16) build-for-testing passed. Then both simulators printed only
  `IDERunDestination: Supported platforms for the buildables in the current scheme is empty.` and hung for 30 minutes each. No
  "automation mode" text appeared. The watchdog never fired because its start regex matched xcodebuild's own banner "Running
  tests repeatedly up to 2 times". #395 fixes the regex and logs a diagnosis on a start hang. If that diagnosis shows "Timed out
  while enabling automation mode", that is Incident 3 (homelab kills testmanagerd while the Mac is idle). It is not worked
  around in CI.

**Realistic earliest flip date: Tuesday 2026-12-29** (2 weeks of soak). That needs A, B, D, E, G, H, K and L closed by then, which
is realistic: none of them needs more than a merge, a click or an answer. **2026-12-22** is possible only if Devon accepts a
7-day soak and every blocker above closes by 2026-12-21.

## Update 2026-12-16: fresh verdict

**Verdict: still NO-GO, but the list is shorter.** The bridge release is out (old blocker 1 is done). What still blocks the
flip, in order:

1. **The two self-hosted branches are not merged** (`ci/self-hosted` → main, `rewrite/ci-self-hosted` → `rewrite/native`).
   Grep of `runs-on` for `ubuntu-`, `macos-`, `windows-`, `xcode-27` (2026-12-16): **0** lines on `origin/ci/self-hosted` and
   on `origin/rewrite/ci-self-hosted`, **39** on `origin/main`, **46** on `origin/rewrite/native`. Owner: manager (go + merge).
2. **Billing unverified** (Devon, github.com/settings/billing). Unchanged.
3. **Artifacts are over the private cap again**: 465 live artifacts, **10,434 MB** (cap 500 MB), and the cache at
   **10.6 GB / 265 entries** (cap 10 GB), read 2026-12-16 00:45Z. The old workflows on main and `rewrite/native` still keep
   14/30/90 days; only the merges fix that. Owner: manager/CI, delete on flip day after the merges, then re-read the totals.
4. **Soak length** (Devon): the bridge became GitHub Latest on **2026-12-15 18:11Z**. DOWNLOADS step 7 asks for 2 to 4 weeks
   (2026-12-29 to 2027-01-12); 2026-12-22 gives 7 days.
5. **Site downloads still come from the site's own copy**, not the downloads host (item 22): `notiveloapp.com/download/Notivelo-mac.dmg`
   answers 200 itself (8,119,982 bytes, last-modified 2026-12-15 18:13Z) while `downloads.notiveloapp.com/latest/Notivelo-mac.dmg`
   is 13,601,887 bytes; `Notivelo-Setup-x64.exe` 54,633,442 vs 55,263,212. Whatever fills the site copy (`sync-downloads.sh`?)
   must not need anonymous GitHub after the flip. Owner: homelab (question 5) + manager/CI.
6. **Homelab questions** (item 15) and **Xcode Cloud GitHub App access** (item 13, if Xcode Cloud is the store path): unchanged.
7. **`apple-artifacts`** (item 11): `NOTEAPP_READ_TOKEN` is still **not set** (secrets list `[]`) while its "NotiveloCore package"
   workflow still runs and succeeds daily (last 2026-12-15 08:31Z), i.e. it reads NoteApp anonymously and **will fail** once
   private. Manager decides: retire it or Devon sets the token.

Done since 2026-12-15 (evidence in the rows below): bridge release (item 4: a, b, c), `DOWNLOADS_*` secrets set (items 4a, 10a; set 2026-12-15 17:18:42Z and 17:18:44Z, setter not visible in the API),
Claude plugin path (item 8: public `devswartz/notivelo-plugin`), README links (item 23, one doc line left), update-feed notes
(item 24), apple-native slow Mac checks (items 7 and 19e), apple core on the downloads host (item 10, run 49687077143).

## Headline (2026-12-15, superseded by the update above)

**Verdict then: NO-GO.** Three things blocked the flip on 2026-12-15:

1. **The v1.5.93 bridge release is not published.** PR #334 is merged and v1.5.93 contains it, but the GitHub release
   `v1.5.93` is still a **draft** and `downloads.notiveloapp.com/latest/latest.json` still serves **1.5.88**. Run
   `49581501255` ("Release v1.5.93 results") failed with `NOT published: downloads host not configured`: the repo variable
   `DOWNLOADS_S3_ENDPOINT` exists, but the secrets `DOWNLOADS_ACCESS_KEY_ID` and `DOWNLOADS_SECRET_ACCESS_KEY` are not set
   (checked with `gh secret list`, names only). Installed Tauri copies (v0.1.0 – v1.5.92) therefore have no bridge yet.
2. **Neither self-hosted branch is merged** (`ci/self-hosted` into main, `rewrite/ci-self-hosted` into `rewrite/native`).
   Main still has ~18 `ubuntu-latest` and `windows-latest`/`macos-15` jobs. They would be blocked once the $12 is spent.
3. **Billing is unverified** (plan, payment method, budget). It needs Devon at github.com/settings/billing.

Also: DOWNLOADS-doc step 7 asks for a **2 to 4 week soak** with the repo public after the bridge is Latest. A flip by
2026-12-22 gives the bridge at most days. That is a decision for Devon (see item 4 and the Go/no-go list).

## Table

| # | Item | Status | Evidence | Action and owner | Blocks flip? |
|---|---|---|---|---|---|
| 1a | Billing: Actions spending limit $0 / "stop usage", or no payment method on file | UNKNOWN | facts §B1 (plan, usage, budget, payment all unreadable: `gh` lacks `user` scope), §B3 ("do not flip until Devon confirms"); audit-B §9 | Devon (click): github.com/settings/billing. Confirm plan = Free and either no payment method, or Actions + Packages budgets = $0 with "stop usage". Confirm no larger runners and no Copilot subscription. | yes |
| 1b | Free private quotas: $12 compute/month, 500 MB artifacts+packages, 10 GB cache | OK (known limits) | facts §B2 (docs quotes: "Free: $12 USD compute, 500 MB artifact storage, 10 GB cache"); audit-B §9. Self-hosted use does not count against the $12. | None. Self-hosted jobs are free, so the $12 only matters for any hosted job left (item 6). Watch: GitHub's postponed $0.002/min self-hosted platform charge (facts §B2) could return; a $0 budget would then block jobs rather than bill. Owner: manager/CI to watch. | no |
| 1c | A forgotten hosted job after the flip | OK (blocked, not billed) | facts §B2 ("usage is blocked once you consume the included compute usage"; no card = hard block), §B3 | With no card, or a $0 budget, such a job fails or never starts with a billing error; it costs nothing. Not documented how queued jobs are handled; expect a failed/not-started run. Owner: manager/CI to grep `runs-on` after the merges (item 6). | no (but see 1a) |
| 2 | Artifacts and caches cleanup | BREAKS→fix needed again (2026-12-16: 465 artifacts, 10,434 MB; cache 10.6 GB / 265) | **2026-12-16 00:45Z:** `actions/artifacts` (non-expired) 465 = 10,434 MB; `actions/cache/usage` 10,599,336,004 bytes, 265 caches: the old main/`rewrite/native` workflows refilled it within a day. Earlier: facts "Cleanup 2026-12-15": 6,153 artifacts (181.3 GB) deleted, 197 caches (10.69 GB) cleared; 9 artifacts (~0.27 GB) left from in-progress runs. `retention-days` set on every upload on the self-hosted branches (sh-main "Artifact retention" 1 to 7 days; sh-rewrite "Rules every job follows"). | Manager/CI: re-run the artifact delete once the last run finishes, and re-check `actions/artifacts` total is under 500 MB on flip day. The retention fix only protects after the two merges (item 6), because the old workflows on main still use 14/30/90 days. | yes (500 MB cap blocks uploads) |
| 3 | GHCR images `noteapp`, `notivelo-site` | OK now; PENDING-VERIFY after the flip | facts "GHCR": anonymous manifest pulls 200 for `noteapp:staging/prod/v1.5.58`, `notivelo-site:staging/prod`; audit-B §9 (package visibility is its own setting; expected to stay public). Package settings page unreadable (no `read:packages`). | Post-flip check (homelab or Devon): `docker logout ghcr.io; docker pull ghcr.io/devswartz/noteapp:staging` with no `~/.docker/config.json`, also `notivelo-site:prod`. Fallback if it fails: `docker login ghcr.io` on the homelab with a classic PAT with `read:packages`. Before the flip Devon can check Package settings > Visibility = Public (github.com/users/devswartz/packages/container/noteapp/settings). Keep both public. | no |
| 4 | Installed Tauri desktop v0.1.0 – v1.5.92 reads `github.com/devswartz/NoteApp/releases/latest/download/latest.json` | **OK (bridge published 2026-12-15 18:11Z)**; soak = Devon's decision | **2026-12-16:** `DOWNLOADS_ACCESS_KEY_ID` and `DOWNLOADS_SECRET_ACCESS_KEY` are in `gh secret list` (names only); release `v1.5.93` is not a draft, published 2026-12-15 18:11:17Z, and is `releases/latest` (v1.5.94 – v1.5.97 exist with 0 assets and are not Latest); `downloads.notiveloapp.com/latest/latest.json` = 1.5.93; the GitHub `releases/latest/download/latest.json` = 1.5.93 and every `url` in it is `https://downloads.notiveloapp.com/releases/v1.5.93/...`. So (a), (b), (c) are done; only (d), the soak, is open. Earlier: consumers §A1, §D; DOWNLOADS "The bridge release and going private". PR #334 **merged** (2026-12-15 15:16). v1.5.93 notes: "Downloads and app updates now come from our own host, downloads.notiveloapp.com ... (#334)", and `git merge-base --is-ancestor origin/downloads-host v1.5.93` is true, so v1.5.93 **is** the bridge in code. But release `v1.5.93` is a **draft** and R2 `latest/latest.json` = **1.5.88**; run 49581501255 failed at the downloads step (secrets missing). | **Remains:** (a) Devon sets secrets `DOWNLOADS_ACCESS_KEY_ID` and `DOWNLOADS_SECRET_ACCESS_KEY` (R2 token, Object Read & Write on `notivelo-downloads` only; do not paste into chat or the repo) at github.com/devswartz/NoteApp/settings/secrets/actions; (b) manager/CI re-runs "Release v1.5.93 results" so v1.5.93 is copied to R2 and published as GitHub Latest; (c) manager/CI checks `https://downloads.notiveloapp.com/latest/latest.json` reports 1.5.93; (d) soak: DOWNLOADS step 7 says keep the repo public 2 to 4 weeks after the bridge is Latest. Devon decides whether to shorten it. Anyone who never opens the app in the soak is stranded and must reinstall from notiveloapp.com/download. Do not re-run the workflow without the manager's go (this doc did not). | yes |
| 5 | Native updaters unshipped: `SelfUpdater.swift`, `UpdateRules.cs`, `AppUpdate.kt` | OK (nothing installed uses them yet) | consumers §A2 to A4. On `origin/rewrite/native` all three now point at `https://downloads.notiveloapp.com/latest/latest.json` (`SelfUpdater.swift:178`, `UpdateRules.cs:22`, `AppUpdate.kt:16`), and the Mac host pin is `downloads.notiveloapp.com` (`SelfUpdater.swift:260`). DOWNLOADS lists `rewrite/downloads-host` as merged into `rewrite/native` (verified: it is an ancestor). Native Windows direct builds 1.5.37 – 1.5.88 (`native-windows-v*` tags) still carry the GitHub feed, same bridge rule as item 4. | Note only. Make sure the first native direct-download release is cut from a commit that contains the downloads-host merge. Owner: native workstream. | no |
| 6 | Merge `ci/self-hosted` → main and `rewrite/ci-self-hosted` → `rewrite/native` | BREAKS→fix needed (both **not merged**, on hold) | **2026-12-16:** still not ancestors of main / `rewrite/native`. Hosted `runs-on` lines (`ubuntu-`, `macos-`, `windows-`, `xcode-27`): `ci/self-hosted` 0, `rewrite/ci-self-hosted` 0, main 39, `rewrite/native` 46; every `runs-on` on the two CI branches names `self-hosted`/`notivelo-*`. Earlier: consumers header ("not merged and have no PR"); `git merge-base --is-ancestor` on both is false (checked 2026-12-15). sh-main per-job table; sh-rewrite "per workflow: old → new". | Manager: give the go and merge both **before** the flip. After the merges, grep every workflow on both branches for `ubuntu-`, `macos-`, `windows-`, `xcode-27` in `runs-on`; expect none. Until then hosted jobs run, and after the flip they are blocked. Note the sh-main branch was only YAML-parsed, no real runs (sh-main "Not validated"). | yes |
| 7 | Self-hosted verification status per workflow | Open (2026-12-16): apple-native checks now compile once (49685748210: iPhone 50 tests ran in ~9 min); still red on an app test (LegacyIDBTests) and an iPad start hang (watchdog added, re-run 49712628228) | Runner verification tables (2026-12-15) | Open: desktop windows-native and macOS on the new Rust config, Mac UI BDD on the Mac UI runner, apple-native. | yes |
| 8 | Claude plugin marketplace add of `devswartz/NoteApp` | **OK (fixed on main)** | **2026-12-16:** main 94cbb1b3 moved installs to the public repo `devswartz/notivelo-plugin` (exists, `visibility: public`): `plugins/notivelo/.claude-plugin/plugin.json:13` and `plugins/notivelo/README.md:21` use it, `docs/store/claude-directory/checklist.md:47` has the sync step. Only the sync after each plugin change stays manual. Earlier: audit-A row 9; consumers B4. `plugins/notivelo/.claude-plugin/plugin.json:13`, `plugins/notivelo/README.md:21`, `docs/store/claude-directory/checklist.md`. Anonymous `claude plugin marketplace add devswartz/NoteApp` fails once private; Devon's own authenticated git keeps working. | Devon decides: (a) small separate public repo (e.g. `devswartz/notivelo-claude-plugin`) synced from `plugins/notivelo`, or (b) Anthropic directory only. Manager/CI then updates the README and checklist. Whether a directory submission already points at the repo: see item 14. | no (outsiders only) unless a live directory entry uses it |
| 9a | `legal/support.md:23` | OK (already fixed on main) | `origin/main` line 23 now reads "download the latest version from notiveloapp.com/download". audit-A row 5 flagged the GitHub link; it is gone. Already-cached web bundles may keep the old text. | None. | no |
| 9b | `legal/privacy.md:106` wording | BREAKS→fix needed (text becomes wrong) | `origin/main` line 106: "**GitHub**, only for the desktop app: it checks GitHub for updates and downloads them from there, so GitHub sees your IP address". audit-A row 6. After v1.5.93 the updater asks downloads.notiveloapp.com (Cloudflare R2). | Devon approves the policy wording (it is a policy change); manager/CI edits and ships it with a web release. Reword to name the downloads host, not GitHub. Do it after the bridge is Latest, since older installs still use GitHub until then. | no |
| 9c | Marketing URLs `docs/store/app-store-listing.md:17` and `windows-listing.md:21` | UNKNOWN (whether the live listings use it) / BREAKS if they do | `origin/main` `app-store-listing.md:17` = `https://github.com/devswartz/NoteApp`; `origin/rewrite/native` `windows-listing.md:21` = same (or "leave empty"). audit-A row 7. | Devon (click): App Store Connect > App Information > Marketing URL; Partner Center > Store listing > Website. Set to `https://notiveloapp.com` (metadata only, no new build). Manager/CI updates the two docs. | no (404 link only) |
| 10 | `scripts/ci/apple-core-fetch.sh` anonymous fetch | **OK for the current key** (fix on `rewrite/ci-self-hosted`, not merged) | **2026-12-16:** secrets set (item 4). Gap found: `apple-core.yml` only copied a key to the downloads host when it BUILT it, so the current key `nvcore1-53ebeeabdc0cadc9f814` (published on the GitHub prerelease before the secrets existed) was 404 on the host. New job `mirror` (58a57408, triggered via 04d0b49c) copies an already-published key from the prerelease, checks its `.sha256` and the pin, and uploads it: run **49687077143**, job `core / mirror to the downloads host` green; `https://downloads.notiveloapp.com/core/nvcore1-53ebeeabdc0cadc9f814/NotiveloCore-nvcore1-53ebeeabdc0cadc9f814.tar.gz` is now 200 and its SHA-256 `7fc92d8d…d6d89e` equals the line already in `scripts/ci/apple-core.pin`. Left: (b) the merge (item 6); optional (d) `NV_CORE_REQUIRE_PIN=1` in Xcode Cloud; keep adding pin lines for new keys. Earlier: sh-rewrite "Private flip: Xcode Cloud core fetch": self-hosted jobs send `GH_TOKEN: ${{ github.token }}`; Xcode Cloud (no token) fetches from `downloads.notiveloapp.com/core/<key>/` and checks a pinned SHA-256 in `scripts/ci/apple-core.pin`. audit-A row 14; audit-B §10. | Still needed: (a) Devon sets `DOWNLOADS_ACCESS_KEY_ID` and `DOWNLOADS_SECRET_ACCESS_KEY` (same as item 4; `DOWNLOADS_S3_ENDPOINT` variable exists); (b) merge the branch (item 6); (c) first successful `apple-core.yml` `publish` to R2, then commit the pin line `<key> <sha256>` (or `bash scripts/ci/apple-core-pin.sh`) to `rewrite/native`; (d) optional: set `NV_CORE_REQUIRE_PIN=1` in the Xcode Cloud workflow. Accepted trade-off: the compiled core (no source) becomes publicly downloadable. Until (c), Xcode Cloud uses the weaker `.sha256`-next-to-file check and logs a warning. Owner: Devon (secrets), manager/CI (rest). | yes if Xcode Cloud is the fallback or the store path (it fails anonymously otherwise) |
| 11 | `apple-artifacts` `notivelo-core.yml` needs `NOTEAPP_READ_TOKEN` | BREAKS→fix needed (still) | **2026-12-16:** `apple-artifacts` secrets still `[]`; its "NotiveloCore package" runs keep succeeding (2026-12-13, 12-14, 12-15 08:31Z), so it is in use and reads NoteApp anonymously today. Earlier: audit-B §10 and §11: `gh api repos/devswartz/apple-artifacts/actions/secrets` = `[]`, so the secret is **not set**; the workflow reads NoteApp anonymously today. Note: `rewrite/ci-self-hosted` removes the `dispatch` job to apple-artifacts (sh-rewrite apple-core row), and inventory §5.10 calls the apple-artifacts trick unnecessary once private. | Manager decides whether `apple-artifacts` is still used. If yes, Devon creates a fine-grained PAT (repository `devswartz/NoteApp` only, Contents: Read-only; github.com/settings/personal-access-tokens/new) and sets it as `NOTEAPP_READ_TOKEN` in `devswartz/apple-artifacts` secrets. If no, mark the workflow retired. | yes if still used, otherwise no |
| 12 | PATs restricted to "public repositories only", including `APPLE_ARTIFACTS_DISPATCH_TOKEN` | UNKNOWN | audit-B §10: `APPLE_ARTIFACTS_DISPATCH_TOKEN` is not in the repo secret list (only `SUITE_PACKAGES_TOKEN` is an extra name today), so it is unused or kept elsewhere. Tokens outside Actions (homelab, casa runner, MCP, plugin installs) cannot be seen. | Devon (click): github.com/settings/personal-access-tokens, check each fine-grained token's "Repository access" (must not be "Public repositories only" if it needs NoteApp or apple-artifacts); github.com/settings/tokens, classic tokens need `repo` scope. Also check `SUITE_PACKAGES_TOKEN` (what it reads). | no, unless a live token is public-only |
| 13 | Xcode Cloud's GitHub App access to the private repo | UNKNOWN | audit-A row 15: Xcode Cloud reaches the repo through the Apple-GitHub App, not anonymously. Nobody has confirmed the App's repo access. | Devon (click): GitHub > Settings > Applications > Xcode Cloud / "App Store Connect" app > Repository access includes `NoteApp`; App Store Connect > Xcode Cloud > Settings > Source repositories. After the flip start one Xcode Cloud build (or `xcode-cloud.yml`) to confirm checkout works. | yes if Xcode Cloud is the store-build path |
| 14 | AI connector Directory submissions that reference repo URLs | OK in the repo; Devon to confirm nothing is submitted with a repo URL | **2026-12-16:** `git grep github.com` on main in `docs/store/chatgpt-directory`, `docs/store/claude-directory` and `plugins/notivelo`: only `plugin.json:13` = `https://github.com/devswartz/notivelo-plugin` (public repo, item 8). Earlier: audit-A row 10: `server/` and `/mcp` read no GitHub; ChatGPT/Claude package metadata uses `app.notiveloapp.com` URLs. Row 9: a Claude directory entry pointing at this repo would break (UNKNOWN). Per memory the Directory submission steps are still with Devon (not yet submitted). | Manager/CI: grep `docs/store/chatgpt-directory/package/{mcp,plugin}.json` for `github.com`. Devon: confirm nothing is submitted with a repo URL; if a submission exists, edit it before the flip. | no |
| 15 | Homelab `sync-downloads.sh` auth, and any homelab git clones | UNKNOWN | audit-A rows 4 and 12; facts "Homelab asks 1 to 5"; consumers B1. The script is outside the repo. DOWNLOADS step 6: after the site deploy the script and the `/srv/downloads` mount can be retired, because the site reads from the downloads host. | Homelab answers the five questions in facts (anonymous ghcr pull, ghcr login token type, any `devswartz/NoteApp` clone and how it authenticates, any raw/releases/api downloads in cron or systemd, how `sync-downloads.sh` fetches). Then retire `sync-downloads.sh` once the site is on the downloads host. Do not print tokens. | yes (anonymous clones or fetches break) |
| 16 | Rulesets and branch protection not enforced on private Free | ACCEPTED (Devon, 2026-12-15) | audit-B §3: ruleset 26696134 "Main Protection" (deletion, non_fast_forward, required checks `check`, `docker`, `e2e`) stops being enforced; no GitHub Pro. | None. Risk to know: force-push and deletion of main become possible and merges no longer wait for checks. Keep the CI-green discipline in tooling. After the flip look at `/settings/rules` for the upgrade banner. | no |
| 17 | Secret scanning and push protection stop on private Free | BREAKS→fix needed (mitigation optional, risk accepted by default) | audit-B §7 (enabled today, public-only on Free). History may already have been scraped; going private does not un-leak. | Manager/CI proposes a mitigation: a local `pre-commit` gitleaks hook (cheap, per machine), or a self-hosted gitleaks job on notivelo-linux (runs on push, free). Devon picks. Until then the risk is unmitigated. | no |
| 18a | GitHub Pages | OK | audit-B §1: `has_pages: false`, no Pages workflow; marketing site is `site.yml` → `ghcr.io/devswartz/notivelo-site`. | None. | no |
| 18b | Webhooks, deploy keys | OK | audit-B §2 and §4: `hooks = []`, `keys = []`. | None. | no |
| 18c | Collaborators, forks | OK | audit-B §5 and §6: only devswartz, no invitations, 0 forks. Stars and watchers are erased on the flip. | None. | no |
| 18d | Dependabot, CodeQL | OK | audit-B §7: no `dependabot.yml`, no CodeQL workflow. Dependabot alerts stay free on private if wanted. | None. | no |
| 18e | Environments, Actions settings | OK | audit-B §8: `environments.total_count = 0`; default token read-only; fork approval moot. Fork PRs: sh-main/sh-rewrite add a same-repo guard on every job with a `pull_request` trigger and no workflow uses `pull_request_target`. | None. The guards only exist after the item 6 merges. | no |
| 18f | Repo secrets referenced but not set | UNKNOWN (pre-existing, not caused by the flip) | audit-B §8: `APPLE_ARTIFACTS_DISPATCH_TOKEN`, `WINDOWS_CERT_*`, `TRUSTED_SIGNING_*`, `AZURE_*`, `ANDROID_*`, `FIREBASE_GOOGLE_SERVICES_JSON`, `APPLE_ID`, `APPLE_PASSWORD` are used by workflows but not in the secret list. Release jobs that need them were failing or skipped before. | Manager/CI: confirm none is needed for the next release; otherwise Devon adds them. Not a flip blocker by itself. | no |
| 19a | Mac UI automation | OK (verified 2026-12-15, after killing the stale testmanagerd) | Enabled by homelab on 2026-12-15. See sh-main "Software each runner needs". BDD apple UI runs 49582020613 and 49632743594 failed with "Timed out while enabling automation mode" on the Mac UI runner, even after a runner restart; a stale `testmanagerd` was the cause, killed by Homelab on 2026-12-15 21:50Z. Mac scenarios then ran: 49664631469, 10 passed, 0 failed. | None. If it recurs, kill `gui/<uid>/com.apple.testmanagerd` while the Mac is idle (request via the manager). | no for the flip; yes for a TestFlight/BDD gate that depends on UI tests |
| 19b | Windows UI-test, store-screenshot, bdd-windows jobs: dispatch-only, no `notivelo-win-ui` runner | OK (manager decision, not a blocker) | sh-rewrite "Windows UI jobs: manual only (manager decision, 2026-12-15)"; sh-main bdd.yml windows row. Inputs that route there default to off. | None. | no |
| 19c | Microsoft Store packaging gated on `windows-uitest` and bdd windows | BREAKS→fix needed (for Store releases only) | sh-rewrite: `windows-store` needs `windows-uitest` and `bdd`; `store_package=true` runs both, which need a `notivelo-win-ui` runner that does not exist. | Manager decides before the next Store release: either a manual run with a win-ui runner on the Windows runner PC (Devon logged in, homelab adds the label), or a gate decision to waive FlaUI for that release. | no for the flip |
| 19d | the Linux runner VM memory and Android emulator limits | OK (in place) | sh-rewrite "Rules every job follows": memory raised to 22 GB (8 GB swap first; applies after the homelab restart), one emulator job at a time via concurrency group `nv-android-emulator`, Gradle capped (`-Xmx2g`, workers 2, `--no-daemon`). Caveat: one pending job per group; the older pending job is cancelled and needs a re-dispatch. | Manager: confirm the 22 GB restart happened (PENDING-VERIFY). | no |
| 19e | the Linux runner VM check suites ~5x slower than hosted | OK (known cost); Apple checks limits raised | **2026-12-16:** `apple-checks.yml` on `rewrite/ci-self-hosted` (25745d0a): compile once (build-for-testing) and test-without-building, limits raised (job 330 min); see Runner verification. Earlier: Manager-supplied figure; sh-main "e2e shards run one after another (about 4x longer)" with one runner. Apple: 143 runs/30 days at ~30 min on an Intel 2014 Mac (inventory §3.2) may exceed the 150-minute `apple-checks` timeout. | Manager/CI: raise timeouts or accept slower merges. The required-check discipline is gone anyway (item 16). | no |
| 19f | the Windows runner PC is also a desktop in daily use; installer smoke test left a CI copy (0.0.1.497) | PENDING-VERIFY | sh-rewrite "Other the Windows runner PC rules": the smoke test is OFF by default and uses its own AppId `{5F0C9A7E-...}` and folder, never the real install. A previous test left CI copy 0.0.1.497; homelab is removing it (removal not yet confirmed). | Homelab removes it and confirms; the smoke test now uses CI-only AppIds (0a3f61ce, 83deeb93), see Runner verification incidents; Devon confirms Apps & features shows no `Notivelo CI smoke` or 0.0.1.497 entry. Windows jobs only run on a tag, a release or a dispatch and wait while the PC sleeps. | no |
| 20 | Xcode 26.3 on Intel vs Xcode-27-assuming code | UNKNOWN (risk) | facts §A: Xcode 26.x is accepted today (iOS 26 SDK minimum since 2026-04-28); **iOS 27 SDK required from about April 2027** (probably ~2027-04-27/28, no exact date given; macOS is not on Apple's list). macOS 27 is Apple silicon only; the build Mac is Intel and tops out at Xcode 26.3 (inventory §5.1, R3). Code written against Xcode 27 (more than 10 `Commands`, long type-check expressions) will fail on 26.3. | Manager/CI: keep new code compiling on 26.3 (gate it with `#available` or split expressions), and have the first real self-hosted Apple runs prove it (sh-main: nothing has run there yet). Devon: plan store builds on Devon's own Mac or Xcode Cloud before April 2027. | no for the flip; yes for April 2027 |
| 21 | Extra: GitHub Releases still carry installer assets | OK | consumers §C; DOWNLOADS ("Releases are still made as the release record"). Publishers work on private. | None. | no |
| 22 | Extra: site `/download/` mirror | BREAKS→fix needed (still its own copy) | **2026-12-16 00:44Z:** `notiveloapp.com/download` lists `/download/Notivelo-mac.dmg`, `/download/Notivelo-Setup-x64.exe`, `/download/Notivelo-Setup-arm64.exe`; they are served by the site itself (200, no redirect; nginx-style etag `"6b218337-7be6ae"`, last-modified 2026-12-15 18:13Z) and differ from the downloads host's `latest/` files (dmg 8,119,982 vs 13,601,887 bytes; x64 exe 54,633,442 vs 55,263,212). The copy updated right after v1.5.93, so something syncs it; if it pulls from GitHub anonymously it stops after the flip (homelab question 5). Earlier: DOWNLOADS step 6: site download page and `/download/<file>` redirect move to the downloads host. Not confirmed deployed (v1.5.93 is on prod, but R2 holds only 1.5.88). | Manager/CI: after item 4, check `notiveloapp.com/download` and `/download/Notivelo-mac.dmg` redirect to the downloads host. | yes (visible download buttons) |
| 23 | Extra: README / docs links to releases | Mostly fixed on main; one doc line left (cosmetic) | **2026-12-16:** `git grep` on main finds no `github.com/devswartz/NoteApp` or `releases/latest` in `README.md` or `docs/ANDROID-SIGNING.md`; left: `docs/design/core-org-import.md:122` (`codeload.github.com/devswartz/NoteApp/tar.gz/$SHA`, needs a token after the flip) and `docs/store/app-store-listing.md:17` (item 9c). Earlier: audit-A rows 2, 3, 20; consumers B2, B5. `README.md:9,59,61`, `docs/ANDROID-SIGNING.md:4`, `docs/design/core-org-import.md:122` (needs a token after the flip). | Manager/CI edit links to `notiveloapp.com/download`. | no |
| 24 | Extra: Release-note link in update prompt | OK (verified) | **2026-12-16:** the 1.5.93 feed on both hosts has `"notes": "Notivelo 1.5.93"` and no `github` string. Earlier: audit-A row 21; on R2 the old 1.5.88 feed still says `See https://github.com/.../releases/tag/v1.5.88`. | Check the 1.5.93 feed no longer links to GitHub (part of item 4c). | no |
| 25 | Extra: `verify-deploy` and `verify` curl the public hostnames from the homelab | PENDING-VERIFY | sh-main "Not moved / open risks" (hairpin NAT). | Manager/CI: see it pass once on the Linux runner VM after the merge. | no |

## Runner verification

Filled in 2026-12-15 from the manager's run list. Numbers are GitHub Actions run ids; "at `sha`" is the commit the run used.

### `ci/self-hosted` (from main)

| Workflow | Status | Run | Note |
|---|---|---|---|
| flow-ci | GREEN | — | |
| rust | GREEN | 49545517683; 49600143195 at e54d1065 | Second run uses the per-runner Rust homes. |
| ci.yml | GREEN | 49588780180 | |
| e2e | GREEN | 49573139414 | |
| bdd web | GREEN | 49550949928 | |
| bdd android | GREEN | 49564155966 | |
| mobile android + ios | GREEN | 49565293051 | |
| desktop Windows x64 Tauri | GREEN | 49614498140 at c01e3bfb | On the Windows runner PC with the per-runner CARGO_HOME/RUSTUP_HOME. |
| desktop macOS signed build | GREEN (older config) | 49571691018 | Not yet proven on the new Rust config. |
| desktop windows-native | PENDING | 49623736292 at cb9fd65d | Earlier failures fixed on the way: `rust-home.sh` not found (49d0eee1); setup-dotnet had no write access to Program Files (d2b22382); Inno Setup per-user lookup (cb9fd65d). |
| desktop macOS on the new config | PENDING (not re-run) | — | Blocked on the Mac UI runner runner time. |

### `rewrite/ci-self-hosted` (from `rewrite/native`)

| Workflow | Status | Run | Note |
|---|---|---|---|
| Licences | GREEN | — | |
| Rewrite | GREEN | 49551050161 | |
| rust | GREEN | 49552371319 | |
| mac-runner smoke | GREEN | 49552571055 | |
| xcode-cloud list | GREEN | — | |
| windows-core x64 + arm64 | GREEN | 49565650841 | |
| windows x64 + arm64 build, tests, MSIX | GREEN | 49576300558 | |
| windows native x64, per-runner Rust homes | GREEN | 49600902935 | |
| android core | GREEN | 49556409440 | |
| android native incl. emulator UI tests | GREEN | 49575456997 | |
| apple core build (the Mac build runner) | GREEN | — | |
| BDD apple UI (Mac, after the testmanagerd fix) | GREEN | 49664631469 | Mac scenarios step passed (2 min): 10 passed, 0 failed, 25 pending. Run started with `apple_targets=mac` (e64a427a); its final summary check was red only for the missing iPad result, fixed in 8ddd0beb (a skipped target is not expected). |
| BDD apple UI (iPad) | GREEN | 49632743594 | iPad scenarios passed (87 min). Its Mac scenarios failed with "Timed out while enabling automation mode" (before the testmanagerd fix, see Incidents 3). |
| BDD apple UI (earlier) | FAILED / BLOCKED | 49582020613 | "Timed out while enabling automation mode" on the Mac UI runner; superseded by the two runs above. |
| desktop (dry run, release=false store=false) at 8ba74cbd | GREEN | 49632775106 | All jobs green incl. macOS (universal) and windows-native; `CARGO_HOME` is `.../_work/_nv-rust/cargo` (`scripts/ci/rust-home.sh`); no "Cleaning cargo/bin" (only rust-cache's registry and git cache cleaning under that home). windows-native alone: 49623736292, green. |
| apple-native checks (testflight=false) | PARTLY RED | 49632812727, 49685748210, 49712628228 | 49632812727: scroll test timed out recompiling. 49685748210 (compile once, 2026-12-16): build-for-testing 3m21; iPhone test-without-building ran 50 tests in ~9 min, 1 failed (NotiveloUnitTests.LegacyIDBTests.testPlantedPageDatabasesAreReadAndDeleted, both iterations: looking up a missing DB creates it on the iOS 26.2 x86_64 simulator; app code, not CI); iPad xcodebuild hung 30 min before testing started. Start watchdog + one retry added (3ec4673e), re-run 49712628228 (looks=false) pending. Mac screenshots (30 min) and Look (70 min) run to their step limits (continue-on-error). |

### Incidents

1. **rustup deleted by CI.** `Swatinem/rust-cache` (`cache-bin: true`) ran with `CARGO_HOME` set to the real `~/.cargo`, and its "Cleaning cargo/bin" step removed the tools.
   - Hit: the Windows runner PC (run 49579203622); the Mac UI runner, a Mac user account (run 49571691018); one of the Linux runners, shared `/home/runner/.cargo` (run 49564155966).
   - Homelab repaired the Windows runner PC and the Mac UI runner, and verified the Linux runner VM intact.
   - Fixed on `ci/self-hosted` (e54d1065 + c01e3bfb) and `rewrite/ci-self-hosted` (75563470 + 88284fa2).
   - The fix: per-runner `CARGO_HOME`/`RUSTUP_HOME` under `_work/_nv-rust` via `scripts/ci/rust-home.sh`, `cache-bin: false` everywhere, and rustup never installed by CI.
2. **CI installer smoke test left CI Notivelo 0.0.1.497 on the Windows runner PC** under the release AppId. The smoke test is now opt-in and uses a CI-only AppId (0a3f61ce, 83deeb93). Homelab's manual removal, and the check that Devon's own install is intact, are still to be confirmed.
3. **Mac UI tests: "Timed out while enabling automation mode" on the Mac UI runner.** A stale `testmanagerd` held the automation-mode prompt, and a runner restart does not clear it (49632743594 still failed after the 19:52Z restart). Fix: Homelab kills `gui/<uid>/com.apple.testmanagerd` while the Mac is idle, requested via the manager (done 2026-12-15 21:50Z). After it the Mac scenarios ran (49664631469, 10 passed, 0 failed). Next time: kill testmanagerd first, do not restart the runner.

### Open items from verification

- ~~Mac UI BDD on the Mac UI runner~~: green (49664631469, Mac 10 passed 0 failed 25 pending; iPad 49632743594). Whether the 25 pending scenarios matter is Devon's call.
- ~~desktop windows-native and desktop macOS on the new Rust config~~: green (49623736292; 49632775106 at 8ba74cbd).
- apple-native (49632812727): checks job red at "Scroll test (iPhone, iPad)". Error: `xcodebuild test on the iphone timed out after 20 minutes` (the UI-test target was still compiling, `** BUILD INTERRUPTED **`; no test ran), then the iPad half was cut off by the step's 35 min limit. Not an automation-mode error: the x86_64 Mac is too slow for the scroll test's build in its limits. Open until the limits are raised or the build is cached. **2026-12-16:** compile-once fix (25745d0a) works; remaining: the LegacyIDBTests failure (apps/apple fix needed) and the iPad start hang (watchdog 3ec4673e, run 49712628228).
- Homelab confirms 0.0.1.497 is removed from the Windows runner PC and Devon's own install is intact.

## Go/no-go

Ordered. Each line: owner, and whether it is done as of 2026-12-15. "Open" means not done.

1. **Devon**: set `DOWNLOADS_ACCESS_KEY_ID` and `DOWNLOADS_SECRET_ACCESS_KEY` as repo secrets (R2 token scoped to `notivelo-downloads`). `DOWNLOADS_S3_ENDPOINT` is already a variable. **Open.**
2. **Manager/CI**: re-run "Release v1.5.93 results" so v1.5.93 is published to R2 and as GitHub Latest; check `downloads.notiveloapp.com/latest/latest.json` says 1.5.93. **Open** (R2 is on 1.5.88, release is a draft).
3. **Devon (decision)**: accept the soak length. DOWNLOADS recommends 2 to 4 weeks public after step 2; the 2026-12-22 target leaves days. Anyone who skips the window must reinstall from notiveloapp.com/download. **Open.**
4. **Manager/CI**: confirm the site download page and `/download/<file>` redirect use the downloads host. **DONE 2026-12-17** (302 to downloads.notiveloapp.com/latest/...).
5. **Manager**: merge `ci/self-hosted` into main and `rewrite/ci-self-hosted` into `rewrite/native`; then grep all workflows for hosted `runs-on` labels (expect none). **Open** (on hold for the go). Synced PRs ready: #394 (main) and #395 (`rewrite/native`); release.yml's 6 lines still to do (Update 2026-12-17, item B).
6. **Manager/CI + homelab**: fill in "Runner verification" above, with at least one real green run per workflow family on the Linux runner VM, the build Mac and the Windows runner PC. **Partly done** (tables filled 2026-12-15; Mac UI BDD, desktop windows-native, desktop macOS and apple-native still open; 2026-12-16: apple-native compiles once now, blocked by an app test failure (LegacyIDBTests) and an iPad start hang, run 49712628228 pending).
   - 6a. **Devon (decision) / homelab**: Mac UI BDD green on the Mac UI runner, or accepted as not blocking the flip (Devon's call). **DONE**: Mac scenarios in 49664631469 had 10 passed, 0 failed, 25 pending; the iPad passed in 49632743594; e64a427a and 8ddd0beb (`apple_targets` and the summary fix on `rewrite/ci-self-hosted`).
   - 6b. **Manager/CI**: desktop windows-native + macOS green on the new Rust config. **DONE**: desktop 49632775106 at 8ba74cbd fully green, incl. macOS universal with `CARGO_HOME` under `_work/_nv-rust`; windows-native 49623736292 green; fixes 49d0eee1, d2b22382, cb9fd65d, 8ba74cbd.
   - 6c. **Homelab**: confirms 0.0.1.497 removed from the Windows runner PC (and Devon's own install intact). **Open.**
7. **Devon (click)**: github.com/settings/billing: plan Free, no payment method (or $0 budgets with "stop usage" on Actions and Packages), no larger runners. **Open.**
8. **Manager/CI**: delete the remaining artifacts and confirm total < 500 MB and the cache < 10 GB on flip day; confirm `retention-days` is on every upload on main and `rewrite/native` after the merges. **Partly done** (bulk cleanup done 2026-12-15; re-check needed).
9. **Devon + manager**: Apple core path. Secrets from step 1, first R2 `core/<key>/` publish, commit the pin line to `scripts/ci/apple-core.pin`. **Open.**
10. **Devon (click)**: Xcode Cloud's GitHub App has access to the private repo; App Store Connect workflow still starts. **Open.**
11. **Manager + Devon**: decide whether `apple-artifacts` is used; if yes, set `NOTEAPP_READ_TOKEN` there. **Open.**
12. **Homelab**: answer the five questions (anonymous ghcr pull, ghcr login, git clones, raw/release downloads, `sync-downloads.sh`). **Open.**
13. **Devon (click)**: check GHCR package visibility is Public for `noteapp` and `notivelo-site`; check PATs are not "public repositories only". **Open.**
14. **Devon (click)**: App Store Connect Marketing URL and Partner Center website not set to the repo URL. **Open.**
15. **Devon**: decide the Claude plugin install path (separate public repo or directory), and confirm no directory submission uses the repo URL. **Open.**
16. **Devon + manager**: approve and ship the `legal/privacy.md:106` rewording (after step 2). **Open.**
17. **Devon**: rulesets accepted (2026-12-15). **Done.**
18. **Devon (decision)**: secret-scanning mitigation (gitleaks pre-commit hook or self-hosted job), or accept the risk. **Open.**
19. **Flip day, Devon (click)**: set visibility to private. **Do not do this until 1 to 13 are done.**
20. **After the flip, manager/CI + homelab**: anonymous `curl` of `github.com/.../releases/latest/download/latest.json` returns 404; anonymous `docker pull ghcr.io/devswartz/noteapp:staging` works; `downloads.notiveloapp.com/latest/latest.json` works; push a no-op branch and watch one job per runner pool; one Xcode Cloud build. **Open.**
21. **Before April 2027, Devon + manager**: move store builds to Devon's Mac or Xcode Cloud for the iOS 27 SDK (item 20). **Open (not a flip blocker).**
