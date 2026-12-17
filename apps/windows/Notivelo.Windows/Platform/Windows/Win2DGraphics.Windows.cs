using System.Numerics;
using System.Runtime.InteropServices.WindowsRuntime;
using Microsoft.Graphics.Canvas;
using Microsoft.Graphics.Canvas.Geometry;
using Microsoft.Graphics.Canvas.Text;
using Microsoft.Graphics.Canvas.UI.Xaml;
using Microsoft.UI.Xaml;
using Windows.Foundation;
using Windows.Storage.Streams;
using Windows.UI;
using Windows.UI.Text;

namespace Notivelo.Windows.Platform;

// WINDOWS ONLY. The drawing seam (Platform/Graphics.cs) on Win2D: every member forwards to the Win2D call the shared code made before the seam
// existed, with the same overload and the same float arguments, so the pixels are the same. Layouts and paths made by a surface use its drawing
// session as the resource creator (as the old code did); those made by Gfx.Current use the shared device (as the old code did).

public static partial class Gfx
{
    private static partial IGraphics CreateGraphics() => new Win2DGraphics();
}

internal static class Win2D
{
    /// <summary>The CanvasTextFormat of a spec: only the properties the spec sets, in the order the old initializers set them.</summary>
    public static CanvasTextFormat Format(TextFormatSpec s)
    {
        var f = new CanvasTextFormat();
        if (s.Family is { } fam) f.FontFamily = fam;
        if (s.Size is { } size) f.FontSize = (float)size;
        if (s.Weight is { } w) f.FontWeight = new FontWeight((ushort)w);
        if (s.Italic) f.FontStyle = FontStyle.Italic;
        if (s.Align is { } a) f.HorizontalAlignment = a switch { TextAlign.Center => CanvasHorizontalAlignment.Center, TextAlign.Right => CanvasHorizontalAlignment.Right, _ => CanvasHorizontalAlignment.Left };
        if (s.VAlign is { } va) f.VerticalAlignment = va switch { TextVAlign.Center => CanvasVerticalAlignment.Center, TextVAlign.Bottom => CanvasVerticalAlignment.Bottom, _ => CanvasVerticalAlignment.Top };
        if (s.Wrap is { } wrap) f.WordWrapping = wrap == TextWrap.NoWrap ? CanvasWordWrapping.NoWrap : CanvasWordWrapping.Wrap;
        if (s.UniformPitch is { } pitch)
        {
            f.LineSpacingMode = CanvasLineSpacingMode.Uniform;
            f.LineSpacing = (float)pitch;
            if (s.Baseline is { } b) f.LineSpacingBaseline = (float)b;
        }
        if (s.Trim is { } t) f.TrimmingGranularity = t == TextTrim.Character ? CanvasTextTrimmingGranularity.Character : CanvasTextTrimmingGranularity.None;
        if (s.ColorFont) f.Options = CanvasDrawTextOptions.EnableColorFont;
        return f;
    }

    public static float Clamp(double v) => v >= float.MaxValue ? float.MaxValue : (float)v;

    public static Win2DLayout Layout(ICanvasResourceCreator rc, string text, TextFormatSpec spec, double width, double height)
    {
        using var f = Format(spec);
        return new Win2DLayout(new CanvasTextLayout(rc, text, f, Clamp(width), Clamp(height)), text);
    }

    /// <summary>The stroke style of a spec; null (Win2D's default stroke) when there is no spec, as the old calls without a style.</summary>
    public static CanvasStrokeStyle? Stroke(StrokeSpec? s)
    {
        if (s is null) return null;
        var st = new CanvasStrokeStyle();
        if (s.RoundCaps) { st.StartCap = CanvasCapStyle.Round; st.EndCap = CanvasCapStyle.Round; }
        if (s.RoundJoin) st.LineJoin = CanvasLineJoin.Round;
        st.DashStyle = s.Dash switch { DashStyle.Dash => CanvasDashStyle.Dash, DashStyle.Dot => CanvasDashStyle.Dot, _ => CanvasDashStyle.Solid };
        return st;
    }

    public static CanvasTextLayout L(ILineLayout l) => ((Win2DLayout)l).Native;
    public static CanvasGeometry G(IPathGeometry g) => ((Win2DGeometry)g).Native;
    public static CanvasBitmap B(IBitmap b) => ((Win2DBitmap)b).Native;

    public static async Task<byte[]> Encode(Func<IRandomAccessStream, IAsyncAction> save)
    {
        using var stream = new InMemoryRandomAccessStream();
        await save(stream);
        stream.Seek(0);
        var buf = new byte[stream.Size];
        await stream.ReadAsync(buf.AsBuffer(), (uint)stream.Size, InputStreamOptions.None);
        return buf;
    }
}

