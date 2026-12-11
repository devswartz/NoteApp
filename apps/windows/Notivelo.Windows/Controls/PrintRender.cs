using System.Numerics;
using System.Runtime.InteropServices.WindowsRuntime;
using Microsoft.Graphics.Canvas;
using Microsoft.Graphics.Canvas.Geometry;
using Microsoft.Graphics.Canvas.Text;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Notivelo.Windows.Views;
using Windows.Foundation;
using Windows.Storage.Streams;
using Windows.UI;

namespace Notivelo.Windows.Controls;

/// <summary>The print layout (the web's print.css on paper): a job's pages laid out in a flow of rows, the way printDoc.ts and print.css do, and drawn with Win2D onto
/// sheets. Colours are the light theme's whatever the app's theme; the page's own colour prints only with "Print page colour" (the job's Paper), rule lines never. Each sheet comes out as a JPEG (for the print dialog's
/// preview and for the PDF file).</summary>
internal static class PrintRender
{
    /// <summary>16 mm and 18 mm in CSS px (the web's @page margins).</summary>
    public const double SideMargin = 60.47, TopMargin = 60.47, BottomMargin = 68.03;
    private const double Em = 14.667; // 11 pt

    public sealed record SheetImage(byte[] Jpeg, int PixelWidth, int PixelHeight);

    // ---- colours of the light theme ----
    private static Color Hex(string h) { h = h.TrimStart('#'); return Color.FromArgb(255, Convert.ToByte(h[..2], 16), Convert.ToByte(h.Substring(2, 2), 16), Convert.ToByte(h.Substring(4, 2), 16)); }
    private static readonly Color Ink = Hex("#111111"), Muted = Hex("#666666"), Border = Hex("#d4d4d8"), CellBorder = Hex("#c8c8cd"), CodeBg = Hex("#f6f6f7"), HeadBg = Hex("#f3f3f5"),
        Link = Hex("#1d4ed8"), Check = Hex("#555555"), Footer = Hex("#777777"), White = Hex("#ffffff");

    // ---- layout items ----

    private sealed class Item
    {
        public float H;
        /// <summary>Margins collapse with the neighbour's: the gap between two items is the larger of the one's Below and the other's Above.</summary>
        public float Above, Below;
        public Action<CanvasDrawingSession, float, float> Draw = (_, _, _) => { };
    }

    private sealed record Ctx(double Size, double Line, int Weight = 400, bool Muted = false)
    {
        public double Pitch => Size * Line;
    }

    private static readonly Ctx Body = new(Em, 1.5);

    private static string? _mono;
    private static string MonoFamily => _mono ??= PickMono();
    private static string PickMono()
    {
        try { if (CanvasTextFormat.GetSystemFontFamilies().Contains("Cascadia Mono")) return "Cascadia Mono"; } catch { }
        return "Consolas";
    }

    private static double Baseline(double pitch, double size, bool mono)
    {
        var a = mono ? 1.0 : 1.079; var d = mono ? 0.3 : 0.251;
        return (pitch - (a + d) * size) / 2 + a * size;
    }

    private static CanvasTextFormat Format(double size, double pitch, int weight, bool mono = false, bool wrap = true) => new()
    {
        FontFamily = mono ? MonoFamily : "Segoe UI",
        FontSize = (float)size,
        FontWeight = new FontWeight((ushort)weight),
        WordWrapping = wrap ? CanvasWordWrapping.Wrap : CanvasWordWrapping.NoWrap,
        LineSpacingMode = CanvasLineSpacingMode.Uniform,
        LineSpacing = (float)pitch,
        LineSpacingBaseline = (float)Baseline(pitch, size, mono),
        HorizontalAlignment = CanvasHorizontalAlignment.Left,
        VerticalAlignment = CanvasVerticalAlignment.Top,
        TrimmingGranularity = CanvasTextTrimmingGranularity.None,
        Options = CanvasDrawTextOptions.EnableColorFont,
    };

    private static Color NamedText(string? name) => name is null ? Ink : name.StartsWith('#') && name.Length == 7 ? Hex(name) : TextColors.Text(name, false) is { } h ? Hex(h) : Ink;
    private static Color NamedHighlight(string name) => name.StartsWith('#') && name.Length == 7 ? Hex(name) : Hex(TextColors.Highlight(name, false));

