# Linux / Uno spikes: the core (S4), Uno compile (S3), Windows-API audit (S7)

Branch `rewrite/linux-uno-spike-core`, workflow `.github/workflows/linux-uno-spike-core.yml` (GitHub-hosted, free). Final CI run **49801905773**
(earlier runs 49797756810 / 49798751219 / 49799761018 failed on my own csproj/C# typos, then the first fully green core run was 49799761018).
Artifacts, one per runner: `linux-core-spike-x64-latest` (ubuntu-latest, which is now **Ubuntu 26.04, glibc 2.43**), `linux-core-spike-x64-2204` (Ubuntu 22.04, glibc 2.35),
`linux-core-spike-arm64-2404` (ubuntu-24.04-arm, native aarch64). Each holds `spike-out/` (console output, library report, test results `.trx`, distro load test)
and the built `libnv_core.so` + `generated/nv_core.cs`. The Uno results are in `linux-core-spike-x64-latest/spike-out/uno/`.

What was added (all new files; nothing under `crates/`, `build-windows.sh` and the Windows workflows are untouched):
`scripts/build-linux.sh`, `apps/linux/spikes/core/` (`CoreSpike.csproj`, `Program.cs`, `uno-compile/`), the workflow, this note.

## Section 6 spikes: who has what

| # | Spike | Status |
|---|---|---|
| S1 | IME | other worker |
| S2 | text layout (RichTextKit) | other worker (draw) |
| **S3** | Uno API gaps across the view files | **PARTIAL, done here** (below) |
| **S4** | Linux core + glibc baseline + tests | **done here: WORKS** |
| S5 | Linux UI automation (Xvfb + InputInjector) | not done: needs a running Uno app; first the UIA gap (below) is the finding |
| S6 | Wayland/GNOME integration in Flatpak | not done: needs a desktop session/sandbox, not a plain runner |
| **S7** | print / WebView / imaging | **audit done here** (source grep only; no print path was run) |

## S4: the core on Linux. Verdict: WORKS

`bash scripts/build-linux.sh` builds `libnv_core.so` (ffi profile, same `cargo build -p nv-core --lib --profile ffi --locked`) and runs the **same**
`uniffi-bindgen-cs` (tag `v0.12.0+v0.32.0`, same `crates/nv-core/csharp/uniffi.toml`) in library mode on the .so: same namespace `Notivelo.Native`, same `nv_core.cs`.
Layout `target/linux/NotiveloCore/{runtimes/linux-x64|linux-arm64/native/libnv_core.so, generated/nv_core.cs}`, the sibling of `target/windows/NotiveloCore`.

- **Compiles on Linux with no code change** on x86_64 (24.04, 22.04, 26.04) and **aarch64 (native runner, equally easy: same script, `NV_TARGETS` picks the target)**.
  Sync (yrs), websockets (tungstenite + rustls/ring), the blocking HTTP client (ureq + rustls) and bundled SQLite (rusqlite) all build; nothing Windows-only in `nv-core`, `nv-api`, `nv-store`, `nv-sync`.
  Cross-compiling arm64 from x64 would need `gcc-aarch64-linux-gnu` (ring compiles C); the native `ubuntu-24.04-arm` runner avoids that.
- Size 15.4 MB (arm64) / 16.7 MB (x64, glibc 2.35 build), not stripped. Dependencies: only `libc`, `libm`, `libgcc_s` (no openssl, no libsqlite, no libdbus).
- **DllImport resolution**: the generated bindings use `DllImport("nv_core")` (1183 imports). .NET probes `libnv_core.so` itself, so no resolver code is needed.
  It is found next to the app (copied as a `Content` item, from `runtimes/<rid>/native/`) or via `LD_LIBRARY_PATH`; it is **not** found with neither
  (`TypeInitializationException`, `NativeLibrary.TryLoad("nv_core")` false), which is the normal .NET rule. For the Uno head: put it in the app folder / Flatpak `/app/lib`, or add `runtimes/linux-x64/native` via the project like the Windows csproj does for `win-x64`. A `NativeLibrary.SetDllImportResolver` is only needed if the .so is put somewhere unusual.
- **Console app** (`apps/linux/spikes/core`, links `generated/nv_core.cs` and the app's own `Data/OfflineStart.cs`, nothing copied). All 7 steps PASS on all three runners:
  version; temp SQLite store; sign-in, `Workspaces`, `Tree` (notebooks/sections/pages) and `PageDocument` + `ReadPage` against an in-process stand-in HTTP server
  (the core has no offline sample data of its own, the Windows app's `SampleNotesSource` is C#); store reopened with no server and `CachedWorkspaces/CachedTree/CachedPageDocument` answered from SQLite;
  `EditorSession.Open` on a corpus page, `InsertText`, `EncodeUpdateSince`, undo, redo; a shared Windows-app source file runs; and
  **HTTPS to staging with a made-up account answered 403 from the server** (not a Network error), so TLS with the system roots (rustls-platform-verifier on Linux) works on the stock runner images. No secret was needed or used.
- **xunit `Notivelo.Core.Tests`** (`crates/nv-core/csharp/Tests`, the Windows smoke test, unchanged, only the `libnv_core.so` found through `LD_LIBRARY_PATH`): **8/8 pass** on all three. This includes the `LivePageListener` foreign trait called from a core thread.
- **`Notivelo.Windows.Tests`** (the 868 XAML-free tests of the Windows app, unchanged, run with `-p:NvCoreDir=…/target/linux/NotiveloCore/`): **864 pass, 4 fail** on all three runners. The 4 are Windows-only test assumptions, not core problems:
  3 × `SignInImportTests` call `advapi32.dll` `CredWrite` (Windows Credential Manager) from the test, and `Left8RulesTests.The_export_is_saved_under_a_safe_zip_name` expects Windows' invalid file-name characters (`:*?`) to be replaced, which `Path.GetInvalidFileNameChars()` does not report on Linux (an app rule that needs its own explicit character list for Linux). The Tauri credential reader in the app (`TauriCredential.cs`) is Windows-only by design and needs a no-op on Linux.
- **glibc baseline** (`library-report.txt`, `older-distros.txt`): the .so needs the build host's glibc. Built on the ubuntu-latest image (glibc 2.43) it needs **GLIBC_2.43** and fails to load even on Ubuntu 24.04 and Debian 12. Built on **Ubuntu 22.04** it needs **GLIBC_2.34** at most (`2.32` for arm64 on 24.04) and **loads on Ubuntu 22.04, 24.04 and Debian 12**; it does **not** load on Ubuntu 20.04 (needs 2.32; the failing symbol, not checked deeper). Debian 11 gave no answer (python3 could not be installed in that container). So: build releases on the oldest target (22.04 gives the stock 22.04+/Debian 12+/Fedora range; for 20.04/RHEL 8 build in a manylinux_2_28-style container or with `cargo zigbuild --target x86_64-unknown-linux-gnu.2.28`). **Inside a Flatpak the runtime's glibc is the constraint, and org.freedesktop.Platform 24.08 is glibc 2.40**, so a 22.04-built library is fine there. I did not run a Flatpak.
- Keychain/credential storage: the core never stores a secret. The app keeps the refresh token (`Core.RefreshToken()` after each call, `RestoreSession` on start), so Linux needs only a libsecret/Secret Service adapter in the app (S6). The core's `Core.WithStore(url, path)` takes any writable path; use `$XDG_DATA_HOME/notivelo/store.db` (the Windows app uses its LocalFolder).
- No Windows API in the core's paths: the temp-dir and file-path handling in the tests ran on Linux unchanged.

Linux-specific: `scripts/build-linux.sh`, the `.so` name/RID layout, the glibc baseline, the app-side secret store. Shared: the crate, uniffi config, the generated `nv_core.cs`, `Notivelo.Core.Tests`, 864 of the 868 Windows rule tests.

Remaining work (core): ~0.5 day. Pick the build baseline (22.04 or manylinux container; a CI job for it), add `linux-x64`/`linux-arm64` to a `Notivelo.Core` package (the existing `Notivelo.Core.csproj` lists only win RIDs; a sibling csproj or the two lines are enough, in `crates/` which I did not touch), a libsecret adapter, make the 4 failing Windows tests platform-aware (`[SkippableFact]`/OS check, explicit invalid-char list), and ship in the Flatpak (`/app/lib`).

## S3: compile the app's C# into an Uno Skia head. Verdict: PARTIAL, WORKAROUND needed to measure the rest

`apps/linux/spikes/core/uno-compile/` (`UnoCompile.csproj`, `run.sh`): `Uno.Sdk` **7.0.22** (the newest stable at run time; **it needs .NET 10**, `net10.0-desktop`, not 9. First try with net9 failed at restore: that is the .NET-version answer), Skia desktop head. It links the app's `.cs` files (274 total; 17 use Win2D and are left out; 254 linked; XAML code-behinds and the 5 XAML files are not linked) plus `nv_core.cs`.
C# reports **declaration** errors before it checks method bodies, so `run.sh` builds in rounds and sets aside the files that fail (`excluded-by-round.txt`, `errors-round*.txt`, `buckets.txt`).

- **Round 1 (declarations): only 11 errors in 6 files**, and only 3 are Uno gaps: `OnCreateAutomationPeer` (UIA `AutomationPeer`, `BoxTextView.Automation.cs`: no suitable method to override), `Microsoft.Windows.PushNotifications` (WinAppSDK push, `PushRegistration.cs`), `WebView2` used as a type (`TextPdf.cs`). The other 8 are `Deco`/`CursorButton`, types that live in the Win2D files I excluded.
- **Final state: 103 of 274 files compile clean on Uno Skia.** The other 151 were set aside over 8 rounds, but **those are cascades, not Uno gaps**: `BoxTextView` and `PageView` are partial classes whose other halves are the 17 Win2D files, so every file that touches them, `AppSession`, `ShellHost` etc. fails with CS0103/CS1061 (`buckets.txt` shows 2149 CS0103: names like `_source`, `_session`, `Host`, `PageId`, none of them an API). The clean 103 prove the **non-UI C# (all of `Text/`, `Data/`, the rules, `CoreNotesSource*`) and the plain-WinUI controls bind against Uno's WinUI surface** (the compiler checked their bodies).
- So the honest S3 result: no Uno API gap showed beyond the UIA peer, WinAppSDK push and WebView2 (all expected), but **the 151 UI files cannot be judged until the 17 Win2D files have a SkiaSharp replacement** (the draw worker's spike). To finish S3: re-run `run.sh` with a shim for the `Microsoft.Graphics.Canvas` types the other worker produces; then the buckets are real. Estimate 1 day after the shim exists. Existing estimate row (b)/(c) is neither confirmed nor contradicted; the clean 103 files and 11 round-1 errors support the low end.

## S7: print / WebView / imaging (source audit, `uno/api-audit.txt`, files per API of 274)

Windows.System 48 (launcher, DispatcherQueue, VirtualKey), Microsoft.UI.Input 21 (supported by Uno, compiled clean in the 103), Windows.ApplicationModel 18 (clipboard/DataTransfer, package info), Win2D 17, Windows.Storage 8 (pickers, ApplicationData), `DllImport` 8 files (user32/shell32/kernel32 in 7: window handle, tray, hotkeys, taskbar badge; Windows-only, need Linux counterparts), **WebView2 5 files, BitmapDecoder 3, Windows.Graphics.Imaging 4, Windows.Graphics.Printing/PrintManager 1, Windows.Data.Pdf 1**, CoreTextEditContext 2 (the IME worker's), Windows.UI.Notifications 2, AppNotifications 2, PasswordVault 1, `Microsoft.Win32` registry 1, AppWindow/OverlappedPresenter 2.
- **BLOCKER-class items that change the estimate's rows (b)/(c):** WebView2 (5 files; the PDF/print path and any in-app web view; Uno Skia desktop has no WebView2, use the text PDF writer the app already has plus `lp`/xdg-open, or `Uno.WinUI.WebView` via CEF only if truly needed), imaging with `BitmapDecoder` (3 files; use SkiaSharp `SKBitmap.Decode`) and the 1 PDF render file (`Windows.Data.Pdf`; use PDFium/pdfium-binaries).
- **WORKAROUND:** the 7 P/Invoke files (tray, hotkey, badge, window handle, clipboard hooks) are the Linux platform layer of S6 (SNI tray, portal global shortcuts, libnotify/portal notifications). Print: `Windows.Graphics.Printing` -> write the PDF (existing `PdfWriter.cs`, runs on Linux: its tests pass) and hand it to `xdg-portal` print / `lp`.
- I did **not** run any print, PDF or WebView code: this is a source audit and the compile result above, not behaviour.

## S5 / S6 (not done)

S5: UIA does not exist on Uno Skia/Linux (`OnCreateAutomationPeer` has no override target, shown by round 1 above), so the Windows `FlaUI` tests (`apps/windows/Notivelo.Windows.UiTests`) cannot be ported as they are; the app's `Bdd` bridge (`PageView.Bdd.cs`, `BoxTextView.Bdd.cs`) lives in the files cascaded out above and needs the same Win2D shim before it compiles. Not attempted beyond that.
S6: needs a graphical GNOME/KDE session in a Flatpak; a GitHub runner has no compositor. Not attempted.

## Totals and next steps

- S4 core: WORKS, 0.5 day to productise (baseline container, package RIDs, libsecret, 4 platform-aware tests).
- S3: PARTIAL: 103/274 files clean; the rest waits on the Win2D->SkiaSharp shim; then 1 day to bucket for real. Needs **.NET 10 + Uno.Sdk 7.x** (the Linux head must target `net10.0-desktop`).
- S7: audit done; WebView2 (5), imaging (3+4), PDF render (1) are the three families to replace; ~2-3 days (inside the estimate's native-integration row).
- Not done: S5, S6.
- Cost note: pushing the spike branch also fires the repo's other workflows (path filters on `crates/**` after my move removed the file from there).
