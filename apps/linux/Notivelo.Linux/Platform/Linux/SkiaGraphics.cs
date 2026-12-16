using System.Numerics;
using Microsoft.UI.Xaml;
using SkiaSharp;
using Uno.WinUI.Graphics2DSK;
using Windows.Foundation;
using Color = Windows.UI.Color;

namespace Notivelo.Windows.Platform;

/// <summary>Linux: the graphics seam on SkiaSharp (Uno's own renderer) + RichTextKit. Shapes after the draw spike (apps/linux/spikes/draw).</summary>
public static partial class Gfx
{
    private static partial IGraphics CreateGraphics() => new SkiaGraphics();
}

internal sealed class SkiaGraphics : IGraphics
{
    public ILineLayout CreateLayout(string text, TextFormatSpec format, double width, double height) => new RtkLineLayout(text, format, width, height);
    public IPathBuilder CreatePath() => new SkiaPathBuilder();
    public IPathGeometry RoundRectPath(Rect rect, float rx, float ry) => SkiaPathBuilder.RoundRect(rect, rx, ry);

    public IReadOnlyCollection<string> SystemFontFamilies()
    {
        var set = new HashSet<string>(SKFontManager.Default.FontFamilies, StringComparer.OrdinalIgnoreCase);
        // the fontconfig aliases Linux/Fonts.cs registers count as installed ("Cascadia Mono or Consolas" picks the first it finds)
        foreach (var alias in Notivelo.Linux.Fonts.Aliases) set.Add(alias.Windows);
        return set;
    }

    public Task<IBitmap> DecodeBitmapAsync(byte[] data) => Task.Run<IBitmap>(() =>
    {
        var img = SKImage.FromEncodedData(data) ?? throw new InvalidDataException("not a picture Skia can decode");
        return new SkiaBitmap(img);
    });

    public IRenderTarget CreateRenderTarget(float width, float height, float dpi = 96f) => new SkiaRenderTarget(width, height, dpi);

    /// <summary>Skia on the CPU/GL surface Uno gives it has no device that can be lost.</summary>
    public bool IsDeviceLost(int hresult) => false;

    public IDrawCanvas CreateCanvas() => new SkiaDrawCanvas();

    internal static SKColor C(Color c) => new(c.R, c.G, c.B, c.A);
    internal static SKRect R(Rect r) => new((float)r.X, (float)r.Y, (float)(r.X + r.Width), (float)(r.Y + r.Height));
    internal static SKMatrix M(Matrix3x2 m) => new(m.M11, m.M21, m.M31, m.M12, m.M22, m.M32, 0, 0, 1);
}

internal sealed class SkiaPathGeometry : IPathGeometry
{
    public SKPath Path { get; }
    public SkiaPathGeometry(SKPath path) => Path = path;
    public Rect Bounds { get { var b = Path.Bounds; return new Rect(b.Left, b.Top, b.Width, b.Height); } }
    public void Dispose() => Path.Dispose();
}

internal sealed class SkiaPathBuilder : IPathBuilder
{
    private SKPath? _path = new() { FillType = SKPathFillType.EvenOdd };   // Win2D's default fill is Alternate (even-odd)
    private SKPath P => _path ?? throw new ObjectDisposedException(nameof(SkiaPathBuilder));

    public void SetWindingFill() => P.FillType = SKPathFillType.Winding;
    public void BeginFigure(float x, float y) => P.MoveTo(x, y);
    public void AddLine(float x, float y) => P.LineTo(x, y);
    public void AddQuadratic(Vector2 control, Vector2 end) => P.QuadTo(control.X, control.Y, end.X, end.Y);
    public void AddCubic(Vector2 control1, Vector2 control2, Vector2 end) => P.CubicTo(control1.X, control1.Y, control2.X, control2.Y, end.X, end.Y);
    public void AddArc(Vector2 end, float radiusX, float radiusY, float rotation, bool clockwise, bool largeArc) =>
        // Win2D's rotation is in radians, Skia's x-axis rotation in degrees
        P.ArcTo(radiusX, radiusY, rotation * 180f / MathF.PI, largeArc ? SKPathArcSize.Large : SKPathArcSize.Small,
            clockwise ? SKPathDirection.Clockwise : SKPathDirection.CounterClockwise, end.X, end.Y);
    public void EndFigure(bool closed) { if (closed) P.Close(); }

