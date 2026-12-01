using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

/// <summary>A real text PDF (PARITY 126 / 127, left17): the job as HTML (<see cref="PrintHtmlDoc"/>) loaded into a tiny WebView2 and printed to a PDF with
/// <c>CoreWebView2.PrintToPdfAsync</c>, so the text is selectable and searchable and laid out like the page. No PDF writer of our own. Returns null when it can't be
/// done (a job with handwriting, no WebView2 runtime, a failed print): the caller then falls back to the picture PDF. The WebView2 is created for the one job and closed.</summary>
internal static class TextPdf
{
    /// <summary>The paper in inches (A4 or Letter) and the web's @page margins (16 mm sides and top, 18 mm bottom).</summary>
    private static (double W, double H) PaperInches(bool metric) => metric ? (595.28 / 72, 841.89 / 72) : (612.0 / 72, 792.0 / 72);

    public static async Task<byte[]?> BuildAsync(ShellHost host, PrintJob job, bool metric)
    {
        if (PrintHtmlDoc.NeedsPictures(job)) return null;
        string? htmlPath = null, pdfPath = null;
        WebView2? view = null; Panel? panel = null;
        try
        {
            var uris = await PrintRender.ImageDataUrisAsync(job, host.Source);
            var html = PrintHtmlDoc.Build(job, src => uris.TryGetValue(src, out var u) ? u : null);
            var id = Guid.NewGuid().ToString("N");
            htmlPath = Path.Combine(Path.GetTempPath(), "notivelo-print-" + id + ".html");
            pdfPath = Path.Combine(Path.GetTempPath(), "notivelo-print-" + id + ".pdf");
            await File.WriteAllTextAsync(htmlPath, html, new System.Text.UTF8Encoding(false));

            // the overlay layer is collapsed while nothing is open, so the view sits in the panel that holds it (the window's root)
            if (host.Overlay.Parent is not Panel root) return null;
            panel = root;
            // the view's profile folder: next to the app's other local data (set before the first WebView2 of the process is made)
            if (Environment.GetEnvironmentVariable("WEBVIEW2_USER_DATA_FOLDER") is null) Environment.SetEnvironmentVariable("WEBVIEW2_USER_DATA_FOLDER", Path.Combine(Notivelo.Windows.Data.AppSettings.Folder, "WebView2"));
            view = new WebView2 { Width = 2, Height = 2, HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Top, IsHitTestVisible = false, Opacity = 0.01 };
            panel.Children.Add(view);
            await view.EnsureCoreWebView2Async().AsTask().WaitAsync(TimeSpan.FromSeconds(30));
            var core = view.CoreWebView2;
            var loaded = new TaskCompletionSource<bool>();
            core.NavigationCompleted += (_, e) => loaded.TrySetResult(e.IsSuccess);
            core.Navigate(new Uri(htmlPath).AbsoluteUri);
            if (!await loaded.Task.WaitAsync(TimeSpan.FromSeconds(30))) return null;

            var (w, h) = PaperInches(metric);
            var settings = core.Environment.CreatePrintSettings();
            settings.PageWidth = w; settings.PageHeight = h;
            settings.MarginLeft = settings.MarginRight = 16 / 25.4; settings.MarginTop = 16 / 25.4; settings.MarginBottom = 18 / 25.4;
            settings.ShouldPrintBackgrounds = true;
            settings.ShouldPrintHeaderAndFooter = false;
            if (!await core.PrintToPdfAsync(pdfPath, settings).AsTask().WaitAsync(TimeSpan.FromSeconds(60))) return null;
            var bytes = await File.ReadAllBytesAsync(pdfPath);
            return bytes.Length > 200 ? bytes : null;
        }
        catch (Exception e)
        {
            BoxTextView.Log("text pdf", e);
            return null;
        }
        finally
        {
            try { if (view is not null) { panel?.Children.Remove(view); view.Close(); } } catch (Exception) { }
            foreach (var f in new[] { htmlPath, pdfPath }) try { if (f is not null) File.Delete(f); } catch (Exception) { }
        }
    }
}
