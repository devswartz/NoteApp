# Linux (Uno) status

Branch: `rewrite/linux-uno` (worker branch `casa/603e2060-linux-phase-2-uno-linux`). Seams: `rewrite/linux-uno-seams` (merged at 6d7c8c9e).
Workflow: `.github/workflows/linux.yml` (GitHub-hosted ubuntu runners). Nothing is built or run locally.

**State (2026-12-16):** the full shared app runs on Linux. CI builds it, starts it under Xvfb in the offline sample, shows the shell
(ribbon, rail, sidebar, page list), the start page with two editable text boxes, takes typed text into a box and opens another page.
First all-green run: **49826289450** (d99880bb).

## What is there

- **`apps/linux/Notivelo.Linux`**: Uno Platform 7.0.22 Skia desktop head (X11), `net10.0-desktop`, assembly `Notivelo`, root namespace
  `Notivelo.Windows` (so the shared XAML `x:Class`es and `ms-appx` paths stay as they are). Defines `NV_LINUX` and `NV_LINUX_SHELL`.
- **Shared sources, linked not copied** (`SharedSources.props`): every `.cs` under `apps/windows/Notivelo.Windows` by glob, minus the
  Windows-only files of the seam rule (docs/rewrite/status/notes/linux-uno-seams.md): `Platform/Windows/**` (18 `*.Windows.cs`),
  `App.xaml.cs`, `MainWindow.xaml.cs`. XAML linked: `ShellView.xaml`, `Themes/Tokens.xaml`, `Themes/Styles.xaml`.
