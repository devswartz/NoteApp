# Private flip audit B: devswartz/NoteApp public -> private (GitHub Free, user account)

Audited 2026-12-15, read-only (GET only, no secret values read). Repo is public today (`visibility: public`, `forks_count: 0`, `has_pages: false`).
gh scopes lacked `read:packages` and `user`: package settings and the Pages/billing pages of the account could not be read (marked UNKNOWN).

## Summary table

| # | Item | Verdict | One-line reason |
|---|------|---------|-----------------|
| 1 | GitHub Pages | OK | No Pages site on NoteApp or on any other devswartz repo checked (404) |
| 2 | Webhooks | OK | `hooks` = `[]` |
| 3 | Rulesets / branch protection | BREAKS (soft, ACCEPTED 2026-12-15) | One active ruleset "Main Protection"; stops being enforced on private Free |
| 4 | Deploy keys | OK | `keys` = `[]` (nothing to break) |
| 5 | Collaborators / invites | OK | Only devswartz (admin); no invitations |
| 6 | Forks | OK | 0 forks |
| 7 | Dependabot / CodeQL / secret scanning | OK, one thing stops | No dependabot.yml, no CodeQL workflow, code scanning "not-configured"; secret scanning + push protection (enabled today) stop |
| 8 | Actions settings / environments | OK | No environments; permissions read-only default; fork approval irrelevant with 0 forks |
| 9 | Billing / limits | BREAKS unless handled | Hosted-runner compute is capped at $12/month, artifacts 1.1 GB vs 500 MB, GHCR + release downloads see below |
| 10 | Tokens | UNKNOWN (check) | Cross-repo tokens exist; see list |
| 11 | Other repos using NoteApp | BREAKS (2) | apple-artifacts needs NOTEAPP_READ_TOKEN (not set); anonymous updater feed URLs break |
| + | Anonymous release downloads (not in the brief) | **BREAKS - biggest item** | App self-updaters fetch `releases/latest/download/latest.json` anonymously |
| + | GHCR images used by the homelab | UNKNOWN | Currently anonymous-pullable; package visibility must be checked |

## Biggest finding: anonymous release URLs break

Private repo release assets need authentication. These hard-coded URLs fetch with no token, so every installed copy loses auto-update the moment the repo goes private:

- `apps/android-native/app/src/main/kotlin/com/notivelo/app/data/AppUpdate.kt:16` `FEED_URL = https://github.com/devswartz/NoteApp/releases/latest/download/latest.json` (rewrite/native)
- `apps/apple/Sources/macOS/SelfUpdater.swift:178` same URL (rewrite/native)
- `apps/windows/Notivelo.Windows/Data/UpdateRules.cs:22` same URL (rewrite/native)
- `apps/desktop/scripts/tauri.mjs:35-41` Tauri updater endpoint `https://github.com/<repo>/releases/latest/download/latest.json` (main and rewrite/native), overridable with `TAURI_UPDATER_ENDPOINT`
- `apps/desktop/scripts/latest-json.mjs` writes asset URLs `https://github.com/<repo>/releases/download/<tag>/<asset>` into latest.json (the downloads themselves are also anonymous)

Latest release `v1.5.88` has 219 assets, so the release is the distribution channel.
FIX (before flipping): publish `latest.json` plus the installer assets somewhere public, for example the existing `notivelo-site` (its container serves `/srv/downloads`, per Casa docs `notivelo-site-autoupdate.md`) or a new small PUBLIC repo for releases. Point `FEED_URL`, `UpdateRules.FeedUrl` and `TAURI_UPDATER_ENDPOINT` (and the URLs `latest-json.mjs` generates) at it and ship that build BEFORE going private; installed apps keep the old URL until they update, so the last public-repo release must already contain the new feed URL. Store builds (App Store, Microsoft Store, TestFlight) are unaffected; this hits the direct-download Mac/Windows/Android installs.
Also `docs/ci/apple-core-prebuilt` flow: `scripts/ci/apple-core-fetch.sh` supports a token (`NV_CORE_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN`) and falls back to anonymous, so in Actions it keeps working; in Xcode Cloud the secret env var `NV_CORE_TOKEN` (fine-grained, Contents read-only on NoteApp) must be set or the post-clone step fails. UNKNOWN whether it is set: check in App Store Connect > Xcode Cloud > workflow > Environment.

