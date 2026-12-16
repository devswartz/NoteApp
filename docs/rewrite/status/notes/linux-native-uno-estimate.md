# Native Linux Notivelo from the Windows app: Uno vs Avalonia estimate

2026-12-16, read-only analysis of `apps/windows` on `rewrite/native` @ 77a17263. Nothing was built. Uno facts marked *(verify)* come from what I know of Uno 6 and were not tested. The spikes in section 6 check them.

**Answer:** yes, and Uno is the better route. Most of the app is plain C# or code-built WinUI, so it compiles on Uno with few changes. What has to be written new is the editor's text drawing and IME, the print/PDF paths and the OS integration. **Estimate: 65–120 worker-days, about 85 expected.** About 15 of those reach a first milestone that proves it can be done.

## 1. Inventory (Notivelo.Windows, ~47k lines of C#, 274 .cs + 5 .xaml)

The UI is **almost all built in C# code**. There are only 488 lines of XAML (App, MainWindow, ShellView, Themes/Styles, Themes/Tokens). Views create controls directly: `new StackPanel` 356 times, `Border` 144, `Grid` 143, `Button` 126. There is no `ContentDialog`; dialogs are the app's own `Overlay`. This shapes the Uno-vs-Avalonia choice more than anything else.

| Class | Files | ~Lines | Key files | Linux effort |
|---|---|---|---|---|
| **(a) Pure C#**: models, rules, core interop | 125 (Data 77, Text 47, Icons 1) + generated `nv_core.cs` | 16.3k | `CoreNotesSource.*` (29), `SampleNotesSource.*` (22), `TaskLogic`, `TaskModel`, `Text/RunMap`, `TableMap`, `InputMap`, `PrintDoc`, `PdfWriter`, `Left*Rules` | None. The 6.8k-line `Notivelo.Windows.Tests` (net8.0, no WinUI) compiles these sources directly |
| **(b) WinUI that Uno supports**: code-built shell, views, chrome | ~95 (Views ~80, Controls ~10, ShellView partials 9, 5 XAML) | ~20k | `ShellHost`, `SidebarView` (943), `RibbonView`, `TaskSheet`, `TasksView.*`, `SettingsView.*`, `CalendarMonthView`, `PopupMenu`, `TaskParts`, `Themes/*.xaml` | Recompile, then fix styling and metrics. Fonts: Segoe UI can't ship on Linux (section 6, S2) |
| **(c) WinUI APIs Uno lacks or only partly supports** | ~15 (overlaps b/d) | — | `CoreTextEditContext` (`BoxTextView.Input`), custom `ITextProvider` peer (`BoxTextView.Automation`), 64 files with `AutomationProperties`, `ProtectedCursor` + `InputCursor.FromAbi` (`GrabCursors`), `AppWindow`/presenter (`MainWindow`, `QuickCaptureWindow`), `WebView2` (`TextPdf`, `TauriRescue`), `PrintDocument` (`PagePrint`), `BitmapDecoder`/`SoftwareBitmap` (`MediaPicker`, `PrintoutImport`), `UISettings`, external drag-drop, rich clipboard (22 files use Clipboard) | Missing: CoreTextEditContext, printing. Partial *(verify)*: WebView2 on Linux, imaging, cursors, AppWindow, a11y bridge (no AT-SPI) |
| **(d) Win2D / custom drawing** | 17 | 6.7k | `BoxTextView.cs` (1228, `CanvasControl` + one `CanvasTextLayout` per line), `.Carets`, `.Find`, `.Spell`, `.Picks`, `.Media`, `.TitleEdit`, `PrintRender` (682), `InkLayer`/`InkOverlay`/`InkGeometry`, `PrintoutLayer`, `PageView`, `PagePrint`, `MediaCache`, `GrabCursors` | Rewrite the drawing behind an interface (section 3) |
| **(e) Windows-only OS APIs** | ~20 | ~2.5k | listed below | Replace each one |

**(e) in detail:**

