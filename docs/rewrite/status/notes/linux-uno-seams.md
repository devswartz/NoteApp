# Linux (Uno) seams in the Windows app — WORK IN PROGRESS

Branch `rewrite/linux-uno-seams`. The Windows head (`apps/windows/Notivelo.Windows`) is being split so the Linux Uno head can link its
files. Shared seams are plain C# in `Platform/`; Windows implementations live in `Platform/Windows/` (and `*.Windows.cs`).

## Seams (done)

- `Platform/Graphics.cs`: `ILineLayout`, `IPathBuilder`/`IPathGeometry`, `StrokeSpec` (`DashStyle` Solid/Dash/Dot), `IBitmap`
  (`EncodeAsync`), `IDrawSurface`, `IDrawSession`, `IRenderTarget` (`BeginDraw`, `EncodeAsync`), `IDrawCanvas`, `IGraphics`
  (`IsDeviceLost`, `DecodeBitmapAsync`, `CreateRenderTarget`, `CreateCanvas`), accessor `Gfx.Current` (partial `CreateGraphics`).
- `Platform/TextInput.cs`: `ITextInputClient`, `ITextInputSource`, `TextInput.Create` (partial `CreatePlatform`), `InputSettings` partials.
- Service seams as partial static classes (shared logic stays, OS calls are partial methods in `Platform/Windows/*.Windows.cs`):
  `CredentialStore`, `TaskbarBadge`, `PushRegistration`, `ReminderToasts`, `InputSettings`.

## Windows implementations

- `Platform/Windows/Win2DGraphics.cs`: Win2D forward of the drawing seam (done, same overloads/float args as before).
- `Platform/Windows/CoreTextInputSource.cs`: STUB (throws) — to do.

## Status of the conversion (2026-12-16, WIP)

Converted to the drawing seam: InkGeometry, InkLayer, InkOverlay, MediaCache (`Entry.Bitmap` is `IBitmap`), PagePrint (IsDeviceLost),
PrintoutLayer. NOT yet: PrintRender (still CanvasBitmap/CanvasDrawingSession — the build is broken until it is converted),
BoxTextView*.cs (draw + layouts + CoreText handlers), GrabCursors (to move to Platform/Windows), Windows-only file moves
(TrayIcon, QuickCaptureWindow, DevShot, GrabCursors, MediaPicker, PagePrint, TextPdf, PrintoutImport, TauriRescue, App/MainWindow,
automation peers), this doc's final Windows-only list, and the full CI run (`gh workflow run windows.yml --ref rewrite/linux-uno-seams`).

## Tests

`Notivelo.Windows.Tests/WindowsFactAttribute.cs` (`[WindowsFact]` skips off Windows) on the 3 SignInImport Tauri-credential facts;
`Text/FileNameChars.cs` gives the Windows invalid file-name set on every OS (Left8Rules, PrintRules).
