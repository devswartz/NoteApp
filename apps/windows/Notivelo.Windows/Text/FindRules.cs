using System.Globalization;

namespace Notivelo.Windows.Text;

/// <summary>Find in page (the Mac's PageFind.findAll): every match of a query in a box's text, ignoring case and accents, left to right and not overlapping.</summary>
public static class FindRules
{
    public static List<(int Start, int End)> Matches(string text, string query)
    {
        var res = new List<(int, int)>();
        if (string.IsNullOrEmpty(text) || string.IsNullOrEmpty(query)) return res;
        var cmp = CultureInfo.InvariantCulture.CompareInfo;
        const CompareOptions opts = CompareOptions.IgnoreCase | CompareOptions.IgnoreNonSpace | CompareOptions.IgnoreWidth;
        var from = 0;
        while (from < text.Length)
        {
            var at = cmp.IndexOf(text.AsSpan(from), query.AsSpan(), opts, out var len);
            if (at < 0 || len <= 0) break;
            res.Add((from + at, from + at + len));
            from += at + len;
        }
        return res;
    }
}

/// <summary>Import PDF… (the web's importPdf.ts and render.ts, Apple's PrintoutImport): the new page's title and each rendered page's picture size.</summary>
public static class PrintoutRules
{
    /// <summary>Picture pixels per page px (RENDER_SCALE).</summary>
    public const double RenderScale = 2;
    /// <summary>Longest side of a rendered page (MAX_SIDE).</summary>
    public const double MaxSide = 4096;
    /// <summary>A PNG bigger than this is stored as JPEG (PNG_LIMIT).</summary>
    public const int PngLimit = 1_536 * 1024;
    /// <summary>MAX_PRINTOUT_MB.</summary>
    public const int MaxMB = 25;

    /// <summary>"Form v2.final.pdf" → "Form v2.final" (titleFromFileName); "Untitled" when nothing is left.</summary>
    public static string TitleFrom(string name)
    {
        var dot = name.LastIndexOf('.');
        var t = (dot > 0 ? name[..dot] : name).Trim();
        return t.Length == 0 ? "Untitled" : t;
    }

    /// <summary>The picture's size for a page of <paramref name="pw"/> x <paramref name="ph"/> PDF points: page px are 96 per inch, the picture has
    /// <see cref="RenderScale"/> pixels per page px and at most <see cref="MaxSide"/> a side.</summary>
    public static (uint W, uint H) PixelSize(double pw, double ph)
    {
        var scale = 96.0 / 72.0 * RenderScale;
        var longest = Math.Max(pw, ph) * scale;
        if (longest > MaxSide) scale *= MaxSide / longest;
        return ((uint)Math.Max(Math.Round(pw * scale), 1), (uint)Math.Max(Math.Round(ph * scale), 1));
    }
}
