# Private-flip audit A: what reads devswartz/NoteApp anonymously

Date 2026-12-15. Read-only audit of `origin/main` and `origin/rewrite/native`, plus live anonymous curl checks. Scope: everything except GitHub **Release assets** (latest.json, appcast, MSIX/AppInstaller, APK, installers), which worker d66c0e64 covers by moving downloads to downloads.notiveloapp.com.

Once private, anonymous requests to github.com/devswartz/NoteApp/*, raw.githubusercontent.com, api.github.com/repos/devswartz/NoteApp/* and codeload/objects.githubusercontent.com return 404. Today all of them answer 200 (checked).

## Summary

Nothing in the **running product** (web app, server, MCP connector, App Store / Windows Store metadata URLs, notiveloapp.com pages) reads the repo anonymously except through Release assets. The live notiveloapp.com and app.notiveloapp.com pages were fetched: no repo links in the HTML, and the only `github.com/devswartz` string in the web bundle is the support-page text (row 5). The things that break are small, and mostly visible links or the Claude plugin install.

## Table

| # | Item (file, branch) | Reads from | Status | Fix |
|---|---|---|---|---|
| 1 | Self-update feeds: Windows `UpdateRules.cs:22`, Mac `SelfUpdater.swift:178` (also pins `url.host == "github.com"` at :260), Android `AppUpdate.kt:16`, Tauri `tauri.mjs`, `latest-json.mjs` (rewrite/native; Tauri on main) | `github.com/.../releases/latest/download/latest.json` | Covered by d66c0e64 | Their worker. Note for them: the Mac host check at `SelfUpdater.swift:260` rejects any non-github.com download URL, so it needs a code change too, and shipped builds keep the old feed URL (old versions stop updating unless the old URL is kept alive, e.g. as a public mirror or redirect). |
| 2 | README.md:9,59,61 (download buttons, APK link) | Releases | Covered by d66c0e64 for the target; the README itself is only visible to repo members once private | Update links to downloads.notiveloapp.com when that exists. |
| 3 | `docs/ANDROID-SIGNING.md:4`, `docs/audit/windows-direct-download.md` (feed/asset URLs) | Releases | Covered by d66c0e64 (docs only) | Update with the new URL. |
| 4 | site `/download/` mirror (`site/nginx.conf:62`, `sync-downloads.sh`) | Copies from the GitHub release on the homelab | UNKNOWN | notiveloapp.com/download/Notivelo-mac.dmg answers 200 now. Check how `sync-downloads.sh` fetches (anonymous curl of release assets would break, a token would not). It is outside the repo, so look on the homelab host. Likely replaced by d66c0e64's work. |
| 5 | `legal/support.md:23` ("download the latest version from github.com/devswartz/NoteApp/releases/latest"); shown at app.notiveloapp.com/support and baked into the web bundle (`index-*.js`) | User-visible link | BREAKS (dead link for visitors) | Change to the new downloads page (notiveloapp.com/download) and ship a web release. Old text stays in already-cached bundles. |
| 6 | `legal/privacy.md:106` says the desktop app checks GitHub for updates and GitHub sees the IP | User-visible text, served at app.notiveloapp.com/privacy | OK to read, but becomes wrong | Reword once updates come from downloads.notiveloapp.com; this is a policy change Devon must approve. The store listings point at app.notiveloapp.com/privacy, so no store re-submission is needed for the URL, only the text. |
| 7 | App Store Marketing URL `docs/store/app-store-listing.md:17` = `https://github.com/devswartz/NoteApp`; Windows Store "Website" `docs/store/windows-listing.md:21` (rewrite/native) | Value entered in App Store Connect / Partner Center | BREAKS if the live listing uses it (reviewers and users get 404) | In App Store Connect, set Marketing URL to https://notiveloapp.com; same for the Store website field (or leave empty). A metadata-only change, no new build. UNKNOWN whether the live listing really has it: check App Store Connect > App Information. |
| 8 | Support URL and Privacy URL in both listings, ChatGPT directory docs (`docs/store/chatgpt-directory/*`), `docs/app-store-privacy.md` | app.notiveloapp.com/support, /privacy (200) | OK | None. Checked: app.notiveloapp.com/privacy, /support, /terms all 200. notiveloapp.com/privacy and /terms are 404 (the site only has /support), so keep using the app. host. |
| 9 | Claude Code plugin: `plugins/notivelo/.claude-plugin/plugin.json:13` (`repository`), `plugins/notivelo/README.md:21`, `.claude-plugin/` marketplace on rewrite/native, `docs/store/claude-directory/checklist.md` (`claude plugin marketplace add devswartz/NoteApp`) | Claude clones the GitHub repo | BREAKS for anyone without repo access | Either keep the plugin installable from a small separate public repo (e.g. devswartz/notivelo-claude-plugin, synced from `plugins/notivelo`) or distribute through the Anthropic directory. Devon's own machines keep working if `gh` / git credentials are present. Update the README and checklist. If a directory submission already points at this repo, it breaks too: UNKNOWN, ask Devon. |
| 10 | AI connector / MCP server (`server/`, `https://app.notiveloapp.com/mcp`, manifest `docs/store/chatgpt-directory/package/{mcp,plugin}.json`) | No GitHub reads; `/mcp` answers 401 as designed | OK | None. grep of `server/` for github/raw/api.github.com found nothing. The ChatGPT/Claude directory metadata uses app.notiveloapp.com URLs. Check `plugin.json` `repository` field in the ChatGPT package if it exists (row 9 has the Claude one). |
| 11 | Deploy: `deploy/compose.yaml` pulls `ghcr.io/devswartz/noteapp:<tag>`; `noteapp-update@.service` runs `docker compose pull` | ghcr.io | OK now? ghcr.io/v2/... answers 401 anonymously (needs a token even for public packages, so not a clean test) | The package's own visibility is separate from the repo's; GitHub keeps a public package public when the repo goes private, but a private package linked to a repo needs `docker login ghcr.io` on the homelab (`deploy/README.md:21` already says so). Check on the homelab: `docker logout ghcr.io; docker pull ghcr.io/devswartz/noteapp:prod`. Same for `ghcr.io/devswartz/notivelo-site` (site/README.md:30). Fix if it fails: `docker login ghcr.io` with a read:packages PAT. |
| 12 | Homelab: git clone / pull of the repo | None found in the repo (deploy uses images only) | UNKNOWN | Scripts on the homelab itself are outside the repo. Ask the homelab agent whether any cron/script does `git clone`, `git pull` or `curl raw.githubusercontent...`. |
| 13 | `Dockerfile:35` label `org.opencontainers.image.source = https://github.com/devswartz/NoteApp` | Label only; ties the ghcr package to the repo | OK | None. Keep it (it is what links package permissions to the repo). |
| 14 | CI: `scripts/ci/apple-core-fetch.sh` (rewrite/native) downloads the `apple-core-prebuilt` release via api.github.com | api.github.com | OK if a token is set | Script sends `NV_CORE_TOKEN`/`GITHUB_TOKEN` if present, anonymous otherwise. In Actions GITHUB_TOKEN is automatic. In **Xcode Cloud** the secret env var `NV_CORE_TOKEN` must exist (fine-grained, Contents: read on this repo) or the fetch exits 3 and the build compiles the core itself (slow, may time out). UNKNOWN whether it is set: check the Xcode Cloud workflow's environment. |
| 15 | Xcode Cloud checkout (`apps/apple/ci_scripts/ci_post_clone.sh`, `.github/workflows/xcode-cloud.yml`) | App Store Connect's own repository connection | OK | Xcode Cloud reaches the repo through the Apple-GitHub app authorisation, not anonymously. After the flip, confirm the GitHub App for Xcode Cloud still has access (App Store Connect > Xcode Cloud > Settings). |
| 16 | `.github/workflows/apple-core.yml:240`, `docs/ci/apple-artifacts-core.yml` | api.github.com dispatches to the *other* repo devswartz/apple-artifacts using a token | OK (authenticated) | None; that repo's own visibility is unaffected. |
| 17 | `cargo install uniffi-bindgen-cs --git https://github.com/NordSecurity/...` in bdd/desktop/windows workflows, `scripts/ci/self-hosted-env.sh`; Capacitor SPM, rustls maven archive | Other people's public repos | OK | None. |
| 18 | Self-hosted CI runners (scripts/ci/self-hosted-env.sh) | Register with a runner token; checkout uses the job token | OK | None, but private repos need the runner token to be repo-scoped. Existing registrations are unaffected. |
| 19 | GitHub Actions on a private repo | Billing, not anonymous reads | UNKNOWN | Free tier for private repos is 2000 min/month (Linux), macOS costs 10x. See [[ci zero cost]] in memory: Devon wants $0. Hosted jobs may stop when the quota ends. Not an anonymous-read issue; flagged because the flip causes it. |
| 20 | `CHANGELOG.md:3,544` ("PR numbers refer to github.com/devswartz/NoteApp"), `docs/HOMELAB_BRIEF.md:7`, `docs/DESKTOP.md`, `docs/design/core-org-import.md:122` (`curl https://codeload.github.com/devswartz/NoteApp/tar.gz/$SHA`), `docs/handoff-2026-12-01.md:56` ("(public)") | Docs only | OK / harmless | `core-org-import.md:122` is a documented command that needs `-H "Authorization: Bearer $TOKEN"` after the flip. The handoff line says "public" (stale). Not user-visible: the changelog is also rendered in-app? UNKNOWN, grep the web app for CHANGELOG use if relevant. |
| 21 | Release notes text `notes: "See https://github.com/<repo>/releases/tag/<tag>"` (`latest-json.mjs:33/41`) shown in the update prompt | Release page link | BREAKS as a link | Covered by d66c0e64 (same file); suggest pointing at notiveloapp.com/changelog or dropping the link. |
| 22 | Web app `src/platform/tauri/updates.ts` (main and rewrite/native) | Tauri updater plugin, endpoint from `tauri.mjs` | Covered by d66c0e64 | Same feed as row 1. |
| 23 | Legal files `legal/privacy.md`, `legal/terms.md` | Served from the app, not from GitHub | OK | Only row 5 and 6 text issues. |
| 24 | fastlane / store-assets | No fastlane directory in the repo; listing text lives in `docs/store/*.md` and is typed into App Store Connect | OK | See row 7. |
| 25 | Site (`site/`): live notiveloapp.com home, /support, /download | Links checked: only app.notiveloapp.com, apps.apple.com and /download/* (mirror) | OK | Depends on row 4 for the installers. |

## Live checks (anonymous, 2026-12-15, before the flip)

| URL | Result | After flip |
|---|---|---|
| notiveloapp.com, /support, /download, /download/Notivelo-mac.dmg | 200 | OK if the mirror (row 4) still gets its files |
| notiveloapp.com/privacy, /terms, /legal | 404 (do not exist) | n/a |
| app.notiveloapp.com, /login, /about, /privacy, /support, /terms, /health | 200 | OK |
| app.notiveloapp.com/mcp | 401 (expected) | OK |
| github.com/devswartz/NoteApp, raw.githubusercontent.com/.../README.md, api.github.com/repos/devswartz/NoteApp | 200 | 404 |
| github.com/.../releases/latest/download/latest.json | 200 (redirect to release-assets.githubusercontent.com) | 404, d66c0e64 |
| ghcr.io/v2/devswartz/noteapp/manifests/prod | 401 | depends on package visibility (row 11) |

## Do these before the flip (priority)

1. Row 9: decide where the Claude plugin is installed from.
2. Row 7: change the App Store / Store marketing URL if it is the repo.
3. Row 14 and 15: confirm the Xcode Cloud secret and GitHub App access.
4. Row 11 and 12: confirm the homelab can pull ghcr images logged in, and that no homelab script clones or fetches raw files.
5. Row 5 and 6: text changes (support link, privacy wording), after downloads.notiveloapp.com exists.
