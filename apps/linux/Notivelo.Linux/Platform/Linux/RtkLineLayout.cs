using SkiaSharp;
using Topten.RichTextKit;
using Windows.Foundation;
using Color = Windows.UI.Color;
using RtkStyle = Topten.RichTextKit.Style;
using RtkBlock = Topten.RichTextKit.TextBlock;
using TextAlignment = Topten.RichTextKit.TextAlignment;   // not Microsoft.UI.Xaml's (global using in the Uno SDK)

namespace Notivelo.Windows.Platform;

/// <summary>Linux: <see cref="ILineLayout"/> on Topten.RichTextKit (HarfBuzz shaping, SkiaSharp painting), after the draw spike's RtkLayout
/// (docs/rewrite/status/notes/linux-uno-spike-draw.md). Per-range formats are kept per UTF-16 unit and turned into RichTextKit runs on the first
/// query or draw. Workarounds carried from the spike: uniform line pitch (each line painted separately onto i*pitch + baseline), region rects
/// built from caret x (LTR), UTF-16 offsets converted to RichTextKit's code points at the boundary. Atoms' minimum advance: a second pass widens
/// the character's letter spacing to the measured shortfall.</summary>
internal sealed class RtkLineLayout : ILineLayout
{
    private sealed class Fmt
    {
        public string? Family; public float? Size; public int? Weight; public bool? Italic; public bool Underline, Strike; public Color? Color;
        public float Leading, Trailing, MinAdvance;
        public Fmt Clone() => (Fmt)MemberwiseClone();
        public bool Same(Fmt o) => Family == o.Family && Size == o.Size && Weight == o.Weight && Italic == o.Italic && Underline == o.Underline
            && Strike == o.Strike && Nullable.Equals(Color, o.Color) && Leading == o.Leading && Trailing == o.Trailing && MinAdvance == o.MinAdvance;
    }

    private readonly TextFormatSpec _spec;
    private readonly Fmt[] _fmt;            // per UTF-16 unit
    private readonly int[] _u16ToCp;        // length Text.Length + 1
    private readonly int[] _cpToU16;
    private RtkBlock? _tb;
    private Color _builtColor;
    private float _ox, _oy;                 // alignment offsets (NoWrap horizontal, vertical alignment)
    private readonly float _defaultSize;
    private readonly string _defaultFamily;
    private Dictionary<int, float>? _extraSpacing;   // code point -> extra letter spacing (atoms)

    public string Text { get; }
    public double RequestedWidth { get; }
    public double RequestedHeight { get; }

    public RtkLineLayout(string text, TextFormatSpec spec, double width, double height)
    {
        Text = text ?? "";
        _spec = spec;
        RequestedWidth = width;
        RequestedHeight = height;
        _defaultSize = (float)(spec.Size ?? 20);          // CanvasTextFormat's defaults: Segoe UI 20
        _defaultFamily = spec.Family ?? "Segoe UI";
        var baseFmt = new Fmt { Weight = spec.Weight, Italic = spec.Italic };
        _fmt = new Fmt[Text.Length];
        for (var i = 0; i < _fmt.Length; i++) _fmt[i] = baseFmt;
        _u16ToCp = new int[Text.Length + 1];
        var cps = new List<int>();
        var cp = 0;
        for (var i = 0; i < Text.Length; i++)
        {
            _u16ToCp[i] = cp;
            if (char.IsHighSurrogate(Text[i]) && i + 1 < Text.Length && char.IsLowSurrogate(Text[i + 1])) { cps.Add(i); _u16ToCp[++i] = cp; cp++; }
            else { cps.Add(i); cp++; }
        }
        _u16ToCp[Text.Length] = cp;
        cps.Add(Text.Length);
        _cpToU16 = cps.ToArray();
    }

    private int Cp(int u16) => _u16ToCp[Math.Clamp(u16, 0, Text.Length)];
    private int U16(int cp) => _cpToU16[Math.Clamp(cp, 0, _cpToU16.Length - 1)];

    // ---- formats ----

    private void Apply(int start, int length, Action<Fmt> change)
    {
        var s = Math.Clamp(start, 0, Text.Length);
        var e = Math.Clamp(start + Math.Max(0, length), s, Text.Length);
        Fmt? lastIn = null, lastOut = null;
        for (var i = s; i < e; i++)
        {
            if (!ReferenceEquals(_fmt[i], lastIn)) { lastIn = _fmt[i]; lastOut = lastIn.Clone(); change(lastOut); }
            _fmt[i] = lastOut!;
        }
        _tb = null;
    }

