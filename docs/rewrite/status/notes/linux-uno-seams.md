# Linux (Uno) seams in the Windows app

Branch `rewrite/linux-uno-seams`. The Windows head (`apps/windows/Notivelo.Windows`, WinUI 3, net8) is split so the Linux Uno head
(Skia, net10.0-desktop) can link its files. Nothing changes on Windows: the Windows implementations are the old code moved behind the
seams, calling the same Win2D / CoreText / Win32 APIs with the same arguments.

## The rule

- **Shared**: every `.cs` under `apps/windows/Notivelo.Windows` *except* `Platform/Windows/**`, `App.xaml(.cs)` and `MainWindow.xaml(.cs)`.
  Shared code must not name Win2D (`Microsoft.Graphics.Canvas*`), CoreText (`Windows.UI.Text.Core`), Win32 P/Invoke, WebView2,
  `Windows.Graphics.Printing`, `Windows.Data.Pdf` or the Windows push/toast/credential APIs.
- **Windows-only**: `Platform/Windows/**` (every file there is `*.Windows.cs`), plus `App.xaml(.cs)` and `MainWindow.xaml(.cs)` (they stay
  at the project root because of XAML code generation). The Linux head excludes these and supplies its own versions.
- The Linux head links the shared files with
  `<Compile Include="..\..\windows\Notivelo.Windows\**\*.cs" Exclude="..\..\windows\Notivelo.Windows\Platform\Windows\**;..\..\windows\Notivelo.Windows\App.xaml.cs;..\..\windows\Notivelo.Windows\MainWindow.xaml.cs;..\..\windows\Notivelo.Windows\obj\**;..\..\windows\Notivelo.Windows\bin\**" />`
  (adjust the relative path to where the head lives).

## Seams

Three kinds. A head must provide every item in each list or the build fails (C# reports a missing extended partial method as CS8795, a
missing type as CS0246).

### 1. Interfaces (`Platform/Graphics.cs`, `Platform/TextInput.cs`)

- **Drawing** (`Platform/Graphics.cs`, namespace `Notivelo.Windows.Platform`):
  - `TextFormatSpec` (family, size, weight, italic, wrap, align, vertical align, trimming, uniform line pitch + baseline, colour font).
    Only the properties that are set are applied, so the Windows format is the exact `CanvasTextFormat` the old code built.
  - `ILineLayout`: a laid-out paragraph (bounds, lines, `CharacterRegions`, `CaretPosition`, `HitTest`, per-range weight, italic,
    underline, strikethrough, colour, family, size, character spacing). `TextRegion`, `TextLineInfo`.
  - `IPathBuilder` / `IPathGeometry` (figures with lines, quadratic and cubic Béziers, arcs; winding fill).
  - `StrokeSpec` (round caps, round join, `DashStyle` Solid/Dash/Dot). `null` = Win2D's default stroke.
  - `IBitmap` (`Width`/`Height` in DIPs, `EncodeAsync` PNG/JPEG).
  - `IDrawSurface`: transform, grayscale text, clear, rect/round-rect/circle/ellipse fill and stroke, lines, paths, layouts, text, images
    (source rect, opacity, `ImageQuality` Linear/HighQualityCubic), `PushClip` (geometry or rect, with opacity), layout/path factories.
  - `IDrawSession` (an `IDrawSurface` you dispose), `IRenderTarget` (offscreen: `BeginDraw`, `EncodeAsync`).
  - `IDrawCanvas`: a XAML element that raises `Draw(IDrawSurface)`; `ResourcesLost`; `Invalidate()`.
  - `IGraphics`: `CreateLayout`, `CreatePath`, `RoundRectPath`, `SystemFontFamilies`, `DecodeBitmapAsync`, `CreateRenderTarget`,
    `IsDeviceLost(hresult)`, `CreateCanvas`. Reached through `Gfx.Current`.
- **Text input** (`Platform/TextInput.cs`):
  - `ITextInputClient` (the editor, `BoxTextView`): `InputText`, `InputSelection`, `UpdateSelection`, `UpdateText`, `UpdateFormat`
    (`ImeUnderline`, thick), `CompositionStarted`/`Completed`, `FocusRemoved`, `InputLayout` (control DIPs; null = leave the request).
  - `ITextInputSource` (the OS input method): `NotifyFocusEnter/Leave`, `NotifyTextChanged`, `NotifySelectionChanged`, `NotifyLayoutChanged`.
  - Types: `TextRange`, `ImeUnderline`, `TextInputResult`, `TextInputLayout`. Created with `TextInput.Create(owner, client)`.

### 2. Extended partial methods (shared logic stays shared, only the OS call is per head)

