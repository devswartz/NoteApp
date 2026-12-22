# Downloads host: downloads.notiveloapp.com

Installers and the updater feed are served from our own host, **https://downloads.notiveloapp.com**, not from GitHub
Releases. This lets the repository go private without breaking downloads or auto-update. GitHub Releases are still made
(during the move and as the release record), but nothing a user runs depends on them any more.

## What it is

- Cloudflare **R2 bucket `notivelo-downloads`** (account of notiveloapp.com), public through the custom domain
  `downloads.notiveloapp.com` (R2 → bucket → Settings → Custom Domains). The bucket is used only for this; it holds no
  user data, because a custom domain makes the whole bucket public. User files stay in `notivelo-prod` / `notivelo-staging`.
- CORS: `GET`/`HEAD` from `https://notiveloapp.com` and `https://www.notiveloapp.com` (the download page reads
  `version.json`).

## Layout

| Key | What | Cache-Control |
|---|---|---|
| `releases/vX.Y.Z/<file>` | every mirrored file of a release, under its GitHub name (installers, `.sig`, `Notivelo.app.tar.gz`, `latest.json`) | `public, max-age=86400` |
| `latest/latest.json` | the updater feed: Tauri desktop (from v1.5.93), native Windows, native Mac, native Android | `public, max-age=60` |
| `latest/version.json` | `{"version", "files": {stable name: bytes}}` for the website's download page | `public, max-age=60` |
| `latest/Notivelo-mac.dmg`, `Notivelo-windows-setup.exe`, `Notivelo-windows.msi` | newest Tauri installers, stable names | `public, max-age=300` |
| `latest/Notivelo-Setup-x64.exe`, `Notivelo-Setup-arm64.exe` | newest native Windows installers | `public, max-age=300` |
| `latest/Notivelo.apk` | newest Android APK (when a release has one) | `public, max-age=300` |

`latest.json`'s bundle URLs point at `releases/vX.Y.Z/…` on this host (`apps/desktop/scripts/latest-json.mjs`, and
`scripts/publish-downloads.sh` rewrites any GitHub URL in a carried-over feed to the same file here).

**Signatures are unchanged.** Every app verifies the downloaded update with minisign against the public key compiled into
it (Tauri: `TAURI_UPDATER_PUBKEY`; native Windows: `UpdateRules.PublicKey`; native Mac: `SelfUpdater`), whatever host the
file comes from. The native Mac updater additionally pins the archive's host, which moves from `github.com` to
`downloads.notiveloapp.com`.

## How a release gets there

`scripts/release-finish.sh` (Release results) does it right before publishing the GitHub release as Latest:

1. `publish-downloads.sh select <version>` picks this version's files, the newest installer of each kind (+ `.sig`) and
   `latest.json` from the release's assets (the release carries ~200 older files over; those aren't copied).
2. `publish-downloads.sh upload <dir> <tag> --latest` puts them under `releases/<tag>/`, checks every URL in
   `latest.json` exists in the bucket, then writes the stable names, `version.json` and, last, `latest/latest.json`.
3. `publish-downloads.sh check <version>` reads the public `latest/latest.json` back.
4. Only then is the GitHub release published as Latest. If any step fails, the release stays a draft and the results row
   says `NOT published: downloads host …`.

Credentials (workflow `release-finish.yml`):

| Name | Kind | Value |
|---|---|---|
| `DOWNLOADS_S3_ENDPOINT` | repo **variable** | `https://<account id>.r2.cloudflarestorage.com` |
| `DOWNLOADS_ACCESS_KEY_ID` | repo **secret** | access key of an R2 API token with **Object Read & Write** on `notivelo-downloads` only |
| `DOWNLOADS_SECRET_ACCESS_KEY` | repo **secret** | its secret |

Use a token scoped to this one bucket, not the server's R2 key (that one also reaches user files).

By hand (e.g. a backfill or a re-publish), with the same three variables exported:

```bash
dir=$(mktemp -d)
gh release view vX.Y.Z --json assets -q '.assets[].name' | bash scripts/publish-downloads.sh select X.Y.Z |
  while read -r a; do gh release download vX.Y.Z -p "$a" -D "$dir"; done
bash scripts/publish-downloads.sh upload "$dir" vX.Y.Z --latest   # DRY_RUN=1 to only print
bash scripts/publish-downloads.sh check X.Y.Z
```

