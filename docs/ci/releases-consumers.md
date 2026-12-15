# Who reads or publishes GitHub Releases of devswartz/NoteApp

Survey of 2026-12-15 (origin/main `13e1e44d`, origin/rewrite/native `91b0f009`), for the "repo stays public until CI is self-hosted" question. Read-only survey; nothing was changed.

**Anonymous access:** if the repo goes private, `github.com/devswartz/NoteApp/releases/...` (including `releases/latest/download/...`), `api.github.com/repos/devswartz/NoteApp/...` and the signed `objects.githubusercontent.com` redirects all return **404 without a token**. Every "reads" row below then breaks for anyone not signed in to GitHub. Store-distributed builds (App Store, TestFlight, Microsoft Store, Play) do not read releases, so visibility does not affect them.

**Migration status of the CI jobs (2026-12-15):** `ci/self-hosted` and `rewrite/ci-self-hosted` are not merged and have no PR.

## A. Installed clients that READ release assets (the hard part)

An installed build keeps the URL it was compiled with. Nothing on the server side can redirect it except by serving that same URL.

| # | Where (branch) | Reads | Installed versions that use it | Distribution | Effect if repo private |
|---|---|---|---|---|---|
| A1 | `apps/desktop/scripts/tauri.mjs:35-41` (main, native) writes `plugins.updater.endpoints` into the Tauri config at CI build time (`TAURI_UPDATER_ENDPOINT` overrides, default `https://github.com/devswartz/NoteApp/releases/latest/download/latest.json`). `tauri.conf.json` in the repo has no endpoint, so the baked-in value is whatever CI produced. | `latest.json`, then the per-platform bundle URLs inside it (`.app.tar.gz`, NSIS `-setup.exe`, `.msi`, each with `.sig`) | **Tauri desktop, every release from v0.1.0 (2026-11-04) to v1.5.92** that was built with signing keys (Mac .dmg and Windows NSIS/MSI installed from the website or GitHub). | Direct download (website mirror or GitHub). Mac was never in the Mac App Store as Tauri; Windows Tauri was never in the Store. | Update check fails silently, so these installs stop updating and cannot be told to move. **Cannot be redirected** (see section D). |
| A2 | `apps/apple/Sources/macOS/SelfUpdater.swift:178` (**native only**) `feed = https://github.com/devswartz/NoteApp/releases/latest/download/latest.json`; downloads the `darwin-*` `.app.tar.gz` and checks its minisign signature | `latest.json` + Mac bundle | Native Mac **direct-download** build only (introduced 2026-12-01, 3ad90368). Not in any `v*` tag yet (rewrite/native has not been merged; TestFlight builds are 1.99.x). Mac App Store / TestFlight builds do not use it. | Direct (not yet shipped); store builds unaffected | Not shipped to anyone yet, so the URL can still be changed before release. |
| A3 | `apps/windows/Notivelo.Windows/Data/UpdateRules.cs:22` (**native only**) `FeedUrl` = same `latest.json`; picks `windows-native-x86_64/aarch64` Inno installer, checks minisign | `latest.json` + `Notivelo-Setup-<v>-<arch>.exe` | Native Windows **direct** (Inno installer) builds; code from 2026-12-01 (60e43deb). Disabled when the package has Store identity, in test modes and for 0.0.x/1.0.0 dev versions. Not shipped in a v* tag from rewrite/native yet. | Direct (Inno) vs Microsoft Store/MSIX sideload. Store build unaffected. | Still unshipped: URL changeable now. |
| A4 | `apps/android-native/app/src/main/kotlin/com/notivelo/app/data/AppUpdate.kt:16` (**native only**) `FEED_URL` = same `latest.json`; shows a "new version available" toast only | `latest.json` | Native Android from 2026-12-06 (94f3bf59); not yet in a v* tag. | Play (toast hides? not verified) / APK sideload | Toast never appears; no install impact. |
| A5 | `src/components/NewWindowsAppBanner.tsx` (main, since v1.5.61, 2026-12-09) is web code in the Tauri app/web. It links to the site's `/download/` mirror (not GitHub). | none directly | n/a | n/a | No change (mirror, see B1). |

The same `latest.json` URL therefore serves **three generations** of clients: Tauri (A1, already installed), plus native Mac/Windows/Android (A2-A4, not shipped yet).

## B. Web / site consumers (can be repointed freely)

| # | Where | What | Notes |
|---|---|---|---|
| B1 | Homelab `sync-downloads.sh` (hourly, outside the repo; documented in `docs/RELEASING.md:130` and `site/nginx.conf:62`, `site/README.md:33`, `site/Dockerfile:3`) | **Reads** the Latest release's installers and `version.json` from GitHub and serves them from `notiveloapp.com/download/` (`Notivelo-mac.dmg`, `Notivelo-Setup-x64.exe`, `Notivelo-Setup-arm64.exe`; `site/src/build.py:1219-1232`). | Needs the GitHub API with anonymous access today. With a private repo it needs a token (or a different source). The script is not in this repo, so I could not read it: verify its auth and URLs. |
| B2 | `README.md:9,59,61` (main, native) | Links to `.../releases/latest` and `.../releases/latest/download/Notivelo.apk`. | Doc links; the README is only visible if the repo is. Change to the site's `/download/` links. |
| B3 | `legal/support.md:23` | Link to `github.com/devswartz/NoteApp/releases/latest`. | Published on the website/store listings: change to `notiveloapp.com/download`. |
| B4 | `Dockerfile:35`, `plugins/notivelo/.claude-plugin/plugin.json:13`, `plugins/notivelo/README.md:21` | repo URL / `claude plugin marketplace add devswartz/NoteApp` | Not Releases, but the plugin marketplace needs the repo public (or the plugin moved). |
| B5 | `docs/RELEASING.md`, `docs/STORE_RELEASES.md`, `docs/ANDROID-SIGNING.md`, `docs/IOS-SIGNING.md`, `docs/store/*`, `docs/HOMELAB_BRIEF.md` | Documentation of the above | Update after migration. |