    /// <summary>A text layout of spans: marks as ranges, plus the backgrounds (highlights and inline code) to fill under it.</summary>
    private sealed class Run
    {
        public CanvasTextLayout Layout = null!;
        public List<(int Start, int Len, Color Fill)> Fills = new();
        public float W => (float)Layout.LayoutBounds.Width;
        public float H(double pitch) => (float)Math.Max(pitch, Layout.LayoutBounds.Height);
        public void Draw(CanvasDrawingSession ds, float x, float y, Color c)
        {
            foreach (var (s, l, fill) in Fills)
                foreach (var r in Layout.GetCharacterRegions(s, l))
                    ds.FillRectangle((float)(x + r.LayoutBounds.X), (float)(y + r.LayoutBounds.Y), (float)r.LayoutBounds.Width, (float)r.LayoutBounds.Height, fill);
            ds.DrawTextLayout(Layout, x, y, c);
        }
    }

    private static Run MakeRun(IReadOnlyList<PSpan> spans, Ctx cx, float w, bool bold = false, bool strikeAll = false, bool italicAll = false, double? size = null, double? pitch = null)
    {
        var sz = size ?? cx.Size; var pt = pitch ?? cx.Pitch;
        var text = string.Concat(spans.Select(s => s.Text));
        var tl = Track(Layout(text, Format(sz, pt, bold ? Math.Max(cx.Weight, 700) : cx.Weight), Math.Max(10, w)));
        var run = new Run { Layout = tl };
        var at = 0;
        foreach (var s in spans)
        {
            var len = s.Text.Length;
            if (len > 0)
            {
                if (s.Bold && cx.Weight < 700 && !bold) tl.SetFontWeight(at, len, new FontWeight(700));
                if (s.Italic) tl.SetFontStyle(at, len, global::Windows.UI.Text.FontStyle.Italic);
                if (s.Underline || s.Href is not null) tl.SetUnderline(at, len, true);
                if (s.Strike) tl.SetStrikethrough(at, len, true);
                if (s.Href is not null) tl.SetColor(at, len, Link);
                if (s.Color is not null) tl.SetColor(at, len, NamedText(s.Color));
                if (s.Code) { tl.SetFontFamily(at, len, MonoFamily); tl.SetFontSize(at, len, (float)(sz * 0.88)); run.Fills.Add((at, len, CodeBg)); }
                if (s.Highlight is not null) run.Fills.Add((at, len, NamedHighlight(s.Highlight)));
            }
            at += len;
        }
        if (italicAll && text.Length > 0) tl.SetFontStyle(0, text.Length, global::Windows.UI.Text.FontStyle.Italic);
        if (strikeAll && text.Length > 0) tl.SetStrikethrough(0, text.Length, true);
        return run;
    }

    private static Run Plain(string text, double size, double pitch, int weight = 400, float w = 10000, bool mono = false, bool wrap = false) =>
        new() { Layout = Track(Layout(text, Format(size, pitch, weight, mono, wrap), w)) };

    /// <summary>The text layouts made while a job's pages are laid out; they live until its sheets are drawn, then <see cref="RenderAsync"/> disposes them (a large section
    /// would otherwise hold thousands of native layouts until the garbage collector got round to them).</summary>
    [ThreadStatic] private static List<IDisposable>? _made;

    private static CanvasTextLayout Track(CanvasTextLayout l) { _made?.Add(l); return l; }

    /// <summary>A layout of <paramref name="text"/>; the format is only needed while it is made, so it goes at once.</summary>
    private static CanvasTextLayout Layout(string text, CanvasTextFormat format, double w)
    {
        using (format) return new CanvasTextLayout(CanvasDevice.GetSharedDevice(), text, format, (float)w, float.MaxValue);
    }

    // ---- the layout of blocks ----

    private sealed class Lay
    {
        public Dictionary<string, CanvasBitmap?> Images = new();
    }

    private static List<Item> Items(Lay lay, IReadOnlyList<PBlock> blocks, float w, Ctx cx)
    {
        var o = new List<Item>();
        foreach (var b in blocks) o.AddRange(One(lay, b, w, cx));
        return o;
    }

    private const float Step = 24; // one level of nesting

    private static IEnumerable<Item> One(Lay lay, PBlock b, float w, Ctx cx)
    {
        var left = b.Indent * Step;
        var avail = (float)Math.Max(40, w - left);
        switch (b)
        {
            case PText t: yield return TextItem(t, left, avail, cx); break;
            case PTask k: yield return TaskItem(k, left, avail, cx); break;
            case PCode c: yield return CodeItem(c, left, avail, cx); break;
            case PRule:
            {
                var m = (float)(cx.Size * 1.4);
                yield return new Item { H = 1, Above = m, Below = m, Draw = (ds, x, y) => ds.DrawLine(x + left, y + 0.5f, x + left + avail, y + 0.5f, Border, 1) };
                break;
            }
            case PImage i: yield return ImageItem(lay, i, left, avail, cx); break;
            case PFile f: yield return FileItem(f, left, avail, cx); break;
            case PQuote q: yield return QuoteItem(lay, q, left, avail, cx); break;
            case PCallout co: yield return CalloutItem(lay, co, left, avail, cx); break;
            case PTable tb: foreach (var it in TableItems(lay, tb, left, avail, cx)) yield return it; break;
        }
    }

