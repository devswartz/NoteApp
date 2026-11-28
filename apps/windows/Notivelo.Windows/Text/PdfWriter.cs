using System.Globalization;
using System.Text;

namespace Notivelo.Windows.Text;

/// <summary>One sheet of a PDF: a JPEG picture of the page (its pixel size) laid over the whole sheet.</summary>
public sealed record PdfSheet(byte[] Jpeg, int PixelWidth, int PixelHeight);

/// <summary>A PDF file made of page pictures: each sheet is one JPEG (DCTDecode) drawn over a page of the given size in points. No fonts, no dependencies; the file is
/// what Export PDF saves and what the print test hook writes. (The pages hold pictures, not selectable text.)</summary>
public static class PdfWriter
{
    /// <summary>The page sizes in points: A4 and US Letter.</summary>
    public const double A4Width = 595.28, A4Height = 841.89, LetterWidth = 612, LetterHeight = 792;

    public static byte[] Build(string title, IReadOnlyList<PdfSheet> sheets, double pageWidth, double pageHeight)
    {
        var inv = CultureInfo.InvariantCulture;
        using var ms = new MemoryStream();
        var offsets = new List<long>();
        void Raw(string s) { var b = Encoding.Latin1.GetBytes(s); ms.Write(b, 0, b.Length); }
        void Begin(int n) { offsets.Add(ms.Position); Raw($"{n} 0 obj\n"); }
        // objects: 1 catalog, 2 pages, 3 info, then per sheet: page, contents, image
        Raw("%PDF-1.4\n%âãÏÓ\n");
        Begin(1); Raw("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
        var kids = string.Join(" ", Enumerable.Range(0, sheets.Count).Select(i => $"{4 + i * 3} 0 R"));
        Begin(2); Raw($"<< /Type /Pages /Kids [{kids}] /Count {sheets.Count} >>\nendobj\n");
        Begin(3); Raw($"<< /Title <{Utf16Hex(title)}> /Producer <{Utf16Hex("Notivelo")}> >>\nendobj\n");
        for (var i = 0; i < sheets.Count; i++)
        {
            var page = 4 + i * 3;
            var w = pageWidth.ToString("0.##", inv); var h = pageHeight.ToString("0.##", inv);
            Begin(page); Raw($"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w} {h}] /Resources << /XObject << /Im0 {page + 2} 0 R >> >> /Contents {page + 1} 0 R >>\nendobj\n");
            var content = $"q {w} 0 0 {h} 0 0 cm /Im0 Do Q";
            Begin(page + 1); Raw($"<< /Length {content.Length} >>\nstream\n{content}\nendstream\nendobj\n");
            var s = sheets[i];
            Begin(page + 2);
            Raw($"<< /Type /XObject /Subtype /Image /Width {s.PixelWidth} /Height {s.PixelHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {s.Jpeg.Length} >>\nstream\n");
            ms.Write(s.Jpeg, 0, s.Jpeg.Length);
            Raw("\nendstream\nendobj\n");
        }
        var xref = ms.Position;
        Raw($"xref\n0 {offsets.Count + 1}\n0000000000 65535 f \n");
        foreach (var o in offsets) Raw(o.ToString("D10", inv) + " 00000 n \n");
        Raw($"trailer\n<< /Size {offsets.Count + 1} /Root 1 0 R /Info 3 0 R >>\nstartxref\n{xref}\n%%EOF\n");
        return ms.ToArray();
    }

    /// <summary>A PDF text string: UTF-16BE with a byte order mark, as hex.</summary>
    private static string Utf16Hex(string s) => "FEFF" + Convert.ToHexString(Encoding.BigEndianUnicode.GetBytes(s ?? ""));

    /// <summary>The sheet the user's region prints on: A4 where the metric system is used, else Letter (width, height in points).</summary>
    public static (double W, double H) PaperFor(bool metric) => metric ? (A4Width, A4Height) : (LetterWidth, LetterHeight);
}
