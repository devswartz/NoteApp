# Windows test build: how to run it

## Easiest: the portable zip (no certificate, no install)

CI artifact `notivelo-windows-x64-portable` (ARM64 PCs: `notivelo-windows-arm64-portable`), kept 14 days. GitHub gives it as a zip; inside is a `Notivelo` folder.

1. Unzip it anywhere.
2. Run `Notivelo\Notivelo.exe`.
3. To remove: delete the folder. App data in `%LOCALAPPDATA%\Notivelo` stays until you delete it.

If Windows shows "Windows protected your PC": More info, then Run anyway. The WebView2 runtime is needed for PDF text export (already on Windows 11).

It is the unpackaged app (the same build the UI tests use). These only work in the packaged MSIX: the taskbar badge, the share target, and `/w/` links.

## Optional: the packaged MSIX

Only if you need the packaged-only features above.

### Signed MSIX (throwaway certificate)

For a normal Windows 11 PC. Nothing here turns off a security feature. The unsigned package (`...-msix-unsigned`) cannot be installed this way; use the `test-signed` one.

CI (`.github/workflows/windows.yml`, job `windows`) makes a new throwaway self-signed code-signing certificate on every run and signs the MSIX with it. The private key never leaves the CI job and is deleted there. You get three artifacts (kept 14 days):

| Artifact | Contents |
|---|---|
| `notivelo-windows-x64-msix-test-signed` | the signed `.msix` for x64 PCs |
| `notivelo-windows-arm64-msix-test-signed` | the signed `.msix` for ARM64 PCs |
| `notivelo-windows-test-signing-cer` | `Notivelo-test-signing.cer`, the public certificate |

Pick x64 or arm64 by `$env:PROCESSOR_ARCHITECTURE` (`AMD64` = x64, `ARM64` = arm64). **The `.msix` and the `.cer` must come from the same CI run**: every run makes a new certificate, so an old `.cer` does not match a new package.

### Install

1. **Trust the certificate first.** Open PowerShell **as administrator** (Start, type PowerShell, right-click, Run as administrator), go to the folder with the files and run:

   ```powershell
   Import-Certificate -FilePath .\Notivelo-test-signing.cer -CertStoreLocation Cert:\LocalMachine\TrustedPeople
   ```

   Do this **before** opening the `.msix`. If you skip it, the App Installer dialog shows Publisher: Unknown, the Install button is greyed out, and it says: "This app package's publisher certificate could not be verified ... The root certificate and all immediate certificates of the signature in the app package must be verified (0x800B010A)". That error means exactly this step is missing (or the `.cer` is from a different run than the `.msix`). Import the `.cer` and open the package again.

2. **Install the package.** Double-click the `.msix` and press Install, or in PowerShell:

   ```powershell
   Add-AppxPackage -Path .\Notivelo.Windows_0.0.1.0_x64.msix
   ```

3. Start "Notivelo (test)" from the Start menu. The app is self-contained. Test packages carry their own identity (`Notivelo.Test`, Publisher `CN=Notivelo Test`), never the Store one, so they install next to the Store app without touching it; push reminders (WNS) are off in them.

Each build is version `0.0.1.0`: uninstall the old copy before installing a newer build.

If the install fails with a different error, the certificate Subject and the package Publisher do not match. CI takes the Subject from `NvTestPublisher` in `apps/windows/Notivelo.Identity.props`, so this only happens if someone changed the signing step.

### Uninstall

```powershell
Get-AppxPackage Notivelo.Test | Remove-AppxPackage
```

Also remove the test certificate when you are done (administrator PowerShell). It is the only certificate with the friendly name "Notivelo test signing (throwaway)":

```powershell
Get-ChildItem Cert:\LocalMachine\TrustedPeople | Where-Object FriendlyName -like 'Notivelo test signing*' | Remove-Item
```

App data (`%LOCALAPPDATA%\Notivelo`) and the saved sign-in stay until you delete them.

### Smart App Control

Check: Windows Security > App & browser control > Smart App Control settings. It says **On**, **Evaluation** or **Off**.

- **Off**: the steps above work.
- **On** (or Evaluation, which turns itself On or Off later): Windows blocks apps and packages that are unsigned or signed by a certificate that is not from Microsoft's trusted list. A self-signed package is blocked even with the certificate in Trusted People. The only options are:
  - turn Smart App Control off. **This cannot be turned back on without resetting Windows** (a reinstall or reset of the PC). Do not do this lightly.
  - get the package signed by a trusted source (Microsoft Store signing), which this test build does not have.
- Alternative if you have it: **Developer Mode** (Settings > System > For developers) lets you install apps outside the Store. On a PC where Smart App Control is On, Developer Mode is the better thing to try before turning Smart App Control off, but we have not confirmed it lifts the block for a self-signed MSIX; if the install is still refused, Smart App Control is the cause.

Note: a PC that was installed fresh recently often has Smart App Control On; one upgraded from an older Windows usually has it Off.

### What this has not shown yet

The workflow was written from the documented MSIX signing rules and has not been installed on a real PC yet. If the install fails, send the exact error text.

---

# The installer (Notivelo-Setup-x64.exe): the way people will get the app from the website

An ordinary `.exe` installer, no certificate and no PowerShell. It is not signed yet, so Windows shows a SmartScreen warning the first time. That is expected.

CI artifact `notivelo-windows-x64-setup` (ARM64 PCs: `notivelo-windows-arm64-setup`), kept 14 days. GitHub gives it as a zip with `Notivelo-Setup-x64.exe` inside. Pick x64 or arm64 by `$env:PROCESSOR_ARCHITECTURE` (`AMD64` = x64).

## Install

1. Unzip the artifact and double-click `Notivelo-Setup-x64.exe`.
2. If you see a blue box **"Windows protected your PC"**: click **More info**, then **Run anyway**. (The button only appears after More info.)
3. The setup asks no admin question. Choose the language if it asks, optionally tick "Create a desktop shortcut", click Next, Install, Finish.
4. Start Notivelo from the Start menu (folder Notivelo) or the desktop shortcut. It is installed in `%LOCALAPPDATA%\Programs\Notivelo`.

If the browser or Edge says the download is "not commonly downloaded" or blocks it: click the three dots on the download, **Keep**, then **Keep anyway** / **Show more**. Same reason (no signature yet).

## Update

Run a newer `Notivelo-Setup-x64.exe`. It finds the installed copy and upgrades it in place; your notes and sign-in stay.

## Remove

Settings, Apps, Installed apps, **Notivelo**, Uninstall (or the "Uninstall Notivelo" Start menu entry). App data in `%LOCALAPPDATA%\Notivelo` stays until you delete it.

## Notes

- It is the unpackaged app, like the portable zip: no taskbar badge, share target or `/w/` links (those need the packaged build from the Store).
- CI installs and uninstalls it silently on a Windows runner on every push (`/VERYSILENT`), checks the files, Start menu entry and Apps & features entry, runs the upgrade, and tries to launch the app (the launch check is advisory only). It has not been tried by hand on a PC yet.
- Not yet verified: that SmartScreen looks exactly as described above (this guide is written from Microsoft's documented behaviour).