    private static float Gap(Ctx cx) => (float)(cx.Size * 0.4);

    private static Item TextItem(PText t, float left, float avail, Ctx cx)
    {
        var (size, pitch, above, below, weight) = t.Kind switch
        {
            PKind.H1 => (cx.Size * 1.75, cx.Size * 1.3, cx.Size * 1.2, cx.Size * 0.3, 700),
            PKind.H2 => (cx.Size * 1.35, cx.Size * 1.3, cx.Size * 1.1, cx.Size * 0.25, 700),
            PKind.H3 => (cx.Size * 1.12, cx.Size * 1.35, cx.Size * 1.0, cx.Size * 0.2, 700),
            _ => (cx.Size, cx.Pitch, (double)Gap(cx), (double)Gap(cx), cx.Weight),
        };
        var item = t.Marker is not null || t.Check is not null;
        var indent = item ? 22f : 0f;
        var run = MakeRun(t.Spans, cx with { Size = size, Weight = weight }, avail - indent, bold: t.Summary, strikeAll: t.Check == true, size: size, pitch: pitch);
        var h = run.H(pitch);
        Run? marker = t.Marker is null ? null : Plain(t.Marker, size, pitch);
        var color = cx.Muted ? Muted : Ink;
        return new Item
        {
            H = h, Above = item ? 0 : (float)above, Below = item ? 0 : (float)below,
            Draw = (ds, x, y) =>
            {
                var tx = x + left + indent;
                if (marker is not null) ds.DrawTextLayout(marker.Layout, tx - 6 - marker.W, y, Ink);
                if (t.Check is { } on) DrawBox(ds, x + left + 2, y + (float)((pitch - 11) / 2) + 1, 11, on, round: false);
                run.Draw(ds, tx, y, t.Check == true ? Muted : color);
            },
        };
    }

    private static void DrawBox(CanvasDrawingSession ds, float x, float y, float s, bool done, bool round)
    {
        if (round)
        {
            if (done) ds.FillCircle(x + s / 2, y + s / 2, s / 2, Check); else ds.DrawCircle(x + s / 2, y + s / 2, s / 2 - 0.5f, Check, 1.06f);
        }
        else
        {
            if (done) ds.FillRoundedRectangle(x, y, s, s, 2, 2, Check); else ds.DrawRoundedRectangle(x + 0.5f, y + 0.5f, s - 1, s - 1, 2, 2, Check, 1.06f);
        }
        if (done) ds.DrawLine(x + s * 0.27f, y + s * 0.52f, x + s * 0.44f, y + s * 0.70f, White, 1.4f); if (done) ds.DrawLine(x + s * 0.44f, y + s * 0.70f, x + s * 0.76f, y + s * 0.32f, White, 1.4f);
    }

    private static Item TaskItem(PTask k, float left, float avail, Ctx cx)
    {
        var inner = avail - 17;
        var title = k.Missing ? "Task not available" : k.Title.Length == 0 ? "Untitled task" : k.Title;
        var run = MakeRun(new[] { new PSpan(title) }, cx, inner, strikeAll: k.Done && !k.Missing);
        var metaSize = cx.Size * 0.773; // 8.5 pt
        var meta = k.Meta.Length == 0 || k.Missing ? null : Plain(k.Meta, metaSize, metaSize * 1.5);
        var single = run.Layout.LineMetrics.Length <= 1;
        var side = meta is not null && single && run.W + 8 + meta.W <= inner;
        var h = run.H(cx.Pitch) + (meta is not null && !side ? (float)(metaSize * 1.5) : 0);
        var gap = (float)(3.8);
        return new Item
        {
            H = h, Above = gap, Below = gap,
            Draw = (ds, x, y) =>
            {
                DrawBox(ds, x + left, y + (float)((cx.Pitch - 11) / 2) + 1, 11, k.Done && !k.Missing, round: true);
                var tx = x + left + 17;
                run.Draw(ds, tx, y, k.Done || k.Missing ? Muted : Ink);
                if (meta is not null)
                {
                    if (side) ds.DrawTextLayout(meta.Layout, tx + run.W + 8, y + (float)((cx.Pitch - metaSize * 1.5) / 2), Muted);
                    else ds.DrawTextLayout(meta.Layout, tx, y + run.H(cx.Pitch), Muted);
                }
            },
        };
    }