## 1. GitHub Pages: OK
`gh api repos/devswartz/NoteApp/pages` -> 404 Not Found; `has_pages: false`. No workflow on main/rewrite/native uses `deploy-pages`/`upload-pages-artifact`. The marketing site is `site.yml` -> `ghcr.io/devswartz/notivelo-site`, not Pages. `pages` also returns 404 on stavro, stavro-graphics, Casa, larder-server, suite. Nothing goes down.
Docs: "Any published GitHub Pages site will be automatically unpublished" (on Free) when a public repo goes private, https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/setting-repository-visibility ; Free plan lists "GitHub Pages in public repositories", https://docs.github.com/en/get-started/learning-about-github/githubs-plans

## 2. Webhooks: OK
`gh api .../hooks` -> `[]`. No consumers; visibility irrelevant. (Homelab deploy is a timer pulling GHCR every 5 min, not a webhook.)

## 3. Rulesets / branch protection: BREAKS (soft), nothing to fix but know it
- **ACCEPTED by Devon 2026-12-15: main loses ruleset enforcement on private Free; no GitHub Pro.**
- `rulesets`: one, id 26696134 "Main Protection", target branch, enforcement `active`, include `~DEFAULT_BRANCH` (main), no bypass actors. Rules: `deletion`, `non_fast_forward`, `required_status_checks` with contexts `check`, `docker`, `e2e`, each `integration_id: 15368` (= GitHub Actions app), `strict: false`, `do_not_enforce_on_create: false`.
- `branches/main/protection` and `branches/rewrite/native/protection` -> 404 "Branch not protected" (classic protection not used). rewrite/native has no ruleset (conditions only match the default branch).
- Tie to Actions: the three required checks are produced by GitHub-Actions-app jobs in `ci.yml` (`check`, `docker`, `e2e` job names). They still run when private (self-hosted runners are free), so checks stay green/red, but...
- On Free + private, rulesets and protected branches are not available: plans page lists "Protected branches" only under Pro for private repos; the rulesets doc scopes rulesets for private repos to "GitHub Team and GitHub Enterprise" plans (and the older GitHub UI text says "Upgrade to GitHub Pro or make this repository public to enable this feature"). GitHub keeps the ruleset record but does not enforce it. Effect: force-push and deletion of main become possible and a merge no longer waits for `check`/`docker`/`e2e`. The "merge-tree check, no PRs" workflow Devon uses does not depend on it, but agents/mistakes could now force-push main. Mitigation: none free; keep CI-green discipline in tooling (the release workflow already gates on e2e per docs/ci/test-policy.md). Verify after flipping at https://github.com/devswartz/NoteApp/settings/rules (expect an upgrade banner).
Docs: https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets ; https://docs.github.com/en/get-started/learning-about-github/githubs-plans

## 4. Deploy keys: OK
`gh api .../keys` -> `[]`. No deploy keys; nothing to list. (Homelab pulls images from GHCR, not git.)

## 5. Collaborators and invitations: OK
`collaborators`: devswartz only (role admin). `invitations`: `[]`. Nobody loses access. Free plan allows unlimited collaborators on private repos.

## 6. Forks: OK
`forks_count: 0`, `forks` list empty. Docs (quote): "GitHub will detach public forks of the public repository and put them into a new network." (they stay public) - setting-repository-visibility page above. Nothing relied on. Stars/watchers are erased on the flip.

## 7. Dependabot, CodeQL, secret scanning: OK; secret scanning stops
- `security_and_analysis`: dependabot_security_updates `disabled`; secret_scanning `enabled`; push_protection `enabled`; validity checks and non-provider patterns disabled. Dependabot alerts API: 403 "Dependabot alerts are disabled for this repository."
- Code scanning default setup: `state: not-configured`. No `.github/dependabot.yml` on origin/main or origin/rewrite/native; no workflow mentions codeql/dependabot on either branch. So CodeQL and Dependabot are not in use; nothing breaks.
- Stops: free secret scanning (alerts + push protection) is public-repo only; on private it needs GitHub Secret Protection (paid). Dependabot alerts stay free on private (plans page lists "Dependabot alerts" for Free). If Devon later enables Dependabot version updates, its PRs are same-repo, so the same-repo guard (`GITHUB_REPOSITORY = devswartz/NoteApp` check in apple-core.yml) lets them use self-hosted runners; note Dependabot-triggered runs get read-only token and cannot read Actions secrets (only Dependabot secrets).
- Since secrets exist in this repo's history risk: the public history already may be scraped; making private does not un-leak.

