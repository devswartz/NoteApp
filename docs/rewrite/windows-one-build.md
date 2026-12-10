# One Windows build: list the Inno EXE in the Microsoft Store, retire the MSIX

Plan only (2026-12-10), no code changed. Goal: one Windows build to debug, the signed per-user Inno installer
(`apps/windows/installer/Notivelo.iss`), shipped both from the website/GitHub and from the Microsoft Store.
Today: Inno EXE (unpackaged, self-updating via `latest.json` `windows-native-*`) **and** a Store MSIX (`-p:NvStoreBuild=true`,
product `9P4N50QX0D51`, identity `DevonSwartzentruber.Notivelo`, Store-updated only).

## Recommendation

Do it, **after 2.0**: ship 2.0 to the Store as the last MSIX as planned, with a dormant "move to the new version" banner and
sign-in handoff in it. In parallel, create a **new** EXE product in Partner Center. When that listing is certified, switch the
banner on, stop MSIX updates, and make the MSIX product unavailable to new customers.

The one real cost: the MSIX-only features go away for everyone (see Risks). Check that Devon accepts that before step 1.

## Answers from Microsoft's docs

| # | Question | Answer | Source |
|---|---|---|---|
| 1a | Switch the MSIX product to EXE? | **No. It needs a new product.** You choose the type when you reserve the name ("New product > EXE or MSI app"). No doc describes converting a product. A Microsoft Q&A answer says "no such way to convert … create a new app". The API and msstore CLI cannot create products ("The CLI can't create an app for you"). | [reserve name (MSI/EXE)](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msi/reserve-your-apps-name), [Q&A 1244248](https://learn.microsoft.com/en-us/answers/questions/1244248/windows-store-change-existing-msix-or-pwa-app-to-e), [msstore CLI for EXE](https://learn.microsoft.com/en-us/windows/apps/publish/msstore-dev-cli/overview-exe) |
| 1b | Keep the name "Notivelo"? | Only by moving it: names are unique, and a deleted name becomes available to anyone "immediately". Every product must keep at least one name. For an MSIX, the manifest DisplayName must match a reserved name. So freeing "Notivelo" means one more MSIX submission under a temporary name, then deleting the old name and reserving it on the EXE product. Microsoft does not document that cross-product order, and someone else could grab the name in the gap. | [manage name reservations](https://learn.microsoft.com/en-us/windows/apps/publish/partner-center/manage-app-name-reservations) |
| 1c | Existing MSIX installs | They stay: "Existing customers who have already installed the app can continue using it, and the app isn't automatically uninstalled." New customers can't get it. Whether an unavailable product can still push updates is **not documented**, so make the last MSIX update (with the banner) **before** making the product unavailable. Policy 10.3 says the change must be announced on the product page. | [remove an app](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/remove-an-app-and-add-on), [policy 10.3](https://learn.microsoft.com/en-us/windows/apps/publish/store-policies) |
| 2a | URL | HTTPS, direct link, standalone (not a web stub), versioned; "The binary associated with that URL must not change after submission." Our GitHub release asset `…/releases/download/vX.Y.Z/Notivelo-Setup-X.Y.Z-x64.exe` fits: the repo is public, the name carries the version, and tags are never re-uploaded. Use the release URL, **not** the site's stable `/download/Notivelo-Setup-x64.exe`, which changes content. | [policy 10.2.9](https://learn.microsoft.com/en-us/windows/apps/publish/store-policies), [MSI/EXE package requirements](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msi/app-package-requirements) |
| 2b | Code signing | "The binary **and all of its PE files**" must be signed by a CA in the Microsoft Trusted Root Program. Microsoft does not re-sign, and self-signed certificates are refused. Azure Trusted (Artifact) Signing chains to Microsoft's own root, so it **should** pass, but no Store doc says so explicitly. The first certification is the test. **Gap in our pipeline:** in Trusted Signing mode `desktop.yml` signs only the two `Setup-*.exe` files (step "Sign the setup files (Azure Trusted Signing)", `files-folder: out`). `Notivelo.exe`, `nv_core.dll` and our other PE files inside are signed only in the `.pfx` mode. Add a Trusted Signing step over the publish folder before ISCC. | [policy 10.2.9](https://learn.microsoft.com/en-us/windows/apps/publish/store-policies), [code-signing options](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options) |
| 2c | Silent install | Required ("silent install is required"; a UAC prompt is allowed). Enter it in Partner Center > Packages > Installer parameters: `/VERYSILENT /SUPPRESSMSGBOXES /NORESTART`. Optionally map Inno's exit codes under "Installer handling". | [upload packages (MSI/EXE)](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msi/upload-app-packages) |
| 2d | Own updater | Allowed, and needed: "The Store does not provide these updates automatically or manually to existing users." Policy 10.2.5 ("updated only through the Store") excludes 10.2.9 products. Mind 10.2.2: an update must not change the app's described function. Our minisign-verified `UpdateService` stays as it is. | [publish an update (MSI/EXE)](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msi/publish-update-to-your-app-on-store), [Win32 via Store](https://learn.microsoft.com/en-us/windows/apps/distribute-through-store/how-to-distribute-your-win32-app-through-microsoft-store) |
| 2e | Per-user / per-machine | No rule either way. Certification checks that it installs from a standard (non-admin) account, has a Start menu entry and Add/Remove Programs info (name, publisher, version), and uninstalls cleanly. Our per-user `PrivilegesRequired=lowest` installer fits. | [certification (MSI/EXE)](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msi/app-certification-process) |
| 2f | Certification time | Up to 3 business days; listed about 15 minutes after passing. A new URL means a new submission and a new certification. Since our updater updates installed users, the Store URL only matters for **new** installs, so a Store update per release is optional. | same page |
| 3a | Where the MSIX app keeps data | The app writes `%LOCALAPPDATA%\Notivelo` (`AppSettings.Folder`: `settings.json`, `Store\notivelo-<host>.sqlite` with queued edits). Inside the MSIX, new files under AppData are **redirected** to `%LOCALAPPDATA%\Packages\DevonSwartzentruber.Notivelo_1vp57cdxtr902\LocalCache\Local\Notivelo`, not LocalState. The manifest has no `unvirtualizedResources`. Files that already existed in the real folder are changed in place, so a PC that had the EXE first can have both apps on **one** sqlite. Uninstalling the MSIX deletes the redirected copy. | [behind the scenes of packaged desktop apps](https://learn.microsoft.com/en-us/windows/msix/desktop/desktop-to-uwp-behind-the-scenes), [app data stores](https://learn.microsoft.com/en-us/windows/apps/develop/data/store-and-retrieve-app-data) |
| 3b | Sign-in | `CredentialStore` keeps the refresh token in the **PasswordVault** (Credential Locker), resource "Notivelo refresh token", one entry per server. Microsoft does not document whether a packaged app's vault entries are visible to an unpackaged app. A Windows App SDK issue (#4393) says the vault isolates by package identity, so assume the EXE **cannot** read it. | [credential locker](https://learn.microsoft.com/en-us/windows/apps/develop/security/credential-locker) (silent on this) |
| 3c | Copy, banner, or both? | **Both, but small.** The notes live on the server, so the only things to carry over are **the sign-in** and **unsynced edits**. (1) **Banner** in the MSIX build: it shows "Notivelo now updates itself: install the new version". It reuses `UpdateService.InstallAsync` (download, minisign check, run the EXE), and only once the edit queue is empty. (2) **Sign-in handoff:** just before it starts the installer, the MSIX app forks its session (`Core.ImportSession`, POST /auth/fork, the same path as the Tauri import). It writes the forked token as a **generic Win32 credential** (`CredWrite`, like the Tauri keyring entry). The EXE reads it the way `TauriCredential`/`SignInImport` does, then deletes it. (3) **Data copy:** not needed. As a safety net, the EXE's first launch may read the package's `LocalCache\…\Store\*.sqlite` read-only and queue any unsent edits, as `TauriRescue` does. | code: `Data/CredentialStore.cs`, `Data/AppSettings.cs:72`, `Data/AppSession.cs:67`, `Data/SignInImport.cs`, `Data/TauriCredential.cs`, `Data/UpdateService.cs` |

**Not confirmed** (test on Devon's PC before rollout): whether a `CredWrite` generic credential from inside the MSIX is visible to the
unpackaged app (if not, fall back to a DPAPI-protected file in the package's LocalCache, which the EXE can read); whether Trusted
Signing passes Store certification; how the Store detects that the EXE is already installed (not documented; it probably goes by
the installer's exit codes).

## Pipeline (what changes)

| Now | After |
|---|---|
| `release.sh --store` → `release.yml` → `desktop.yml` job `windows-store` builds MSIX → `microsoft-store.yml` / `scripts/ms-store.py` (legacy `manage.devcenter.microsoft.com` API) uploads and commits | `desktop.yml` drops the `windows-store` job. For a `--store` release, a new step calls the **MSI/EXE submission API** (`https://api.store.microsoft.com`, Entra client credentials, scope `https://api.store.microsoft.com/.default`, header `X-Seller-Account-Id`): `PATCH /submission/v1/product/{id}/packages/{pkg}` with the release's two `packageUrl`s (x64, arm64), `installerParameters`, `isSilentInstall`; then `POST …/packages/commit`, poll `GET …/status` until `isReady`, `POST …/submit`, and poll the submission status. The same Entra app works if it has the Manager role. Alternative: `msstore submission update/publish` from the msstore CLI ([overview-exe](https://learn.microsoft.com/en-us/windows/apps/publish/msstore-dev-cli/overview-exe)), which Microsoft notes is free products only. API doc: [store-submission-api](https://learn.microsoft.com/en-us/windows/apps/publish/store-submission-api). |
| What's New from CHANGELOG | Same, through the API's metadata endpoint. The **first** EXE submission must be made by hand in Partner Center (API prerequisite). |
| `windows.yml` `store_package` job, `NvStoreBuild`, the Store identity in `Notivelo.Identity.props`, `Package.appxmanifest.template` Store branch | Keep until the last MSIX update has shipped, then delete. The test-identity MSIX (CI sideload) can also go; the portable zip and the Inno EXE stay. |
| `/.well-known/windows-app-web-link` (PFN) | Becomes dead once the MSIX is gone; remove it later. |

## Risks

1. **MSIX-only features are lost** in the unpackaged app: WNS push (`PushRegistration`, Store PFN mapped to the Entra app);
   `https://app.notiveloapp.com/w/` links opening the app (`uap3:AppUriHandler`); the share target; the taskbar badge
   (`TaskbarBadge.IsPackaged`); the `notivelo://` scheme (the `.iss` registers no protocol). The EXE build already lives
   without these. `notivelo://` can be added to the `.iss` (HKCU `Software\Classes\notivelo`). Push and links would need either a
   **sparse package** (package with external location; gives the EXE an identity, signed with Trusted Signing) or plain polling.
   Decide before step 1.
2. Name: a new product means a new Store ID and a new Store page. Reviews and ratings stay on the old product. Taking "Notivelo"
   over needs the rename dance (1b) with a short window in which the name is free.
3. The handoff relies on the last MSIX update reaching people. Store updates are usually automatic, but anyone who doesn't update
   stays on a frozen MSIX. They keep working (the server stays compatible), but never get a banner.
4. The two apps share one sqlite on PCs that had the EXE before the MSIX (3a). The banner/installer should close the MSIX app first
   (Inno `CloseApplications=yes` only covers its own files), and the EXE should not run alongside the MSIX.
5. Certification can fail on signing (2b, inner PE files) or on SmartScreen reputation for a new Trusted Signing identity. Run a
   first submission with 2.0's EXE well before turning on the banner.

## Steps (order)

1. **Before 2.0** (code, rewrite/native): sign every PE file with Trusted Signing before ISCC (2b); add the dormant MSIX banner,
   switched on by a field in `latest.json` (e.g. `windows-store-move`). In the same build: the `CredWrite` handoff in the MSIX,
   its reader in the EXE, and the optional sqlite rescue. Optionally register `notivelo://` in the `.iss`.
2. **Ship 2.0** to the Store as planned (MSIX, last regular one) and to the website (EXE).
3. On Devon's PC, test the handoff with the 2.0 MSIX → EXE: signed in? unsynced edit arrives? (This settles the open questions above.)
4. **Devon** creates the EXE product and its first submission by hand (click list). Wait for certification (≤ 3 business days).
5. Turn on the banner (`latest.json` field). Add the policy-10.3 notice to the MSIX product page.
6. After a few weeks: make the MSIX product unavailable (installs stay), optionally move the name (1b), and delete the MSIX code and
   jobs (pipeline table). Switch `release.sh --store` to the EXE submission API.

## Devon's click list (Partner Center)

1. Apps and games > **New product > EXE or MSI app** > reserve a name ("Notivelo" is taken by the MSIX product; pick a temporary
   one now, or do the rename dance in 1b).
2. Packages: add the x64 and arm64 package URLs from the 2.0 GitHub release
   (`https://github.com/devswartz/NoteApp/releases/download/v2.0.0/Notivelo-Setup-2.0.0-x64.exe`, `…-arm64.exe`), type EXE,
   installer parameters `/VERYSILENT /SUPPRESSMSGBOXES /NORESTART`, languages en-US.
3. Pricing (free), Properties (category, privacy policy URL), Age ratings, Store listing (copy from the MSIX listing), then **Submit**.
   This first submission must go through the UI.
4. Account settings > User management > Microsoft Entra applications: check that the existing Store Entra app (`MS_STORE_CLIENT_ID`)
   has the **Manager** role, and note the **Seller ID** for a new secret `MS_STORE_SELLER_ID`. Give the new product's Store ID to the
   pipeline.
5. After the banner has been on for a while: old MSIX product > Pricing and availability > **make it unavailable** (not "remove"),
   and add a line to its description that it is replaced by the new listing.
