using System.Text.Json;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Controls.Primitives;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Text;
using Windows.Foundation;
using VirtualKey = Windows.System.VirtualKey;

namespace Notivelo.Windows.Controls;

/// <summary>Images phase B, the box's side (docs/design/images.md, "Phase B, as built"; the page's side is PageView.PictureBoxes.cs). A press on a
/// picture of the box's own text still selects it; moved more than <see cref="PictureDragSlop"/> px it becomes a drag of the picture, which the page
/// runs (the picture box moves, or the insertion line follows the pointer) and drops with one MoveImage. Esc cancels it. With a picture selected the
/// image bar offers Float on page (a picture in the text) or Put back in text (a picture box); Escape selects the picture's box, and Delete in a picture
/// box removes the box with it.</summary>
internal sealed partial class BoxTextView
{
    /// <summary>Page px a press on a picture moves before it is a drag (docs/design/images.md).</summary>
    public const double PictureDragSlop = 4;

    private sealed class PictureDrag
    {
        public int Line;
        public Point Start;
        /// <summary>The press in window coordinates: the slop is measured there, since the box can shift under a still pointer as it takes the focus.</summary>
        public Point WinStart;
        public Rect Pic;
        public bool Moving;
    }

    private PictureDrag? _pd;
    private bool _pdHooked;

    /// <summary>After a plain left press that selected a picture (OnPointerPressed): ready for a drag. Only a picture of the box's own text (not in a
    /// list, a quote, a callout or a task's notes: MoveImage moves top-level blocks).</summary>
    private void ArmPictureDrag(Deco? media, Point p, Point win)
    {
        _pd = null;
        if (media is not { Kind: DecoKind.Image, Line: >= 0 } m || _r is not { } r || m.Line >= r.View.Lines.Length)
        { if (media is not null) Trace($"picture drag not armed: media {media.Kind} line {media.Line}"); return; }
        if (!Editable || _clicks != 1 || PageId is null || r.View.Lines[m.Line].Containers.Length != 0)
        { Trace($"picture drag not armed: editable={Editable} clicks={_clicks} page={PageId is not null} containers={r.View.Lines[m.Line].Containers.Length}"); return; }
        if (Down(VirtualKey.Shift) || Down(VirtualKey.Control) || Down(VirtualKey.Menu)) return;
        if (Notivelo.Windows.Views.PageView.Current is null) return;
        if (!_pdHooked)
        {
            _pdHooked = true;
            _root.PointerCaptureLost += (_, _) => CancelPictureDrag();
        }
        _pd = new PictureDrag { Line = m.Line, Start = p, WinStart = win, Pic = m.Rect };
        Trace("picture drag armed line " + m.Line);
    }

    /// <summary>A move while a press on a picture is held: true when it is the picture drag's (the text selection doesn't follow it).</summary>
    private bool PictureDragMoved(PointerRoutedEventArgs e)
    {
        if (_pd is not { } pd) return false;
        if (!pd.Moving)
        {
            var w = e.GetCurrentPoint(null).Position;
            if (Math.Abs(w.X - pd.WinStart.X) <= PictureDragSlop && Math.Abs(w.Y - pd.WinStart.Y) <= PictureDragSlop) return true;
            if (Notivelo.Windows.Views.PageView.Current is not { } page || BlockIndexOfLine(pd.Line, false) is not { } index
                || !page.BeginPictureDrag(this, _root, pd.Pic, index, e))
            { Trace("picture drag not begun"); _pd = null; return true; }
            Trace("picture drag begun");
            pd.Moving = true;
            _dragging = false;
            HideFloatingBar();
            HideImageBar();
        }
        Notivelo.Windows.Views.PageView.Current?.MovePictureDrag(e);
        AutoScroll(e.GetCurrentPoint(null).Position);
        return true;
    }

    /// <summary>The release of a press on a picture: true when it ended a drag (the page has dropped it).</summary>
    private bool PictureDragReleased(PointerRoutedEventArgs e)
    {
        if (_pd is not { } pd) return false;
        _pd = null;
        if (!pd.Moving) return false;
        _dragging = false;
        try { _root.ReleasePointerCapture(e.Pointer); } catch { }
        e.Handled = true;
        Notivelo.Windows.Views.PageView.Current?.EndPictureDrag(e, false);
        return true;
    }

    private void CancelPictureDrag()
    {
        if (_pd is not { } pd) return;
        _pd = null;
        if (pd.Moving) Notivelo.Windows.Views.PageView.Current?.EndPictureDrag(null, true);
    }

    /// <summary>Keys for pictures (HandleKey, before the engine): Esc cancels a drag; on a selected picture Escape selects its box and Delete or Backspace
    /// in a picture box removes the box. True when the key was taken.</summary>
    private bool PictureKey(string name)
    {
        if (_pd is { Moving: true })
        {
            if (name == "Escape")
            {
                _pd = null;
                _dragging = false;
                try { _root.ReleasePointerCaptures(); } catch { }
                Notivelo.Windows.Views.PageView.Current?.EndPictureDrag(null, true);
            }
            return true;   // nothing else happens to the box mid-drag
        }
        if (_r is not { } r || r.Suggestion is not null || !Editable) return false;
        if (Down(VirtualKey.Control) || Down(VirtualKey.Menu) || Down(VirtualKey.Shift)) return false;
        if (name is not ("Escape" or "Delete" or "Backspace") || SelectedMedia() is not { Kind: DecoKind.Image, Line: >= 0 }) return false;
        if (name == "Escape") { HideImageBar(); Unfocus(); Escaped?.Invoke(this); return true; }
        return Notivelo.Windows.Views.PageView.Current?.DeletePictureBox(this) == true;
    }