## 8. Actions settings: OK
- `actions/permissions`: enabled, `allowed_actions: all`, `sha_pinning_required: false`.
- `actions/permissions/workflow`: default `read`, `can_approve_pull_request_reviews: false`.
- `fork-pr-contributor-approval`: `all_external_contributors`. With 0 forks and private repo this is moot (private repo fork PR settings default to not running workflows from forks).
- `environments`: `total_count: 0`. No required reviewers / wait timers in use, so the Free private-repo limitation (environment protection rules are public-only on Free; plans page: "Deployment protection rules for public repositories") affects nothing. Workflows reference no `environment:`.
- Repo Actions secrets (names only, 22): APPLE_API_ISSUER, APPLE_API_KEY, APPLE_API_KEY_P8, APPLE_CERTIFICATE(_PASSWORD), APPLE_DEV_CERTIFICATE(_PASSWORD), APPLE_MAS_* (6), APPLE_TEAM_ID, ASC_ISSUER_ID, ASC_KEY_ID, ASC_KEY_P8, MS_STORE_* (4), TAURI_SIGNING_PRIVATE_KEY(_PASSWORD). Variables: APPLE_DEV_CERTIFICATE_SERIAL, LEGACY_PROD_HOSTS, TAURI_UPDATER_PUBKEY. Referenced in workflows but NOT set (pre-existing, unrelated to the flip): APPLE_ARTIFACTS_DISPATCH_TOKEN, WINDOWS_CERT_*, TRUSTED_SIGNING_*, AZURE_*, ANDROID_*, FIREBASE_GOOGLE_SERVICES_JSON, APPLE_ID/APPLE_PASSWORD (LEGACY_PROD_HOSTS is a variable, referenced as secret).
- Runners: two self-hosted online (`homepc` labels notivelo-win; `workpc`). Self-hosted jobs stay free on private.

## 9. Billing / limits on GitHub Free, private repo
Docs: https://docs.github.com/en/billing/managing-billing-for-your-products/about-billing-for-github-actions : table row "GitHub Free | 500 MB | $12 USD | 10 GB"; "usage is blocked once you consume the included compute usage"; "Actions cache storage is a separate allowance of 10 GB per repository"; the 500 MB artifact storage "is shared with GitHub Packages"; self-hosted runners "are free and don't reduce your included compute usage". Plans page: "500 MB GitHub Packages storage", "$12 USD of included compute usage per month", "120 GitHub Codespaces core hours", "GitHub Pages in public repositories".
- Compute: public-repo hosted runner use is free today; private is metered against $12/month (e.g. ~1,500 Linux min at $0.008). Any `ubuntu-latest`/`macos-latest`/`windows-latest` job counts; self-hosted jobs do not. With no payment method the limit is hard: jobs are blocked once the $12 is gone (and with a payment method, budget $0 blocks the same). The brief's rule (all jobs on self-hosted) is the mitigation; confirm every job's `runs-on` is self-hosted before the flip (this audit did not enumerate runs-on; owner of the CI audit should).
- Artifacts: repo currently holds 5,485 artifacts, ~1.11 GB (cap 500 MB shared with Packages). On private Free, uploads fail once over quota and old artifacts only expire on retention. Fix: delete old artifacts / lower retention-days before the flip.
- Cache: 220 caches, ~814 MB, under the 10 GB per-repo cap. OK.
- GHCR: images `ghcr.io/devswartz/noteapp` and `notivelo-site` currently answer anonymous token+tag list with HTTP 200, i.e. visibility is public. A package's visibility is its own setting, so it should stay public after the repo flips (UNKNOWN: cannot read package settings, no read:packages). Public packages are free; private packages count against 500 MB storage + transfer. If a package were to turn private, the homelab timers (`noteapp-update@{prod,staging}`, `notivelo-site-update.sh`, "public pull works", no login) would stop pulling. Check at https://github.com/users/devswartz/packages/container/noteapp/settings (and `notivelo-site`) that visibility is Public, and re-test with `curl` after the flip.
- Release assets (219 in latest) do not count against the 500 MB quota but are not anonymous any more (see biggest finding).
- Codespaces: 120 core hours/month on Free; unused here.
- Pages: unavailable (unused).

