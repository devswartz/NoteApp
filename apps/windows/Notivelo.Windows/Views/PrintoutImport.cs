using System.Runtime.InteropServices.WindowsRuntime;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Windows.Data.Pdf;
using Windows.Graphics.Imaging;
using Windows.Storage.Streams;

namespace Notivelo.Windows.Views;

/// <summary>Import PDF… (the page and section menus; the web's importPdfAsPage, Apple's PrintoutImport.swift): pick a PDF, make a new page for it in the section, titled
/// after the file, open it, and put the PDF on it as a printout: each page rendered once to a picture (2 picture pixels per page px, at most 4096 px a side, PNG, or JPEG
/// when the PNG is over 1.5 MB), the original and the pictures uploaded, then one core LivePage.insert_printout once the page is open and in sync.</summary>
internal static class PrintoutImport
{
    private const int MaxMB = PrintoutRules.MaxMB;

    /// <summary>One rendered page: its picture and its size as displayed (PDF points, rotation applied).</summary>
    internal sealed record Sheet(byte[] Data, string Ext, double Pw, double Ph);

    private sealed class Problem : Exception { public Problem(string m) : base(m) { } }

    public static string TitleFrom(string name) => PrintoutRules.TitleFrom(name);

    private static bool IsPdf(PickedFile f, byte[] data) =>
        f.Name.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase) || (data.Length >= 4 && data[0] == '%' && data[1] == 'P' && data[2] == 'D' && data[3] == 'F');

    /// <summary>Import PDF… into <paramref name="sectionId"/> (the open page's section, or the section whose menu it is).</summary>
    public static async void ImportAsPage(ShellHost h, string? sectionId)
    {
        var s = h.Source;
        if (sectionId is null) { h.Toast("Create a notebook first"); return; }
        if (!s.CanEditTree) { h.Toast("You can only view this workspace."); return; }
        PickedFile? file;
        try { file = await MediaPicker.PickPdfAsync(); }
        catch (Exception) { file = null; }
        if (file is null) return;
        if (file.Size > MaxMB * 1024L * 1024L) { h.Toast($"“{file.Name}” is larger than {MaxMB} MB", true); return; }
        byte[] data;
        try { data = await file.Read(); }
        catch (Exception) { h.Toast("This file could not be read as a PDF.", true); return; }
        if (data.LongLength > MaxMB * 1024L * 1024L) { h.Toast($"“{file.Name}” is larger than {MaxMB} MB", true); return; }
        if (!IsPdf(file, data)) { h.Toast("This file could not be read as a PDF.", true); return; }

        h.Toast($"Reading {file.Name}…");
        List<Sheet> sheets; int total;
        try { (sheets, total) = await Render(data, file.Name, s.MaxPrintoutPages); }
        catch (Problem p) { h.Toast(p.Message, true); return; }
        catch (Exception) { h.Toast("This file could not be read as a PDF.", true); return; }

        var made = await s.CreatePage(sectionId, TitleFrom(file.Name));
        if (!made.Ok || made.Id is not { } pageId) { h.Toast(made.Error ?? "Couldn't create the page", true); return; }
        h.OpenPage(pageId);

        // the original, then each page's picture (named "<file> p<n>.<ext>")
        h.Toast($"Uploading {file.Name}…");
        var original = await s.UploadFile(pageId, file.Name, data);
        if (!original.Ok) { h.Toast(original.Error ?? "Couldn't upload the file", true); return; }
        var uploaded = new List<PrintoutSheetIn>();
        var title = TitleFrom(file.Name);
        for (var i = 0; i < sheets.Count; i++)
        {
            var sh = sheets[i];
            var up = await s.UploadFile(pageId, $"{title} p{i + 1}.{sh.Ext}", sh.Data);
            if (!up.Ok) { h.Toast(up.Error ?? "Couldn't upload the file", true); return; }
            uploaded.Add(new PrintoutSheetIn(up.Value!.Url, sh.Pw, sh.Ph));
            h.Toast($"Uploading {file.Name}: page {i + 1} of {sheets.Count}…");
        }

        // on it goes once the page is open and in sync (it was opened above; a slow connection may take a moment)
        var waited = 0;
        while (!s.CanInsertPrintout(pageId) && waited < 60_000) { await Task.Delay(250); waited += 250; }
        if (!s.CanInsertPrintout(pageId)) { h.Toast("Open the page again to insert the PDF", true); return; }
        var more = total > sheets.Count ? $" (the first {sheets.Count} of {total} pages)" : "";
        var err = await s.InsertPrintout(pageId, original.Value!.Url, file.Name, uploaded, 0);
        h.Toast(err ?? $"Inserted {file.Name} as a printout{more}", err is not null);
    }

    // ---- rendering (Windows.Data.Pdf) ----

    /// <summary>Every page (up to <paramref name="limit"/>) as a picture, and how many pages the PDF has.</summary>
    internal static async Task<(List<Sheet> Sheets, int Total)> Render(byte[] data, string name, int limit)
    {
        using var input = new InMemoryRandomAccessStream();
        await input.WriteAsync(data.AsBuffer());
        input.Seek(0);
        PdfDocument doc;
        try { doc = await PdfDocument.LoadFromStreamAsync(input); }
        catch (Exception e) when (e.HResult == unchecked((int)0x8007052B)) { throw new Problem("This PDF is password-protected. Remove the password, then insert it again."); }
        catch (Exception) { throw new Problem("This file could not be read as a PDF."); }
        var total = (int)doc.PageCount;
        if (total == 0) throw new Problem($"“{name}” has no pages");
        var sheets = new List<Sheet>();
        for (var i = 0; i < Math.Min(total, Math.Max(limit, 1)); i++)
        {
            using var page = doc.GetPage((uint)i);
            if (await RenderPage(page) is { } sheet) sheets.Add(sheet);
        }
        if (sheets.Count == 0) throw new Problem("This file could not be read as a PDF.");
        return (sheets, total);
    }

    /// <summary>One page on white, as PNG (JPEG at 85 % when the PNG would be big).</summary>
    private static async Task<Sheet?> RenderPage(PdfPage page)
    {
        // Size is in DIPs (96 per inch) with the page's rotation and crop box applied; the printout keeps PDF points (72 per inch)
        var pw = Math.Round(page.Size.Width * 72.0 / 96.0 * 100) / 100;
        var ph = Math.Round(page.Size.Height * 72.0 / 96.0 * 100) / 100;
        if (pw <= 0 || ph <= 0) return null;
        var (w, h) = PrintoutRules.PixelSize(pw, ph);
        using var png = new InMemoryRandomAccessStream();
        await page.RenderToStreamAsync(png, new PdfPageRenderOptions { DestinationWidth = w, DestinationHeight = h, BackgroundColor = Microsoft.UI.Colors.White });
        var bytes = await ReadAll(png);
        if (bytes.Length <= PrintoutRules.PngLimit) return new Sheet(bytes, "png", pw, ph);
        png.Seek(0);
        var decoder = await BitmapDecoder.CreateAsync(png);
        using var bitmap = await decoder.GetSoftwareBitmapAsync(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Ignore);
        using var jpg = new InMemoryRandomAccessStream();
        var quality = new BitmapPropertySet { { "ImageQuality", new BitmapTypedValue(0.85f, global::Windows.Foundation.PropertyType.Single) } };
        var encoder = await BitmapEncoder.CreateAsync(BitmapEncoder.JpegEncoderId, jpg, quality);
        encoder.SetSoftwareBitmap(bitmap);
        await encoder.FlushAsync();
        return new Sheet(await ReadAll(jpg), "jpg", pw, ph);
    }

    private static async Task<byte[]> ReadAll(IRandomAccessStream stream)
    {
        stream.Seek(0);
        var buf = new byte[stream.Size];
        await stream.ReadAsync(buf.AsBuffer(), (uint)stream.Size, InputStreamOptions.None);
        return buf;
    }
}
