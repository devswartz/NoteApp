using System.Globalization;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Imaging;
using Microsoft.UI.Xaml.Printing;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Text;
using global::Windows.Storage.Streams;
using GP = global::Windows.Graphics.Printing;

namespace Notivelo.Windows.Views;

/// <summary>Print and Save as PDF. A page, a selection, a section or a notebook becomes a <see cref="PrintJob"/> (the web's printDoc.ts: a title block, the boxes in a flow
/// of rows, tasks as checklist lines, tables, images) that <see cref="PrintRender"/> draws on sheets; the sheets go to Windows' print dialog (which also offers Microsoft Print
/// to PDF) or into a PDF file saved through the save picker. A screen (the Tasks view) prints as it is laid out, as a picture cut into sheets.
/// Test hooks (offline test mode only, the print dialog can't be driven): <c>NOTIVELO_TEST_PRINT</c> = a path; the job is written there as a PDF, with its words in
/// <c>path.txt</c> (<see cref="PrintReadout"/> and the sheet count), instead of the dialog opening. A save picker uses <c>NOTIVELO_TEST_SAVE</c>.</summary>
internal static class PagePrint
{
    private static bool _busy;

    private static string? TestPath =>
        Environment.GetEnvironmentVariable("NOTIVELO_SOURCE") is { } s && s.Equals("offline", StringComparison.OrdinalIgnoreCase)
        && Environment.GetEnvironmentVariable("NOTIVELO_TEST_PRINT") is { Length: > 0 } p ? p : null;

    /// <summary>The sheet the user's region prints on (A4 where the metric system is used, else Letter), in points and in CSS px.</summary>
    private static (double Wpt, double Hpt, double Wpx, double Hpx) Paper()
    {
        var (w, h) = PdfWriter.PaperFor(RegionInfo.CurrentRegion.IsMetric);
        return (w, h, w * 96 / 72, h * 96 / 72);
    }