    private static Item CodeItem(PCode c, float left, float avail, Ctx cx)
    {
        const float padX = 11.3f, padY = 9.4f;
        var size = cx.Size * 0.773;
        var run = Plain(c.Text.TrimEnd('\n'), size, size * 1.5, 400, avail - 2 * padX, mono: true, wrap: true);
        var h = run.H(size * 1.5) + 2 * padY;
        var m = Gap(cx) * 1.5f;
        return new Item
        {
            H = h, Above = m, Below = m,
            Draw = (ds, x, y) =>
            {
                ds.FillRoundedRectangle(x + left, y, avail, h, 3, 3, CodeBg);
                ds.DrawRoundedRectangle(x + left + 0.4f, y + 0.4f, avail - 0.8f, h - 0.8f, 3, 3, Border, 0.8f);
                ds.DrawTextLayout(run.Layout, x + left + padX, y + padY, Ink);
            },
        };
    }

    private static Item ImageItem(Lay lay, PImage im, float left, float avail, Ctx cx)
    {
        lay.Images.TryGetValue(im.Src, out var bmp);
        var m = Gap(cx);
        if (bmp is null)
        {
            var label = Plain(im.Alt is { Length: > 0 } a ? "[Image] " + a : "[Image]", cx.Size * 0.9, cx.Size * 1.4, 400, avail - 20);
            return new Item
            {
                H = 56, Above = m, Below = m,
                Draw = (ds, x, y) =>
                {
                    ds.FillRoundedRectangle(x + left, y, avail, 56, 4, 4, CodeBg);
                    ds.DrawTextLayout(label.Layout, x + left + 10, y + (56 - label.H(cx.Size * 1.4)) / 2, Muted);
                },
            };
        }
        double nw = bmp.Size.Width, nh = bmp.Size.Height;
        var w0 = im.Width > 0 ? im.Width : nw;
        var w = Math.Min(w0, avail);
        var h = Math.Max(1, w * nh / Math.Max(1, nw));
        return new Item { H = (float)h, Above = m, Below = m, Draw = (ds, x, y) => ds.DrawImage(bmp, new Rect(x + left, y, w, h)) };
    }

    private static Item FileItem(PFile f, float left, float avail, Ctx cx)
    {
        var run = Plain("\U0001F4CE " + f.Name, cx.Size, cx.Pitch, 400, avail - 20, wrap: true);
        var h = run.H(cx.Pitch) + 10;
        var m = (float)(cx.Size * 0.4);
        return new Item
        {
            H = h, Above = m, Below = m,
            Draw = (ds, x, y) =>
            {
                ds.DrawRoundedRectangle(x + left + 0.4f, y + 0.4f, avail - 0.8f, h - 0.8f, 4, 4, Border, 0.8f);
                ds.DrawTextLayout(run.Layout, x + left + 10, y + 5, Link);
            },
        };
    }

    /// <summary>Items one under the other as one item (a quote's, a callout's, a cell's content): the first one's top margin and the last one's bottom margin go outside.</summary>
    private static Item Stack(List<Item> items, float outerGap = 0)
    {
        var ys = new List<float>(); float y = 0; float prev = 0;
        for (var i = 0; i < items.Count; i++)
        {
            var gap = i == 0 ? 0 : Math.Max(prev, items[i].Above);
            y += gap; ys.Add(y); y += items[i].H; prev = items[i].Below;
        }
        return new Item
        {
            H = y, Above = outerGap, Below = outerGap,
            Draw = (ds, x, y0) => { for (var i = 0; i < items.Count; i++) items[i].Draw(ds, x, y0 + ys[i]); },
        };
    }

    private static Item QuoteItem(Lay lay, PQuote q, float left, float avail, Ctx cx)
    {
        var inner = Stack(Items(lay, q.Blocks, avail - 19, cx));
        var m = (float)(cx.Size * 0.6);
        return new Item
        {
            H = inner.H, Above = m, Below = m,
            Draw = (ds, x, y) => { ds.FillRectangle(x + left, y, 3, inner.H, Border); inner.Draw(ds, x + left + 19, y); },
        };
    }

