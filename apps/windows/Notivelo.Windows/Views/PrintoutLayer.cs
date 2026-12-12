using Microsoft.Graphics.Canvas;
using Microsoft.Graphics.Canvas.Text;
using Microsoft.Graphics.Canvas.UI.Xaml;
using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Windows.Foundation;
using Windows.Storage.Streams;

namespace Notivelo.Windows.Views;

/// <summary>PDF printouts on the page canvas (docs/design/pdf-printout.md; the web's PrintoutLayer.tsx, Apple's PrintoutLayer.swift): each printed page of a PDF is
/// its picture (<c>src</c>, rendered once when the PDF was inserted) on a white sheet at its canvas rectangle, under the text boxes and the ink, with a chip above each
/// printout's first page naming the original ("📄 Lease.pdf  Printout · 3 pages"; a click opens the PDF). The sheets never take the pointer: a click starts a text
/// box and the pen draws over them, as on the web. Pictures load as their sheets come near the visible part of the page (<see cref="MediaCache"/> keeps them).</summary>
internal sealed class PrintoutLayer
{
    /// <summary>Room above a printout's first page for its chip (the web's PRINTOUT_HEADER_H).</summary>
    public const double HeaderH = 32;

    private readonly Canvas _surface;
    private readonly INotesSource _source;
    private readonly Func<string, Brush> B;
    private readonly ShellHost? _host;
    private IReadOnlyList<PrintoutPage> _pages = Array.Empty<PrintoutPage>();
    private readonly Dictionary<string, (Border Sheet, CanvasControl Pic)> _sheets = new();
    private readonly List<UIElement> _chips = new();
    private (double Top, double Bottom)? _visible;

    public PrintoutLayer(Canvas surface, INotesSource source, Func<string, Brush> brush, ShellHost? host)
    {
        _surface = surface; _source = source; B = brush; _host = host;
    }

    /// <summary>The bottom of the lowest sheet (page px), 0 without printouts: the canvas is at least this tall.</summary>
    public double Bottom => _pages.Count == 0 ? 0 : _pages.Max(p => p.Y + p.H);

    public int Count => _pages.Count;

    /// <summary>Show these pages (sheets for new pages are made, those of removed ones go).</summary>
    public void Set(IReadOnlyList<PrintoutPage> next)
    {
        if (next.SequenceEqual(_pages)) return;
        _pages = next;
        foreach (var (_, s) in _sheets) _surface.Children.Remove(s.Sheet);
        _sheets.Clear();
        foreach (var c in _chips) _surface.Children.Remove(c);
        _chips.Clear();
        foreach (var p in next)
        {
            var pic = new CanvasControl { IsHitTestVisible = false };
            var page = p;
            pic.Draw += (s, e) =>
            {
                if (MediaCache.Peek(page.Src)?.Bitmap is { } bmp)
                    e.DrawingSession.DrawImage(bmp, new Rect(0, 0, s.ActualWidth, s.ActualHeight), bmp.Bounds);
            };
            // a page is paper: white in every theme, with a hairline edge and a soft shadow (printout.css)
            var sheet = new Border
            {
                Width = Math.Max(1, p.W), Height = Math.Max(1, p.H), Background = new SolidColorBrush(Colors.White), BorderBrush = B("Border"), BorderThickness = new Thickness(1),
                IsHitTestVisible = false, Child = pic,
            };
            AutomationProperties.SetName(sheet, $"{p.Name}, page {p.Page}");
            Canvas.SetLeft(sheet, p.X); Canvas.SetTop(sheet, p.Y);
            Canvas.SetZIndex(sheet, -2);
            _surface.Children.Add(sheet);
            _sheets[p.Id] = (sheet, pic);
        }
        foreach (var set in next.GroupBy(p => p.Set))
        {
            var first = set.OrderBy(p => p.Page).First();
            var chip = Chip(first, set.Count());
            Canvas.SetLeft(chip, first.X); Canvas.SetTop(chip, Math.Max(0, first.Y - HeaderH));
            Canvas.SetZIndex(chip, -2);
            _surface.Children.Add(chip);
            _chips.Add(chip);
        }
        if (_visible is { } v) Load(v.Top, v.Bottom);
    }