    private static async Task<List<PrintRender.SheetImage>?> RenderAsync(ShellHost host, PrintJob job)
    {
        var (_, _, w, h) = Paper();
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                var sheets = await PrintRender.RenderAsync(job, host.Source, w, h);
                if (sheets.Count == 0) { host.Toast("There is nothing to print yet", true); return null; }
                return sheets;
            }
            // the graphics device was lost (a driver reset, a remote session): the shared device is made again, so draw it once more
            catch (Exception e) when (attempt == 0 && Microsoft.Graphics.Canvas.CanvasDevice.GetSharedDevice().IsDeviceLost(e.HResult)) { }
            catch (Exception e) { host.Toast("Couldn't prepare the pages. " + e.Message, true); return null; }
        }
    }

    private static byte[] Pdf(PrintJob job, List<PrintRender.SheetImage> sheets)
    {
        var (wpt, hpt, _, _) = Paper();
        return PdfWriter.Build(job.Name, sheets.Select(s => new PdfSheet(s.Jpeg, s.PixelWidth, s.PixelHeight)).ToList(), wpt, hpt);
    }

    /// <summary>The job as a PDF file: a real text PDF (selectable, searchable; the job as HTML printed by WebView2) when it can be made, else the picture PDF of the sheets
    /// (jobs with handwriting, no WebView2 runtime). Engine says which: "text" or "image".</summary>
    private static async Task<(byte[] Bytes, string Engine)?> PdfBytesAsync(ShellHost host, PrintJob job)
    {
        // the offline test mode keeps the quick picture PDF unless a test asks for the text one (a cold WebView2 takes seconds): NOTIVELO_TEST_TEXTPDF=1
        var textAllowed = Environment.GetEnvironmentVariable("NOTIVELO_SOURCE") is not { } src || !src.Equals("offline", StringComparison.OrdinalIgnoreCase)
            || Environment.GetEnvironmentVariable("NOTIVELO_TEST_TEXTPDF") == "1";
        if (textAllowed && await TextPdf.BuildAsync(host, job, RegionInfo.CurrentRegion.IsMetric) is { } text) return (text, "text");
        if (await RenderAsync(host, job) is not { } sheets) return null;
        return (Pdf(job, sheets), "image");
    }

    /// <summary>Print a job through Windows' print dialog (or, under the test hook, write it to the test file).</summary>
    public static async Task PrintAsync(ShellHost host, PrintJob job)
    {
        if (_busy) return;
        _busy = true;
        GP.PrintManager? pm = null;
        global::Windows.Foundation.TypedEventHandler<GP.PrintManager, GP.PrintTaskRequestedEventArgs>? requested = null;
        try
        {
            if (TestPath is null && await TextPdf.ShowPrintDialogAsync(host, job)) return;   // left20: real text through the system dialog (Save as PDF keeps selectable text); pictures only when that fails or the page has handwriting
            if (await RenderAsync(host, job) is not { } sheets) return;
            if (TestPath is { } path)
            {
                var made = Environment.GetEnvironmentVariable("NOTIVELO_TEST_TEXTPDF") == "1" ? await PdfBytesAsync(host, job) : null;   // the PDF that Export makes (text when WebView2 can), only when a test asks
                await File.WriteAllBytesAsync(path, made?.Bytes ?? Pdf(job, sheets));
                await File.WriteAllTextAsync(path + ".txt", PrintReadout.Of(job) + "sheets=" + sheets.Count + "\nengine=" + (made?.Engine ?? "image") + "\n");
                host.Toast("Printed " + sheets.Count + (sheets.Count == 1 ? " sheet" : " sheets") + " to a test file");
                return;
            }
            if (MainWindow.Instance is not { } win) return;
            var hwnd = WinRT.Interop.WindowNative.GetWindowHandle(win);
            var images = new List<BitmapImage>();
            foreach (var s in sheets)
            {
                using var ms = new InMemoryRandomAccessStream();
                using (var w = new DataWriter(ms)) { w.WriteBytes(s.Jpeg); await w.StoreAsync(); w.DetachStream(); }
                ms.Seek(0);
                var bi = new BitmapImage();
                await bi.SetSourceAsync(ms);
                images.Add(bi);
            }

            var doc = new PrintDocument();
            var pages = new List<UIElement>();
            void Build(double pw, double ph)
            {
                pages.Clear();
                foreach (var bi in images)
                    pages.Add(new Grid { Width = pw, Height = ph, Background = new SolidColorBrush(global::Windows.UI.Color.FromArgb(255, 255, 255, 255)), Children = { new Image { Source = bi, Stretch = Stretch.Uniform, Width = pw, Height = ph } } });
            }
            doc.Paginate += (_, e) =>
            {
                var d = e.PrintTaskOptions.GetPageDescription(0);
                Build(d.ImageableRect.Width, d.ImageableRect.Height);
                doc.SetPreviewPageCount(pages.Count, PreviewPageCountType.Final);
            };
            doc.GetPreviewPage += (_, e) => doc.SetPreviewPage(e.PageNumber, pages[Math.Clamp(e.PageNumber - 1, 0, pages.Count - 1)]);
            doc.AddPages += (_, _) => { foreach (var p in pages) doc.AddPage(p); doc.AddPagesComplete(); };

            pm = GP.PrintManagerInterop.GetForWindow(hwnd);
            var name = PrintRules.JobName(job.Name);
            requested = (_, a) => a.Request.CreatePrintTask(name, r => r.SetSource(doc.DocumentSource));
            pm.PrintTaskRequested += requested;
            await GP.PrintManagerInterop.ShowPrintUIForWindowAsync(hwnd);
        }
        catch (Exception e) { host.Toast("Couldn't open printing. " + e.Message, true); }
        finally
        {
            if (pm is not null && requested is not null) pm.PrintTaskRequested -= requested;
            _busy = false;
        }
    }

    /// <summary>Save a job as a PDF file through the save picker (<c>NOTIVELO_TEST_SAVE</c> in the test mode).</summary>
    public static async Task ExportPdfAsync(ShellHost host, PrintJob job)
    {
        if (_busy) return;
        _busy = true;
        try
        {
            if (await PdfBytesAsync(host, job) is not { } made) return;
            var name = PrintRules.JobName(job.Name) + ".pdf";
            if (await MediaPicker.SaveAsync(name, made.Bytes)) host.Toast("Exported " + name);
        }
        catch (Exception e) { host.Toast("Couldn't export the PDF. " + e.Message, true); }
        finally { _busy = false; }
    }

    // ---- a screen as it is laid out (the Tasks view) ----

    /// <summary>Print the screen: its content is drawn to a bitmap (as laid out, in its own colours), scaled to the paper's width and cut into sheets for Windows' print dialog.
    /// Under the test hook only the words are written (<c>path.txt</c>: the view's name and how many sheets it takes).</summary>
    public static async Task ShowViewAsync(ShellHost host, FrameworkElement content, string title, Brush paper)
    {
        if (_busy) return;
        _busy = true;
        GP.PrintManager? pm = null;
        global::Windows.Foundation.TypedEventHandler<GP.PrintManager, GP.PrintTaskRequestedEventArgs>? requested = null;
        try
        {
            if (MainWindow.Instance is not { } win) return;
            var hwnd = WinRT.Interop.WindowNative.GetWindowHandle(win);
            double cw = content.ActualWidth, ch = content.ActualHeight;
            if (cw <= 0 || ch <= 0) { host.Toast("There is nothing to print yet", true); return; }
            if (TestPath is { } path)
            {
                var (_, _, pxw, pxh) = Paper();
                var (_, n) = PrintRules.Layout(cw, ch, pxw - 2 * PrintRender.SideMargin, pxh - PrintRender.TopMargin - PrintRender.BottomMargin);
                await File.WriteAllTextAsync(path + ".txt", "job=" + title + ";view=1\nsheets=" + n + "\n");
                host.Toast("Printed " + n + (n == 1 ? " sheet" : " sheets") + " to a test file");
                return;
            }
            var bitmap = new RenderTargetBitmap();
            await bitmap.RenderAsync(content);

            var doc = new PrintDocument();
            var sheets = new List<UIElement>();
            void Build(double pw, double ph)
            {
                sheets.Clear();
                var (scale, count) = PrintRules.Layout(cw, ch, pw, ph);
                for (var i = 0; i < count; i++)
                {
                    var sheet = new Grid { Width = pw, Height = ph, Background = paper, Clip = new RectangleGeometry { Rect = new global::Windows.Foundation.Rect(0, 0, pw, ph) } };
                    sheet.Children.Add(new Image
                    {
                        Source = bitmap, Stretch = Stretch.Fill, Width = cw * scale, Height = ch * scale,
                        HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(0, -i * ph, 0, 0),
                    });
                    sheets.Add(sheet);
                }
            }
            doc.Paginate += (_, e) =>
            {
                var d = e.PrintTaskOptions.GetPageDescription(0);
                Build(d.ImageableRect.Width, d.ImageableRect.Height);
                doc.SetPreviewPageCount(sheets.Count, PreviewPageCountType.Final);
            };
            doc.GetPreviewPage += (_, e) => doc.SetPreviewPage(e.PageNumber, sheets[Math.Clamp(e.PageNumber - 1, 0, sheets.Count - 1)]);
            doc.AddPages += (_, _) => { foreach (var s in sheets) doc.AddPage(s); doc.AddPagesComplete(); };

            pm = GP.PrintManagerInterop.GetForWindow(hwnd);
            var job = PrintRules.JobName(title);
            requested = (_, a) => a.Request.CreatePrintTask(job, r => r.SetSource(doc.DocumentSource));
            pm.PrintTaskRequested += requested;
            await GP.PrintManagerInterop.ShowPrintUIForWindowAsync(hwnd);
        }
        catch (Exception e) { host.Toast("Couldn't open printing. " + e.Message, true); }
        finally
        {
            if (pm is not null && requested is not null) pm.PrintTaskRequested -= requested;
            _busy = false;
        }
    }
}
