using System.Diagnostics;
using System.Text;
using SkiaSharp;

namespace Spike.Draw;

public sealed class SceneState
{
    public bool CaretOn = true;
    /// <summary>Live click in virtual scene coordinates (from a real pointer event); null = use the scripted selection.</summary>
    public SKPoint? Click;
}

/// <summary>The representative editor slice + canvas slice. Virtual size 1000 x 820, scaled to fit.</summary>
public sealed class Scene
{
    public const float VW = 1000, VH = 820;
    public readonly StringBuilder Log = new();

    static readonly SKColor Text = new(0x1F, 0x1F, 0x1F), Muted = new(0x8A, 0x8A, 0x8A), Accent = new(0x6B, 0x4E, 0xFF),
        Red = new(0xD1, 0x34, 0x38), Border = new(0xDD, 0xDD, 0xDD);

    // editor slice geometry
    const float EX = 30, EW = 440;
    readonly RtkLayout _title, _para, _b1, _b2, _t1, _t2;
    readonly RtkLayout _bx1, _bx2, _bx3, _bxh;
    readonly float _paraY, _b1Y, _b2Y, _t1Y, _t2Y;
    readonly int _selA, _selB, _caretDefault;
    readonly SKBitmap _pic;
    readonly SKPath _ink, _ink2;
    readonly float[] _spare = Array.Empty<float>();

    public float ParaX => EX; public float ParaY => _paraY; public float ParaW => EW; public float ParaH => _para.Height;

    static RunFmt F(Action<RunFmt>? a = null) { var f = new RunFmt(); a?.Invoke(f); return f; }

    public Scene(bool cacheFonts = false)
    {
        if (cacheFonts) Topten.RichTextKit.FontMapper.Default = new CachingFontMapper();
        var sw = Stopwatch.StartNew();
        _title = new RtkLayout([new("Meeting notes", F(f => { f.Bold = true; f.Size = 28; }))], EW, 28, 36.4f);
        var paraRuns = new List<Run>
        {
            new("Plain text, ", F()), new("bold", F(f => f.Bold = true)), new(", ", F()), new("italic", F(f => f.Italic = true)),
            new(", ", F()), new("underline", F(f => f.Underline = true)), new(", ", F()), new("strike", F(f => f.Strike = true)),
            new(", a ", F()), new("red colour", F(f => f.Color = Red)), new(" and a ", F()), new("larger", F(f => f.Size = 22)),
            new(" word, plus ", F()), new("inline_code()", F(f => { f.Family = "DejaVu Sans Mono"; f.Size = 14.5f; f.Back = new SKColor(0xEE, 0xEE, 0xF4); })),
            new(" and ", F()), new("bold italic", F(f => { f.Bold = true; f.Italic = true; f.Color = Accent; })),
            new(" that all wrap across the width of the box, so hit-testing runs over several lines.", F()),
        };
        _para = new RtkLayout(paraRuns, EW, 16, 27.2f);
        var t = _para.Text;
        _selA = t.IndexOf("underline", StringComparison.Ordinal);
        _selB = t.IndexOf("red colour", StringComparison.Ordinal) + 4;
        _caretDefault = _selB;

        _b1 = new RtkLayout([new("First bullet item that is long enough to wrap onto a second line in this narrow box.", F())], EW - 28, 16, 27.2f);
        _b2 = new RtkLayout([new("Nested bullet", F())], EW - 56, 16, 27.2f);
        _t1 = new RtkLayout([new("Write the Linux drawing spike", F())], EW - 28, 16, 27.2f);
        _t2 = new RtkLayout([new("Pick a text layout library", F(f => { f.Strike = true; f.Color = Muted; }))], EW - 28, 16, 27.2f);

        _paraY = 40 + 18 + 36.4f + 12;
        _b1Y = _paraY + _para.Height + 18;
        _b2Y = _b1Y + _b1.Height;
        _t1Y = _b2Y + _b2.Height + 14;
        _t2Y = _t1Y + _t1.Height;

        // canvas slice: text boxes
        _bxh = new RtkLayout([new("Project ideas", F(f => { f.Bold = true; f.Size = 20; }))], 250, 20, 28);
        _bx1 = new RtkLayout([new("A canvas box holds free text that you can drag anywhere on the page.", F())], 250, 14, 23.8f);
        _bx2 = new RtkLayout([new("Selected box with a dashed outline and ", F(f => { f.Size = 14; })), new("bold", F(f => { f.Size = 14; f.Bold = true; })), new(" text.", F(f => f.Size = 14))], 214, 14, 23.8f);
        _bx3 = new RtkLayout([new("Sticky: ", F(f => { f.Bold = true; f.Size = 13; })), new("buy fonts", F(f => { f.Size = 13; f.Italic = true; }))], 134, 13, 22);

        _pic = MakePicture(200, 130);
        _ink = Ink.Stroke(Enumerable.Range(0, 80).Select(i =>
        {
            float u = i / 79f;
            return (new SKPoint(545 + u * 400, 735 + MathF.Sin(u * 6.2f) * 28 - u * 10), 0.25f + 0.75f * MathF.Sin(MathF.PI * u));
        }).ToList(), 9);
        _ink2 = Ink.Stroke(Enumerable.Range(0, 30).Select(i =>
        {
            float u = i / 29f;
            return (new SKPoint(600 + u * 120, 660 + u * 20), 0.6f);
        }).ToList(), 4);
        Log.AppendLine($"scene build (10 layouts, fonts cached={cacheFonts}): {sw.Elapsed.TotalMilliseconds:F1} ms");
        ReportMetrics();
    }