    public void SetFontWeight(int start, int length, int weight) => Apply(start, length, f => f.Weight = weight);
    public void SetItalic(int start, int length) => Apply(start, length, f => f.Italic = true);
    public void SetUnderline(int start, int length, bool on) => Apply(start, length, f => f.Underline = on);
    public void SetStrikethrough(int start, int length, bool on) => Apply(start, length, f => f.Strike = on);
    public void SetColor(int start, int length, Color color) => Apply(start, length, f => f.Color = color);
    public void SetFontFamily(int start, int length, string family) => Apply(start, length, f => f.Family = family);
    public void SetFontSize(int start, int length, double size) => Apply(start, length, f => f.Size = (float)size);
    public void SetCharacterSpacing(int start, int length, double leading, double trailing, double minimumAdvance) =>
        Apply(start, length, f => { f.Leading = (float)leading; f.Trailing = (float)trailing; f.MinAdvance = (float)minimumAdvance; });

    // ---- layout ----

    private RtkBlock Block() => Build(_builtColor);

    private RtkBlock Build(Color defaultColor)
    {
        if (_tb is not null && _builtColor.Equals(defaultColor)) return _tb;
        _builtColor = defaultColor;
        FontSetup.Ensure();
        _tb = Make(defaultColor);
        // atoms: a character whose advance must be at least MinAdvance gets the shortfall as extra letter spacing (measured, second pass)
        if (_extraSpacing is null && _fmt.Any(f => f.MinAdvance > 0))
        {
            _extraSpacing = new();
            for (var i = 0; i < _fmt.Length; i++)
            {
                if (_fmt[i].MinAdvance <= 0) continue;
                var c = Cp(i);
                var a = _tb.GetCaretInfo(new CaretPosition(c)).CaretXCoord;
                var b = _tb.GetCaretInfo(new CaretPosition(c + 1, true)).CaretXCoord;
                var adv = b - a;
                if (adv < _fmt[i].MinAdvance) _extraSpacing[c] = _fmt[i].MinAdvance - adv;
            }
            if (_extraSpacing.Count > 0) _tb = Make(defaultColor);
        }
        Place();
        return _tb;
    }

    private RtkBlock Make(Color defaultColor)
    {
        var wrap = _spec.Wrap ?? TextWrap.Wrap;
        var finiteW = RequestedWidth > 0 && RequestedWidth < 1e6;
        var tb = new RtkBlock
        {
            FontMapper = FontSetup.Mapper,
            MaxWidth = (wrap == TextWrap.Wrap || _spec.Trim == TextTrim.Character) && finiteW ? (float)RequestedWidth : null,
            Alignment = _spec.Align switch { TextAlign.Center => TextAlignment.Center, TextAlign.Right => TextAlignment.Right, _ => TextAlignment.Left },
        };
        if (_spec.Trim == TextTrim.Character)
        {
            tb.EllipsisEnabled = true;
            if (wrap == TextWrap.NoWrap) tb.MaxLines = 1;
            else if (RequestedHeight > 0 && RequestedHeight < 1e6) tb.MaxHeight = (float)RequestedHeight;
        }
        if (Text.Length == 0) { tb.AddText("", StyleFor(new Fmt { Weight = _spec.Weight, Italic = _spec.Italic }, defaultColor, 0)); return tb; }
        var runStart = 0;
        for (var i = 1; i <= Text.Length; i++)
        {
            var boundary = i == Text.Length || !_fmt[i].Same(_fmt[runStart]) || (_extraSpacing is { Count: > 0 } && (_extraSpacing.ContainsKey(Cp(i)) || _extraSpacing.ContainsKey(Cp(i - 1))));
            if (!boundary) continue;
            if (i < Text.Length && char.IsLowSurrogate(Text[i])) continue;
            var extra = _extraSpacing is not null && _extraSpacing.TryGetValue(Cp(runStart), out var x) ? x : 0;
            tb.AddText(Text.Substring(runStart, i - runStart), StyleFor(_fmt[runStart], defaultColor, extra));
            runStart = i;
        }
        return tb;
    }

    private RtkStyle StyleFor(Fmt f, Color defaultColor, float extraSpacing)
    {
        var c = f.Color ?? defaultColor;
        return new RtkStyle
        {
            FontFamily = f.Family ?? _defaultFamily,
            FontSize = f.Size ?? _defaultSize,
            FontWeight = f.Weight ?? 400,
            FontItalic = f.Italic ?? false,
            Underline = f.Underline ? UnderlineStyle.Solid : UnderlineStyle.None,
            StrikeThrough = f.Strike ? StrikeThroughStyle.Solid : StrikeThroughStyle.None,
            TextColor = new SKColor(c.R, c.G, c.B, c.A),
            LetterSpacing = f.Leading + f.Trailing + extraSpacing,
        };
    }

