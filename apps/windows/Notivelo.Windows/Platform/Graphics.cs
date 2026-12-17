using System.Numerics;
using Microsoft.UI.Xaml;
using Windows.Foundation;
using Windows.UI;

namespace Notivelo.Windows.Platform;

// The drawing seam (docs/rewrite/status/notes/linux-uno-seams.md). Shared code (the box view, ink, printouts, media) draws and lays text out
// only through these interfaces; each head supplies one implementation: Windows wraps Win2D (Platform/Windows/Win2D*.cs), Linux SkiaSharp +
// RichTextKit. All coordinates are DIPs, all text indices UTF-16 offsets into the layout's string, colours straight (non-premultiplied) sRGB.
// Every member mirrors one Win2D call the Windows app already makes, so the Windows implementation is a one-to-one forward.

public enum TextAlign { Left, Center, Right }

public enum TextVAlign { Top, Center, Bottom }

public enum TextWrap { Wrap, NoWrap }

public enum TextTrim { None, Character }

public enum ImageFileFormat { Png, Jpeg }

public enum ImageQuality { Linear, HighQualityCubic }

public enum DashStyle { Solid, Dash, Dot }

/// <summary>A text format. A null property keeps the platform's default (on Windows, CanvasTextFormat's default for it), so a format that sets
/// only the family and size lays out exactly as before.</summary>
public sealed class TextFormatSpec
{
    public string? Family { get; init; }
    public double? Size { get; init; }
    /// <summary>100..900 (400 regular, 700 bold).</summary>
    public int? Weight { get; init; }
    public bool Italic { get; init; }
    public TextWrap? Wrap { get; init; }
    public TextAlign? Align { get; init; }
    public TextVAlign? VAlign { get; init; }
    public TextTrim? Trim { get; init; }
    /// <summary>Uniform line spacing: every line is exactly this tall (DirectWrite's LineSpacingMode.Uniform). Null: the font's own spacing.</summary>
    public double? UniformPitch { get; init; }
    /// <summary>With <see cref="UniformPitch"/>: the baseline's distance from the top of each line.</summary>
    public double? Baseline { get; init; }
    /// <summary>Draw colour glyphs (emoji) in colour.</summary>
    public bool ColorFont { get; init; }
}

/// <summary>A region of laid-out text: one per line fragment (DirectWrite's CanvasTextLayoutRegion).</summary>
public readonly record struct TextRegion(int CharacterIndex, int CharacterCount, Rect Bounds);

/// <summary>One visual line of a layout.</summary>
public readonly record struct TextLineInfo(int CharacterCount, double Height, double Baseline);

/// <summary>A laid-out piece of text (Win2D CanvasTextLayout on Windows). Formats set per range after creation, before the first draw or query.</summary>
public interface ILineLayout : IDisposable
{
    string Text { get; }
    /// <summary>The width and height it was laid out in.</summary>
    double RequestedWidth { get; }
    double RequestedHeight { get; }
    /// <summary>The bounds of the laid-out lines (x of the alignment, y 0 at the top, height the sum of the line heights).</summary>
    Rect LayoutBounds { get; }
    /// <summary>The ink bounds (what the glyphs actually cover).</summary>
    Rect DrawBounds { get; }
    int LineCount { get; }
    IReadOnlyList<TextLineInfo> Lines { get; }

    /// <summary>Rectangles covering [start, start + length), one per line fragment, in layout coordinates.</summary>
    TextRegion[] CharacterRegions(int start, int length);
    /// <summary>The caret's top-left at an index (leading edge, or trailing edge of that character).</summary>
    Point CaretPosition(int index, bool trailing);
    /// <summary>The character under a point; false when the point is outside the text (the region is then the nearest one).</summary>
    bool HitTest(double x, double y, out TextRegion region);
    /// <summary>The index nearest a point and whether the trailing edge was hit (the IME-free point to caret mapping).</summary>
    bool HitTest(double x, double y, out TextRegion region, out bool trailing);

    void SetFontWeight(int start, int length, int weight);
    void SetItalic(int start, int length);
    void SetUnderline(int start, int length, bool on);
    void SetStrikethrough(int start, int length, bool on);
    void SetColor(int start, int length, Color color);
    void SetFontFamily(int start, int length, string family);
    void SetFontSize(int start, int length, double size);
    /// <summary>Extra space before and after each character of the range and a minimum advance (DirectWrite character spacing; atoms reserve
    /// their chip's width this way).</summary>
    void SetCharacterSpacing(int start, int length, double leading, double trailing, double minimumAdvance);
}

/// <summary>A closed or open figure set built with <see cref="IPathBuilder"/>.</summary>
public interface IPathGeometry : IDisposable
{
    Rect Bounds { get; }
}

public interface IPathBuilder : IDisposable
{
    /// <summary>Non-zero (winding) fill instead of the default even-odd (Win2D's default, Alternate).</summary>
    void SetWindingFill();
    void BeginFigure(float x, float y);
    void AddLine(float x, float y);
    void AddQuadratic(Vector2 control, Vector2 end);
    void AddCubic(Vector2 control1, Vector2 control2, Vector2 end);
    /// <summary>An elliptical arc to <paramref name="end"/> (SVG arc semantics).</summary>
    void AddArc(Vector2 end, float radiusX, float radiusY, float rotation, bool clockwise, bool largeArc);
    void EndFigure(bool closed);
    /// <summary>The geometry; the builder can't be used afterwards.</summary>
    IPathGeometry Build();
}

/// <summary>How a line or outline is stroked. Default: flat caps, miter joins, solid.</summary>
public sealed class StrokeSpec
{
    public bool RoundCaps { get; init; }
    public bool RoundJoin { get; init; }
    public DashStyle Dash { get; init; }
}