    private static Item CalloutItem(Lay lay, PCallout co, float left, float avail, Ctx cx)
    {
        const float padX = 11.3f, padY = 9.4f, emoji = 28;
        var inner = Stack(Items(lay, co.Blocks, avail - 2 * padX - emoji, cx));
        var h = Math.Max(inner.H, (float)cx.Pitch) + 2 * padY;
        var em = Track(Layout(co.Emoji, Format(cx.Size, cx.Pitch, 400, wrap: false), 60));
        var m = (float)(cx.Size * 0.6);
        return new Item
        {
            H = h, Above = m, Below = m,
            Draw = (ds, x, y) =>
            {
                ds.DrawRoundedRectangle(x + left + 0.4f, y + 0.4f, avail - 0.8f, h - 0.8f, 7.5f, 7.5f, Border, 0.8f);
                ds.DrawTextLayout(em, x + left + padX, y + padY, Ink);
                inner.Draw(ds, x + left + padX + emoji, y + padY);
            },
        };
    }

    // ---- tables ----

    private static IEnumerable<Item> TableItems(Lay lay, PTable t, float left, float avail, Ctx cx)
    {
        var tcx = new Ctx(cx.Size * 0.909, 1.35, cx.Weight); // 10 pt, 1.35
        const float padX = 5.3f, padY = 3.4f;
        var rowsN = t.Rows.Count;
        if (rowsN == 0) yield break;
        var placed = new List<(PCell C, int R, int Col, int Cs, int Rs)>();
        var occ = new HashSet<(int, int)>();
        var cols = 0;
        for (var r = 0; r < rowsN; r++)
        {
            var col = 0;
            foreach (var c in t.Rows[r])
            {
                while (occ.Contains((r, col))) col++;
                var cs = Math.Max(1, c.ColSpan); var rs = Math.Clamp(c.RowSpan, 1, rowsN - r);
                placed.Add((c, r, col, cs, rs));
                for (var dr = 0; dr < rs; dr++) for (var dc = 0; dc < cs; dc++) occ.Add((r + dr, col + dc));
                col += cs; cols = Math.Max(cols, col);
            }
        }
        if (cols == 0) yield break;
        // column widths in proportion to what the columns hold (the web's auto layout, roughly), at least a few characters each
        var weight = new double[cols];
        for (var i = 0; i < cols; i++) weight[i] = 4;
        foreach (var p in placed.Where(p => p.Cs == 1))
            weight[p.Col] = Math.Max(weight[p.Col], Math.Min(36, p.C.Blocks.OfType<PText>().Select(x => x.Plain.Length).DefaultIfEmpty(0).Max()));
        var sum = weight.Sum();
        var colW = weight.Select(x => (float)(x / sum * avail)).ToArray();
        var colX = new float[cols + 1];
        for (var i = 0; i < cols; i++) colX[i + 1] = colX[i] + colW[i];

        // content of every cell and the height of every row
        var stacks = new Dictionary<PCell, Item>();
        var rowH = new float[rowsN];
        foreach (var p in placed)
        {
            var cw = colX[p.Col + p.Cs] - colX[p.Col] - 2 * padX;
            var cellCx = p.C.Header ? tcx with { Weight = 600 } : tcx;
            var st = Stack(Items(lay, p.C.Blocks, Math.Max(20, cw), cellCx));
            stacks[p.C] = st;
            var h = Math.Max(st.H, (float)tcx.Pitch) + 2 * padY;
            if (p.Rs == 1) rowH[p.R] = Math.Max(rowH[p.R], h);
        }
        foreach (var p in placed.Where(p => p.Rs > 1))
        {
            var h = Math.Max(stacks[p.C].H, (float)tcx.Pitch) + 2 * padY;
            var have = Enumerable.Range(p.R, p.Rs).Sum(r => rowH[r]);
            if (h > have) rowH[p.R + p.Rs - 1] += h - have;
        }
        for (var r = 0; r < rowsN; r++) if (rowH[r] == 0) rowH[r] = (float)tcx.Pitch + 2 * padY;

        // bands of rows that hold together (a cell that spans rows keeps them on one sheet)
        var r0 = 0; var first = true;
        while (r0 < rowsN)
        {
            var end = r0 + 1;
            for (var changed = true; changed;)
            {
                changed = false;
                foreach (var p in placed.Where(p => p.R >= r0 && p.R < end && p.R + p.Rs > end)) { end = p.R + p.Rs; changed = true; }
            }
            var band = placed.Where(p => p.R >= r0 && p.R < end).ToList();
            var from = r0; var to = end;
            var h = Enumerable.Range(from, to - from).Sum(r => rowH[r]);
            var offs = new float[rowsN + 1];
            for (var r = 0; r < rowsN; r++) offs[r + 1] = offs[r] + rowH[r];
            var isFirst = first; var isLast = end >= rowsN;
            yield return new Item
            {
                H = h, Above = isFirst ? (float)(cx.Size * 0.8) : 0, Below = isLast ? (float)(cx.Size * 0.8) : 0,
                Draw = (ds, x, y) =>
                {
                    foreach (var p in band)
                    {
                        var rx = x + left + colX[p.Col]; var ry = y + offs[p.R] - offs[from];
                        var rw = colX[p.Col + p.Cs] - colX[p.Col]; var rh = offs[p.R + p.Rs] - offs[p.R];
                        if (p.C.Header) ds.FillRectangle(rx, ry, rw, rh, HeadBg);
                        ds.DrawRectangle(rx + 0.4f, ry + 0.4f, rw - 0.8f, rh - 0.8f, CellBorder, 0.8f);
                        stacks[p.C].Draw(ds, rx + padX, ry + padY);
                    }
                },
            };
            first = false; r0 = end;
        }
    }

