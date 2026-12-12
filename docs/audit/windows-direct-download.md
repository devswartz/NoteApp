# Windows direct download (installer from the website)

Written 2026-12-06. Branch `rewrite/windows-installer` (from `rewrite/windows-store-identity`). Nothing is merged, tagged, published or deployed.

## Why an installer .exe, not MSIX

An unsigned MSIX cannot be installed by normal users (0x800B010A). The direct-download format is therefore an unpackaged, self-contained installer: Devon accepts one SmartScreen warning ("Windows protected your PC", More info, Run anyway). The Store build stays the packaged MSIX with its own identity; the installer has none (it is the same unpackaged output as the portable zip, built with `-p:WindowsPackageType=None`).

## What CI builds (workflow `windows.yml`, job `windows`, "Installer" steps; script `apps/windows/installer/Notivelo.iss`)

- Inno Setup 6 (`choco install innosetup`, on the runner), run for x64 and arm64 from `portable-<arch>/Notivelo`.
- `Notivelo-Setup-x64.exe`, `Notivelo-Setup-arm64.exe`; artifacts `notivelo-windows-x64-setup`, `notivelo-windows-arm64-setup` (14 days). Runs on every push to `rewrite/**` (same job as the portable zip; adds roughly a minute).
- Per user: `{localappdata}\Programs\Notivelo`, `PrivilegesRequired=lowest` (no admin prompt, HKCU only). Start menu folder "Notivelo", optional desktop shortcut (unticked by default), uninstaller in Apps & features (display name "Notivelo").
- In-place upgrade: stable `AppId` `{8B4C2E1A-6D3F-4A57-9E0B-5C7D1F2A9B34}` (never change it), `CloseApplications=yes` closes a running Notivelo. The version is the `AppVersion` define: CI uses `0.0.1.<run number>`.
- Smoke test on the runner (x64): `/VERYSILENT /SUPPRESSMSGBOXES`, then checks `Notivelo.exe`, the uninstaller, the Start menu link and the Apps & features key; tries to launch it for 8 seconds (advisory only: a GUI app on a headless runner may exit; it never fails the job); runs the setup again (must leave exactly one uninstall entry); silent-uninstalls and checks the files and key are gone. arm64 is built but not run (no arm64 runner).

## Signing (not done; no certificate)

The installer is unsigned, so SmartScreen warns (and Edge/Chrome may call the download "uncommon"). Signing steps already exist and are skipped without secrets, so adding a certificate later needs only repository secrets:

| Mode | Secrets (Actions) |
| --- | --- |
| Azure Trusted Signing (`azure/trusted-signing-action`) | `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `TRUSTED_SIGNING_ENDPOINT`, `TRUSTED_SIGNING_ACCOUNT`, `TRUSTED_SIGNING_PROFILE` (signs the x64 setup exe; add a second step with `files-folder: installer-arm64` for arm64) |
| Certificate (OV/EV `.pfx`) | `WINDOWS_CERT_PFX_BASE64`, `WINDOWS_CERT_PASSWORD` (signs `Notivelo.exe`, `nv_core.dll` before packaging, then both setup exes, via `signtool` with a timestamp) |

A new OV certificate still shows SmartScreen until reputation builds; EV and Trusted Signing (public-trust profile) do much better. That is Devon's decision; the workflow does not care.

## Publishing from the release workflow (on main) — proposal, not done

Today `desktop.yml` builds the Tauri apps on a `v*` tag, uploads the bundles to the GitHub release and writes `latest.json` with `apps/desktop/scripts/latest-json.mjs`. The homelab's `sync-downloads.sh` (not in this repo) mirrors the release assets to `/srv/downloads` with stable names, which `site/nginx.conf` serves at `https://notiveloapp.com/download/…`.

To ship the native installer the same way:

1. **Build**: a `windows-installer` job in the release workflow (or `workflow_call` of the `windows.yml` steps) on the tag, passing the tag's version as the Inno `AppVersion` (e.g. `/DAppVersion=1.99.5.0`; Inno wants numeric parts, strip `v`).
2. **Name the release asset with the version** (see the signature note below): `Notivelo-Setup-<version>-x64.exe` and `-arm64.exe` (the artifact copy `Notivelo-Setup-x64.exe` is the stable-name one the website uses).
3. **Upload** both to the GitHub release (`gh release upload "$TAG" ...`), like the desktop bundles.
4. **Website**: have `sync-downloads.sh` also copy the x64 asset to `/srv/downloads/Notivelo-Setup-x64.exe` (and arm64), the stable names the page links to (see below). The nginx `exe` mime type is already set.
5. **Updater feed** (`latest.json`): add entries, see next section.