    // line geometry in layout coordinates (before the alignment offsets)
    private float Pitch => (float)(_spec.UniformPitch ?? 0);
    private float LineTop(int i) => Pitch > 0 ? i * Pitch : _tb!.Lines[i].YCoord;
    private float LineHeight(int i) => Pitch > 0 ? Pitch : _tb!.Lines[i].Height;
    private float LineBaseline(int i) => Pitch > 0 ? (float)(_spec.Baseline ?? Pitch * 0.75) : _tb!.Lines[i].BaseLine;
    private float ContentHeight => _tb!.Lines.Count == 0 ? 0 : LineTop(_tb.Lines.Count - 1) + LineHeight(_tb.Lines.Count - 1);

    private void Place()
    {
        var tb = _tb!;
        _ox = 0;
        if (tb.MaxWidth is null && RequestedWidth > 0 && RequestedWidth < 1e6)
            _ox = _spec.Align switch { TextAlign.Center => (float)(RequestedWidth - tb.MeasuredWidth) / 2, TextAlign.Right => (float)(RequestedWidth - tb.MeasuredWidth), _ => 0 };
        _oy = 0;
        if (RequestedHeight > 0 && RequestedHeight < 1e6)
            _oy = _spec.VAlign switch { TextVAlign.Center => (float)(RequestedHeight - ContentHeight) / 2, TextVAlign.Bottom => (float)(RequestedHeight - ContentHeight), _ => 0 };
    }

    public Rect LayoutBounds
    {
        get
        {
            var tb = Block();
            if (tb.Lines.Count == 0) return new Rect(_ox, _oy, 0, 0);
            var left = float.MaxValue; var right = float.MinValue;
            for (var i = 0; i < tb.Lines.Count; i++)
            {
                var l = tb.Lines[i];
                var x0 = tb.GetCaretInfo(new CaretPosition(l.Start)).CaretXCoord;
                left = Math.Min(left, x0); right = Math.Max(right, x0 + l.Width);
            }
            return new Rect(left + _ox, _oy, Math.Max(0, right - left), ContentHeight);
        }
    }

    public Rect DrawBounds => LayoutBounds;

    public int LineCount => Block().Lines.Count;

    public IReadOnlyList<TextLineInfo> Lines
    {
        get
        {
            var tb = Block();
            var list = new List<TextLineInfo>(tb.Lines.Count);
            for (var i = 0; i < tb.Lines.Count; i++)
            {
                var l = tb.Lines[i];
                var s = U16(l.Start); var e = Math.Min(Text.Length, U16(l.Start + l.Length));
                list.Add(new TextLineInfo(Math.Max(0, e - s), LineHeight(i), LineBaseline(i)));
            }
            return list;
        }
    }

    private float CaretX(int cp, bool alt = false) => _tb!.GetCaretInfo(new CaretPosition(cp, alt)).CaretXCoord;

    private int LineOf(int cp)
    {
        var tb = _tb!;
        for (var i = 0; i < tb.Lines.Count; i++) if (cp < tb.Lines[i].Start + tb.Lines[i].Length) return i;
        return Math.Max(0, tb.Lines.Count - 1);
    }

    public TextRegion[] CharacterRegions(int start, int length)
    {
        var tb = Block();
        int s = Cp(start), e = Cp(start + Math.Max(0, length));
        var list = new List<TextRegion>();
        for (var i = 0; i < tb.Lines.Count; i++)
        {
            var l = tb.Lines[i];
            int a = Math.Max(s, l.Start), b = Math.Min(e, l.Start + l.Length);
            if (a >= b) continue;
            var x1 = CaretX(a);
            var x2 = b >= l.Start + l.Length ? CaretX(l.Start) + l.Width : CaretX(b);
            if (x2 < x1) (x1, x2) = (x2, x1);
            var u = U16(a);
            list.Add(new TextRegion(u, U16(b) - u, new Rect(x1 + _ox, LineTop(i) + _oy, Math.Max(0, x2 - x1), LineHeight(i))));
        }
        return list.ToArray();
    }

    public Point CaretPosition(int index, bool trailing)
    {
        var tb = Block();
        if (tb.Lines.Count == 0) return new Point(_ox, _oy);
        var cp = Cp(index);
        if (trailing) cp = Math.Min(cp + 1, Cp(Text.Length));
        var ci = tb.GetCaretInfo(new CaretPosition(cp, trailing));
        var li = Math.Clamp(ci.LineIndex, 0, tb.Lines.Count - 1);
        return new Point(ci.CaretXCoord + _ox, LineTop(li) + _oy);
    }