    // ---- documents ----

    private static Item Head(string title, string? icon, string? sub, float w)
    {
        var size = 26.67; var pitch = size * 1.2;
        var t = Plain((icon is { Length: > 0 } ? icon + " " : "") + title, size, pitch, 700, w, wrap: true);
        var s = string.IsNullOrEmpty(sub) ? null : Plain(sub, 11.33, 17, 400, w, wrap: true);
        var th = t.H(pitch);
        var h = th + (s is null ? 0 : 5.7f + s.H(17)) + 11.3f + 1;
        return new Item
        {
            H = h, Below = 22.7f,
            Draw = (ds, x, y) =>
            {
                ds.DrawTextLayout(t.Layout, x, y, Ink);
                if (s is not null) ds.DrawTextLayout(s.Layout, x, y + th + 5.7f, Muted);
                ds.DrawLine(x, y + h - 0.5f, x + w, y + h - 0.5f, Border, 0.8f);
            },
        };
    }

    private static Item Note(string text, float w) =>
        Stack(new List<Item> { TextItem(new PText(PKind.Paragraph, new[] { new PSpan(text) }), 0, w, Body with { Muted = true }) });

    private static List<Item> PageItems(Lay lay, PrintPageDoc p, float w)
    {
        var items = new List<Item>();
        if (!p.Selection || p.Title.Length > 0) items.Add(Head(p.Title.Length == 0 ? "Untitled" : p.Title, p.Icon, p.Selection ? null : p.Sub, w));
        var geoms = p.Boxes.Select(b => new PGeom(b.Id, b.X, b.Y, b.W, b.Wide, b.H > 0 ? b.H : PrintFlow.EstimateHeight(b.Blocks))).ToList();
        var byId = p.Boxes.ToDictionary(b => b.Id);
        var firstRow = true;
        foreach (var row in PrintFlow.Rows(geoms))
        {
            List<Item> rowItems;
            if (row.Ids.Count == 1) rowItems = Items(lay, byId[row.Ids[0]].Blocks, w, Body);
            else
            {
                var usable = w - (float)PrintFlow.ColumnGap * (row.Ids.Count - 1);
                var cols = row.Ids.Select((id, i) => Stack(Items(lay, byId[id].Blocks, (float)(row.Widths[i] * usable), Body))).ToList();
                var xs = new List<float>(); float cx0 = 0;
                for (var i = 0; i < cols.Count; i++) { xs.Add(cx0); cx0 += (float)(row.Widths[i] * usable) + (float)PrintFlow.ColumnGap; }
                rowItems = new List<Item> { new() { H = cols.Max(c => c.H), Draw = (ds, x, y) => { for (var i = 0; i < cols.Count; i++) cols[i].Draw(ds, x + xs[i], y); } } };
            }
            if (rowItems.Count > 0 && !firstRow) rowItems[0].Above = Math.Max(rowItems[0].Above, 15.1f);
            if (rowItems.Count > 0) firstRow = false;
            items.AddRange(rowItems);
        }
        if (p.Ink is { Count: > 0 } ink)
        {
            float minX = ink.Min(s => s.MinX), minY = ink.Min(s => s.MinY), maxX = ink.Max(s => s.MaxX), maxY = ink.Max(s => s.MaxY);
            var scale = Math.Min(1f, w / Math.Max(1, maxX - minX));
            var h = Math.Max(1, (maxY - minY) * scale);
            items.Add(new Item
            {
                H = h, Above = 11.3f,
                Draw = (ds, x, y) =>
                {
                    var old = ds.Transform;
                    ds.Transform = Matrix3x2.CreateTranslation(-minX, -minY) * Matrix3x2.CreateScale(scale) * Matrix3x2.CreateTranslation(x, y) * old;
                    foreach (var s in ink) { using var g = InkGeometry.Build(ds, s.Ops); ds.FillGeometry(g, InkGeometry.Color(s.Color, false)); }
                    ds.Transform = old;
                },
            });
        }
        if (p.Boxes.Count == 0 && p.Ink is not { Count: > 0 }) items.Add(Note("This page is empty.", w));
        return items;
    }