internal sealed class Win2DLayout : ILineLayout
{
    public readonly CanvasTextLayout Native;
    public Win2DLayout(CanvasTextLayout native, string text) { Native = native; Text = text; }

    public string Text { get; }
    public double RequestedWidth => Native.RequestedSize.Width;
    public double RequestedHeight => Native.RequestedSize.Height;
    public Rect LayoutBounds => Native.LayoutBounds;
    public Rect DrawBounds => Native.DrawBounds;
    public int LineCount => Native.LineMetrics.Length;
    public IReadOnlyList<TextLineInfo> Lines => Native.LineMetrics.Select(m => new TextLineInfo(m.CharacterCount, m.Height, m.Baseline)).ToArray();

    public TextRegion[] CharacterRegions(int start, int length) =>
        Native.GetCharacterRegions(start, length).Select(r => new TextRegion(r.CharacterIndex, r.CharacterCount, r.LayoutBounds)).ToArray();

    public Point CaretPosition(int index, bool trailing)
    {
        var v = Native.GetCaretPosition(index, trailing);
        return new Point(v.X, v.Y);
    }

    public bool HitTest(double x, double y, out TextRegion region)
    {
        var hit = Native.HitTest((float)x, (float)y, out CanvasTextLayoutRegion r);
        region = new TextRegion(r.CharacterIndex, r.CharacterCount, r.LayoutBounds);
        return hit;
    }

    public bool HitTest(double x, double y, out TextRegion region, out bool trailing)
    {
        var hit = Native.HitTest((float)x, (float)y, out CanvasTextLayoutRegion r, out trailing);
        region = new TextRegion(r.CharacterIndex, r.CharacterCount, r.LayoutBounds);
        return hit;
    }

    public void SetFontWeight(int start, int length, int weight) => Native.SetFontWeight(start, length, new FontWeight((ushort)weight));
    public void SetItalic(int start, int length) => Native.SetFontStyle(start, length, FontStyle.Italic);
    public void SetUnderline(int start, int length, bool on) => Native.SetUnderline(start, length, on);
    public void SetStrikethrough(int start, int length, bool on) => Native.SetStrikethrough(start, length, on);
    public void SetColor(int start, int length, Color color) => Native.SetColor(start, length, color);
    public void SetFontFamily(int start, int length, string family) => Native.SetFontFamily(start, length, family);
    public void SetFontSize(int start, int length, double size) => Native.SetFontSize(start, length, (float)size);
    public void SetCharacterSpacing(int start, int length, double leading, double trailing, double minimumAdvance) =>
        Native.SetCharacterSpacing(start, length, (float)leading, (float)trailing, (float)minimumAdvance);

    public void Dispose() => Native.Dispose();
}

internal sealed class Win2DGeometry : IPathGeometry
{
    public readonly CanvasGeometry Native;
    public Win2DGeometry(CanvasGeometry native) => Native = native;
    public Rect Bounds => Native.ComputeBounds();
    public void Dispose() => Native.Dispose();
}

internal sealed class Win2DPathBuilder : IPathBuilder
{
    private readonly CanvasPathBuilder _pb;
    public Win2DPathBuilder(ICanvasResourceCreator rc) => _pb = new CanvasPathBuilder(rc);

    public void SetWindingFill() => _pb.SetFilledRegionDetermination(CanvasFilledRegionDetermination.Winding);
    public void BeginFigure(float x, float y) => _pb.BeginFigure(x, y);
    public void AddLine(float x, float y) => _pb.AddLine(x, y);
    public void AddQuadratic(Vector2 control, Vector2 end) => _pb.AddQuadraticBezier(control, end);
    public void AddCubic(Vector2 control1, Vector2 control2, Vector2 end) => _pb.AddCubicBezier(control1, control2, end);
    public void AddArc(Vector2 end, float radiusX, float radiusY, float rotation, bool clockwise, bool largeArc) =>
        _pb.AddArc(end, radiusX, radiusY, rotation, clockwise ? CanvasSweepDirection.Clockwise : CanvasSweepDirection.CounterClockwise, largeArc ? CanvasArcSize.Large : CanvasArcSize.Small);
    public void EndFigure(bool closed) => _pb.EndFigure(closed ? CanvasFigureLoop.Closed : CanvasFigureLoop.Open);
    public IPathGeometry Build() => new Win2DGeometry(CanvasGeometry.CreatePath(_pb));
    public void Dispose() => _pb.Dispose();
}