- **Linux side of the seams** (`Notivelo.Linux/Platform/Linux`):
  - `SkiaGraphics.cs`: `Gfx.CreateGraphics` → `IGraphics`, `IDrawSurface` over `SKCanvas` (dash styles, float rect overloads),
    `IPathBuilder`/`IPathGeometry` on `SKPath`, `IBitmap` on `SKImage` (`EncodeAsync` → bytes), `IRenderTarget`/`IDrawSession` on
    `SKSurface`, `IDrawCanvas` = Uno `SKCanvasElement`; `IsDeviceLost` always false.
  - `RtkLineLayout.cs`: `ILineLayout` on Topten.RichTextKit 0.7.178 (uniform pitch, UTF-16 ↔ code points, regions from caret x,
    atoms' minimum advance by a measured second pass), cached typefaces through fontconfig.
  - `UnoTextBoxInputSource.cs`: `TextInput.CreatePlatform` → hidden Uno TextBox sink on the editor's caret (IME spike option a), mapped to
    the TSF-shaped `ITextInputClient` calls; editing keys and Ctrl/Alt chords bubble to the editor. `InputSettings` (GTK defaults).
  - `Services.Linux.cs`: `CredentialStore` (Secret Service via `secret-tool`), `PushRegistration` (none), `TaskbarBadge` (none),
    `ReminderToasts` (`notify-send` from in-process timers while the app runs).
  - `WindowsOnlyTypes.Linux.cs`: the same-named types: `GrabCursors` (system cursors), `CursorButton`, `MediaPicker` (zenity/kdialog,
    `xdg-open`, same test hooks), `SpellChecker` (none yet), `TauriRescue` (nothing to rescue), `PagePrint`/`PrintoutImport` (log "not yet").
  - `BoxTextView.Automation.Linux.cs`: `AutomationText`, `BoxSelected` (no automation peer: no AT-SPI yet).
- **Head**: `App.xaml(.cs)`, `MainWindow.cs` (same public surface as the Windows window; the Windows `ShowPhase/ShowShell` flow and the
  source switch NOTIVELO_SOURCE=offline|sample|signup|bdd, else the Rust core).
- **Fonts**: Selawik (SIL OFL, Segoe UI metric-compatible) fetched by `apps/linux/fetch-fonts.sh` into `Fonts/` (not in git), registered
  through a generated fontconfig file (`Linux/Fonts.cs`: Segoe UI → Selawik, Cascadia Mono/Consolas → Noto Sans Mono/DejaVu Sans Mono,
  Segoe UI Emoji → Noto Color Emoji).
- **Paths**: `Linux/LinuxPaths.cs`: `$XDG_DATA_HOME/notivelo`, `$XDG_CACHE_HOME/notivelo`.
- **Core**: `libnv_core.so` (`scripts/build-linux.sh`, built on ubuntu-22.04 → glibc baseline) copied next to the app; bindings compiled in.
- **CI driver**: `apps/linux/ci/drive.sh` + `probe.py`. No UIA on Uno Skia, so with `NOTIVELO_PROBE` the app writes its element tree
  (AutomationId, Name, ItemStatus, text incl. box text, bounds) every second (`Linux/Probe.cs`); the driver finds `SidebarView`,
  `page-row-*`, `box-box-*` in it and clicks/types with xdotool under Xvfb (`NOTIVELO_SOURCE=offline`). The editor's own log
  (`notivelo-text.log`) is kept with the artifacts (TMPDIR in the run folder).

## CI

| Run | Commit | Result |
|---|---|---|
| 49807909063 | 871a3a7b | cancelled (superseded) |
| 49808357546 | 58b4f0a6 | core ✓, tests ✓; app build ✗ (6 errors: PushRegistration/ReminderToasts definitions still excluded) |
| 49811307887 | — | core ✗ (cache saved an empty target/: rust-cache prunes first; fixed with explicit cache restore/save) |
| 49811788337, 49813264566, 49817393679 | — | app build fixes for the seams at 0e843336 (Graphics shapes, TextAlignment ambiguity, nullable InputLayout) |
| 49818715770 | 8bdf5967 | **first green**: placeholder window under Xvfb (shell not linked yet) |
| 49820873813 | d640e194 | everything linked + shell: 2 errors (BoxTextView `AutomationText`/`BoxSelected`, Windows-only automation partial) |
| 49822553952 | 4fad9bb2 | builds; shell shown; driver checks wrong (`sidebar` id, clicked away from the editable page) |
| 49824558177 | a366dfbe | sidebar ✓, page list ✓; editor log shows the start page's box views working |
| **49826289450** | d99880bb | **all green**: sidebar, page list, page with 2 text boxes, click + type → "Second box typed on Linux", open Canvas |

Artifacts per run: `linux-core` (the .so + bindings), `linux-test-results` (trx), `linux-app-screenshots` (`1-sidebar-and-list.png`,
`2-page-open.png`, `3-after-typing.png`, `4-other-page.png`), `linux-app-logs` (build.txt, build-errors.txt, binlog, events.log, console.log,
tmp/notivelo-text.log, probe dumps per step, results.md, source-counts.txt).

Tests on Linux: Notivelo.Core.Tests 8/8; Notivelo.Windows.Tests 865 passed, 3 skipped (`[WindowsFact]`), 868 total.

## Counts

Windows app: 284 `.cs` files. Windows-only (excluded): 20 (`Platform/Windows/**` 18, `App.xaml.cs`, `MainWindow.xaml.cs`).
**Linked and compiled on Linux: 264 (93 %).** Pending seams: 0. Linux-specific `.cs` files: 13 (heads 3, Linux helpers 4, seam
implementations 6). Changes needed in `apps/windows` for Linux so far: none beyond the seams branch.

## Open gaps

- **IME path not proven**: the typed text arrived through the editor's key-character fallback (`chars typed by the fallback` in
  notivelo-text.log), not through the hidden TextBox sink. Plain typing works; IBus/Fcitx composition (preedit, candidate window) is untested
  on the real app (the IME spike proved the sink alone). Next: see why the sink does not take focus/text, add an IBus step to CI.
- Canvas page (offline sample) draws the read-only boxes bunched low with overlapping lines; compare with the Windows screenshot of the same
  sample page before calling it a bug (the corpus has deliberately overlapping boxes).
- `AppSettings.Folder` is `LocalApplicationData/Notivelo` = `~/.local/share/Notivelo` on Linux (capital N; this head's paths use `notivelo`).
- Not there yet: tray (StatusNotifierItem), global hotkey (GlobalShortcuts portal), share target, single instance, notification actions,
  print/PDF export and PDF import, spell checking (Hunspell/Enchant), accessibility (AT-SPI), quick capture window.
- RichTextKit: bidi selection rects, DrawBounds = LayoutBounds, `GrayscaleText` ignored.
- Packaging (Flatpak/AppImage/deb) and a real-account sign-in run are not started.

## Estimate

Usable daily-driver build (IME verified, look parity checked against the Windows screenshots, tray + hotkey, spell check, packaging): about
2–3 worker-weeks. Print/PDF and accessibility on top: another 1–2.
