using SkiaSharp;
using Topten.RichTextKit;

namespace Spike.Draw;

/// <summary>Per-range format, the subset the Windows editor sets on a CanvasTextLayout.</summary>
public sealed class RunFmt
{
    public bool Bold, Italic, Underline, Strike;
    public SKColor Color = new(0x1F, 0x1F, 0x1F);
    public float? Size;
    public string? Family;
    public SKColor? Back;
    public float Tracking;
}

public readonly record struct Run(string Text, RunFmt Fmt);
public readonly record struct LineInfo(int Start, float Top, float Height, float Baseline);

/// <summary>
/// What BoxTextView needs from a text layout (CanvasTextLayout today): draw, point -> index, index -> caret rect,
/// range -> selection rects, line metrics. All indices are UTF-16 (like the Rust core / C# strings).
/// </summary>
public interface IRichLayout
{
    string Text { get; }
    float Width { get; }
    float Height { get; }
    IReadOnlyList<LineInfo> Lines { get; }
    void Draw(SKCanvas c, float x, float y);
    int HitTest(float x, float y);
    SKRect CaretRect(int utf16Index);
    IReadOnlyList<SKRect> SelectionRects(int start, int end);
}

/// <summary>Caches typefaces by (family, weight, italic): RichTextKit's default mapper asks fontconfig far too often on Linux.
/// This is also where bundled font files would be registered (SKTypeface.FromFile / FromStream).</summary>
public sealed class CachingFontMapper : FontMapper
{
    readonly Dictionary<(string, int, bool), SKTypeface> _cache = new();
    public int Misses;
    public override SKTypeface TypefaceFromStyle(IStyle style, bool ignoreFontVariants)
    {
        var key = (style.FontFamily ?? "", style.FontWeight, style.FontItalic);
        lock (_cache)
        {
            if (_cache.TryGetValue(key, out var tf)) return tf;
            Misses++;
            tf = SKTypeface.FromFamilyName(key.Item1, new SKFontStyle(key.Item2, (int)SKFontStyleWidth.Normal, key.Item3 ? SKFontStyleSlant.Italic : SKFontStyleSlant.Upright));
            _cache[key] = tf;
            return tf;
        }
    }
}

/// <summary>
/// Topten.RichTextKit backend (HarfBuzz shaping + SkiaSharp painting). The Windows editor uses a UNIFORM line pitch with an
/// explicit baseline (LineSpacingMode.Uniform); RichTextKit only has a line-height multiplier, so lines are re-placed here:
/// line i occupies [i*pitch, (i+1)*pitch) and is painted separately, clipped and shifted onto the fixed baseline.
/// </summary>
public sealed class RtkLayout : IRichLayout
{
    readonly TextBlock _tb;
    readonly float _pitch, _baseline;
    public string Text { get; }
    public float Width { get; }
    public float Height => _tb.Lines.Count * _pitch;
    public double LayoutMs { get; }
    public float PitchTarget => _pitch;
    public float NaturalFirstLine { get; }
    List<LineInfo>? _lines;

    public RtkLayout(IReadOnlyList<Run> runs, float width, float baseSize, float pitch, string family = "Segoe UI", float? baseline = null)
    {
        Text = string.Concat(runs.Select(r => r.Text));
        Width = width;
        _pitch = pitch;
        _baseline = baseline ?? pitch * 0.73f;
        var sw = System.Diagnostics.Stopwatch.StartNew();
        _tb = new TextBlock { MaxWidth = width };
        foreach (var r in runs)
        {
            var f = r.Fmt;
            var st = new Style
            {
                FontFamily = f.Family ?? family,
                FontSize = f.Size ?? baseSize,
                FontWeight = f.Bold ? 700 : 400,
                FontItalic = f.Italic,
                Underline = f.Underline ? UnderlineStyle.Solid : UnderlineStyle.None,
                StrikeThrough = f.Strike ? StrikeThroughStyle.Solid : StrikeThroughStyle.None,
                TextColor = f.Color,
                LetterSpacing = f.Tracking,
            };
            if (f.Back is { } b) st.BackgroundColor = b;
            _tb.AddText(r.Text, st);
        }
        _ = _tb.MeasuredHeight; // forces layout
        NaturalFirstLine = _tb.Lines.Count > 0 ? _tb.Lines[0].Height : 0;
        LayoutMs = sw.Elapsed.TotalMilliseconds;
    }