| Feature | Windows file / API | Linux replacement | Days |
|---|---|---|---|
| Refresh token | `CredentialStore` (PasswordVault) | Secret Service / libsecret over D-Bus (`Tmds.DBus`) | 1–2 |
| Old Tauri token | `TauriCredential` (advapi32 CredRead) | Leave out: no Linux Tauri build was found in `desktop.yml` | 0 |
| Push | `PushRegistration` (WNS, AppLifecycle) | None at first. Rely on the sync socket while running (like an unpackaged Windows build) | 0 |
| Reminders | `ReminderToasts` (scheduled AppNotifications) | `org.freedesktop.Notifications` + in-app timer. Nothing fires once the app quits | 2–3 |
| Tray + quick capture | `TrayIcon` (Shell_NotifyIcon, RegisterHotKey), `QuickCaptureWindow` (DWM, always-on-top) | StatusNotifierItem (GNOME needs the AppIndicator extension). Global hotkey: XGrabKey on X11; on Wayland the GlobalShortcuts portal (compositor-dependent) | 3–5 |
| Single instance / activation | `App.xaml.cs` (FindWindow/SendMessage), AppInstance | D-Bus name or a Unix socket | 1 |
| Window chrome | `MainWindow` (SetWindowSubclass, GetDpiForWindow, LoadIcon) | Uno window APIs; leave out the custom title bar | 1–2 |
| Taskbar badge | `TaskbarBadge` (needs package identity) | Unity `LauncherEntry` D-Bus (KDE/Dock only) or leave out | 0.5 |
| Spelling | `SpellChecker` (COM ISpellChecker) | WeCantSpell.Hunspell (pure C#) + dictionaries | 1–2 |
| Print | `PagePrint` (PrintManager) | Render the job to PDF, then GTK print dialog or `lp` (CUPS) | 2–3 |
| Text PDF | `TextPdf` (WebView2 PrintToPdf) | `SKDocument.CreatePdf` from the Skia print renderer (gives selectable text) | 2–3 |
| PDF import | `PrintoutImport` (Windows.Data.Pdf) | PDFium (`PDFiumCore`/`Docnet.Core`) | 2–3 |
| Pickers | `MediaPicker` (FileOpen/SavePicker) | Uno Skia pickers *(verify)*, else the xdg-desktop-portal FileChooser | 1–2 |
| Network / links | `AppSession` (NetworkInformation, Launcher) | `System.Net.NetworkInformation`, `xdg-open` | 0.5 |
| Updates / install | `UpdateService` (Package, minisign installer), MSIX manifest, `installer/` | Flatpak (Flathub updates it) + AppImage with the existing minisign check | 3–5 |
| Dev screenshots, cursors | `DevShot` (GDI PrintWindow), `GrabCursors` (CreateIconIndirect) | Skia snapshot of the root; built-in cursors | 1 |

## 2. Rust core loading

- **Windows today:** `crates/nv-core/build-windows.sh` builds `nv_core.dll` (profile `ffi`, `+crt-static`) for win-x64/arm64. `uniffi-bindgen-cs` (NordSecurity, v0.12.0+v0.32.0) generates `generated/nv_core.cs` (namespace `Notivelo.Native`, static `NvCore`). The app compiles that file in. It is plain `[DllImport("nv_core")]` P/Invoke, not a NuGet package. The csproj also turns on `NV_LEFT4`/`NV_UNIFIED` when the generated file contains the matching calls.
- **For Linux:** add a `build-linux.sh` (about 0.5 day) that copies `build-windows.sh` but targets `x86_64-unknown-linux-gnu` (+ `aarch64`), outputs `runtimes/linux-x64/native/libnv_core.so` and drops `crt-static`. The generated C# is the same: .NET maps `nv_core` to `libnv_core.so` itself. TLS already works there: `rustls-platform-verifier` reads the system roots on Linux, and only Android has `cfg`'d code. **glibc baseline:** build in an older container (e.g. ubuntu-20.04 / manylinux) or with `cargo-zigbuild`, or Flatpak's runtime pins it.
- **CI today:** a Linux `.so` is built, but not for C#. `android-core.yml` (job on ubuntu-latest) runs `test-kotlin-jvm.sh`, which builds a host `libnv_core.so` (profile `ffi`) for the Kotlin JVM tests. `rust.yml` runs `cargo test` on Linux. No job produces a linux-x64 C# package or runs `Notivelo.Core.Tests` / `Notivelo.Windows.Tests` on Linux. Both are net8.0 with no WinUI, so they should run there as they are.

## 3. The editor

- **How it works:** one `BoxTextView` per canvas box (`docs/rewrite/WINDOWS-TEXT-VIEW.md`). The Rust `EditorSession` owns the text, selection, undo and line table (`ViewRender`). C# does the block layout: one Win2D `CanvasTextLayout` (DirectWrite) per line, with per-range format, uniform pitch (27.2/36.4/29.16) and tracking. It draws everything in one `CanvasControl.Draw`: decorations, backgrounds, selection, text, inline atoms (`ICanvasTextInlineObject`), IME underlines, remote cursors and caret. Interactive chrome (task rows, checkboxes, code header, images, file cards) is XAML on an overlay `Canvas`, so it ports with (b).
- **Input:** `CoreTextEditContext` (TSF) over the view string handles typing and IME. `TextUpdating`, `LayoutRequested` and `Notify*` keep the IME in sync. Caret/selection geometry comes from `GetCaretPosition` and `GetCharacterRegions`, hit tests from `CanvasTextLayout.HitTest`. Double-click time comes from user32, word breaks from `SelectableWordsSegmenter`, and UIA from a custom `ITextProvider` peer.
- **Porting to SkiaSharp under Uno:**

| Concern | What changes | Risk |
|---|---|---|
| Text layout | Put a `ILineLayout` interface (Draw, HitTest, CaretPosition, CharacterRegions, LineMetrics, inline objects) in front of the ~12 `CanvasTextLayout`/`CanvasTextFormat` call sites. Win2D stays as the Windows backend. The Skia backend uses **Topten.RichTextKit** (per-run style, letter spacing, hit test, caret info) or a HarfBuzzSharp + own line breaker | Medium: exact line pitch, tracking and inline atoms need testing |
| Drawing | `CanvasDrawingSession` → `SKCanvas` (paths, rounded rects, bitmaps, stroke styles). Use `SKXamlCanvas`/`SKCanvasElement` in place of `CanvasControl` | Low |
| Caret, selection | Same logic fed by the new layout's caret and regions. Blink timer stays (`UISettings.CaretBlinkRate` → fixed 530 ms) | Low |
| Hit testing | `HitOffset` stays and only calls the layout through the interface. Double-click metrics become constants | Low |
| IME | **Uno has no `CoreTextEditContext`** *(verify)*. Options: (1) a hook into Uno's X11 host for XIM/IBus preedit; (2) a hidden 1×1 Uno `TextBox` as the input sink (the option Windows rejected), mirroring composition into the session; (3) IBus/Fcitx D-Bus directly. Candidate window placement and Wayland text-input-v3 are open | **High**: the largest unknown |
| Word breaks | `SelectableWordsSegmenter` → ICU4N or a simple Unicode word-break | Low |
| Accessibility | The `ITextProvider` peer compiles, but Uno Skia on Linux has no AT-SPI bridge *(verify)*, so no screen reader | Accept as a gap at first |
| Ink | `InkLayer` fills the core's outlines. Direct to Skia paths. Pen pressure on X11 through Uno pointer events *(verify)* | Low–Med |
| Print rendering | `PrintRender` (682 lines) on the same drawing interface. The Skia PDF backend then gives "Save as PDF" with real text, which also removes the WebView2 path | Medium |

## 4. Uno vs Avalonia for this codebase

| | **Uno (Skia desktop, X11)** | **Avalonia 11** |
|---|---|---|
| (a) pure C# reused | 100% | 100% |
| (b) code-built WinUI views | Recompiles: same `Microsoft.UI.Xaml` types, `MenuFlyout`, `Popup`, `DispatcherQueue`, `AutomationProperties`. Expect API-gap fixes, not rewrites | **Rewritten**, ~20k lines: different property names (`Visibility`→`IsVisible`), routed events, pointer args, styling and themes, no `CalendarView`, no `x:` WinUI XAML. Still a separate UI from Windows afterwards |
| Shared with Windows | Yes. The same sources build both heads, and Windows stays real WinUI + Win2D | No. Two UI codebases, unless Windows moves to Avalonia too (losing native WinUI and the FlaUI suite) |
| Custom editor input | No CoreTextEditContext analogue *(verify)* | `TextInputMethodClient` is that analogue, with IBus/Fcitx on Linux. **Better** |
| Custom drawing | Skia via `SKCanvasElement` | `ICustomDrawOperation` (Skia) or `TextLayout` with HitTest. Equal or better |
| Linux maturity | Younger on Linux. Printing, WebView and a11y are thin there *(verify)* | Longer Linux track record. AT-SPI a11y is limited/new *(verify)* |
| Look vs reference shots | Fluent styles are the WinUI ones, so close by default | Fluent theme is close but not the same, so more parity work |
| **Estimate** | **65–120 d** | **95–165 d**, then every UI feature built twice |

**Verdict: Uno.** Avalonia wins only on editor IME. That is a 5–12-day problem, against 30–45 days of UI rewrite plus a permanent second UI to keep in parity.

## 5. Estimate and plan

| Area | Low | High | Notes |
|---|---|---|---|
| Spikes (section 6) | 5 | 8 | They set the real numbers for the rows marked † |
| Core for linux-x64/arm64 + CI artifact + core/rules tests on ubuntu | 1 | 2 | |
| Project structure: Linux head, Windows untouched, platform services behind interfaces | 3 | 6 | .NET target: Uno 6 needs net9/10 *(verify)*. Only the Linux head moves |
| Shell and views on Uno (b + c fixes, tokens, fonts) † | 8 | 15 | |
| Editor drawing/layout on Skia (`ILineLayout` + backend) † | 12 | 20 | |
| Editor input and IME on Linux † | 5 | 12 | |
| Ink | 2 | 4 | |
| Print, text PDF, PDF import | 6 | 9 | |
| OS integration (table 1e) † | 10 | 18 | |
| Packaging: Flatpak + AppImage, CI job, signing | 3 | 5 | |
| UI tests on Linux (bridge + harness port, Xvfb CI) | 5 | 10 | |
| Look parity against reference screenshots | 4 | 8 | |
| **Total** | **~65** | **~120** | **~85 expected** |

**Recommended plan**
1. **One shared codebase, not a fork.** The same-on-all-platforms rule and the steady Left-N feature batches would double every UI change in a fork. Add `apps/linux/Notivelo.Linux` (Uno Skia desktop head). It compiles `Notivelo.Windows` sources by link, as `Notivelo.Windows.Tests` already does. Platform pieces go behind small interfaces (`ICredentialStore`, `INotifier`, `ITray`, `IPrinter`, `ILineLayout`, `IEditInput`), with `#if`/partials only where a whole file is Windows-only.
2. **Don't move Windows onto Uno's renderer.** Keep `Notivelo.Windows.csproj` as is: WinUI 3 + Win2D + DirectWrite, MSIX, Store, FlaUI. Uno would gain Windows nothing and would put the native look, the Store pipeline and a working UIA suite at risk. Folding the Windows csproj into an Uno single project (its Windows head is real WinUI) can come later, once Linux is stable. It is optional.
3. **First milestone (M1, ~12–18 d incl. spikes):** the Linux head runs under Xvfb in CI with `NOTIVELO_SOURCE=offline` on `libnv_core.so`. It shows the shell, sidebar and a page with boxes drawn by the Skia backend. Typing in a box works, including an IBus composition (pinyin and dead keys), with caret, selection, click, shift-click and double-click hit tests. A screenshot is compared with the Windows reference. If M1 holds, the rest is breadth work.
4. **UI tests.** The 7k-line FlaUI (UIA3) suite cannot run on Linux: there is no UIA there, and AT-SPI from Uno is doubtful. It stays as the Windows suite and keeps covering the shared code. For Linux, add an in-process **test bridge** in offline/BDD mode only (gated the same way as `BddHooks`). It finds elements by `AutomationProperties.AutomationId` in the visual tree and injects input with Uno's `InputInjector` *(verify)* over a local socket. Then re-point `Harness.cs` and the BDD `Steps.cs` at a driver interface (FlaUI on Windows, the bridge on Linux), so the test bodies and the shared `features/` scenarios run on both. Tests built on real-keyboard IME stay Windows-only.

## 6. Risks and spikes

| # | Risk / unknown | Spike (pass = ) | Days |
|---|---|---|---|
| S1 | **IME for a custom-drawn editor on Uno Skia/X11** (no CoreTextEditContext) | A canvas element receives preedit + commit from IBus and Fcitx5 (pinyin, Japanese, dead keys) on Ubuntu 24.04 X11 and under XWayland, with the candidate window at the caret. Try the Uno host hook first, then the hidden-TextBox sink | 2–3 |
| S2 | **Text layout fidelity** without DirectWrite: line pitch, tracking, per-range marks, inline atoms, fonts (Segoe UI can't ship, so Selawik or a metric-close font) | RichTextKit renders the LOOK 2.3 sample box (h1–h3, marks, inline code, mention pill) side by side with the Windows reference screenshot, with hit test and caret correct | 2–3 |
| S3 | **Uno API gaps across ~95 view files** and the .NET version Uno needs | Link every non-Win2D, non-OS source into an Uno Skia head, compile, then bucket the errors by API. This firms up rows (b)/(c) | 1–2 |
| S4 | Linux core + glibc baseline | `build-linux.sh` in CI. `Notivelo.Core.Tests` and `Notivelo.Windows.Tests` pass on ubuntu, and the `.so` loads on an older distro or in the Flatpak runtime | 0.5–1 |
| S5 | Linux UI automation | Bridge + `InputInjector` drive 2 ported FlaUI tests (`BoxTests`, `InputTests`) under Xvfb | 1–2 |
| S6 | Wayland/GNOME desktop integration | In a Flatpak sandbox on GNOME and KDE: tray (SNI), global hotkey (portal), notifications, libsecret, file chooser portal | 1–2 |
| S7 | Uno Linux print/WebView/imaging | Confirm the PDF→`lp`/GTK print path and PDFium. Confirm nothing still needs WebView2 or `BitmapDecoder` | 0.5–1 |

**Three biggest risks:** (1) editor IME on Uno Skia Linux (S1); (2) matching the editor's exact text look and metrics on Skia with non-Segoe fonts (S2); (3) Uno's thinner Linux platform layer: no AT-SPI and no UIA (so tests need a new bridge), plus tray, hotkeys and notifications that behave differently on Wayland and GNOME (S3, S5, S6).