    private static List<Item> ContentsItems(PrintContentsDoc d, float w)
    {
        var items = new List<Item> { Head(d.Root.Title.Length == 0 ? "Untitled" : d.Root.Title, null, PrintFormat.ContentsSummary(d.Root), w) };
        void Walk(IReadOnlyList<ContentsNode> nodes, int depth)
        {
            foreach (var n in nodes)
            {
                var section = n.Kind != ContentsKind.Page;
                var size = section ? 15.33 : 14.0; var pitch = size * 1.45;
                var left = depth * 28f;
                var text = (n.Icon is { Length: > 0 } ? n.Icon + " " : "") + (n.Title.Length == 0 ? "Untitled" : n.Title);
                var run = Plain(text, size, pitch, section ? 700 : 400, w - left - (section ? 0 : 14), wrap: true);
                var h = run.H(pitch) + 2.3f;
                var hasIcon = n.Icon is { Length: > 0 };
                var d1 = depth;
                items.Add(new Item
                {
                    H = h, Above = section ? 7.5f : 0, Below = 0,
                    Draw = (ds, x, y) =>
                    {
                        for (var g = 0; g < d1; g++) ds.DrawLine(x + g * 28f + 12, y - (section ? 7.5f : 0), x + g * 28f + 12, y + h, Border, 0.7f);
                        if (!section && !hasIcon) ds.FillCircle(x + left + 2.5f, y + h / 2, 2.4f, Muted);
                        ds.DrawTextLayout(run.Layout, x + left + (section || hasIcon ? 0 : 14), y + 1.15f, n.Kind == ContentsKind.Page && n.Title.Length == 0 ? Muted : Ink);
                    },
                });
                Walk(n.Children, depth + 1);
            }
        }
        Walk(d.Root.Children, 0);
        if (d.Root.Children.Count == 0) items.Add(Note("Nothing in here yet.", w));
        return items;
    }

    // ---- sheets ----

    private sealed record Placement(Item Item, float Y, float Skip);

    /// <summary>Every document of the job on sheets: a document starts a new sheet, a block that does not fit moves to the next one, and one taller than a sheet runs over.</summary>
    private static List<List<Placement>> Paginate(IReadOnlyList<List<Item>> docs, float contentH)
    {
        var sheets = new List<List<Placement>>();
        foreach (var items in docs)
        {
            sheets.Add(new List<Placement>());
            float y = 0, prev = 0;
            foreach (var it in items)
            {
                var gap = y == 0 ? 0 : Math.Max(prev, it.Above);
                if (y > 0 && y + gap + it.H > contentH + 0.5f) { sheets.Add(new List<Placement>()); y = 0; gap = 0; }
                y += gap;
                sheets[^1].Add(new Placement(it, y, 0));
                if (it.H > contentH - y + 0.5f)
                {
                    var shown = contentH - y; // the part of the block already on a sheet; each further sheet shows the next stretch
                    while (it.H - shown > 0.5f)
                    {
                        sheets.Add(new List<Placement> { new Placement(it, 0, shown) });
                        shown += contentH;
                    }
                    y = it.H - (shown - contentH);
                }
                else y += it.H;
                prev = it.Below;
            }
        }
        return sheets;
    }

    /// <summary>The CanvasBitmaps of every picture the job holds, loaded through the app's media cache (a picture that doesn't load prints as a grey placeholder).</summary>
    private static async Task<Lay> LoadImagesAsync(PrintJob job, INotesSource source)
    {
        var lay = new Lay();
        var srcs = PrintFlow.ImageSources(job);
        var waits = new List<Task>();
        async Task Wait(string src, Task done)
        {
            await Task.WhenAny(done, Task.Delay(TimeSpan.FromSeconds(10)));
            lay.Images[src] = MediaCache.Peek(src)?.Bitmap;
        }
        foreach (var src in srcs.Where(s => s.Length > 0))
        {
            var tcs = new TaskCompletionSource();
            var e = MediaCache.Request(source, src, () => tcs.TrySetResult());
            if (e.Bitmap is not null) { lay.Images[src] = e.Bitmap; continue; }
            if (e.Failed) { lay.Images[src] = null; continue; }
            waits.Add(Wait(src, tcs.Task));
        }
        if (waits.Count > 0) await Task.WhenAll(waits);
        return lay;
    }

