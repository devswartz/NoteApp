# Sideloading the unsigned Windows build

CI (`.github/workflows/windows.yml`, job `windows`) uploads two artifacts on every push to a `rewrite/**` branch:
`notivelo-windows-x64-msix-unsigned` and `notivelo-windows-arm64-msix-unsigned` (kept 14 days). Each holds one `.msix`
with no signature and no certificate. Pick the one for your PC (`$env:PROCESSOR_ARCHITECTURE`: `AMD64` is x64, `ARM64` is arm64).

These packages carry the TEST identity from `apps/windows/Notivelo.Identity.props`: Name `Notivelo.Test`, Publisher
`CN=Notivelo Test, OID.2.25.311729368913984317654407730594956997722=1` (the build adds the OID with `-p:NvUnsignedSideload=true`), Start menu name
"Notivelo (test)". That OID marks the package as one Windows may install unsigned. The Store identity (`DevonSwartzentruber.Notivelo`) is used only by the
by-hand Store-submission build (`windows-store` job, `docs/audit/windows-store-setup.md`).

## Install

Windows 11 only. In PowerShell run as administrator (Microsoft's unsigned-package docs say an unsigned package with executable content needs an elevated prompt):

```powershell
Add-AppxPackage -Path .\Notivelo.Windows_0.0.1.0_x64.msix -AllowUnsigned
```

Then start "Notivelo (test)" from the Start menu. The app is self-contained: no Windows App Runtime install is needed.

## Update

Run the same command with a newer package. A package with the same version number is not treated as an update: remove the app first.

## Remove

```powershell
Get-AppxPackage Notivelo.Test | Remove-AppxPackage
```

The app's data (`%LOCALAPPDATA%\Notivelo`) and the sign-in kept in the Credential Locker stay until you delete them.

## Caveats

- `-AllowUnsigned` is a Windows 11 feature (recent builds; not Windows 10). If PowerShell says the parameter does not exist, the PC is too old.
- Microsoft's docs (learn.microsoft.com/windows/msix/package/unsigned-package) do not ask for Developer Mode; if the install is refused anyway, turning it on (Settings > System > For developers) is the first thing to try.
- The package is not trusted by anyone: there is no publisher identity, no Store update and no SmartScreen reputation. Install it only from a build you made or trust.
- The identity is the test one (`Notivelo.Test`), never the Store's, so it installs next to the Store app without touching it. It cannot be installed next to the test-signed package (same name, different Publisher): remove one before installing the other. It cannot be signed afterwards without changing the Publisher (remove the OID, sign with a certificate whose subject is exactly the Publisher). Test builds from 2026-12-01 to 2026-12-06 used `DevonSwartzentruber.Notivelo` and older ones `Notivelo.Windows.Dev`: remove those first (`Get-AppxPackage DevonSwartzentruber.Notivelo | Remove-AppxPackage`, only if it is not the Store app).
- Push reminders (WNS) are off in test builds: Microsoft maps push to the Store package family only. Local reminder toasts work.
- The version is `0.0.1.0` for every build, so remove the old copy before installing a new one.
- This was set up from the documented behaviour of `-AllowUnsigned` and the Publisher OID; it has not been tried on a PC yet.

Both identities (Store and test) are edited in `apps/windows/Notivelo.Identity.props` only.
