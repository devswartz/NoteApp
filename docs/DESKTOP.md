# Desktop app (macOS, Windows, Linux)

A [Tauri 2](https://v2.tauri.app) app around the same React build as the web app. The window loads the bundled `dist/` from disk, so it starts instantly and opens offline. Only the API is remote, on a server the user picks (default `https://app.notiveloapp.com`).

| Where | What |
|---|---|
| `apps/desktop/src-tauri/` | The Rust app: windows, keychain, menu, tray, global hotkey, deep links, single instance, window state, updater (`src/*.rs`, `tauri.conf.json`, `capabilities/`, `icons/`) |
| `apps/desktop/scripts/tauri.mjs` | Wraps the Tauri CLI: product name from `APP_NAME`, version from the tag, updater config only when signing secrets exist |
| `apps/desktop/scripts/latest-json.mjs` | Writes the updater manifest for a release |
| `src/platform/tauri.ts`, `src/platform/tauri/` | The desktop implementation of the platform adapter, plus the internal builds' server switch, the quick-capture window, the dock badge, the menu bridge and the updater UI |
| `.github/workflows/desktop-linux.yml` | Builds the Linux AppImage + .deb and smoke-tests them under Xvfb (workflow artifacts only, see Linux) |
| `.github/workflows/desktop.yml` | Builds macOS (universal) and Windows on tags `v*.*.*` or by hand → draft GitHub Release |

## Retiring the Tauri app on Windows (since v1.5.61)

Windows users move to the native WinUI app (Microsoft Store, Store ID 9P4N50QX0D51; or the native installer in
`latest.json` under `windows-native-*`). Inside the Tauri app on Windows only (`src/components/NewWindowsAppBanner.tsx`:
platform kind `tauri` and a Windows user agent), a banner at the bottom says "A new Notivelo app for Windows is here.
Install it to keep signing in." with an **Install** button that downloads the newest native installer for this PC's
architecture from the download host in the browser (`https://downloads.notiveloapp.com/latest/Notivelo-Setup-x64.exe` or `-arm64.exe`, the
download page's files; arm64 when WebView2's `architecture` client hint says `arm`). Never the Store: it is often behind, and the
Tauri app was never in the Store (every copy came from the website / GitHub). Closing it hides it for
a day. It never shows on the web, in the Tauri Mac build, the Capacitor apps or the native apps. The Tauri updater
(`windows-x86_64` in `latest.json`) delivers it, so the Tauri Windows bundle must be built and the release published.

**Is anyone still on the old app?** Every sign-in and token refresh records the app kind at the front of
`refresh_tokens.user_agent` (`[tauri-windows] Mozilla/5.0 ...`; `server/clientKind.ts`: by Origin `http(s)://tauri.localhost`).
As the instance admin, `GET /api/admin/stats` returns `clients7d`: per kind (`tauri-windows`, `tauri-mac`, `native`,
`capacitor`, `web`) the refreshes, distinct accounts and last time seen in the last 7 days. A Tauri app that is open refreshes
its token about every 15 minutes, so `clients7d["tauri-windows"].users` reaching 0 (and staying there a week) means nobody uses
it any more. The server log also has a line per Tauri sign-in or refresh: `docker compose logs app | grep 'legacy desktop client'`.

## Running it

Prerequisites: Node 22 and Rust (stable, via [rustup](https://rustup.rs)). On macOS, the Xcode command-line tools; on Windows, the MSVC build tools and WebView2 (preinstalled on Windows 11). On Linux, `libwebkit2gtk-4.1-dev libdbus-1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev`.

```bash
npm ci
npm run desktop:dev     # starts `npm run dev` (API + Vite) and opens the app on the Vite dev server, with hot reload
npm run desktop:build   # npm run build, then a release build + installers in apps/desktop/src-tauri/target/release/bundle/
npm run desktop:build -- --target universal-apple-darwin   # macOS universal (rustup target add aarch64-apple-darwin x86_64-apple-darwin)
```

In development the app uses the Vite proxy (same origin). `NOTEAPP_SERVER_URL=https://staging.notiveloapp.com npm run desktop:dev` points it somewhere else. Release builds ignore the variable (see Server URL).

**Renaming the app:** change `APP_NAME` in `shared/config.ts`; the build passes it to Tauri as `productName`. The bundle identifier (`com.devswartz.notivelo`), the `notivelo://` scheme and the keychain service name (`secure.rs`) are set in the app's config, not derived from `APP_NAME`. The product was renamed from NoteApp to Notivelo before v0.1.0, so no released install had the old identifier; changing them after a release would make a different app (a new install, no carried-over sign-in). **Icons** are generated from `apps/desktop/icon-source.svg` (`public/icon.svg` inset to the macOS icon grid): `npm run desktop:icons`, then delete the `android/`, `ios/` and `Square*` outputs. `icons/tray.png` is a black-on-transparent template image, generated from `tray-source.svg`.

## How it works

- **Server URL** (`config.rs`). Release builds always use `https://app.notiveloapp.com` (`DEFAULT_SERVER_URL`): there is no first-run server screen and no **Change Server…**, and `NOTEAPP_SERVER_URL` is ignored. Debug builds, and release builds compiled with `NOTEAPP_ALLOW_SERVER_SWITCH=1` (internal testing only), can switch: `NOTEAPP_SERVER_URL` → the choice in `<app config dir>/server.json` → default (same origin in debug). There **Change Server…** is in the app menu on macOS and in the command palette (⌘K / Ctrl+K) on Windows and Linux; it checks `GET /api/health` before saving, and saving restarts the app. Each window gets the URL before any script runs, as `window.__NOTEAPP_API_URL__` (read by `src/api.ts`) and `window.__NOTEAPP_SERVER__`. On start, a locked build deletes a `server.json` left by an older version: a sign-in for the production server (this URL, or a host in `LEGACY_PROD_HOSTS`, compiled in from the CI variable; see `docs/RELEASING.md`) moves to the new keychain entry, any other server's sign-in is removed. The server must allow cross-origin requests; ours sends `Access-Control-Allow-Origin: *` and uses bearer tokens, so that's safe.
- **Sign-in** is the normal token flow. The refresh token goes to the OS keychain (macOS Keychain, Windows Credential Manager) through the `secure_*` commands (`secure.rs`, `keyring` crate). Entries are per server, so switching servers never sends one server's token to another.
- **Platform adapter** (`src/platform/tauri.ts`). `initPlatform()` sees `__TAURI_INTERNALS__` and dynamic-imports it, so the web build never downloads Tauri code. It provides: keychain storage; native notifications (`tauri-plugin-notification`; the plugin can't report clicks, so when the app comes to the front within a minute of a notification shown while it was in the background, that notification's `onClick` runs, see `tauri/notificationClicks.ts`); external links in the default browser (`tauri-plugin-opener`); file pickers (WebKit/WebView2 show the native panel for `<input type=file>`); drag-and-drop handled by the page (Tauri's own handler is off); deep links; Web Locks; window focus.
- **Deep links.** `notivelo://page/<id>` and `notivelo://w/<ws>/…` arrive through `tauri-plugin-deep-link` (registered from `Info.plist` on macOS, in the registry by the installer on Windows). They go to `platform.deepLinks` and are routed by `components/DeepLinks.tsx`. `notivelo://task/<id>` is delivered too, but the shared parser doesn't handle it yet (requested from Foundation).
- **Menu** (`menu.rs`), **macOS only**; Windows and Linux have no menu bar (next item). File / Edit / View / Go / Window / Help, plus the app menu. App items carry command ids from the command registry (`src/hooks/useShortcuts.ts`): `pages.new`, `tasks.new`, `app.palette`, `app.sidebar`, `app.theme`, `nav.today` … `nav.calendar`, `nav.notes`, `nav.settings`, `app.shortcuts`. A click emits `menu-command` to the main window, which calls `runCommand(id)`. If that command isn't registered, `nav.*` items fall back to plain navigation. Edit items are the OS's own (undo, copy, paste…). Accelerators: ⌘N new page, ⇧⌘T new task, ⌘K palette, ⌘\ sidebar, ⌘1–8 views and notes, ⌘, settings, ⌘/ shortcuts.
- **Windows and Linux: no menu** (`src/platform/tauri/menuless.ts`, `shortcuts.ts`). The main window has no menu bar. The macOS accelerators are ordinary shortcuts in the command registry instead (`Ctrl+N`, `Ctrl+Shift+T`, `Ctrl+1`–`8`, `Ctrl+,`, `Ctrl+/`; `Ctrl+K` and `Ctrl+\` were already web shortcuts), and the actions that only the menu offered are palette commands: **Check for updates…**, **Toggle full screen** (F11) and, in debug / internal builds only, **Change server…**. Edit actions (undo, copy, paste) are the webview's own. **When you add an accelerator to `menu.rs`, add the same keys to `shortcuts.ts`**: `tests/desktop.test.ts` fails if they drift apart.
- **Window theme** (`theme.rs`, `startWindowThemeSync` in `menuless.ts`). On Windows and Linux the native title bar follows the app's light / dark / system setting (dark until the web app reports it; the last value is kept in `<app config dir>/window-theme.json`). Windows 11 paints the title bar in the accent colour when "Show accent colour on title bars" is on, whatever the theme, so the caption, border and text colours are also set to the app's own background with `DwmSetWindowAttribute` (older Windows ignores it). macOS follows the system appearance and is left alone. A custom title bar (`decorations: false` plus a drag region) is the fallback if the native one ever looks off.
- **Quick capture.** ⌥⌘N (Ctrl+Alt+N on Windows), also File → Quick Capture on macOS and the tray, toggles a small always-on-top window (`quick.rs`, `src/platform/tauri/quickCapture.tsx`). It parses natural language like the in-app quick add (`shared/quickadd.ts`). Enter adds a task to the last-used workspace; Tab switches to a note, which creates a page in the first section and opens it in the main window. Esc or clicking away hides it (only after the window has actually had focus, so a slow activation can't hide it straight away). Signed out: it says so, and Enter opens the main window to sign in. Offline: it keeps the text and says to try again.
- **Tray / menu-bar icon** (`tray.rs`). Shows how many of your tasks are due today or overdue, as text next to the icon on macOS and in the tooltip on Windows. The menu has Open, Quick Capture, Today, Upcoming, New Page and Quit. The same count is the **dock badge** on macOS (`src/platform/tauri/badge.ts` keeps it in sync with the task store). Windows has no taskbar badge API in Tauri yet.
- **Window behaviour.** Size, position, maximised and full-screen state are saved (`tauri-plugin-window-state`); a position on a monitor that's gone falls back to the main screen. Visibility isn't saved, so the app always starts with its window showing. A second launch focuses the running app (`tauri-plugin-single-instance`; on Windows it also forwards the deep link). Closing the main window keeps the app running in the tray / menu bar; on macOS it hides the window and clicking the dock icon brings it back. Quit is in the menus.
- **Auto-update** (`tauri-plugin-updater`, Cargo feature `updater`, on by default; the Mac App Store build compiles it out, see `docs/MAC_APP_STORE.md`). Configured only in builds made with the signing secrets below. The app checks every time it opens, and on **Check for Updates…**, against `https://downloads.notiveloapp.com/latest/latest.json` (builds up to v1.5.92: the GitHub Releases copy; docs/DOWNLOADS.md). The download itself is checked against the minisign key compiled into the app, whatever host it comes from. If an update exists, it asks, installs and restarts.

## Linux (preview, since PR #360)

CI (`desktop-linux.yml`, Ubuntu 22.04, on PRs touching the desktop app and by hand) builds `Notivelo_<version>_amd64.AppImage` and `.deb`, locked to `https://app.notiveloapp.com` like the Mac/Windows release builds, and uploads them as the `desktop-linux` workflow artifact. It is **not** in `release.yml`, `latest.json` or the download page yet.

**Install.** AppImage: `chmod +x Notivelo_*.AppImage && ./Notivelo_*.AppImage` (needs FUSE 2, or run with `--appimage-extract-and-run`). Debian/Ubuntu: `sudo apt install ./Notivelo_*.deb`. Needs WebKitGTK 4.1 (Ubuntu 22.04+, Debian 12+, Fedora 38+).

**What works.** Everything the Windows build does except the Windows-only bits: Ctrl shortcuts, palette commands, native title bar following the theme, notifications, single instance, window state, `notivelo://` links (the .deb's launcher declares the scheme; the AppImage registers it on first run), and the CI smoke test (the AppImage starts under Xvfb, opens its window and renders the UI; `desktop-linux-smoke` has the screenshot and log).

**Degrades softly.**
- *Keychain:* the refresh token goes to the Secret Service (GNOME Keyring, KWallet) via the `keyring` crate. With none running it is kept in memory: sign-in works for that run, nothing persists, no crash (`secure.rs`).
- *Tray:* needs an AppIndicator host (KDE, XFCE and others have one; GNOME needs the AppIndicator extension). A failed tray setup is logged and ignored. Because an unsupported tray gives no error and would leave an invisible app, **closing the main window quits the app on Linux** (it does not stay in the tray).
- *Quick-capture shortcut (Ctrl+Alt+N):* if registration fails (Wayland has no global shortcuts), it is logged and skipped; the tray item still opens quick capture.
- *Updater:* only the AppImage self-updates (`updater_enabled` is false unless `$APPIMAGE` is set); the .deb never offers an update.

**Known limits.** x86_64 only; no arm64. No dock/launcher badge guarantee. Unsigned `.deb`/AppImage (no repository, no Flatpak/Snap). Not tested on a real desktop yet (see the PR).

**To publish:** add Linux to `release.yml`/`desktop.yml` (upload `*.AppImage`, `*.AppImage.sig`, `*.deb`; extend the file glob in the release job and `latest-json.mjs` with a `linux-x86_64` entry from the signed `.AppImage`: Tauri 2 updates from the AppImage itself, signature in `.AppImage.sig`, built when `TAURI_SIGNING_PRIVATE_KEY` is set), then add the files to the download page (docs/DOWNLOADS.md).

## First signed Mac build: checklist

Do this once; later releases are just step 6 onwards. Allow about an hour, most of it Apple paperwork.

1. **Make `main` the default branch** (GitHub → Settings → General → Default branch). Tag builds work without this, but **Actions → Desktop → Run workflow** only shows up for workflows on the default branch.
2. **Developer ID certificate** (needs the Apple Developer Program; the Account Holder creates it):
   - On a Mac, open Xcode → Settings → Accounts → your team → Manage Certificates → **+** → *Developer ID Application*. Alternatively use developer.apple.com → Certificates → **+** → *Developer ID Application* with a CSR from Keychain Access.
   - In Keychain Access → *My Certificates*, right-click "Developer ID Application: …" → Export → `.p12`, and set a password.
   - Run `base64 -i DeveloperID.p12 | pbcopy`. Save the result as secret `APPLE_CERTIFICATE`, and the password as `APPLE_CERTIFICATE_PASSWORD`.
3. **Notarisation key** (recommended over Apple ID):
   - App Store Connect → Users and Access → Integrations → App Store Connect API → Team Keys → **+**, role *Developer*.
   - Download the `.p8` file. It can only be downloaded once.
   - Secrets: `APPLE_API_KEY` = the Key ID, `APPLE_API_ISSUER` = the Issuer ID shown above the table, `APPLE_API_KEY_P8` = the whole contents of the `.p8` file, including the BEGIN/END lines.
4. **Updater signing key** (so installed apps can update themselves):
   - Run `npx tauri signer generate -w ~/.tauri/noteapp.key` and choose a password.
   - Secret `TAURI_SIGNING_PRIVATE_KEY` = the contents of `~/.tauri/noteapp.key`; secret `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` = the password.
   - **Variable** (not secret) `TAURI_UPDATER_PUBKEY` = the contents of `~/.tauri/noteapp.key.pub`.
   - Back up the private key and its password somewhere safe (a password manager).
5. Check that **Settings → Secrets and variables → Actions** now lists 7 secrets and 1 variable: `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_API_KEY`, `APPLE_API_ISSUER`, `APPLE_API_KEY_P8`, `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, and the variable `TAURI_UPDATER_PUBKEY`.
6. **Tag a release from `main`:** `git checkout main && git pull && git tag v0.1.0 && git push origin v0.1.0`. Any `vX.Y.Z` works; it becomes the app's version.
7. **Watch the build:** Actions → *Desktop* → the run for the tag. It takes about 20–40 minutes, and notarisation waits on Apple. The macOS log should show the app being signed with your Developer ID and a notarisation step that succeeds. The run fails loudly if the certificate is wrong. With no notarisation secrets it only warns.
8. **Download:** Releases → the **draft** `v0.1.0` → `Notivelo_0.1.0_universal.dmg` (macOS, Apple Silicon + Intel), or `Notivelo_0.1.0_x64-setup.exe` / `.msi` (Windows). Install it, then check on a Mac:
   - `spctl -a -vv /Applications/Notivelo.app` should say `accepted` / `source=Notarized Developer ID`;
   - `xcrun stapler validate /Applications/Notivelo.app` should say "The validate action worked".
9. **Publish the draft.** That makes it "latest", which is what installed apps check for updates.

Installs from unsigned builds have no updater. Replace them once by hand with the first signed build; after that, updates are automatic. Windows installers stay unsigned (SmartScreen warns) until Windows code signing is added; see below.

## Releasing

1. Release as in `docs/RELEASING.md` (`scripts/release.sh <PR>`). The Release workflow starts **Desktop** on the tag only when desktop code or the web UI it bundles changed since the last release (or with `--apps all`); otherwise there is no desktop build and the previous release stays *Latest*. A tag pushed by hand always starts Desktop.
2. **Desktop** builds both platforms (and the native Windows installers) into the **draft** release `v0.2.0` with the installers (`.dmg`, `-setup.exe`, `.msi`), the update bundles + `.sig` files, and `latest.json`.
3. Check the draft, then **publish** it. Only published releases count as "latest", so publishing is what ships the update to existing installs.

Manual run: Actions → Desktop → Run workflow. It builds the selected branch and keeps the installers as workflow artifacts. With "Upload to a draft release" ticked, it also makes a draft release `desktop-<run number>`. The image release (Release workflow, or CI on a hand-pushed tag) is independent of it.

## Secrets to add (Settings → Secrets and variables → Actions)

None are required: without them CI builds **unsigned** installers and the app has **no auto-update**. Unsigned macOS apps need right-click → Open the first time (or `xattr -dr com.apple.quarantine Notivelo.app`). Windows shows a SmartScreen prompt.

**Auto-update signing (Tauri)** — enables updates on both platforms:

| Name | Kind | Value |
|---|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | secret | contents of the private key from `npx tauri signer generate -w ~/.tauri/noteapp.key` |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | secret | its password (if you set one) |
| `TAURI_UPDATER_PUBKEY` | variable (or secret) | contents of `~/.tauri/noteapp.key.pub` |

Keep the private key safe: losing it means existing installs can't verify future updates (users would have to reinstall manually).

**macOS signing + notarisation (Apple Developer Program)**:

| Name | Value |
|---|---|
| `APPLE_CERTIFICATE` | base64 of a **Developer ID Application** certificate exported as .p12 (`base64 -i cert.p12 \| pbcopy`) |
| `APPLE_CERTIFICATE_PASSWORD` | the .p12 export password |

Plus **one** of these for notarisation:

| Option | Names |
|---|---|
| App Store Connect API key (recommended) | `APPLE_API_KEY` (key ID), `APPLE_API_ISSUER` (issuer ID), `APPLE_API_KEY_P8` (contents of the `AuthKey_<id>.p8` file) |
| Apple ID | `APPLE_ID` (email), `APPLE_PASSWORD` (an [app-specific password](https://support.apple.com/102654)), `APPLE_TEAM_ID` |

With only the certificate, the app is signed but not notarised (CI warns), and Gatekeeper still prompts.

**Windows code signing** is not set up. Installers are unsigned, so SmartScreen warns until the app builds reputation. Adding it later needs an EV/OV certificate or Azure Trusted Signing, configured under `bundle.windows` in `tauri.conf.json`.

## What's verified where

- Linux container (each PR): `cargo check`, `cargo clippy` and `cargo test` (server URL normalisation) for the Rust crate; `npm run typecheck`, `npm test` (`tests/desktop.test.ts`: adapter selection, menu fallback, badge count, server probe, build/manifest scripts) and `npm run build`. A debug build of the app runs under Xvfb against a local server: sign-in, live sync, Go menu navigation and quick capture all work there. So do offline start with the server down (the bundled app renders), and quick capture while signed out, offline, and again after reconnecting.
- Only on real macOS / Windows (via `desktop.yml` or locally): bundling, signing and notarisation, the Keychain / Credential Manager backends, the dock badge, menu-bar text, deep-link registration and the updater.