v1.5.88 (the Latest release on 2026-12-15) was copied this way, so the host already serves a full set.

## Who reads what

| Client | Feed / links | Follows the move? |
|---|---|---|
| Tauri desktop v0.1.0 – v1.5.92 | `github.com/devswartz/NoteApp/releases/latest/download/latest.json` (compiled in) | only by updating to v1.5.93 or later **while the repo is public** |
| Tauri desktop v1.5.93 and later | `downloads.notiveloapp.com/latest/latest.json` | yes |
| Native Windows (direct download) v1.5.37 – v1.5.88 (`native-windows-v*` tags) | the GitHub feed (`UpdateRules.FeedUrl`) | only by updating to v1.5.93 or later while public |
| Native Windows built from rewrite/native after the `rewrite/downloads-host` merge | the downloads host | yes |
| Native Mac (`SelfUpdater`), native Android (`AppUpdate`) | the downloads host once built from that merge; today they ship only through the App Store / TestFlight / not at all, so no direct-download copy is affected | n/a |
| Microsoft Store, App Store, TestFlight builds | their stores | not affected |
| Web app's "Get the apps", the old Windows app's "Install" banner (`shared/config.ts` `DOWNLOADS_URL`) | `downloads.notiveloapp.com/latest/…` | yes; older bundles link `notiveloapp.com/download/<file>`, which nginx redirects to the same file |
| Website download page (`site/`) | `downloads.notiveloapp.com/latest/…`, `version.json` | yes |
| Capacitor Android APK | no updater | n/a (no APK has been published) |

The Tauri app checks **once per launch** (also on *Check for Updates…*). The native Windows app checks shortly after launch, every
4 hours while it runs and after the PC wakes up (older versions: once per launch); it asks once per version and day
(`Data/UpdateSchedule.cs`). Both ask before installing. An installed copy only reaches the new host if someone opens it, and accepts the update, during the bridge window.

## The bridge release and going private

The order matters: GitHub's `releases/latest/download/latest.json` stops answering anonymously the moment the repo is
private, and every installed copy older than the bridge then never sees another update.

1. **Done (2026-12-15):** bucket, CORS, custom domain, v1.5.88 copied to the host.
2. Set the three `DOWNLOADS_*` values above (scoped token).
3. Merge `rewrite/downloads-host` into `rewrite/native` (native Windows, Mac and Android feeds → this host).
4. Merge `downloads-host` into `main` (Tauri endpoint, `latest.json` URLs, release-finish copy step, site, docs).
5. Release **v1.5.93** from main with Windows in the plan (it is automatic: `apps/desktop/` changed and the native
   Windows source changed). Release results copies it to this host, then publishes it as GitHub Latest. Its
   `latest.json` (on GitHub and here) names files on this host, so old copies fetch the feed from GitHub and the
   installer from here, check its signature as always, and from then on ask this host.
6. Deploy the site (download page → this host, `/download/<file>` → redirect). After that the homelab's
   `sync-downloads.sh` and the `/srv/downloads` bind mount can be retired.
7. **Soak:** keep the repo public for **at least 2 weeks, preferably 4**, after v1.5.93 is Latest. Most daily users
   relaunch within days. Watch R2 request counts to `releases/v1.5.93/` (Cloudflare dashboard) level off. No further
   release is needed during the soak (any later release also carries the new endpoint).
8. Make the repository private. Then check `https://downloads.notiveloapp.com/latest/latest.json` and a download from the
   site again.

Anyone who didn't open the app during the soak is **stranded** on their version: the app keeps working against the server,
but never updates itself. They have to download the new installer once from https://notiveloapp.com/download (the old
app's update banner and login "update app" screen already point there).

Other things that stop working once private (not part of the downloads): the `apple-core-prebuilt` GitHub prerelease that
`scripts/ci/apple-core-fetch.sh` reads anonymously (Xcode Cloud), anonymous `git clone`, and installing the Claude plugin
from the repo's marketplace. See `docs/ci/releases-consumers.md` (branch `ci/releases-consumers`).