    public bool HitTest(double x, double y, out TextRegion region) => HitTest(x, y, out region, out _);

    public bool HitTest(double x, double y, out TextRegion region, out bool trailing)
    {
        var tb = Block();
        region = default; trailing = false;
        if (tb.Lines.Count == 0 || Text.Length == 0) { region = new TextRegion(0, 0, new Rect(_ox, _oy, 0, LineCount > 0 ? LineHeight(0) : 0)); return false; }
        var lx = (float)x - _ox; var ly = (float)y - _oy;
        var li = 0;
        while (li < tb.Lines.Count - 1 && ly >= LineTop(li) + LineHeight(li)) li++;
        var l = tb.Lines[li];
        var lineEnd = Math.Min(l.Start + l.Length, Cp(Text.Length));
        var last = Math.Max(l.Start, lineEnd - 1);
        var hit = tb.HitTest(lx, l.YCoord + l.Height / 2);
        var k = Math.Clamp(hit.ClosestCodePointIndex, l.Start, last);
        if (k > l.Start && lx < CaretX(k)) k--;
        var x0 = CaretX(k); var x1 = k + 1 >= l.Start + l.Length ? CaretX(l.Start) + l.Width : CaretX(k + 1);
        if (x1 < x0) (x0, x1) = (x1, x0);
        trailing = lx > (x0 + x1) / 2;
        var u = U16(k);
        region = new TextRegion(u, Math.Max(1, U16(k + 1) - u), new Rect(x0 + _ox, LineTop(li) + _oy, Math.Max(0, x1 - x0), LineHeight(li)));
        var lineLeft = CaretX(l.Start);
        return ly >= 0 && ly < ContentHeight && lx >= lineLeft && lx <= lineLeft + l.Width;
    }

    /// <summary>Paint at (x, y) in the canvas' current coordinates, runs without their own colour in <paramref name="color"/>.</summary>
    public void Paint(SKCanvas canvas, float x, float y, Color color)
    {
        var tb = Build(color);
        canvas.Save();
        canvas.Translate(x + _ox, y + _oy);
        if (Pitch <= 0) tb.Paint(canvas);
        else
        {
            for (var i = 0; i < tb.Lines.Count; i++)
            {
                var l = tb.Lines[i];
                canvas.Save();
                canvas.Translate(0, LineTop(i) + LineBaseline(i) - (l.YCoord + l.BaseLine));
                canvas.ClipRect(new SKRect(-4 - 1e4f, l.YCoord, 1e4f, l.YCoord + l.Height));
                tb.Paint(canvas);
                canvas.Restore();
            }
        }
        canvas.Restore();
    }

    public void Dispose() => _tb = null;
}

/// <summary>Typefaces for RichTextKit: cached (uncached lookups cost ~2 ms each on Linux, draw spike) and resolved through fontconfig, where
/// Linux/Fonts.cs has registered the bundled Selawik as "Segoe UI".</summary>
internal static class FontSetup
{
    public static readonly CachingFontMapper Mapper = new();
    private static bool _done;

    public static void Ensure()
    {
        if (_done) return;
        _done = true;
        FontMapper.Default = Mapper;
    }

    internal sealed class CachingFontMapper : FontMapper
    {
        private readonly Dictionary<(string, int, bool), SKTypeface> _cache = new();

        public override SKTypeface TypefaceFromStyle(IStyle style, bool ignoreFontVariants)
        {
            var key = (style.FontFamily ?? "", style.FontWeight, style.FontItalic);
            lock (_cache)
            {
                if (_cache.TryGetValue(key, out var tf)) return tf;
                tf = Resolve(key.Item1, key.Item2, key.Item3);
                _cache[key] = tf;
                return tf;
            }
        }

        private static SKTypeface Resolve(string families, int weight, bool italic)
        {
            var style = new SKFontStyle(weight, (int)SKFontStyleWidth.Normal, italic ? SKFontStyleSlant.Italic : SKFontStyleSlant.Upright);
            // "Cascadia Mono, Consolas": the first family fontconfig really has (an alias counts)
            foreach (var f in families.Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries))
            {
                var tf = SKFontManager.Default.MatchFamily(f, style);
                if (tf is not null) return tf;
            }
            return SKTypeface.FromFamilyName(families.Split(',')[0].Trim(), style) ?? SKTypeface.Default;
        }
    }
}