/// <summary>A decoded picture held by the platform (Win2D CanvasBitmap on Windows).</summary>
public interface IBitmap : IDisposable
{
    /// <summary>Size in DIPs.</summary>
    double Width { get; }
    double Height { get; }
    /// <summary>(0, 0, Width, Height).</summary>
    Rect Bounds { get; }
    /// <summary>Encode it (print/export); <paramref name="quality"/> is for JPEG only.</summary>
    Task<byte[]> EncodeAsync(ImageFileFormat format, float quality = 0.9f);
}

/// <summary>What shared code draws on (Win2D CanvasDrawingSession on Windows). The surface also creates text layouts and paths for itself.</summary>
public interface IDrawSurface
{
    Matrix3x2 Transform { get; set; }
    /// <summary>Grayscale text antialiasing (print/offscreen targets) instead of the platform default.</summary>
    bool GrayscaleText { get; set; }

    void Clear(Color color);
    // Rect and float overloads both exist (as in Win2D) so a call keeps its exact float arithmetic.
    void FillRect(Rect rect, Color color);
    void FillRect(float x, float y, float w, float h, Color color);
    void StrokeRect(Rect rect, Color color, float width, StrokeSpec? stroke = null);
    void StrokeRect(float x, float y, float w, float h, Color color, float width);
    void FillRoundRect(Rect rect, float rx, float ry, Color color);
    void FillRoundRect(float x, float y, float w, float h, float rx, float ry, Color color);
    void StrokeRoundRect(Rect rect, float rx, float ry, Color color, float width);
    void StrokeRoundRect(float x, float y, float w, float h, float rx, float ry, Color color, float width);
    void FillCircle(float cx, float cy, float r, Color color);
    void StrokeCircle(float cx, float cy, float r, Color color, float width);
    void FillEllipse(float cx, float cy, float rx, float ry, Color color);
    void DrawLine(float x0, float y0, float x1, float y1, Color color, float width, StrokeSpec? stroke = null);
    void FillPath(IPathGeometry path, Color color);
    void StrokePath(IPathGeometry path, Color color, float width, StrokeSpec? stroke = null);

    void DrawLayout(ILineLayout layout, float x, float y, Color color);
    /// <summary>Plain text at a point (left/top of the format's alignment box).</summary>
    void DrawText(string text, float x, float y, Color color, TextFormatSpec format);
    /// <summary>Plain text inside a rectangle (aligned by the format).</summary>
    void DrawText(string text, Rect rect, Color color, TextFormatSpec format);

    void DrawImage(IBitmap bitmap, Rect destination, Rect? source = null, float opacity = 1f, ImageQuality quality = ImageQuality.Linear);

    /// <summary>Clip everything drawn until the returned scope is disposed (Win2D CreateLayer).</summary>
    IDisposable PushClip(IPathGeometry clip, float opacity = 1f);
    IDisposable PushClip(Rect clip, float opacity = 1f);

    ILineLayout CreateLayout(string text, TextFormatSpec format, double width, double height);
    IPathBuilder CreatePath();
    IPathGeometry RoundRectPath(Rect rect, float rx, float ry);
}

/// <summary>A drawing into an offscreen target; dispose it to finish the drawing.</summary>
public interface IDrawSession : IDrawSurface, IDisposable { }

/// <summary>An offscreen picture to draw into (print pages, PNG/JPEG export).</summary>
public interface IRenderTarget : IDisposable
{
    double Width { get; }
    double Height { get; }
    IDrawSession BeginDraw();
    /// <summary>Encode what was drawn; <paramref name="quality"/> is for JPEG only.</summary>
    Task<byte[]> EncodeAsync(ImageFileFormat format, float quality = 0.9f);
}

/// <summary>A XAML element that draws with an <see cref="IDrawSurface"/> (Win2D CanvasControl on Windows, an SKCanvasElement on Uno).</summary>
public interface IDrawCanvas
{
    FrameworkElement Element { get; }
    event Action<IDrawSurface>? Draw;
    /// <summary>The device's resources were lost (Win2D CreateResources after the first): cached paths/bitmaps must be made again.</summary>
    event Action? ResourcesLost;
    void Invalidate();
}

/// <summary>The platform's graphics: layouts and paths with no surface at hand (measuring, hit testing), bitmaps, offscreen targets, canvases.</summary>
public interface IGraphics
{
    ILineLayout CreateLayout(string text, TextFormatSpec format, double width, double height);
    IPathBuilder CreatePath();
    IPathGeometry RoundRectPath(Rect rect, float rx, float ry);
    /// <summary>The installed font family names (for "Cascadia Mono or Consolas").</summary>
    IReadOnlyCollection<string> SystemFontFamilies();
    Task<IBitmap> DecodeBitmapAsync(byte[] data);
    /// <summary>An offscreen target of width x height DIPs at a DPI (96 = 1:1).</summary>
    IRenderTarget CreateRenderTarget(float width, float height, float dpi = 96f);
    /// <summary>Whether an exception's HRESULT means the graphics device was lost (a retry with a new device may succeed).</summary>
    bool IsDeviceLost(int hresult);
    IDrawCanvas CreateCanvas();
}

/// <summary>The graphics of the running head. Each head implements <c>CreateGraphics</c> in its own platform file
/// (Windows: Platform/Windows/Win2DGraphics.Windows.cs).</summary>
public static partial class Gfx
{
    private static IGraphics? _current;
    public static IGraphics Current => _current ??= CreateGraphics();
    private static partial IGraphics CreateGraphics();
}