| Partial | Method(s) | Windows file |
| --- | --- | --- |
| `Gfx` | `CreateGraphics()` | `Platform/Windows/Win2DGraphics.Windows.cs` |
| `TextInput` | `CreatePlatform(owner, client)` (null = no input method) | `Platform/Windows/CoreTextInputSource.Windows.cs` |
| `InputSettings` | `DoubleClickTime()`, `DoubleClickSize()`, `CaretBlinkMs()` | `Platform/Windows/InputSettings.Windows.cs` |
| `CredentialStore` | the OS credential vault calls | `Platform/Windows/CredentialStore.Windows.cs` |
| `TaskbarBadge` | the taskbar/dock badge calls | `Platform/Windows/TaskbarBadge.Windows.cs` |
| `PushRegistration` | the push channel calls | `Platform/Windows/PushRegistration.Windows.cs` |
| `ReminderToasts` | the notification calls | `Platform/Windows/ReminderToasts.Windows.cs` |

### 3. Same-named Windows-only types (the Linux head supplies a class with the same name and members)

These are whole features that are Windows APIs end to end; shared code calls them by name, so the Linux head provides a type with the same
namespace, name and members (a stub that reports "not available" is fine to start with).

| Type (namespace) | Members shared code uses | Windows file | Windows API |
| --- | --- | --- | --- |
| `Controls.GrabCursors` | `Open`, `Closed` | `GrabCursors.Windows.cs` | Win2D SVG + Win32 cursors |
| `Controls.MediaPicker` | `PickAsync`, `PickPdfAsync`, `PickMarkdownAsync`, `OpenAsync`, `SaveAsync`, `FromDataView` | `MediaPicker.Windows.cs` | `Windows.Storage.Pickers` + HWND |
| `Controls.SpellChecker` | `Available`, `IsMisspelled`, `Suggest`, `Add`, `Ignore`, `Version` | `SpellChecker.Windows.cs` | COM `ISpellChecker` |
| `Views.PagePrint` | `PrintAsync`, `ExportPdfAsync`, `ShowViewAsync` | `PagePrint.Windows.cs` | WebView2 + `Windows.Graphics.Printing` |
| `Views.PrintoutImport` | `ImportAsPage` | `PrintoutImport.Windows.cs` | `Windows.Data.Pdf` |
| `Views.TauriRescue` | `RunAsync` | `TauriRescue.Windows.cs` | hidden WebView2 over the old app's IndexedDB |
| `Controls.BoxTextView` (partial) | `OnCreateAutomationPeer` override + its peer | `BoxTextView.Automation.Windows.cs` | UI Automation (FlaUI tests) |

Used only from `App.xaml.cs` / `MainWindow.xaml.cs` (so the Linux head's own App/MainWindow decides): `TrayIcon` (Win32 tray + menu),
`QuickCaptureWindow` (Win32 hotkey window), `DevShot` (Win32 window capture), `TextPdf` (WebView2 `PrintToPdf`).
Global hotkeys and the window chrome (`RegisterHotKey`, DWM, `WindowNative`) are in `MainWindow.xaml.cs`.

## Windows-only file list

```
apps/windows/Notivelo.Windows/App.xaml, App.xaml.cs
apps/windows/Notivelo.Windows/MainWindow.xaml, MainWindow.xaml.cs
apps/windows/Notivelo.Windows/Platform/Windows/
  BoxTextView.Automation.Windows.cs   CoreTextInputSource.Windows.cs   CredentialStore.Windows.cs
  DevShot.Windows.cs                  GrabCursors.Windows.cs           InputSettings.Windows.cs
  MediaPicker.Windows.cs              PagePrint.Windows.cs             PrintoutImport.Windows.cs
  PushRegistration.Windows.cs         QuickCaptureWindow.Windows.cs    ReminderToasts.Windows.cs
  SpellChecker.Windows.cs             TaskbarBadge.Windows.cs          TauriRescue.Windows.cs
  TextPdf.Windows.cs                  TrayIcon.Windows.cs              Win2DGraphics.Windows.cs
```

## Notes and known gaps

- `Data/TauriCredential.cs` stays shared and unchanged: it P/Invokes `advapi32` `CredRead` only when called, and is only called on Windows
  (the one-time import of the old Tauri app's sign-in). The unit tests that read a real credential are `[WindowsFact]` (skipped elsewhere).
- Shared files still use WinRT APIs that Uno implements (`Windows.ApplicationModel.DataTransfer` clipboard, `Windows.Globalization`,
  `Windows.Storage` file access). If the Linux head finds one Uno lacks, move that call behind
  a partial in `Platform/` the same way.
- Pixel identity: the Win2D wrapper passes the same float values to the same Win2D overloads (`Rect` keeps floats internally; caret
  points are float → double, exact). A null `StrokeSpec` maps to the overload without a stroke style, so the default stroke is unchanged.
- Text input: `CoreTextInputSource` forwards CoreTextEditContext one to one. Results the client doesn't set (a failed `UpdateFormat`, a
  `null` `InputLayout`) leave the request untouched, as the old handlers did.

## Tests

- `Notivelo.Windows.Tests/WindowsFactAttribute.cs`: `[WindowsFact]` skips off Windows; used on the 3 SignInImport Tauri-credential facts.
- `Text/FileNameChars.cs`: the Windows invalid file-name set, spelled out, so Left8Rules / PrintRules give the same names on every OS
  (`Path.GetInvalidFileNameChars()` returns only `\0` and `/` on Linux).