    static SKBitmap MakePicture(int w, int h)
    {
        var bmp = new SKBitmap(w, h);
        using var c = new SKCanvas(bmp);
        using var sh = SKShader.CreateLinearGradient(new SKPoint(0, 0), new SKPoint(w, h), [new SKColor(0x7F, 0xB8, 0xFF), new SKColor(0xFF, 0xB3, 0x7F)], SKShaderTileMode.Clamp);
        using var p = new SKPaint { Shader = sh };
        c.DrawRect(0, 0, w, h, p);
        using var q = new SKPaint { Color = new SKColor(255, 255, 255, 190), IsAntialias = true };
        c.DrawCircle(w * 0.3f, h * 0.35f, 26, q);
        using var m = new SKPaint { Color = new SKColor(0x2E, 0x5E, 0x3A), IsAntialias = true };
        using var path = new SKPath();
        path.MoveTo(0, h); path.LineTo(w * 0.35f, h * 0.55f); path.LineTo(w * 0.6f, h * 0.8f); path.LineTo(w * 0.8f, h * 0.5f); path.LineTo(w, h * 0.85f); path.LineTo(w, h); path.Close();
        c.DrawPath(path, m);
        return bmp;
    }

    void ReportMetrics()
    {
        foreach (var (name, l) in new[] { ("title", _title), ("para", _para), ("bullet1", _b1), ("task1", _t1), ("box1", _bx1) })
        {
            var lines = l.Lines;
            Log.AppendLine($"[{name}] lines={lines.Count} h={l.Height:F1} target pitch={l.PitchTarget:F2} natural first line={l.NaturalFirstLine:F2} layout={l.LayoutMs:F2} ms");
            Log.AppendLine("   uniform line heights: " + string.Join(", ", lines.Select(x => x.Height.ToString("F2"))) + "   RichTextKit natural heights: " + string.Join(", ", l.NaturalHeights.Select(x => x.ToString("F2"))));
        }
        // hit-test <-> caret round trip across the whole paragraph
        int bad = 0, n = 0;
        var t = _para.Text;
        for (int i = 0; i <= t.Length; i++)
        {
            var r = _para.CaretRect(i);
            int h = _para.HitTest(r.Left + 0.5f, r.MidY);
            n++;
            if (h != i) { bad++; if (bad <= 6) Log.AppendLine($"   roundtrip mismatch: index {i} caret=({r.Left:F1},{r.Top:F1},{r.Height:F1}) hit->{h}"); }
        }
        Log.AppendLine($"para caret->hit round trip: {n - bad}/{n} exact (mismatches are line-end/soft-wrap ambiguity unless listed above)");
        var sel = _para.SelectionRects(_selA, _selB);
        Log.AppendLine($"selection [{_selA},{_selB}) -> {sel.Count} rects: " + string.Join(" ", sel.Select(r => $"({r.Left:F0},{r.Top:F0},{r.Width:F0}x{r.Height:F0})")));
        var pt = new SKPoint(150, 27.2f * 1.5f);
        Log.AppendLine($"hit-test at ({pt.X},{pt.Y}) -> index {_para.HitTest(pt.X, pt.Y)} ('{Around(_para.Text, _para.HitTest(pt.X, pt.Y))}')");
    }

    static string Around(string s, int i) => s.Substring(Math.Max(0, i - 4), Math.Min(s.Length - Math.Max(0, i - 4), 9)).Replace('\n', ' ');

    public static (float scale, float ox, float oy) Fit(float w, float h)
    {
        float s = MathF.Min(w / VW, h / VH);
        return (s, (w - VW * s) / 2, (h - VH * s) / 2);
    }