## 10. Tokens (names only)
Workflow token uses on origin/main and origin/rewrite/native: `github.token` / `secrets.GITHUB_TOKEN` (ci.yml, desktop.yml, microsoft-store.yml, mobile.yml, publish.yml, release*.yml, site.yml, apple-*.yml, bdd.yml, store-screenshots.yml; GHCR login in publish.yml, release.yml, site.yml): works on private (needs `packages: write` permission in those jobs, already working today). `release.yml` dispatches workflows with `gh workflow run` using GITHUB_TOKEN: fine.
Cross-repo:
- `APPLE_ARTIFACTS_DISPATCH_TOKEN` (apple-core.yml:234, apple-native.yml:512, rust.yml:136, rewrite/native only): POST repository_dispatch to private `devswartz/apple-artifacts`. Not set as a repo secret today (secret list above), so the apple-artifacts path is either unused or the secret is configured elsewhere. A token with access to a private repo already works for private; the flip does not change it, but a fine-grained token restricted to "Public repositories" would not. Check at https://github.com/settings/personal-access-tokens (Repository access: must include apple-artifacts).
- `NOTEAPP_READ_TOKEN` in `devswartz/apple-artifacts` (notivelo-core.yml, runs on `buildmac2014` self-hosted macOS): reads NoteApp, "without it anonymously, which works only while NoteApp is public". `gh api repos/devswartz/apple-artifacts/actions/secrets` -> `[]`: the secret is NOT SET. BREAKS at the flip. FIX: create a fine-grained PAT, repository devswartz/NoteApp only, Contents: Read-only, and set it as Actions secret `NOTEAPP_READ_TOKEN` in devswartz/apple-artifacts BEFORE flipping (https://github.com/settings/personal-access-tokens/new ; https://github.com/devswartz/apple-artifacts/settings/secrets/actions). Note the reverse token `NOTEAPP_RELEASE_TOKEN` (Contents read/write on NoteApp, docs/ci/apple-artifacts-core.yml) only if that variant is used.
- `NV_CORE_TOKEN` (Xcode Cloud env var, see top): Contents read-only on NoteApp.
- Tokens used outside Actions that this audit cannot see (homelab, casa runner, MCP, Claude plugin installs of `devswartz/NoteApp` via `plugins/notivelo/.claude-plugin/plugin.json` `repository`): UNKNOWN. Check https://github.com/settings/tokens and https://github.com/settings/personal-access-tokens for any "public repositories only" fine-grained token and for classic tokens' scopes (classic `repo` scope works on private).

## 11. Other devswartz repos that use NoteApp
Repos (31): private: church-platform, suite, stavro, suite-files, suite-lists, suite-sheets, suite-docs, suite-slides, apple-artifacts, home-assistant, X32-Simulator, movies-tv, tv-box, blender-models, service-scheduler, Audio-Sync, trading, thymble-ios, office-reno, thymble, cleaning-scheduler, car-rental, Snapshot-Update-Function, TeamCentralDocPrinting, PrintDrawingQueue, BOMBatchPrinting. Public: NoteApp, stavro-graphics, Casa, larder-server, PetersenTestingAPP, KitItems. None archived, none forks. `site` and `upb` do not exist as repos (404).
Workflows fetched (`.github/workflows`) in suite, stavro, stavro-graphics, Casa, apple-artifacts, larder-server, suite-files/lists/sheets/docs/slides; code search `NoteApp user:devswartz`.
| Repo | Reference | Auth | Verdict |
|------|-----------|------|---------|
| apple-artifacts (private) | notivelo-core.yml clones `github.com/devswartz/NoteApp.git` and reads NoteApp heads | `NOTEAPP_READ_TOKEN` if set (not set) else anonymous | BREAKS until secret is set (fix in item 10) |
| Casa (public) | ios.yml comment only ("shares Apple team ... with Notivelo"); docs mention the ghcr image and `noteapp-update` timers | no checkout of NoteApp | OK |
| suite, suite-files/lists/sheets/slides (private) | CLAUDE.md prose only ("devswartz/NoteApp reference implementation"); ci.yml do not reference NoteApp | none | OK (docs link will 404 for outsiders only) |
| home-assistant, church-platform | docs text only | none | OK |
| stavro, stavro-graphics, larder-server, suite-docs | no NoteApp reference in workflows | none | OK |
Not visible to this audit: the homelab hosts (CT115/CT102 pull `ghcr.io/devswartz/noteapp:{staging,prod}` and `notivelo-site:prod` anonymously, per Casa `docs/ops/notivelo-site-autoupdate.md`), the casa runner/worktree flows (use gh auth, fine) and any Claude plugin marketplace pointing at this repo (anonymous install of `plugins/notivelo` from GitHub would break for others, work for Devon's authenticated git).

## Pre-flip checklist (in order)
1. Move the update feed (`latest.json` + installers) to a public location and ship a release whose updaters point there (BREAKS otherwise).
2. Create `NOTEAPP_READ_TOKEN` in apple-artifacts; set `NV_CORE_TOKEN` in Xcode Cloud if used.
3. Verify GHCR packages `noteapp` and `notivelo-site` are Public.
4. Delete old artifacts (1.1 GB vs 500 MB) and confirm every job is self-hosted.
5. Accept loss of ruleset enforcement and secret scanning.
6. After the flip: curl anonymous `releases/latest/download/latest.json` (expect 404), pull GHCR anonymously (expect 200), push a no-op branch and watch one self-hosted job.