    /// <summary>Natural (RichTextKit) line heights: shows what uniform spacing has to correct.</summary>
    public IEnumerable<float> NaturalHeights => _tb.Lines.Select(l => l.Height);

    public IReadOnlyList<LineInfo> Lines => _lines ??= _tb.Lines
        .Select((l, i) => new LineInfo(CpToUtf16(l.Start), i * _pitch, _pitch, _baseline)).ToList();

    public void Draw(SKCanvas c, float x, float y)
    {
        c.Save();
        c.Translate(x, y);
        for (int i = 0; i < _tb.Lines.Count; i++)
        {
            var l = _tb.Lines[i];
            c.Save();
            c.ClipRect(new SKRect(-4, i * _pitch - 2, Width + 4, (i + 1) * _pitch + 2));
            c.Translate(0, i * _pitch + _baseline - (l.YCoord + l.BaseLine));
            _tb.Paint(c);
            c.Restore();
        }
        c.Restore();
    }

    public int HitTest(float x, float y)
    {
        int n = _tb.Lines.Count;
        if (n == 0) return 0;
        int li = Math.Clamp((int)MathF.Floor(y / _pitch), 0, n - 1);
        var l = _tb.Lines[li];
        var r = _tb.HitTest(x, l.YCoord + l.Height / 2);
        return CpToUtf16(r.ClosestCodePointIndex);
    }

    public SKRect CaretRect(int utf16Index)
    {
        var ci = _tb.GetCaretInfo(new CaretPosition(Utf16ToCp(utf16Index)));
        int li = Math.Clamp(ci.LineIndex, 0, Math.Max(0, _tb.Lines.Count - 1));
        return new SKRect(ci.CaretXCoord, li * _pitch + 2, ci.CaretXCoord, (li + 1) * _pitch - 2);
    }

    // RichTextKit has no selection-rect API (it paints a selection itself through TextPaintOptions.Selection).
    // We build per-line rects from caret x coordinates: enough for LTR text; bidi would need per-run splitting.
    public IReadOnlyList<SKRect> SelectionRects(int start, int end)
    {
        int s = Utf16ToCp(start), e = Utf16ToCp(end);
        var list = new List<SKRect>();
        for (int i = 0; i < _tb.Lines.Count; i++)
        {
            var l = _tb.Lines[i];
            int a = Math.Max(s, l.Start), b = Math.Min(e, l.End);
            if (a >= b) continue;
            float x1 = _tb.GetCaretInfo(new CaretPosition(a)).CaretXCoord;
            float x2 = b >= l.End ? _tb.GetCaretInfo(new CaretPosition(l.Start)).CaretXCoord + l.Width : _tb.GetCaretInfo(new CaretPosition(b)).CaretXCoord;
            list.Add(new SKRect(x1, i * _pitch, x2, (i + 1) * _pitch));
        }
        return list;
    }

    // RichTextKit indexes by Unicode code point; the editor model is UTF-16. Convert at the boundary.
    int Utf16ToCp(int u)
    {
        int cp = 0;
        for (int i = 0; i < u && i < Text.Length; i++) if (!char.IsLowSurrogate(Text[i])) cp++;
        return cp;
    }
    int CpToUtf16(int cp)
    {
        int i = 0;
        for (int n = 0; n < cp && i < Text.Length; n++) i += char.IsHighSurrogate(Text[i]) && i + 1 < Text.Length ? 2 : 1;
        return i;
    }
}