    /// <summary>The job on sheets of <paramref name="sheetW"/> x <paramref name="sheetH"/> CSS px (A4 is 793.7 x 1122.5), each drawn at <paramref name="scale"/> times 96 dpi and kept as a JPEG.</summary>
    public static async Task<List<SheetImage>> RenderAsync(PrintJob job, INotesSource source, double sheetW, double sheetH, double scale = 2)
    {
        var lay = await LoadImagesAsync(job, source);
        var made = new List<IDisposable>();
        try { return await RenderSheetsAsync(job, lay, made, sheetW, sheetH, scale); }
        finally { foreach (var d in made) { try { d.Dispose(); } catch (Exception) { } } }
    }

    private static async Task<List<SheetImage>> RenderSheetsAsync(PrintJob job, Lay lay, List<IDisposable> made, double sheetW, double sheetH, double scale)
    {
        var w = (float)(sheetW - 2 * SideMargin);
        var contentH = (float)(sheetH - TopMargin - BottomMargin);
        List<List<Item>> docs;
        _made = made;
        try
        {
            docs = job.Docs.Select(d => d switch
            {
                PrintPageDoc p => PageItems(lay, p, w),
                PrintContentsDoc c => ContentsItems(c, w),
                _ => new List<Item>(),
            }).ToList();
        }
        finally { _made = null; }
        var sheets = Paginate(docs, contentH);
        var dev = CanvasDevice.GetSharedDevice();
        var pxW = (int)Math.Round(sheetW * scale); var pxH = (int)Math.Round(sheetH * scale);
        var o = new List<SheetImage>();
        for (var n = 0; n < sheets.Count; n++)
        {
            using var rt = new CanvasRenderTarget(dev, (float)sheetW, (float)sheetH, (float)(96 * scale));
            using (var ds = rt.CreateDrawingSession())
            {
                ds.Clear(job.Paper is { Length: 7 } paper ? Hex(paper) : White);
                ds.TextAntialiasing = CanvasTextAntialiasing.Grayscale;
                var area = new Rect(SideMargin, TopMargin, w, contentH);
                foreach (var p in sheets[n])
                {
                    if (p.Skip > 0 || p.Item.H > contentH - p.Y + 0.5f)
                    {
                        using var layer = ds.CreateLayer(1f, area);
                        p.Item.Draw(ds, (float)SideMargin, (float)TopMargin + p.Y - p.Skip);
                    }
                    else p.Item.Draw(ds, (float)SideMargin, (float)TopMargin + p.Y);
                }
                using var foot = Plain($"{n + 1} / {sheets.Count}", 11.33, 17).Layout;
                ds.DrawTextLayout(foot, (float)(sheetW - SideMargin - foot.LayoutBounds.Width), (float)(sheetH - BottomMargin + 24), Footer);
            }
            using var stream = new InMemoryRandomAccessStream();
            await rt.SaveAsync(stream, CanvasBitmapFileFormat.Jpeg, 0.9f);
            stream.Seek(0);
            var buf = new byte[stream.Size];
            await stream.ReadAsync(buf.AsBuffer(), (uint)stream.Size, InputStreamOptions.None);
            o.Add(new SheetImage(buf, pxW, pxH));
        }
        return o;
    }

    /// <summary>The job's pictures as PNG data URIs (by their src), for the HTML that becomes a text PDF; a picture that doesn't load is left out (the HTML draws a placeholder).</summary>
    public static async Task<Dictionary<string, string>> ImageDataUrisAsync(PrintJob job, INotesSource source)
    {
        var lay = await LoadImagesAsync(job, source);
        var o = new Dictionary<string, string>();
        foreach (var (src, bmp) in lay.Images)
        {
            if (bmp is null) continue;
            try
            {
                using var stream = new InMemoryRandomAccessStream();
                await bmp.SaveAsync(stream, CanvasBitmapFileFormat.Png);
                stream.Seek(0);
                var buf = new byte[stream.Size];
                await stream.ReadAsync(buf.AsBuffer(), (uint)stream.Size, InputStreamOptions.None);
                o[src] = "data:image/png;base64," + Convert.ToBase64String(buf);
            }
            catch (Exception) { }
        }
        return o;
    }
}
