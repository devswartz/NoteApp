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

/// <summary>Topten.RichTextKit backend (HarfBuzz shaping + SkiaSharp painting + ICU-free bidi/line breaking of its own).</summary>
public sealed class RtkLayout : IRichLayout
{
    readonly TextBlock _tb = new();
    public string Text { get; }
    public float Width { get; }
    public float Height => _tb.MeasuredHeight;
    public double LayoutMs { get; }
    public float PitchTarget { get; }
    public float PitchFirstPass { get; }
    List<LineInfo>? _lines;

    public RtkLayout(IReadOnlyList<Run> runs, float width, float baseSize, float pitch, string family = "Segoe UI")
    {
        Text = string.Concat(runs.Select(r => r.Text));
        Width = width;
        PitchTarget = pitch;
        var sw = System.Diagnostics.Stopwatch.StartNew();
        // Pass 1 with LineHeight 1 to learn the natural line height of this font; pass 2 scales to the uniform pitch.
        var probe = Build(runs, width, baseSize, family, 1f);
        PitchFirstPass = probe.Lines.Count > 0 ? probe.Lines[0].Height : baseSize * 1.3f;
        _tb = Build(runs, width, baseSize, family, pitch / PitchFirstPass);
        _ = _tb.MeasuredHeight;
        LayoutMs = sw.Elapsed.TotalMilliseconds;
    }

    static TextBlock Build(IReadOnlyList<Run> runs, float width, float baseSize, string family, float lineMul)
    {
        var tb = new TextBlock { MaxWidth = width };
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
                LineHeight = lineMul,
            };
            if (f.Back is { } b) st.BackgroundColor = b;
            tb.AddText(r.Text, st);
        }
        return tb;
    }

    public IReadOnlyList<LineInfo> Lines => _lines ??= _tb.Lines
        .Select(l => new LineInfo(CpToUtf16(l.Start), l.YCoord, l.Height, l.BaseLine)).ToList();

    public void Draw(SKCanvas c, float x, float y)
    {
        c.Save();
        c.Translate(x, y);
        _tb.Paint(c);
        c.Restore();
    }

    public int HitTest(float x, float y)
    {
        var r = _tb.HitTest(x, y);
        return CpToUtf16(r.ClosestCodePointIndex);
    }

    public SKRect CaretRect(int utf16Index)
    {
        var ci = _tb.GetCaretInfo(new CaretPosition(Utf16ToCp(utf16Index)));
        return ci.CaretRectangle;
    }

    // RichTextKit has no selection-rect API (it paints a selection itself through TextPaintOptions.Selection).
    // We build per-line rects from caret x coordinates: enough for LTR text; bidi would need per-run splitting.
    public IReadOnlyList<SKRect> SelectionRects(int start, int end)
    {
        int s = Utf16ToCp(start), e = Utf16ToCp(end);
        var list = new List<SKRect>();
        foreach (var l in _tb.Lines)
        {
            int a = Math.Max(s, l.Start), b = Math.Min(e, l.End);
            if (a >= b && !(s == e)) continue;
            if (a >= b) continue;
            float x1 = _tb.GetCaretInfo(new CaretPosition(a)).CaretXCoord;
            float x2 = b >= l.End ? _tb.GetCaretInfo(new CaretPosition(l.Start)).CaretXCoord + l.Width : _tb.GetCaretInfo(new CaretPosition(b)).CaretXCoord;
            list.Add(new SKRect(x1, l.YCoord, x2, l.YCoord + l.Height));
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
