# Private flip: go / no-go (devswartz/NoteApp)

Compiled 2026-12-15 from the audits and the live repo state (read-only; nothing was changed, dispatched or cancelled).
Target: `devswartz/NoteApp` private by 2026-12-22, GitHub Actions at $0, every CI job on self-hosted runners (homelab
VM132, buildmac2014, homepc). Xcode Cloud free tier is the fallback. Prod is on v1.5.93.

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

## Headline

**Current verdict: NO-GO.** Three things block the flip today:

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
| 2 | Artifacts and caches cleanup | OK for 2026-12-15 (done) / PENDING-VERIFY for the flip day | facts "Cleanup 2026-12-15": 6,153 artifacts (181.3 GB) deleted, 197 caches (10.69 GB) cleared; 9 artifacts (~0.27 GB) left from in-progress runs. `retention-days` set on every upload on the self-hosted branches (sh-main "Artifact retention" 1 to 7 days; sh-rewrite "Rules every job follows"). | Manager/CI: re-run the artifact delete once the last run finishes, and re-check `actions/artifacts` total is under 500 MB on flip day. The retention fix only protects after the two merges (item 6), because the old workflows on main still use 14/30/90 days. | yes (500 MB cap blocks uploads) |
| 3 | GHCR images `noteapp`, `notivelo-site` | OK now; PENDING-VERIFY after the flip | facts "GHCR": anonymous manifest pulls 200 for `noteapp:staging/prod/v1.5.58`, `notivelo-site:staging/prod`; audit-B §9 (package visibility is its own setting; expected to stay public). Package settings page unreadable (no `read:packages`). | Post-flip check (homelab or Devon): `docker logout ghcr.io; docker pull ghcr.io/devswartz/noteapp:staging` with no `~/.docker/config.json`, also `notivelo-site:prod`. Fallback if it fails: `docker login ghcr.io` on the homelab with a classic PAT with `read:packages`. Before the flip Devon can check Package settings > Visibility = Public (github.com/users/devswartz/packages/container/noteapp/settings). Keep both public. | no |
| 4 | Installed Tauri desktop v0.1.0 – v1.5.92 reads `github.com/devswartz/NoteApp/releases/latest/download/latest.json` | BREAKS→fix needed (bridge not yet published); soak PENDING-VERIFY | consumers §A1, §D; DOWNLOADS "The bridge release and going private". PR #334 **merged** (2026-12-15 15:16). v1.5.93 notes: "Downloads and app updates now come from our own host, downloads.notiveloapp.com ... (#334)", and `git merge-base --is-ancestor origin/downloads-host v1.5.93` is true, so v1.5.93 **is** the bridge in code. But release `v1.5.93` is a **draft** and R2 `latest/latest.json` = **1.5.88**; run 49581501255 failed at the downloads step (secrets missing). | **Remains:** (a) Devon sets secrets `DOWNLOADS_ACCESS_KEY_ID` and `DOWNLOADS_SECRET_ACCESS_KEY` (R2 token, Object Read & Write on `notivelo-downloads` only; do not paste into chat or the repo) at github.com/devswartz/NoteApp/settings/secrets/actions; (b) manager/CI re-runs "Release v1.5.93 results" so v1.5.93 is copied to R2 and published as GitHub Latest; (c) manager/CI checks `https://downloads.notiveloapp.com/latest/latest.json` reports 1.5.93; (d) soak: DOWNLOADS step 7 says keep the repo public 2 to 4 weeks after the bridge is Latest. Devon decides whether to shorten it. Anyone who never opens the app in the soak is stranded and must reinstall from notiveloapp.com/download. Do not re-run the workflow without the manager's go (this doc did not). | yes |
| 5 | Native updaters unshipped: `SelfUpdater.swift`, `UpdateRules.cs`, `AppUpdate.kt` | OK (nothing installed uses them yet) | consumers §A2 to A4. On `origin/rewrite/native` all three now point at `https://downloads.notiveloapp.com/latest/latest.json` (`SelfUpdater.swift:178`, `UpdateRules.cs:22`, `AppUpdate.kt:16`), and the Mac host pin is `downloads.notiveloapp.com` (`SelfUpdater.swift:260`). DOWNLOADS lists `rewrite/downloads-host` as merged into `rewrite/native` (verified: it is an ancestor). Native Windows direct builds 1.5.37 – 1.5.88 (`native-windows-v*` tags) still carry the GitHub feed, same bridge rule as item 4. | Note only. Make sure the first native direct-download release is cut from a commit that contains the downloads-host merge. Owner: native workstream. | no |
| 6 | Merge `ci/self-hosted` → main and `rewrite/ci-self-hosted` → `rewrite/native` | BREAKS→fix needed (both **not merged**, on hold) | consumers header ("not merged and have no PR"); `git merge-base --is-ancestor` on both is false (checked 2026-12-15). sh-main per-job table; sh-rewrite "per workflow: old → new". | Manager: give the go and merge both **before** the flip. After the merges, grep every workflow on both branches for `ubuntu-`, `macos-`, `windows-`, `xcode-27` in `runs-on`; expect none. Until then hosted jobs run, and after the flip they are blocked. Note the sh-main branch was only YAML-parsed, no real runs (sh-main "Not validated"). | yes |
| 7 | Self-hosted verification status per workflow | PENDING (partly green; see "Runner verification" below) | Runner verification tables (2026-12-15) | Open: desktop windows-native and macOS on the new Rust config, Mac UI BDD on buildmac2014-ui, apple-native. | yes |
| 8 | Claude plugin marketplace add of `devswartz/NoteApp` | BREAKS→fix needed | audit-A row 9; consumers B4. `plugins/notivelo/.claude-plugin/plugin.json:13`, `plugins/notivelo/README.md:21`, `docs/store/claude-directory/checklist.md`. Anonymous `claude plugin marketplace add devswartz/NoteApp` fails once private; Devon's own authenticated git keeps working. | Devon decides: (a) small separate public repo (e.g. `devswartz/notivelo-claude-plugin`) synced from `plugins/notivelo`, or (b) Anthropic directory only. Manager/CI then updates the README and checklist. Whether a directory submission already points at the repo: see item 14. | no (outsiders only) unless a live directory entry uses it |
| 9a | `legal/support.md:23` | OK (already fixed on main) | `origin/main` line 23 now reads "download the latest version from notiveloapp.com/download". audit-A row 5 flagged the GitHub link; it is gone. Already-cached web bundles may keep the old text. | None. | no |
| 9b | `legal/privacy.md:106` wording | BREAKS→fix needed (text becomes wrong) | `origin/main` line 106: "**GitHub**, only for the desktop app: it checks GitHub for updates and downloads them from there, so GitHub sees your IP address". audit-A row 6. After v1.5.93 the updater asks downloads.notiveloapp.com (Cloudflare R2). | Devon approves the policy wording (it is a policy change); manager/CI edits and ships it with a web release. Reword to name the downloads host, not GitHub. Do it after the bridge is Latest, since older installs still use GitHub until then. | no |
| 9c | Marketing URLs `docs/store/app-store-listing.md:17` and `windows-listing.md:21` | UNKNOWN (whether the live listings use it) / BREAKS if they do | `origin/main` `app-store-listing.md:17` = `https://github.com/devswartz/NoteApp`; `origin/rewrite/native` `windows-listing.md:21` = same (or "leave empty"). audit-A row 7. | Devon (click): App Store Connect > App Information > Marketing URL; Partner Center > Store listing > Website. Set to `https://notiveloapp.com` (metadata only, no new build). Manager/CI updates the two docs. | no (404 link only) |
| 10 | `scripts/ci/apple-core-fetch.sh` anonymous fetch | BREAKS→fix in place (on `rewrite/ci-self-hosted`, not merged); still needs secrets and a first publish | sh-rewrite "Private flip: Xcode Cloud core fetch": self-hosted jobs send `GH_TOKEN: ${{ github.token }}`; Xcode Cloud (no token) fetches from `downloads.notiveloapp.com/core/<key>/` and checks a pinned SHA-256 in `scripts/ci/apple-core.pin`. audit-A row 14; audit-B §10. | Still needed: (a) Devon sets `DOWNLOADS_ACCESS_KEY_ID` and `DOWNLOADS_SECRET_ACCESS_KEY` (same as item 4; `DOWNLOADS_S3_ENDPOINT` variable exists); (b) merge the branch (item 6); (c) first successful `apple-core.yml` `publish` to R2, then commit the pin line `<key> <sha256>` (or `bash scripts/ci/apple-core-pin.sh`) to `rewrite/native`; (d) optional: set `NV_CORE_REQUIRE_PIN=1` in the Xcode Cloud workflow. Accepted trade-off: the compiled core (no source) becomes publicly downloadable. Until (c), Xcode Cloud uses the weaker `.sha256`-next-to-file check and logs a warning. Owner: Devon (secrets), manager/CI (rest). | yes if Xcode Cloud is the fallback or the store path (it fails anonymously otherwise) |
| 11 | `apple-artifacts` `notivelo-core.yml` needs `NOTEAPP_READ_TOKEN` | BREAKS→fix needed | audit-B §10 and §11: `gh api repos/devswartz/apple-artifacts/actions/secrets` = `[]`, so the secret is **not set**; the workflow reads NoteApp anonymously today. Note: `rewrite/ci-self-hosted` removes the `dispatch` job to apple-artifacts (sh-rewrite apple-core row), and inventory §5.10 calls the apple-artifacts trick unnecessary once private. | Manager decides whether `apple-artifacts` is still used. If yes, Devon creates a fine-grained PAT (repository `devswartz/NoteApp` only, Contents: Read-only; github.com/settings/personal-access-tokens/new) and sets it as `NOTEAPP_READ_TOKEN` in `devswartz/apple-artifacts` secrets. If no, mark the workflow retired. | yes if still used, otherwise no |
| 12 | PATs restricted to "public repositories only", including `APPLE_ARTIFACTS_DISPATCH_TOKEN` | UNKNOWN | audit-B §10: `APPLE_ARTIFACTS_DISPATCH_TOKEN` is not in the repo secret list (only `SUITE_PACKAGES_TOKEN` is an extra name today), so it is unused or kept elsewhere. Tokens outside Actions (homelab, casa runner, MCP, plugin installs) cannot be seen. | Devon (click): github.com/settings/personal-access-tokens, check each fine-grained token's "Repository access" (must not be "Public repositories only" if it needs NoteApp or apple-artifacts); github.com/settings/tokens, classic tokens need `repo` scope. Also check `SUITE_PACKAGES_TOKEN` (what it reads). | no, unless a live token is public-only |
| 13 | Xcode Cloud's GitHub App access to the private repo | UNKNOWN | audit-A row 15: Xcode Cloud reaches the repo through the Apple-GitHub App, not anonymously. Nobody has confirmed the App's repo access. | Devon (click): GitHub > Settings > Applications > Xcode Cloud / "App Store Connect" app > Repository access includes `NoteApp`; App Store Connect > Xcode Cloud > Settings > Source repositories. After the flip start one Xcode Cloud build (or `xcode-cloud.yml`) to confirm checkout works. | yes if Xcode Cloud is the store-build path |
| 14 | AI connector Directory submissions that reference repo URLs | PENDING-VERIFY | audit-A row 10: `server/` and `/mcp` read no GitHub; ChatGPT/Claude package metadata uses `app.notiveloapp.com` URLs. Row 9: a Claude directory entry pointing at this repo would break (UNKNOWN). Per memory the Directory submission steps are still with Devon (not yet submitted). | Manager/CI: grep `docs/store/chatgpt-directory/package/{mcp,plugin}.json` for `github.com`. Devon: confirm nothing is submitted with a repo URL; if a submission exists, edit it before the flip. | no |
| 15 | Homelab `sync-downloads.sh` auth, and any homelab git clones | UNKNOWN | audit-A rows 4 and 12; facts "Homelab asks 1 to 5"; consumers B1. The script is outside the repo. DOWNLOADS step 6: after the site deploy the script and the `/srv/downloads` mount can be retired, because the site reads from the downloads host. | Homelab answers the five questions in facts (anonymous ghcr pull, ghcr login token type, any `devswartz/NoteApp` clone and how it authenticates, any raw/releases/api downloads in cron or systemd, how `sync-downloads.sh` fetches). Then retire `sync-downloads.sh` once the site is on the downloads host. Do not print tokens. | yes (anonymous clones or fetches break) |
| 16 | Rulesets and branch protection not enforced on private Free | ACCEPTED (Devon, 2026-12-15) | audit-B §3: ruleset 26696134 "Main Protection" (deletion, non_fast_forward, required checks `check`, `docker`, `e2e`) stops being enforced; no GitHub Pro. | None. Risk to know: force-push and deletion of main become possible and merges no longer wait for checks. Keep the CI-green discipline in tooling. After the flip look at `/settings/rules` for the upgrade banner. | no |
| 17 | Secret scanning and push protection stop on private Free | BREAKS→fix needed (mitigation optional, risk accepted by default) | audit-B §7 (enabled today, public-only on Free). History may already have been scraped; going private does not un-leak. | Manager/CI proposes a mitigation: a local `pre-commit` gitleaks hook (cheap, per machine), or a self-hosted gitleaks job on notivelo-linux (runs on push, free). Devon picks. Until then the risk is unmitigated. | no |
| 18a | GitHub Pages | OK | audit-B §1: `has_pages: false`, no Pages workflow; marketing site is `site.yml` → `ghcr.io/devswartz/notivelo-site`. | None. | no |
| 18b | Webhooks, deploy keys | OK | audit-B §2 and §4: `hooks = []`, `keys = []`. | None. | no |
| 18c | Collaborators, forks | OK | audit-B §5 and §6: only devswartz, no invitations, 0 forks. Stars and watchers are erased on the flip. | None. | no |
| 18d | Dependabot, CodeQL | OK | audit-B §7: no `dependabot.yml`, no CodeQL workflow. Dependabot alerts stay free on private if wanted. | None. | no |
| 18e | Environments, Actions settings | OK | audit-B §8: `environments.total_count = 0`; default token read-only; fork approval moot. Fork PRs: sh-main/sh-rewrite add a same-repo guard on every job with a `pull_request` trigger and no workflow uses `pull_request_target`. | None. The guards only exist after the item 6 merges. | no |
| 18f | Repo secrets referenced but not set | UNKNOWN (pre-existing, not caused by the flip) | audit-B §8: `APPLE_ARTIFACTS_DISPATCH_TOKEN`, `WINDOWS_CERT_*`, `TRUSTED_SIGNING_*`, `AZURE_*`, `ANDROID_*`, `FIREBASE_GOOGLE_SERVICES_JSON`, `APPLE_ID`, `APPLE_PASSWORD` are used by workflows but not in the secret list. Release jobs that need them were failing or skipped before. | Manager/CI: confirm none is needed for the next release; otherwise Devon adds them. Not a flip blocker by itself. | no |
| 19a | Mac TCC and automation mode | OK (verified 2026-12-15, after killing the stale testmanagerd) | Enabled by homelab on 2026-12-15. sh-main "Software each runner needs" (Accessibility/Automation for the runner, no sleep or lock). BDD apple UI runs 49582020613 and 49632743594 failed with "Timed out while enabling automation mode" on buildmac2014-ui, even after a runner restart; a stale `testmanagerd` was the cause, killed by Homelab on 2026-12-15 21:50Z. Mac scenarios then ran: 49664631469, 10 passed, 0 failed. | None. If it recurs, kill `gui/501/com.apple.testmanagerd` while the Mac is idle (request via the manager). | no for the flip; yes for a TestFlight/BDD gate that depends on UI tests |
| 19b | Windows UI-test, store-screenshot, bdd-windows jobs: dispatch-only, no `notivelo-win-ui` runner | OK (manager decision, not a blocker) | sh-rewrite "Windows UI jobs: manual only (manager decision, 2026-12-15)"; sh-main bdd.yml windows row. Inputs that route there default to off. | None. | no |
| 19c | Microsoft Store packaging gated on `windows-uitest` and bdd windows | BREAKS→fix needed (for Store releases only) | sh-rewrite: `windows-store` needs `windows-uitest` and `bdd`; `store_package=true` runs both, which need a `notivelo-win-ui` runner that does not exist. | Manager decides before the next Store release: either a manual run with a win-ui runner on homepc (Devon logged in, homelab adds the label), or a gate decision to waive FlaUI for that release. | no for the flip |
| 19d | VM132 memory and Android emulator limits | OK (in place) | sh-rewrite "Rules every job follows": memory raised to 22 GB (8 GB swap first; applies after the homelab restart), one emulator job at a time via concurrency group `nv-android-emulator`, Gradle capped (`-Xmx2g`, workers 2, `--no-daemon`). Caveat: one pending job per group; the older pending job is cancelled and needs a re-dispatch. | Manager: confirm the 22 GB restart happened (PENDING-VERIFY). | no |
| 19e | VM132 check suites ~5x slower than hosted | OK (known cost) | Manager-supplied figure; sh-main "e2e shards run one after another (about 4x longer)" with one runner. Apple: 143 runs/30 days at ~30 min on an Intel 2014 Mac (inventory §3.2) may exceed the 150-minute `apple-checks` timeout. | Manager/CI: raise timeouts or accept slower merges. The required-check discipline is gone anyway (item 16). | no |
| 19f | homepc is Devon's desktop; installer smoke test left a CI copy (0.0.1.497) | PENDING-VERIFY | sh-rewrite "Other homepc rules": the smoke test is OFF by default and uses its own AppId `{5F0C9A7E-...}` and folder, never the real install. A previous test left CI copy 0.0.1.497; homelab is removing it (removal not yet confirmed). | Homelab removes it and confirms; the smoke test now uses CI-only AppIds (0a3f61ce, 83deeb93), see Runner verification incidents; Devon confirms Apps & features shows no `Notivelo CI smoke` or 0.0.1.497 entry. Windows jobs only run on a tag, a release or a dispatch and wait while the PC sleeps. | no |
| 20 | Xcode 26.3 on Intel vs Xcode-27-assuming code | UNKNOWN (risk) | facts §A: Xcode 26.x is accepted today (iOS 26 SDK minimum since 2026-04-28); **iOS 27 SDK required from about April 2027** (probably ~2027-04-27/28, no exact date given; macOS is not on Apple's list). macOS 27 is Apple silicon only; buildmac2014 is Intel and tops out at Xcode 26.3 (inventory §5.1, R3). Code written against Xcode 27 (more than 10 `Commands`, long type-check expressions) will fail on 26.3. | Manager/CI: keep new code compiling on 26.3 (gate it with `#available` or split expressions), and have the first real self-hosted Apple runs prove it (sh-main: nothing has run there yet). Devon: plan store builds on his own Mac or Xcode Cloud before April 2027. | no for the flip; yes for April 2027 |
| 21 | Extra: GitHub Releases still carry installer assets | OK | consumers §C; DOWNLOADS ("Releases are still made as the release record"). Publishers work on private. | None. | no |
| 22 | Extra: site `/download/` mirror | PENDING-VERIFY | DOWNLOADS step 6: site download page and `/download/<file>` redirect move to the downloads host. Not confirmed deployed (v1.5.93 is on prod, but R2 holds only 1.5.88). | Manager/CI: after item 4, check `notiveloapp.com/download` and `/download/Notivelo-mac.dmg` redirect to the downloads host. | yes (visible download buttons) |
| 23 | Extra: README / docs links to releases | BREAKS→fix needed (cosmetic) | audit-A rows 2, 3, 20; consumers B2, B5. `README.md:9,59,61`, `docs/ANDROID-SIGNING.md:4`, `docs/design/core-org-import.md:122` (needs a token after the flip). | Manager/CI edit links to `notiveloapp.com/download`. | no |
| 24 | Extra: Release-note link in update prompt | OK (fixed on main by #334) | audit-A row 21; on R2 the old 1.5.88 feed still says `See https://github.com/.../releases/tag/v1.5.88`. | Check the 1.5.93 feed no longer links to GitHub (part of item 4c). | no |
| 25 | Extra: `verify-deploy` and `verify` curl the public hostnames from the homelab | PENDING-VERIFY | sh-main "Not moved / open risks" (hairpin NAT). | Manager/CI: see it pass once on VM132 after the merge. | no |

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
| desktop Windows x64 Tauri | GREEN | 49614498140 at c01e3bfb | On homepc with the per-runner CARGO_HOME/RUSTUP_HOME. |
| desktop macOS signed build | GREEN (older config) | 49571691018 | Not yet proven on the new Rust config. |
| desktop windows-native | PENDING | 49623736292 at cb9fd65d | Earlier failures fixed on the way: `rust-home.sh` not found (49d0eee1); setup-dotnet had no write access to Program Files (d2b22382); Inno Setup per-user lookup (cb9fd65d). |
| desktop macOS on the new config | PENDING (not re-run) | — | Blocked on buildmac2014-ui runner time. |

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
| apple core build (buildmac2014-build) | GREEN | — | |
| BDD apple UI (Mac, after the testmanagerd fix) | GREEN | 49664631469 | Mac scenarios step passed (2 min): 10 passed, 0 failed, 25 pending. Run started with `apple_targets=mac` (e64a427a); its final summary check was red only for the missing iPad result, fixed in 8ddd0beb (a skipped target is not expected). |
| BDD apple UI (iPad) | GREEN | 49632743594 | iPad scenarios passed (87 min). Its Mac scenarios failed with "Timed out while enabling automation mode" (before the testmanagerd fix, see Incidents 3). |
| BDD apple UI (earlier) | FAILED / BLOCKED | 49582020613 | "Timed out while enabling automation mode" on buildmac2014-ui; superseded by the two runs above. |
| desktop (dry run, release=false store=false) at 8ba74cbd | GREEN | 49632775106 | All jobs green incl. macOS (universal) and windows-native; `CARGO_HOME` is `.../_work/_nv-rust/cargo` (`scripts/ci/rust-home.sh`); no "Cleaning cargo/bin" (only rust-cache's registry and git cache cleaning under that home). windows-native alone: 49623736292, green. |
| apple-native checks (testflight=false) | PARTLY RED | 49632812727 | Mac build and Mac screenshots (20 min step limit hit, step still green), Look (50 min, green) passed. "Scroll test (iPhone, iPad)" failed, see Open items. |

### Incidents

1. **rustup deleted by CI.** `Swatinem/rust-cache` (`cache-bin: true`) ran with `CARGO_HOME` set to the real `~/.cargo`, and its "Cleaning cargo/bin" step removed the tools.
   - Hit: homepc (run 49579203622); buildmac2014-ui, Devon's Mac account (run 49571691018); VM132 homelab-linux-1-d, shared `/home/runner/.cargo` (run 49564155966).
   - Homelab repaired homepc and buildmac2014-ui, and verified VM132 intact.
   - Fixed on `ci/self-hosted` (e54d1065 + c01e3bfb) and `rewrite/ci-self-hosted` (75563470 + 88284fa2).
   - The fix: per-runner `CARGO_HOME`/`RUSTUP_HOME` under `_work/_nv-rust` via `scripts/ci/rust-home.sh`, `cache-bin: false` everywhere, and rustup never installed by CI.
2. **CI installer smoke test left CI Notivelo 0.0.1.497 on homepc** under the release AppId. The smoke test is now opt-in and uses a CI-only AppId (0a3f61ce, 83deeb93). Homelab's manual removal, and the check that Devon's own install is intact, are still to be confirmed.
3. **Mac UI tests: "Timed out while enabling automation mode" on buildmac2014-ui.** A stale `testmanagerd` held the automation-mode prompt, and a runner restart does not clear it (49632743594 still failed after the 19:52Z restart). Fix: Homelab kills `gui/501/com.apple.testmanagerd` while the Mac is idle, requested via the manager (done 2026-12-15 21:50Z). After it the Mac scenarios ran (49664631469, 10 passed, 0 failed). Next time: kill testmanagerd first, do not restart the runner.

### Open items from verification

- ~~Mac UI BDD on buildmac2014-ui~~: green (49664631469, Mac 10 passed 0 failed 25 pending; iPad 49632743594). Whether the 25 pending scenarios matter is Devon's call.
- ~~desktop windows-native and desktop macOS on the new Rust config~~: green (49623736292; 49632775106 at 8ba74cbd).
- apple-native (49632812727): checks job red at "Scroll test (iPhone, iPad)". Error: `xcodebuild test on the iphone timed out after 20 minutes` (the UI-test target was still compiling, `** BUILD INTERRUPTED **`; no test ran), then the iPad half was cut off by the step's 35 min limit. Not an automation-mode error: the x86_64 Mac is too slow for the scroll test's build in its limits. Open until the limits are raised or the build is cached.
- Homelab confirms 0.0.1.497 is removed from homepc and Devon's own install is intact.

## Go/no-go

Ordered. Each line: owner, and whether it is done as of 2026-12-15. "Open" means not done.

1. **Devon**: set `DOWNLOADS_ACCESS_KEY_ID` and `DOWNLOADS_SECRET_ACCESS_KEY` as repo secrets (R2 token scoped to `notivelo-downloads`). `DOWNLOADS_S3_ENDPOINT` is already a variable. **Open.**
2. **Manager/CI**: re-run "Release v1.5.93 results" so v1.5.93 is published to R2 and as GitHub Latest; check `downloads.notiveloapp.com/latest/latest.json` says 1.5.93. **Open** (R2 is on 1.5.88, release is a draft).
3. **Devon (decision)**: accept the soak length. DOWNLOADS recommends 2 to 4 weeks public after step 2; the 2026-12-22 target leaves days. Anyone who skips the window must reinstall from notiveloapp.com/download. **Open.**
4. **Manager/CI**: confirm the site download page and `/download/<file>` redirect use the downloads host. **Open / PENDING-VERIFY.**
5. **Manager**: merge `ci/self-hosted` into main and `rewrite/ci-self-hosted` into `rewrite/native`; then grep all workflows for hosted `runs-on` labels (expect none). **Open** (on hold for the go).
6. **Manager/CI + homelab**: fill in "Runner verification" above, with at least one real green run per workflow family on VM132, buildmac2014 and homepc. **Partly done** (tables filled 2026-12-15; Mac UI BDD, desktop windows-native, desktop macOS and apple-native still open).
   - 6a. **Devon (decision) / homelab**: Mac UI BDD green on buildmac2014-ui, or accepted as not blocking the flip (Devon's call). **DONE**: Mac scenarios in 49664631469 had 10 passed, 0 failed, 25 pending; the iPad passed in 49632743594; e64a427a and 8ddd0beb (`apple_targets` and the summary fix on `rewrite/ci-self-hosted`).
   - 6b. **Manager/CI**: desktop windows-native + macOS green on the new Rust config. **DONE**: desktop 49632775106 at 8ba74cbd fully green, incl. macOS universal with `CARGO_HOME` under `_work/_nv-rust`; windows-native 49623736292 green; fixes 49d0eee1, d2b22382, cb9fd65d, 8ba74cbd.
   - 6c. **Homelab**: confirms 0.0.1.497 removed from homepc (and Devon's own install intact). **Open.**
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