internal sealed class Win2DBitmap : IBitmap
{
    public readonly CanvasBitmap Native;
    public Win2DBitmap(CanvasBitmap native) => Native = native;
    public double Width => Native.Size.Width;
    public double Height => Native.Size.Height;
    public Rect Bounds => Native.Bounds;
    public Task<byte[]> EncodeAsync(ImageFileFormat format, float quality = 0.9f) =>
        Win2D.Encode(s => format == ImageFileFormat.Png ? Native.SaveAsync(s, CanvasBitmapFileFormat.Png) : Native.SaveAsync(s, CanvasBitmapFileFormat.Jpeg, quality));
    public void Dispose() => Native.Dispose();
}

internal class Win2DSurface : IDrawSurface
{
    protected readonly CanvasDrawingSession Ds;
    public Win2DSurface(CanvasDrawingSession ds) => Ds = ds;

    public Matrix3x2 Transform { get => Ds.Transform; set => Ds.Transform = value; }
    public bool GrayscaleText
    {
        get => Ds.TextAntialiasing == CanvasTextAntialiasing.Grayscale;
        set => Ds.TextAntialiasing = value ? CanvasTextAntialiasing.Grayscale : CanvasTextAntialiasing.Auto;
    }

    public void Clear(Color color) => Ds.Clear(color);
    public void FillRect(Rect rect, Color color) => Ds.FillRectangle(rect, color);
    public void FillRect(float x, float y, float w, float h, Color color) => Ds.FillRectangle(x, y, w, h, color);
    public void StrokeRect(Rect rect, Color color, float width, StrokeSpec? stroke = null)
    {
        if (Win2D.Stroke(stroke) is { } st) using (st) Ds.DrawRectangle(rect, color, width, st);
        else Ds.DrawRectangle(rect, color, width);
    }
    public void StrokeRect(float x, float y, float w, float h, Color color, float width) => Ds.DrawRectangle(x, y, w, h, color, width);
    public void FillRoundRect(Rect rect, float rx, float ry, Color color) => Ds.FillRoundedRectangle(rect, rx, ry, color);
    public void FillRoundRect(float x, float y, float w, float h, float rx, float ry, Color color) => Ds.FillRoundedRectangle(x, y, w, h, rx, ry, color);
    public void StrokeRoundRect(Rect rect, float rx, float ry, Color color, float width) => Ds.DrawRoundedRectangle(rect, rx, ry, color, width);
    public void StrokeRoundRect(float x, float y, float w, float h, float rx, float ry, Color color, float width) => Ds.DrawRoundedRectangle(x, y, w, h, rx, ry, color, width);
    public void FillCircle(float cx, float cy, float r, Color color) => Ds.FillCircle(cx, cy, r, color);
    public void StrokeCircle(float cx, float cy, float r, Color color, float width) => Ds.DrawCircle(cx, cy, r, color, width);
    public void FillEllipse(float cx, float cy, float rx, float ry, Color color) => Ds.FillEllipse(cx, cy, rx, ry, color);
    public void DrawLine(float x0, float y0, float x1, float y1, Color color, float width, StrokeSpec? stroke = null)
    {
        if (Win2D.Stroke(stroke) is { } st) using (st) Ds.DrawLine(x0, y0, x1, y1, color, width, st);
        else Ds.DrawLine(x0, y0, x1, y1, color, width);
    }
    public void FillPath(IPathGeometry path, Color color) => Ds.FillGeometry(Win2D.G(path), color);
    public void StrokePath(IPathGeometry path, Color color, float width, StrokeSpec? stroke = null)
    {
        if (Win2D.Stroke(stroke) is { } st) using (st) Ds.DrawGeometry(Win2D.G(path), color, width, st);
        else Ds.DrawGeometry(Win2D.G(path), color, width);
    }

    public void DrawLayout(ILineLayout layout, float x, float y, Color color) => Ds.DrawTextLayout(Win2D.L(layout), x, y, color);
    public void DrawText(string text, float x, float y, Color color, TextFormatSpec format)
    {
        using var f = Win2D.Format(format);
        Ds.DrawText(text, x, y, color, f);
    }
    public void DrawText(string text, Rect rect, Color color, TextFormatSpec format)
    {
        using var f = Win2D.Format(format);
        Ds.DrawText(text, rect, color, f);
    }

