# Linux (Uno) status

Branch: `rewrite/linux-uno` (worker branch `casa/603e2060-linux-phase-2-uno-linux`). Seams: `rewrite/linux-uno-seams` (merged at 6d7c8c9e).
Workflow: `.github/workflows/linux.yml` (self-hosted `notivelo-linux` runners, jobs in throwaway containers). Nothing is built or run locally.

**State (2026-12-16):** the full shared app runs on Linux. CI builds it, starts it under Xvfb in the offline sample, shows the shell
(ribbon, rail, sidebar, page list), the start page with two editable text boxes, takes typed text into a box and opens another page.
First all-green run: **49826289450** (d99880bb).
**IME (2026-12-16, branch `rewrite/linux-uno-ime`):** typing now goes through the hidden TextBox sink, not the key-character fallback,
and IBus composition works in a real page box: anthy preedit drawn inline, candidate window at the caret, one commit; IBus dead key
→ `é`; libpinyin `你好`; Fcitx5 pinyin commits. Green run: **49833389160** (5b543918).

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
    The sink lives in its own `Canvas` layer inside the box, is a tab stop, takes the keyboard once loaded, and focus aimed at the box is
    redirected to it (`GettingFocus`); it handles the characters it gets, so the box's key-character fallback never types them twice.
    Logs `IME_FOCUS`, `IME_TEXT`, `IME_COMP_START/UPDATE`, `IME_COMMIT`, `SINK_AT` (caret in window pixels) to events.log.
  - `Services.Linux.cs`: `CredentialStore` (Secret Service via `secret-tool`), `PushRegistration` (none), `TaskbarBadge` (none),
    `ReminderToasts` (`notify-send` from in-process timers while the app runs).
  - `WindowsOnlyTypes.Linux.cs`: the same-named types: `GrabCursors` (system cursors), `CursorButton`, `MediaPicker` (zenity/kdialog,
    `xdg-open`, same test hooks), `SpellChecker` (none yet), `TauriRescue` (nothing to rescue), `PagePrint`/`PrintoutImport` (log "not yet").
  - `BoxTextView.Automation.Linux.cs`: `AutomationText`, `BoxSelected`, `AutomationMarked` (IME marked text), `AutomationFocused`
    (no automation peer: no AT-SPI yet).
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
  (`notivelo-text.log`) is kept with the artifacts (TMPDIR in the run folder). The probe also reports each box's IME marked text and focus.
- **IME phases in CI** (after the plain steps; the IME spike's driver, on the start page's empty box `box-box-a`, app restarted per phase):
  plain typing must reach the box through the sink (`IME_FOCUS sink … ok=True`, `TextUpdating` lines, zero `chars typed by the fallback`,
  text not doubled, BackSpace); **I** IBus anthy: `nihongo` → marked `にほんご` in the box, Space → `日本語`, candidate window under the
  caret (`probe.py candidate`: popup geometry from `xwininfo` against the last `SINK_AT`), Enter → one `IME_COMMIT`, text `abc にほんご`
  not doubled, no marked text left; **K** IBus `xkb:us::eng` `dead_acute e` → `café`; **P** IBus libpinyin `nihao` + Space → `你好`;
  **F** Fcitx5 pinyin (INFO rows only).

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
| **49833389160** | 5b543918 | **all green incl. IME** (`rewrite/linux-uno-ime`): sink has the keyboard, 0 fallback chars, anthy preedit + candidates at the caret + commit, dead key é, libpinyin 你好; Fcitx5 commit ✓ (preedit not inline, INFO) |

Artifacts per run: `linux-core` (the .so + bindings), `linux-test-results` (trx), `linux-app-screenshots` (`1-sidebar-and-list.png`,
`2-page-open.png`, `3-after-typing.png`, `4-other-page.png`; IME: `5-ime-anthy-preedit.png`, `6-ime-anthy-candidates.png`,
`7-ime-anthy-committed.png`, `8-ime-deadkey.png`, `9-ime-pinyin-preedit.png`, `10-ime-pinyin-committed.png`, `11-ime-fcitx-preedit.png`,
`12-ime-fcitx-committed.png`), `linux-app-logs` (build.txt, build-errors.txt, binlog, events.log, console.log, tmp/notivelo-text.log,
per IME phase `events-ime-*.log`, `console-ime-*.log`, `tmp-ime-*/notivelo-text.log`, `xtree-*.txt`, ibus/fcitx5 logs, probe dumps per
step, results.md, source-counts.txt).

Tests on Linux: Notivelo.Core.Tests 8/8; Notivelo.Windows.Tests 865 passed, 3 skipped (`[WindowsFact]`), 868 total.

## Counts

Windows app: 284 `.cs` files. Windows-only (excluded): 20 (`Platform/Windows/**` 18, `App.xaml.cs`, `MainWindow.xaml.cs`).
**Linked and compiled on Linux: 264 (93 %).** Pending seams: 0. Linux-specific `.cs` files: 13 (heads 3, Linux helpers 4, seam
implementations 6). Changes needed in `apps/windows` for Linux so far: none beyond the seams branch.

## Open gaps

- **IME: fixed and proven in CI (run 49833389160).** What was wrong: the sink was `IsTabStop = false` (a Control that is not a tab stop
  can't take focus: `Focus()` fails) and it was focused inside the box's first `GotFocus`, before it was even loaded. So the box kept the
  keyboard and typed through its key-character fallback, and no IME reached it. No `apps/windows` change was needed. Left: Fcitx5 shows
  its preedit in its own popup, not inline (Uno's `FcitxInputMethod` never calls `SetCapability` with Preedit: an upstream one-liner,
  see the IME spike note); the Fcitx5 first-key 100 ms D-Bus timeout leak (intermittent in the spike) is not checked here; dead keys
  without an IME daemon still don't compose (Uno uses `XLookupString`, no xkb compose); Ctrl+V into a box with IBus running is not
  checked in CI yet (the sink drops its own paste; the editor pastes).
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
