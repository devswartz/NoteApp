# Linux (Uno) status

Branch: `rewrite/linux-uno` (worker branch `casa/603e2060-linux-phase-2-uno-linux`). Seams: `rewrite/linux-uno-seams`, merged in as it moves.
Workflow: `.github/workflows/linux.yml` (GitHub-hosted ubuntu runners). Nothing is built or run locally.

## What is there

- **`apps/linux/Notivelo.Linux`**: Uno Platform 7.0.22 Skia desktop head (X11), `net10.0-desktop`, assembly `Notivelo`, root namespace
  `Notivelo.Windows` (so the shared XAML `x:Class`es and `ms-appx` paths stay as they are).
- **Shared sources, linked not copied** (`SharedSources.props`): every `.cs` under `apps/windows/Notivelo.Windows` by glob, minus
  - `NvWindowsOnly`: Windows-only files with a Linux counterpart here (App/MainWindow heads, `Platform/Windows/**`, Win2D halves of
    BoxTextView/PageView/Ink/Print, CoreText input, UIA, WebView2 PDF, the Win32 quick-capture window, DevShot);
  - `NvPendingSeams`: shared files that only fail because they reach the Win2D halves (cascade, spike S3). Must shrink to zero as the
    seams worker moves BoxTextView/PageView/Ink/Print onto `Platform/Graphics.cs` and `Platform/TextInput.cs`.
  - Theme XAML (`Themes/Tokens.xaml`, `Themes/Styles.xaml`) linked too.
- **Linux side of the seams** (`Notivelo.Linux/Platform/Linux`):
  - `SkiaGraphics.cs`: `Gfx.CreateGraphics` → `IGraphics`, `IDrawSurface` over `SKCanvas`, `IPathBuilder`/`IPathGeometry` on `SKPath`,
    `IBitmap` on `SKImage`, `IRenderTarget` on `SKSurface`, `IDrawCanvas` = Uno `SKCanvasElement`.
  - `RtkLineLayout.cs`: `ILineLayout` on Topten.RichTextKit 0.7.178 (uniform pitch, UTF-16 ↔ code points, regions from caret x,
    atoms' minimum advance by a measured second pass), cached typefaces through fontconfig.
  - `UnoTextBoxInputSource.cs`: `TextInput.CreatePlatform` → hidden Uno TextBox sink on the editor's caret (IME spike option a), mapped to
    the TSF-shaped `ITextInputClient` calls; editing keys and Ctrl/Alt chords bubble to the editor. `InputSettings` (GTK defaults).
  - `Services.Linux.cs`: `CredentialStore` (Secret Service via `secret-tool`; no file fallback, as on Windows), `PushRegistration` (none),
    `TaskbarBadge` (none), `ReminderToasts` (`notify-send` from in-process timers while the app runs).
- **Head**: `App.xaml(.cs)`, `MainWindow.cs` (same public surface as the Windows window; the Windows `ShowPhase/ShowShell` flow is ported
  behind `NV_LINUX_SHELL`, switched on once `NvPendingSeams` is empty; until then a placeholder window shows the core version and data folder).
- **Fonts**: Selawik (SIL OFL, Segoe UI metric-compatible) fetched by `apps/linux/fetch-fonts.sh` into `Fonts/` (not in git), copied next to
  the app and registered through a generated fontconfig file (`Linux/Fonts.cs`: Segoe UI → Selawik, Cascadia Mono/Consolas → Noto Sans Mono/
  DejaVu Sans Mono, Segoe UI Emoji → Noto Color Emoji).
- **Paths**: `Linux/LinuxPaths.cs`: `$XDG_DATA_HOME/notivelo`, `$XDG_CACHE_HOME/notivelo`.
- **Core**: `libnv_core.so` (`scripts/build-linux.sh`, built on ubuntu-22.04 → glibc baseline) copied next to the app; bindings compiled in.
- **CI driver**: `apps/linux/ci/drive.sh` + `probe.py`. No UIA on Uno Skia, so with `NOTIVELO_PROBE` the app writes its element tree
  (AutomationId, Name, ItemStatus, text, bounds) every second (`Linux/Probe.cs`); the driver finds `sidebar`, `page-row-*`, `box-box-*` in it and
  clicks/types with xdotool under Xvfb in the offline sample (`NOTIVELO_SOURCE=offline`).

## CI

| Run | Commit | Result |
|---|---|---|
| (filled in below as runs finish) | | |

Artifacts per run: `linux-core` (the .so + bindings), `linux-test-results` (trx), `linux-app-screenshots` (`1-sidebar-and-list.png`,
`2-page-open.png`, `3-after-typing.png`; `1-placeholder.png` while the shell is pending), `linux-app-logs` (build log + binlog, events, probe dumps,
results.md, source counts).

Tests on Linux: Notivelo.Core.Tests; Notivelo.Windows.Tests minus 4 Windows-only tests (SignInImportTests ×3 use advapi32 `CredWrite`;
`Left8RulesTests.The_export_is_saved_under_a_safe_zip_name` uses Windows' invalid file-name characters).

## Counts

Windows app: 283 `.cs` files. Windows-only (excluded, Linux counterpart here): 24 listed + `Platform/Windows/**` (7). Pending seams: 147.
Linked and compiled on Linux: 105. Linux-specific `.cs` files: 13.

## Open gaps

- The shell, sign-in, page list and page views don't compile on Linux until BoxTextView/PageView/Ink/Print use the seams (seams worker).
- Windows-side wishes (for the seams worker / manager): `AppSettings.Folder` is `LocalApplicationData/Notivelo` = `~/.local/share/Notivelo`
  on Linux (capital N; Linux convention and this head use `notivelo`); the 4 Windows-only tests could be marked platform-specific.
- No tray (StatusNotifierItem), no global hotkey (GlobalShortcuts portal), no share target, single instance, notification actions, print/PDF
  (WebView2) yet; quick capture window is a no-op.
- RichTextKit: bidi selection rects, DrawBounds = LayoutBounds, `GrayscaleText` ignored.

## Worker state (resume notes)

- Run 49807909063 (871a3a7b) in progress at pause; poll `gh run view 49807909063 --json jobs` (≤ every 5 min).
- Next: merge origin/rewrite/linux-uno-seams 0e843336 (WIP) and adapt SkiaGraphics.cs: StrokeSpec Dash enum (Solid/Dash/Dot), IBitmap.EncodeAsync → bytes,
  IRenderTarget.BeginDraw() → IDrawSession (disposable IDrawSurface) + EncodeAsync, IGraphics.IsDeviceLost, CreateRenderTarget(float…),
  IDrawSurface float rect overloads, StrokeRect(…, StrokeSpec?).