    public void Draw(SKCanvas c, float w, float h, SceneState st)
    {
        c.Clear(SKColors.White);
        var (s, ox, oy) = Fit(w, h);
        c.Translate(ox, oy);
        c.Scale(s);
        DrawEditor(c, st);
        DrawCanvas(c);
    }

    static SKPaint Fill(SKColor col) => new() { Color = col, IsAntialias = true, Style = SKPaintStyle.Fill };
    static SKPaint Stroke(SKColor col, float wd) => new() { Color = col, IsAntialias = true, Style = SKPaintStyle.Stroke, StrokeWidth = wd };

    void Label(SKCanvas c, string s, float x, float y)
        => new RtkLayout([new(s, F(f => { f.Size = 11; f.Bold = true; f.Color = Muted; f.Tracking = 1.2f; }))], 400, 11, 16).Draw(c, x, y);

    void DrawEditor(SKCanvas c, SceneState st)
    {
        Label(c, "EDITOR SLICE (SkiaSharp + RichTextKit)", EX, 14);
        _title.Draw(c, EX, 40);

        // selection under text, caret over text
        int a = _selA, b = _selB, caret = _caretDefault;
        if (st.Click is { } cp && cp.X >= EX && cp.X <= EX + EW && cp.Y >= _paraY && cp.Y <= _paraY + _para.Height + 2)
        {
            caret = _para.HitTest(cp.X - EX, cp.Y - _paraY);
            a = b = caret;
        }
        using (var sel = Fill(new SKColor(Accent.Red, Accent.Green, Accent.Blue, 70)))
            if (a != b)
                foreach (var r in _para.SelectionRects(a, b))
                    c.DrawRect(r.Left + EX, r.Top + _paraY, r.Width, r.Height, sel);
        _para.Draw(c, EX, _paraY);
        if (st.CaretOn)
        {
            var r = _para.CaretRect(caret);
            using var cp2 = Fill(Text);
            c.DrawRect(r.Left + EX, r.Top + _paraY, 1.5f, r.Height, cp2);
        }
        // scripted hit-test marker: a "click" at fixed point, resolved through the layout
        {
            var pt = new SKPoint(150, 27.2f * 1.5f);
            int hi = _para.HitTest(pt.X, pt.Y);
            var hr = _para.CaretRect(hi);
            using var m = Stroke(new SKColor(0xE0, 0x1E, 0x9C), 1.2f);
            c.DrawLine(EX + pt.X - 5, _paraY + pt.Y, EX + pt.X + 5, _paraY + pt.Y, m);
            c.DrawLine(EX + pt.X, _paraY + pt.Y - 5, EX + pt.X, _paraY + pt.Y + 5, m);
            c.DrawRect(EX + hr.Left - 0.5f, _paraY + hr.Top, 2.5f, hr.Height, m);
        }

        // bullet list
        float lh = 27.2f;
        _b1.Draw(c, EX + 28, _b1Y);
        using (var d = Fill(Text)) c.DrawCircle(EX + 12, _b1Y + _b1.Lines[0].Baseline - 5.2f, 3.2f, d);
        _b2.Draw(c, EX + 56, _b2Y);
        using (var d = Stroke(Text, 1.2f)) c.DrawCircle(EX + 40, _b2Y + _b2.Lines[0].Baseline - 5.2f, 2.8f, d);

        // task checkbox lines
        DrawCheck(c, EX + 4, _t1Y + (lh - 16) / 2, false);
        _t1.Draw(c, EX + 28, _t1Y);
        DrawCheck(c, EX + 4, _t2Y + (lh - 16) / 2, true);
        _t2.Draw(c, EX + 28, _t2Y);

        // baseline guides of paragraph (debug aid, shows uniform vs ragged pitch)
        using var g = Stroke(new SKColor(0xFF, 0x80, 0x80, 90), 0.6f);
        foreach (var l in _para.Lines) c.DrawLine(EX - 8, _paraY + l.Top + l.Baseline, EX - 2, _paraY + l.Top + l.Baseline, g);
    }

    static void DrawCheck(SKCanvas c, float x, float y, bool on)
    {
        using var rr = on ? Fill(Accent) : Stroke(new SKColor(0x70, 0x70, 0x70), 1.5f);
        c.DrawRoundRect(new SKRect(x, y, x + 16, y + 16), 4, 4, rr);
        if (!on) return;
        using var p = new SKPaint { Color = SKColors.White, IsAntialias = true, Style = SKPaintStyle.Stroke, StrokeWidth = 2.2f, StrokeCap = SKStrokeCap.Round, StrokeJoin = SKStrokeJoin.Round };
        using var path = new SKPath();
        path.MoveTo(x + 3.8f, y + 8.4f); path.LineTo(x + 6.8f, y + 11.4f); path.LineTo(x + 12.4f, y + 4.8f);
        c.DrawPath(path, p);
    }