    public IPathGeometry Build()
    {
        var p = P;
        _path = null;
        return new SkiaPathGeometry(p);
    }

    public void Dispose() { _path?.Dispose(); _path = null; }

    public static IPathGeometry RoundRect(Rect rect, float rx, float ry)
    {
        var p = new SKPath();
        p.AddRoundRect(SkiaGraphics.R(rect), rx, ry);
        return new SkiaPathGeometry(p);
    }
}

internal sealed class SkiaBitmap : IBitmap
{
    public SKImage Image { get; }
    public SkiaBitmap(SKImage image) => Image = image;
    public double Width => Image.Width;
    public double Height => Image.Height;
    public Rect Bounds => new(0, 0, Width, Height);
    public Task<byte[]> EncodeAsync(ImageFileFormat format, float quality = 0.9f) => Task.FromResult(SkiaRenderTarget.Encode(Image, format, quality));
    public void Dispose() => Image.Dispose();
}

/// <summary>An <see cref="IDrawSurface"/> over an SKCanvas. The canvas' matrix at creation (the element's position and DPI scale) is the base;
/// <see cref="Transform"/> is applied on top of it, as Win2D's session transform is relative to the control.</summary>
internal class SkiaDrawSurface : IDrawSurface
{
    private readonly SKCanvas _c;
    private readonly SKMatrix _base;
    private Matrix3x2 _transform = Matrix3x2.Identity;

    public SkiaDrawSurface(SKCanvas canvas) { _c = canvas; _base = canvas.TotalMatrix; }

    public Matrix3x2 Transform
    {
        get => _transform;
        set { _transform = value; _c.SetMatrix(_base.PreConcat(SkiaGraphics.M(value))); }
    }

    public bool GrayscaleText { get; set; }

    private static SKPaint Fill(Color c) => new() { Color = SkiaGraphics.C(c), IsAntialias = true, Style = SKPaintStyle.Fill };

    private static SKPaint Stroke(Color c, float width, StrokeSpec? s = null)
    {
        var p = new SKPaint
        {
            Color = SkiaGraphics.C(c), IsAntialias = true, Style = SKPaintStyle.Stroke, StrokeWidth = width,
            StrokeCap = s?.RoundCaps == true ? SKStrokeCap.Round : SKStrokeCap.Butt,
            StrokeJoin = s?.RoundJoin == true ? SKStrokeJoin.Round : SKStrokeJoin.Miter,
        };
        // Win2D CanvasDashStyle: Dash = 2 on, 2 off; Dot = 0 on, 2 off (in stroke widths; a dot is its cap, so flat caps get a 1-width dot)
        if (s?.Dash == DashStyle.Dash) p.PathEffect = SKPathEffect.CreateDash(new[] { 2 * width, 2 * width }, 0);
        else if (s?.Dash == DashStyle.Dot)
            p.PathEffect = s.RoundCaps ? SKPathEffect.CreateDash(new[] { 0.001f, 2 * width }, 0) : SKPathEffect.CreateDash(new[] { width, width }, 0);
        return p;
    }