    public void DrawImage(IBitmap bitmap, Rect destination, Rect? source = null, float opacity = 1f, ImageQuality quality = ImageQuality.Linear)
    {
        var bmp = Win2D.B(bitmap);
        if (opacity == 1f && quality == ImageQuality.Linear)
        {
            if (source is { } src) Ds.DrawImage(bmp, destination, src);
            else Ds.DrawImage(bmp, destination);
            return;
        }
        Ds.DrawImage(bmp, destination, source ?? bmp.Bounds, opacity,
            quality == ImageQuality.HighQualityCubic ? CanvasImageInterpolation.HighQualityCubic : CanvasImageInterpolation.Linear);
    }

    public IDisposable PushClip(IPathGeometry clip, float opacity = 1f) => Ds.CreateLayer(opacity, Win2D.G(clip));
    public IDisposable PushClip(Rect clip, float opacity = 1f) => Ds.CreateLayer(opacity, clip);

    public ILineLayout CreateLayout(string text, TextFormatSpec format, double width, double height) => Win2D.Layout(Ds, text, format, width, height);
    public IPathBuilder CreatePath() => new Win2DPathBuilder(Ds);
    public IPathGeometry RoundRectPath(Rect rect, float rx, float ry) => new Win2DGeometry(CanvasGeometry.CreateRoundedRectangle(Ds, rect, rx, ry));
}

internal sealed class Win2DSession : Win2DSurface, IDrawSession
{
    public Win2DSession(CanvasDrawingSession ds) : base(ds) { }
    public void Dispose() => Ds.Dispose();
}

internal sealed class Win2DRenderTarget : IRenderTarget
{
    private readonly CanvasRenderTarget _rt;
    public Win2DRenderTarget(CanvasRenderTarget rt) => _rt = rt;
    public double Width => _rt.Size.Width;
    public double Height => _rt.Size.Height;
    public IDrawSession BeginDraw() => new Win2DSession(_rt.CreateDrawingSession());
    public Task<byte[]> EncodeAsync(ImageFileFormat format, float quality = 0.9f) =>
        Win2D.Encode(s => format == ImageFileFormat.Png ? _rt.SaveAsync(s, CanvasBitmapFileFormat.Png) : _rt.SaveAsync(s, CanvasBitmapFileFormat.Jpeg, quality));
    public void Dispose() => _rt.Dispose();
}

internal sealed class Win2DCanvas : IDrawCanvas
{
    private readonly CanvasControl _c = new();
    private Action<IDrawSurface>? _draw;
    private Action? _lost;

    public Win2DCanvas() => _c.Draw += (_, e) => _draw?.Invoke(new Win2DSurface(e.DrawingSession));

    public FrameworkElement Element => _c;

    public event Action<IDrawSurface>? Draw { add => _draw += value; remove => _draw -= value; }

    /// <summary>Hooks CreateResources only once someone listens (a CanvasControl without a CreateResources handler draws as before).</summary>
    public event Action? ResourcesLost
    {
        add { if (_lost is null) _c.CreateResources += OnCreateResources; _lost += value; }
        remove { _lost -= value; if (_lost is null) _c.CreateResources -= OnCreateResources; }
    }

    private void OnCreateResources(CanvasControl sender, Microsoft.Graphics.Canvas.UI.CanvasCreateResourcesEventArgs args) => _lost?.Invoke();

    public void Invalidate() => _c.Invalidate();
}

internal sealed class Win2DGraphics : IGraphics
{
    private static CanvasDevice Dev => CanvasDevice.GetSharedDevice();

    public ILineLayout CreateLayout(string text, TextFormatSpec format, double width, double height) => Win2D.Layout(Dev, text, format, width, height);
    public IPathBuilder CreatePath() => new Win2DPathBuilder(Dev);
    public IPathGeometry RoundRectPath(Rect rect, float rx, float ry) => new Win2DGeometry(CanvasGeometry.CreateRoundedRectangle(Dev, rect, rx, ry));
    public IReadOnlyCollection<string> SystemFontFamilies() => CanvasTextFormat.GetSystemFontFamilies();

    public async Task<IBitmap> DecodeBitmapAsync(byte[] data)
    {
        using var ms = new InMemoryRandomAccessStream();
        await ms.WriteAsync(data.AsBuffer());
        ms.Seek(0);
        return new Win2DBitmap(await CanvasBitmap.LoadAsync(Dev, ms));
    }

    public IRenderTarget CreateRenderTarget(float width, float height, float dpi = 96f) => new Win2DRenderTarget(new CanvasRenderTarget(Dev, width, height, dpi));
    public bool IsDeviceLost(int hresult) => Dev.IsDeviceLost(hresult);
    public IDrawCanvas CreateCanvas() => new Win2DCanvas();
}