    void DrawCanvas(SKCanvas c)
    {
        Label(c, "CANVAS SLICE", 520, 14);
        using (var page = Fill(SKColors.White)) c.DrawRoundRect(new SKRect(520, 36, 970, 800), 6, 6, page);
        using (var pb = Stroke(Border, 1)) c.DrawRoundRect(new SKRect(520, 36, 970, 800), 6, 6, pb);

        // box 1 (heading + text), plain
        _bxh.Draw(c, 540, 52);
        _bx1.Draw(c, 540, 84);

        // box 2: selected, dashed outline + handles
        var r2 = new SKRect(690, 200, 690 + 214 + 16, 200 + _bx2.Height + 16);
        using (var fillb = Fill(new SKColor(0xF7, 0xF5, 0xFF))) c.DrawRoundRect(r2, 6, 6, fillb);
        _bx2.Draw(c, r2.Left + 8, r2.Top + 8);
        using (var dash = Stroke(Accent, 1.4f))
        {
            dash.PathEffect = SKPathEffect.CreateDash([5, 4], 0);
            c.DrawRoundRect(r2, 6, 6, dash);
        }
        using (var hf = Fill(SKColors.White)) using (var hs = Stroke(Accent, 1.3f))
            foreach (var (hx, hy) in new[] { (r2.Left, r2.Top), (r2.Right, r2.Top), (r2.Left, r2.Bottom), (r2.Right, r2.Bottom), (r2.MidX, r2.Top), (r2.MidX, r2.Bottom) })
            { c.DrawRect(hx - 3.5f, hy - 3.5f, 7, 7, hf); c.DrawRect(hx - 3.5f, hy - 3.5f, 7, 7, hs); }

        // box 3: sticky
        var r3 = new SKRect(545, 210, 545 + 134 + 16, 210 + _bx3.Height + 16);
        using (var y = Fill(new SKColor(0xFF, 0xF1, 0xA8))) c.DrawRoundRect(r3, 4, 4, y);
        _bx3.Draw(c, r3.Left + 8, r3.Top + 8);

        // picture, rounded clip like BoxTextView's CreateLayer(geometry)
        var pr = new SKRect(540, 330, 740, 460);
        c.Save();
        using (var clip = new SKPath()) { clip.AddRoundRect(pr, 10, 10); c.ClipPath(clip, SKClipOperation.Intersect, true); }
        using (var img = SKImage.FromBitmap(_pic))
            c.DrawImage(img, pr, new SKSamplingOptions(SKFilterMode.Linear, SKMipmapMode.Linear));
        c.Restore();
        using (var pb = Stroke(new SKColor(0, 0, 0, 40), 1)) c.DrawRoundRect(pr, 10, 10, pb);

        // ink: variable-width filled outline (what InkLayer fills from the core's outline) + thin stroked path
        using (var ink = Fill(new SKColor(0x1B, 0x1B, 0x3A))) c.DrawPath(_ink, ink);
        using (var ink2 = Fill(Red)) c.DrawPath(_ink2, ink2);
        using (var pen = new SKPaint { Color = new SKColor(0x2B, 0x7B, 0xE0), IsAntialias = true, Style = SKPaintStyle.Stroke, StrokeWidth = 3, StrokeCap = SKStrokeCap.Round, StrokeJoin = SKStrokeJoin.Round })
        using (var pth = new SKPath())
        {
            pth.MoveTo(760, 520); pth.CubicTo(800, 470, 850, 600, 900, 520); pth.QuadTo(930, 480, 950, 540);
            c.DrawPath(pth, pen);
        }
        // marquee (InkOverlay's dashed rectangle)
        using (var mq = Stroke(new SKColor(0x55, 0x55, 0x55), 1))
        {
            mq.PathEffect = SKPathEffect.CreateDash([4, 3], 0);
            c.DrawRect(new SKRect(535, 620, 960, 785), mq);
        }
        Label(c, "INK + MARQUEE", 540, 600);
    }
}