    /// <summary>The top-level block index (the core's BlockIndexAt) of the block holding line <paramref name="line"/>, or the index past it with
    /// <paramref name="after"/>.</summary>
    internal uint? BlockIndexOfLine(int line, bool after)
    {
        if (_r is not { } r || line < 0 || line >= r.View.Lines.Length) return null;
        try { return _session.BlockIndexAt(r.View.Lines[line].Offset, after); }
        catch (Exception e) { Log("block index", e); return null; }
    }

    /// <summary>The width the box's (first top-level) picture is drawn at with room to spare: its stored width, else its own, as the layout's
    /// MediaRules.DisplaySize gives it; null when the box has none. A picture box is laid out this wide.</summary>
    internal double? PictureWidth()
    {
        if (_r is not { } r) return null;
        foreach (var l in r.View.Lines)
        {
            if (l.Kind != "image" || l.Containers.Length != 0) continue;
            double aw = 0, ah = 0;
            string? src = null;
            try
            {
                using var j = JsonDocument.Parse(string.IsNullOrEmpty(l.AttrsJson) ? "{}" : l.AttrsJson);
                var root = j.RootElement;
                if (root.ValueKind == JsonValueKind.Object) { aw = Num(root, "width", 0); ah = Num(root, "height", 0); src = Str(root, "src"); }
            }
            catch (JsonException) { }
            var ent = string.IsNullOrEmpty(src) ? null : MediaCache.Peek(src);
            return MediaRules.DisplaySize(aw, ah, ent?.W ?? 0, ent?.H ?? 0, 2400).W;
        }
        return null;
    }

    // ---- the image bar ----

    private Popup? _imageBar;
    private string _imageBarSig = "";

    private void HideImageBar()
    {
        if (_imageBar is { IsOpen: true }) _imageBar.IsOpen = false;
        _imageBarSig = "";
    }

    /// <summary>Show, move or close the image bar after a render: a picture of the box's own text selected in the focused box (not mid-drag or mid-resize).</summary>
    private void UpdateImageBar()
    {
        if (_r is not { } r || !_focused || _dragging || _pd is { Moving: true } || _rz is not null || _composing || r.Suggestion is not null || !Editable || XamlRoot is null
            || SelectedMedia() is not { Kind: DecoKind.Image, Line: >= 0 } d || d.Line >= r.View.Lines.Length || r.View.Lines[d.Line].Containers.Length != 0
            || Notivelo.Windows.Views.PageView.Current is not { } page)
        {
            if (_r is not null && _imageBar is not { IsOpen: true } && SelectedMedia() is { Kind: DecoKind.Image })
                Trace($"image bar not shown: focused={_focused} dragging={_dragging} rz={_rz is not null} xamlRoot={XamlRoot is not null} page={Notivelo.Windows.Views.PageView.Current is not null}");
            HideImageBar(); return;
        }
        var putBack = page.IsPictureBox(this);
        var sig = $"{d.Line}|{d.Rect}|{putBack}|{ActualTheme}";
        if (sig == _imageBarSig && _imageBar is { IsOpen: true }) return;
        _imageBarSig = sig;
        Trace("image bar shown");
        var line = d.Line;
        var label = putBack ? "Put back in text" : "Float on page";
        var b = new Button
        {
            Style = Ui.Style("GhostButtonStyle"), Height = 30, Padding = new Thickness(10, 0, 10, 0), CornerRadius = new CornerRadius(6),
            AllowFocusOnInteraction = false, IsTabStop = false, Content = Ui.Text(label, 13, C2("TextMuted"), 500),
        };
        ToolTipService.SetToolTip(b, putBack ? "Put the picture back in the text under it" : "Let the picture float on the page, out of the text");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(b, putBack ? "image-put-back" : "image-float");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(b, label);
        b.Click += (_, _) => ImageBarAction(line, putBack);
        var card = new Border
        {
            Padding = new Thickness(3), CornerRadius = new CornerRadius(10), Background = C2("BgElevated"), BorderBrush = C2("Border"), BorderThickness = new Thickness(1), Child = b,
        };
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(card, "image-bar");
        try { card.Shadow = new ThemeShadow(); card.Translation = new System.Numerics.Vector3(0, 0, 24); } catch { }
        card.Measure(new Size(2000, 200));
        var size = card.DesiredSize;
        var origin = TransformToVisual(null).TransformPoint(new Point(0, 0));
        var winW = XamlRoot.Size.Width; var winH = XamlRoot.Size.Height;
        // under the picture's left end, or over it when there's no room below; kept 8 px inside the window
        var top = d.Rect.Bottom + 8;
        if (origin.Y + top + size.Height > winH - 8) top = d.Rect.Y - 8 - size.Height;
        var left = Math.Max(8 - origin.X, Math.Min(d.Rect.X, winW - size.Width - 8 - origin.X));
        if (_imageBar is null)
        {
            _imageBar = new Popup { IsLightDismissEnabled = false, IsTabStop = false };
            _root.Children.Add(_imageBar);
        }
        _imageBar.XamlRoot = XamlRoot;
        _imageBar.Child = card;
        _imageBar.HorizontalOffset = left;
        _imageBar.VerticalOffset = top;
        _imageBar.IsOpen = true;
    }

    private void ImageBarAction(int line, bool putBack)
    {
        HideImageBar();
        if (Notivelo.Windows.Views.PageView.Current is not { } page || _r is not { } r || line >= r.View.Lines.Length) return;
        var deco = _decos.FirstOrDefault(x => x.Kind == DecoKind.Image && x.Line == line);
        if (deco is null || BlockIndexOfLine(line, false) is not { } index) return;
        if (putBack) page.PutBackPicture(this, _root, deco.Rect, index);
        else page.FloatPicture(this, _root, deco.Rect, index);
    }
}