## `latest.json` and what the native updater expects (from `apps/windows/Notivelo.Windows/Data/UpdateRules.cs`)

The app reads `https://github.com/devswartz/NoteApp/releases/latest/download/latest.json` (the Tauri updater format). `UpdateRules.Pick` takes the entry `platforms["windows-native-<arch>"]` (arch `x86_64` or `aarch64`) or `platforms["windows-<arch>"]` carrying `"app": "native"`. The Tauri app's `windows-x86_64` entry (its own NSIS installer) is ignored by the native app on purpose. Needed:

```json
{
  "version": "1.99.5",
  "notes": "See https://github.com/devswartz/NoteApp/releases/tag/v1.99.5",
  "pub_date": "2026-12-10T12:00:00Z",
  "platforms": {
    "windows-native-x86_64": {
      "url": "https://github.com/devswartz/NoteApp/releases/download/v1.99.5/Notivelo-Setup-1.99.5-x64.exe",
      "signature": "<base64 of the .sig file text>"
    },
    "windows-native-aarch64": { "url": ".../Notivelo-Setup-1.99.5-arm64.exe", "signature": "..." }
  }
}
```

- `url` must be https and end in `.exe` (kind Exe), `.msi` or `.msix`. The download is capped at 400 MB.
- `signature` is a **minisign** signature of the installer file, the same scheme Tauri uses: `npx tauri signer sign -f <key> <installer>` writes `<installer>.sig`; the manifest stores that file's text base64-encoded (what `latest-json.mjs` does with `readFileSync(.sig)`; the app also accepts the raw `.sig` text). It is verified against the public key compiled into the app (`UpdateRules.PublicKey` = repo variable `TAURI_UPDATER_PUBKEY`), so sign with the existing `TAURI_SIGNING_PRIVATE_KEY` (+ password). This is independent of Authenticode signing.
- **Rollback guard**: the minisign trusted comment (`file:<name>`, written by Tauri's signer) must contain the offered version, so the installer file name must contain the version (`Notivelo-Setup-1.99.5-x64.exe`). `Notivelo-Setup-x64.exe` would fail the check.
- `latest-json.mjs` currently emits only `windows-x86_64` (from `*-setup.exe`) and never the native keys; it needs to be extended (or a second small script) to add `windows-native-x86_64` / `-aarch64` from the Inno installers once they are signed. That script lives in `apps/desktop`, outside this worker's scope, so it is not changed here.
- **The updater runs `/SILENT /SUPPRESSMSGBOXES /NORESTART /CLOSEAPPLICATIONS /RELAUNCH` for an `.exe`** (`UpdateRules.InstallCommand`, pinned by `Left18RulesTests`): a silent in-place update with a progress window; `/RELAUNCH` is our own switch (Inno ignores unknown ones) that the `[Run]` entry with `Check: RelaunchRequested` in `Notivelo.iss` reads to start the app again. Plain `/VERYSILENT` installs (the CI smoke test, admins) do not start it. Branch `rewrite/windows-updater-args`.
- Dev versions (`0.0.x`, `1.0.0`) never ask to update, so CI test builds do not look for updates.

## The website change

The site is in this repo (`site/`, generated by `site/src/build.py`; deployed by tag `site-vX.Y.Z`, served from the homelab image). Its download page (`DOWNLOAD` in `build.py`, `/download`) already has a Windows card that links the Tauri build: `/download/Notivelo-windows-setup.exe` and an `.msi`. The prepared change (branch `web/windows-download`, from `origin/main`, **not merged, not deployed**) points the Windows card at the native installer `/download/Notivelo-Setup-x64.exe`, adds an arm64 link, and adds the "Windows protected your PC > More info > Run anyway" steps, since the file is unsigned. Remove the SmartScreen note once the installer is signed.

Before it goes live (Devon's call): the first native installer must exist at `/srv/downloads/Notivelo-Setup-x64.exe` (release step 4 above), and a `site-vX.Y.Z` tag deploys the page. Until then the new link would 404, so do not tag the site first. Also decide whether the Tauri Windows app stays downloadable (the `.msi` link is kept in the branch only if you want it; the branch removes it, see the commit message).