public static class Ink
{
    /// <summary>Pressure-width outline like the core's stroke outlines: left edge, round cap, right edge back, round cap.</summary>
    public static SKPath Stroke(IReadOnlyList<(SKPoint p, float pressure)> pts, float maxWidth)
    {
        var path = new SKPath();
        var left = new List<SKPoint>(); var right = new List<SKPoint>();
        for (int i = 0; i < pts.Count; i++)
        {
            var a = pts[Math.Max(0, i - 1)].p; var b = pts[Math.Min(pts.Count - 1, i + 1)].p;
            float dx = b.X - a.X, dy = b.Y - a.Y, len = MathF.Sqrt(dx * dx + dy * dy); if (len < 1e-4f) { dx = 1; dy = 0; len = 1; }
            float nx = -dy / len, ny = dx / len, hw = maxWidth * pts[i].pressure / 2;
            left.Add(new SKPoint(pts[i].p.X + nx * hw, pts[i].p.Y + ny * hw));
            right.Add(new SKPoint(pts[i].p.X - nx * hw, pts[i].p.Y - ny * hw));
        }
        path.MoveTo(left[0]);
        for (int i = 1; i < left.Count; i++) path.QuadTo(left[i - 1], new SKPoint((left[i - 1].X + left[i].X) / 2, (left[i - 1].Y + left[i].Y) / 2));
        path.LineTo(left[^1]);
        for (int i = right.Count - 1; i >= 0; i--) path.LineTo(right[i]);
        path.Close();
        var e = pts[^1]; var s = pts[0];
        path.AddCircle(e.p.X, e.p.Y, maxWidth * e.pressure / 2); path.AddCircle(s.p.X, s.p.Y, maxWidth * s.pressure / 2);
        path.FillType = SKPathFillType.Winding;
        return path;
    }
}

public static class Bench
{
    static List<Run> Runs() => new()
    {
        new("Some body text that goes on for a while, ", new RunFmt()), new("with bold", new RunFmt { Bold = true }),
        new(" and a ", new RunFmt()), new("coloured", new RunFmt { Color = new SKColor(200, 30, 30) }),
        new(" bit in the middle of the paragraph so it wraps onto three or four lines in a narrow box.", new RunFmt()),
    };

    static double Layouts(int n, List<RtkLayout> keep)
    {
        var runs = Runs();
        var sw = Stopwatch.StartNew();
        for (int i = 0; i < n; i++) keep.Add(new RtkLayout(runs, 440, 16, 27.2f));
        return sw.Elapsed.TotalMilliseconds;
    }

    /// <summary>Layout + paint cost of a long page: paragraphs of ~160 chars with 3 formats each.</summary>
    public static string Run()
    {
        var sb = new StringBuilder();
        var sw = Stopwatch.StartNew();
        for (int i = 0; i < 100; i++) SKTypeface.FromFamilyName("Segoe UI");
        sb.AppendLine($"bench: 100x SKTypeface.FromFamilyName(\"Segoe UI\"): {sw.Elapsed.TotalMilliseconds:F1} ms");
        var first = new List<RtkLayout>();
        double cold = Layouts(1, first);
        var a = new List<RtkLayout>();
        double t1 = Layouts(40, a);
        sb.AppendLine($"bench: default FontMapper: first paragraph {cold:F1} ms, then 40 paragraphs {t1:F1} ms = {t1 / 40:F2} ms each");
        var mapper = new CachingFontMapper();
        Topten.RichTextKit.FontMapper.Default = mapper;
        var tmp = new List<RtkLayout>();
        Layouts(1, tmp);
        var ls = new List<RtkLayout>();
        double t2 = Layouts(200, ls);
        sb.AppendLine($"bench: CachingFontMapper: 200 paragraphs {t2:F1} ms = {t2 / 200:F2} ms each (typeface lookups: {mapper.Misses})");
        using var surf = SKSurface.Create(new SKImageInfo(1000, 900));
        sw.Restart();
        for (int pass = 0; pass < 5; pass++)
            foreach (var l in ls) l.Draw(surf.Canvas, 10, (pass * 37) % 400);
        double paint = sw.Elapsed.TotalMilliseconds / 5;
        sw.Restart();
        int hits = 0;
        for (int i = 0; i < 20000; i++) hits += ls[i % 200].HitTest(i % 440, (i * 7) % 100);
        double hit = sw.Elapsed.TotalMilliseconds;
        sb.AppendLine($"bench: paint 200 laid-out paragraphs (per-line clip, software raster 1000x900): {paint:F1} ms per full pass = {paint / 200:F3} ms/paragraph");
        sb.AppendLine($"bench: 20000 hit tests: {hit:F1} ms = {hit / 20000 * 1000:F1} us each (checksum {hits})");
        return sb.ToString();
    }
}