    public void Clear(Color color) => _c.Clear(SkiaGraphics.C(color));
    public void FillRect(Rect rect, Color color) { using var p = Fill(color); _c.DrawRect(SkiaGraphics.R(rect), p); }
    public void FillRect(float x, float y, float w, float h, Color color) { using var p = Fill(color); _c.DrawRect(SKRect.Create(x, y, w, h), p); }
    public void StrokeRect(Rect rect, Color color, float width, StrokeSpec? stroke = null) { using var p = Stroke(color, width, stroke); _c.DrawRect(SkiaGraphics.R(rect), p); }
    public void StrokeRect(float x, float y, float w, float h, Color color, float width) { using var p = Stroke(color, width); _c.DrawRect(SKRect.Create(x, y, w, h), p); }
    public void FillRoundRect(Rect rect, float rx, float ry, Color color) { using var p = Fill(color); _c.DrawRoundRect(SkiaGraphics.R(rect), rx, ry, p); }
    public void FillRoundRect(float x, float y, float w, float h, float rx, float ry, Color color) { using var p = Fill(color); _c.DrawRoundRect(SKRect.Create(x, y, w, h), rx, ry, p); }
    public void StrokeRoundRect(Rect rect, float rx, float ry, Color color, float width) { using var p = Stroke(color, width); _c.DrawRoundRect(SkiaGraphics.R(rect), rx, ry, p); }
    public void StrokeRoundRect(float x, float y, float w, float h, float rx, float ry, Color color, float width) { using var p = Stroke(color, width); _c.DrawRoundRect(SKRect.Create(x, y, w, h), rx, ry, p); }
    public void FillCircle(float cx, float cy, float r, Color color) { using var p = Fill(color); _c.DrawCircle(cx, cy, r, p); }
    public void StrokeCircle(float cx, float cy, float r, Color color, float width) { using var p = Stroke(color, width); _c.DrawCircle(cx, cy, r, p); }
    public void FillEllipse(float cx, float cy, float rx, float ry, Color color) { using var p = Fill(color); _c.DrawOval(cx, cy, rx, ry, p); }
    public void DrawLine(float x0, float y0, float x1, float y1, Color color, float width, StrokeSpec? stroke = null) { using var p = Stroke(color, width, stroke); _c.DrawLine(x0, y0, x1, y1, p); }
    public void FillPath(IPathGeometry path, Color color) { using var p = Fill(color); _c.DrawPath(((SkiaPathGeometry)path).Path, p); }
    public void StrokePath(IPathGeometry path, Color color, float width, StrokeSpec? stroke = null) { using var p = Stroke(color, width, stroke); _c.DrawPath(((SkiaPathGeometry)path).Path, p); }

    public void DrawLayout(ILineLayout layout, float x, float y, Color color) => ((RtkLineLayout)layout).Paint(_c, x, y, color);

    public void DrawText(string text, float x, float y, Color color, TextFormatSpec format)
    {
        using var l = new RtkLineLayout(text, format, 0, 0);
        l.Paint(_c, x, y, color);
    }

    public void DrawText(string text, Rect rect, Color color, TextFormatSpec format)
    {
        using var l = new RtkLineLayout(text, format, rect.Width, rect.Height);
        l.Paint(_c, (float)rect.X, (float)rect.Y, color);
    }

    public void DrawImage(IBitmap bitmap, Rect destination, Rect? source = null, float opacity = 1f, ImageQuality quality = ImageQuality.Linear)
    {
        var img = ((SkiaBitmap)bitmap).Image;
        var src = source is { } s ? SkiaGraphics.R(s) : new SKRect(0, 0, img.Width, img.Height);
        var sampling = quality == ImageQuality.HighQualityCubic ? new SKSamplingOptions(SKCubicResampler.Mitchell) : new SKSamplingOptions(SKFilterMode.Linear, SKMipmapMode.None);
        using var p = new SKPaint { IsAntialias = true, Color = SKColors.White.WithAlpha((byte)Math.Clamp(opacity * 255, 0, 255)) };
        _c.DrawImage(img, src, SkiaGraphics.R(destination), sampling, p);
    }

    public IDisposable PushClip(IPathGeometry clip, float opacity = 1f)
    {
        var n = _c.Save();
        _c.ClipPath(((SkiaPathGeometry)clip).Path, SKClipOperation.Intersect, true);
        if (opacity < 1f) { using var p = new SKPaint { Color = SKColors.White.WithAlpha((byte)(opacity * 255)) }; _c.SaveLayer(p); }
        return new Restore(_c, n);
    }