## C. Publishers (write to Releases; need `contents: write`, work in a private repo)

| # | Where | Publishes | Asset URLs created |
|---|---|---|---|
| C1 | `.github/workflows/release.yml:250-266` (main) | Creates the release for tag `v*` (draft or `--latest=false`); calls `release-finish`. | `releases/tag/vX` |
| C2 | `.github/workflows/desktop.yml:147-174` and `:540-581` (main, native) | Tauri bundles + `latest.json` (`apps/desktop/scripts/latest-json.mjs:22-25` builds `https://github.com/<repo>/releases/download/<tag>/<asset>` URLs from `$GITHUB_REPOSITORY`); also the native Windows Inno installers (`Notivelo.iss`, job `windows-native`, since v1.5.14, 2026-12-07) as `windows-native-*` entries. | `releases/download/<tag>/...` and `latest/download/latest.json` |
| C3 | `.github/workflows/mobile.yml:146-148` (main, native) | Android `Notivelo.apk` (`gh release upload`). | `releases/latest/download/Notivelo.apk` (linked from README) |
| C4 | `scripts/release-finish.sh:84-108` + `.github/workflows/release-finish.yml` (main) | Copies missing assets from the previous Latest and publishes the draft with `--draft=false --latest`. | n/a |
| C5 | `.github/workflows/apple-core.yml:198-210` (native) | Prerelease `apple-core-prebuilt` with `NotiveloCore-<key>.tar.gz/.sha256` (CI cache); `scripts/ci/apple-core-fetch.sh:29-34` **reads** it (anonymous `api.github.com`, used by GitHub and Xcode Cloud). Also dispatches to `devswartz/apple-artifacts`. | Needs a token once private; Xcode Cloud has no token, so it breaks first. CI-only, not installed. |
| C6 | `.github/workflows/microsoft-store.yml:135`, `ci.yml:51`, `release.yml:132`, `scripts/release.sh:33` | Use `gh api` / `gh release view` on the repo with `GITHUB_TOKEN` | Fine in a private repo. |

Not used: softprops/action-gh-release, tauri-action releases, Sparkle appcast, `.appinstaller` files, `objects.githubusercontent.com` strings (none in the tree). The MSIX is built by `windows.yml` as a workflow artifact and sideloaded by hand; no AppInstaller feed exists.

## D. Can already-installed old versions be redirected?

- A1 (Tauri v0.1.0-v1.5.92, `…/releases/latest/download/latest.json`) is compiled in. GitHub redirects old URLs only if **this** repo is renamed or transferred (the old name then redirects to the new one, as long as no new repo takes the old name; the redirect needs the repo to be accessible to the downloader, so it does not help if the destination is private). A separate public repo like `devswartz/notivelo-releases` **cannot** take over `devswartz/NoteApp/...` URLs.
- So for the installed Tauri base there are only two ways: (1) keep **`devswartz/NoteApp` public with its releases** (the status quo), or (2) ship one last update through the existing URL: a final Tauri release whose updater endpoint and bundle URLs point to the new home (e.g. `https://notiveloapp.com/downloads/latest.json`). That release must be published while the repo is still public and everyone must have run it before privacy. Remaining users then need a manual reinstall from the site.
- Option 3: **transfer/rename** `devswartz/NoteApp` to something else while a **new public repo takes its place**? GitHub breaks redirects when a new repo takes the old name, and the new repo would have different (empty) release URLs, so only a repo that carries the same tags/assets would work. Not recommended.

## E. Suggested migration targets

1. **Public assets repo `devswartz/notivelo-releases`** (or just a bucket/homelab path): CI (C1-C3) publishes there with a PAT/app token (`gh release create --repo devswartz/notivelo-releases`), and `latest-json.mjs` gets the repo from an env var instead of `$GITHUB_REPOSITORY`. Source stays private.
2. **Serve `latest.json` from `https://notiveloapp.com/download/latest.json`** (the homelab mirror already exists, B1) and publish bundles to `/download/<tag>/`. This removes the GitHub dependency for readers and works with any CI. For the mirror, `latest.json` URLs must be rewritten to the site path (a script step; the minisign signatures stay valid since the files are unchanged).

What each consumer needs:

| Consumer | Change | Old installs |
|---|---|---|
| A1 Tauri | New endpoint via `TAURI_UPDATER_ENDPOINT` for new builds; ship one **bridging release** while the old URL is still public | Only those that run the bridging release |
| A2-A4 native | Change the 3 constants (`SelfUpdater.swift:178`, `UpdateRules.cs:22`, `AppUpdate.kt:16`) **before** the first release; nothing installed yet | None to redirect |
| B1 mirror | Source from the new repo/CI upload; or CI uploads directly | n/a |
| B2-B3 | Replace links with `notiveloapp.com/download` | n/a |
| C1-C5 | Add `--repo`, token secret; `apple-core-fetch.sh` default repo or a public artifact host | n/a |

Order: (1) change the native constants and docs now (cheap, nothing shipped); (2) run the new publishing path in parallel with the old one; (3) ship the bridging Tauri release and wait for adoption; (4) only then make `devswartz/NoteApp` private.

Open points: the homelab `sync-downloads.sh` and the `plugins/notivelo` marketplace are outside this survey; Android Play-vs-APK for A4 not verified.