    /// <summary>"📄 Lease.pdf  Printout · 3 pages of 5": a click opens the original PDF.</summary>
    private FrameworkElement Chip(PrintoutPage first, int shown)
    {
        var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6, VerticalAlignment = VerticalAlignment.Center };
        sp.Children.Add(new Icon("file-text", 14, B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center });
        sp.Children.Add(Ui.Text(first.Name, 12.5, B("Text"), 500).With(t => { t.MaxWidth = 420; t.VerticalAlignment = VerticalAlignment.Center; }));
        var meta = (shown == 1 ? L10n.PrintoutOne : L10n.PrintoutPages(shown)) + (first.Pages > shown ? L10n.PrintoutOf(first.Pages) : "");
        sp.Children.Add(Ui.Text(meta, 12.5, B("TextMuted")).With(t => t.VerticalAlignment = VerticalAlignment.Center));
        var b = new Button
        {
            Style = Ui.Style("GhostButtonStyle"), Height = 26, Padding = new Thickness(8, 0, 10, 0), CornerRadius = new CornerRadius(13), BorderBrush = B("Border"),
            BorderThickness = new Thickness(1), Background = B("Bg"), Content = sp,
        };
        AutomationProperties.SetAutomationId(b, "printout-chip-" + first.Set);
        AutomationProperties.SetName(b, $"{first.Name}, printout, {shown} page{(shown == 1 ? "" : "s")}. Opens the original.");
        ToolTipService.SetToolTip(b, L10n.PrintoutOpen(first.Name));
        b.Click += async (_, _) =>
        {
            var r = await _source.DownloadFile(first.File);
            if (!r.Ok || r.Value is null) { _host?.Toast(r.Error ?? L10n.PrintoutOpenFailed, true); return; }
            try { await MediaPicker.OpenAsync(first.Name, r.Value.Bytes); }
            catch (Exception e) { _host?.Toast(L10n.PrintoutOpenFailed + " " + e.Message, true); }
        };
        return b;
    }

    /// <summary>Load the pictures of the sheets near the visible part of the canvas (<paramref name="top"/> to <paramref name="bottom"/>, page px), one screen
    /// above and below too.</summary>
    public void Load(double top, double bottom)
    {
        _visible = (top, bottom);
        var h = Math.Max(200, bottom - top);
        foreach (var p in _pages)
        {
            if (p.Y + p.H < top - h || p.Y > bottom + h || p.Src.Length == 0) continue;
            if (!_sheets.TryGetValue(p.Id, out var s)) continue;
            var e = MediaCache.Request(_source, p.Src, () => s.Pic.Invalidate());
            if (e.Bitmap is not null) s.Pic.Invalidate();
        }
    }

    /// <summary>The offline sample's printed pages: a page of a form, drawn once with Win2D as a PNG (the sample source serves it as an upload).</summary>
    internal static async Task<byte[]> SamplePagePng(int page)
    {
        var dev = CanvasDevice.GetSharedDevice();
        using var rt = new CanvasRenderTarget(dev, 595, 842, 96);
        using (var ds = rt.CreateDrawingSession())
        {
            ds.Clear(Colors.White);
            var ink = global::Windows.UI.Color.FromArgb(255, 30, 41, 59);
            var faint = global::Windows.UI.Color.FromArgb(255, 148, 163, 184);
            using var h1 = new CanvasTextFormat { FontSize = 26, FontWeight = Microsoft.UI.Text.FontWeights.Bold, FontFamily = "Segoe UI" };
            using var body = new CanvasTextFormat { FontSize = 13, FontFamily = "Segoe UI" };
            ds.DrawText(page == 1 ? "Rental agreement" : "Signatures", 56, 60, ink, h1);
            ds.DrawText($"Page {page} of 2", 470, 70, faint, body);
            var y = 130f;
            for (var i = 0; i < (page == 1 ? 14 : 6); i++, y += 34)
            {
                ds.DrawText(i % 4 == 0 ? $"{i / 4 + 1}. Terms" : "", 56, y - 22, ink, body);
                ds.DrawLine(56, y, 539, y, faint, 1);
            }
            if (page == 2)
                foreach (var (label, at) in new[] { ("Tenant", 520f), ("Landlord", 640f) })
                {
                    ds.DrawText(label, 56, at - 22, ink, body);
                    ds.DrawLine(56, at + 30, 330, at + 30, ink, 1);
                }
        }
        using var ms = new InMemoryRandomAccessStream();
        await rt.SaveAsync(ms, CanvasBitmapFileFormat.Png);
        var bytes = new byte[ms.Size];
        using var reader = new DataReader(ms.GetInputStreamAt(0));
        await reader.LoadAsync((uint)ms.Size);
        reader.ReadBytes(bytes);
        return bytes;
    }
}