    public IDisposable PushClip(Rect clip, float opacity = 1f)
    {
        var n = _c.Save();
        _c.ClipRect(SkiaGraphics.R(clip), SKClipOperation.Intersect, true);
        if (opacity < 1f) { using var p = new SKPaint { Color = SKColors.White.WithAlpha((byte)(opacity * 255)) }; _c.SaveLayer(p); }
        return new Restore(_c, n);
    }

    private sealed class Restore(SKCanvas c, int count) : IDisposable
    {
        private bool _done;
        public void Dispose() { if (_done) return; _done = true; c.RestoreToCount(count); }
    }

    public ILineLayout CreateLayout(string text, TextFormatSpec format, double width, double height) => new RtkLineLayout(text, format, width, height);
    public IPathBuilder CreatePath() => new SkiaPathBuilder();
    public IPathGeometry RoundRectPath(Rect rect, float rx, float ry) => SkiaPathBuilder.RoundRect(rect, rx, ry);
}

internal sealed class SkiaRenderTarget : IRenderTarget
{
    private readonly SKSurface _surface;
    private readonly float _scale;
    public double Width { get; }
    public double Height { get; }

    public SkiaRenderTarget(float width, float height, float dpi)
    {
        Width = width; Height = height;
        _scale = dpi / 96f;
        _surface = SKSurface.Create(new SKImageInfo(Math.Max(1, (int)Math.Ceiling(width * _scale)), Math.Max(1, (int)Math.Ceiling(height * _scale)), SKColorType.Rgba8888, SKAlphaType.Premul))
            ?? throw new InvalidOperationException("Skia could not make an offscreen surface");
    }

    public IDrawSession BeginDraw()
    {
        var c = _surface.Canvas;
        var n = c.Save();
        c.ResetMatrix();
        c.Scale(_scale);
        return new Session(c, n);
    }

    /// <summary>A drawing on the offscreen surface; disposing restores the canvas and flushes it.</summary>
    private sealed class Session : SkiaDrawSurface, IDrawSession
    {
        private readonly SKCanvas _canvas;
        private readonly int _count;
        private bool _done;
        public Session(SKCanvas c, int count) : base(c) { _canvas = c; _count = count; GrayscaleText = true; }
        public void Dispose() { if (_done) return; _done = true; _canvas.RestoreToCount(_count); _canvas.Flush(); }
    }

    public IBitmap AsBitmap() => new SkiaBitmap(_surface.Snapshot());

    public Task<byte[]> EncodeAsync(ImageFileFormat format, float quality = 0.9f)
    {
        using var img = _surface.Snapshot();
        return Task.FromResult(Encode(img, format, quality));
    }

    internal static byte[] Encode(SKImage img, ImageFileFormat format, float quality)
    {
        using var data = img.Encode(format == ImageFileFormat.Jpeg ? SKEncodedImageFormat.Jpeg : SKEncodedImageFormat.Png, (int)Math.Clamp(quality * 100, 1, 100));
        return data.ToArray();
    }

    public void Dispose() => _surface.Dispose();
}

/// <summary>Uno's SKCanvasElement as an <see cref="IDrawCanvas"/>. RenderOverride hands the shared drawing a surface in element DIPs.
/// The draw spike found pointer events need a hit-testable element: the canvas has a transparent background via its host
/// (shared views put it in a Grid with a Background, as they do on Windows).</summary>
internal sealed class SkiaDrawCanvas : SKCanvasElement, IDrawCanvas
{
    public FrameworkElement Element => this;
    public event Action<IDrawSurface>? Draw;
    public event Action? ResourcesLost { add { } remove { } }   // Skia on Uno keeps no device resources that can be lost
    void IDrawCanvas.Invalidate() => Invalidate();

    protected override void RenderOverride(SKCanvas canvas, Size area)
    {
        try { Draw?.Invoke(new SkiaDrawSurface(canvas)); }
        catch (Exception e) { Notivelo.Linux.LinuxLog.Write("DRAW", e.ToString()); }
    }
}
