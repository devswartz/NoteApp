using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Windows.Foundation;
using N = Notivelo.Native;

namespace Notivelo.Windows.Views;

// Images phase B (docs/design/images.md, "Phase B, as built"): picture boxes and moving pictures. A picture box is a box holding only one picture
// (the core's PictureBoxIds); it is drawn without a frame, border, background or inset while it isn't selected, as wide as its picture. A drag on a
// picture (BoxTextView.PictureDrag.cs starts it past 4 px) moves its picture box, or, for a picture in a box's text, shows the insertion line between
// the lines of any box; the drop is one LivePage.MoveImage (one undo step): into a box at the drop line, or onto empty canvas as a new picture box at the
// picture's dragged top-left. The image bar's Float on page and Put back in text are the same move without a drag.
internal sealed partial class PageView
{
    /// <summary>The ids (not fields) of the open page's picture boxes, read again with every sync of the views.</summary>
    private readonly HashSet<string> _pictureBoxes = new();

    /// <summary>How many picture boxes the page has (the BDD readout's <c>pictureBoxes</c>).</summary>
    private int PictureBoxCount => _frames.Values.Count(f => f.Picture);

    private void RefreshPictureBoxes()
    {
        _pictureBoxes.Clear();
        if (PageId is not null)
            foreach (var id in _source.PictureBoxIds(PageId)) _pictureBoxes.Add(id);
        foreach (var f in _frames.Values) f.SetPicture(f.Box?.Id is { } id && _pictureBoxes.Contains(id));
    }

    private BoxFrame? FrameOf(BoxTextView view) => _frames.Values.FirstOrDefault(f => ReferenceEquals(f.View, view));

    /// <summary>Whether <paramref name="view"/> is the text of a picture box (the image bar offers Put back in text there, Float on page elsewhere).</summary>
    internal bool IsPictureBox(BoxTextView view) => FrameOf(view) is { Picture: true };

    /// <summary>Delete or Backspace on the selected picture of a picture box: the box goes with it (one undo step). False when the view isn't a picture box.</summary>
    internal bool DeletePictureBox(BoxTextView view)
    {
        if (PageId is not { } pageId || FrameOf(view) is not { Picture: true } f || f.Box?.Id is not { } id || !_source.CanEditBoxes(pageId)) return false;
        view.Unfocus();
        var r = _source.DeleteBoxesWithContent(pageId, new[] { id });
        if (!r.Ok) Host?.Toast(r.Error ?? "That picture can't be deleted", true);
        UndoStateChanged?.Invoke();
        return true;
    }

    // ---- the image bar ----

    /// <summary>The image bar's Float on page: the picture (top-level block <paramref name="index"/> of <paramref name="view"/>'s box, drawn at
    /// <paramref name="pic"/> in <paramref name="text"/>'s coordinates) becomes a picture box where it is now, so nothing jumps.</summary>
    internal void FloatPicture(BoxTextView view, UIElement text, Rect pic, uint index)
    {
        if (PageId is not { } pageId || _surface is null || FrameOf(view)?.Box?.Id is not { } id || !_source.CanEditBoxes(pageId)) return;
        Point tl;
        try { tl = text.TransformToVisual(_surface).TransformPoint(new Point(pic.X, pic.Y)); } catch (Exception) { return; }
        MovePicture(pageId, id, index, new N.ImageTarget.Canvas(Math.Max(0, Math.Round(tl.X)), Math.Max(0, Math.Round(tl.Y)), Math.Round(pic.Width)));
    }

    /// <summary>The image bar's Put back in text, on a picture in a picture box: into the topmost other box whose rectangle holds the picture's top-left
    /// (else the page's wide box, else the nearest box), before the first top-level block whose top is below the picture's top (else at the end).</summary>
    internal void PutBackPicture(BoxTextView view, UIElement text, Rect pic, uint index)
    {
        if (PageId is not { } pageId || _surface is null || FrameOf(view) is not { } from || from.Box?.Id is not { } id || !_source.CanEditBoxes(pageId)) return;
        Point tl;
        try { tl = text.TransformToVisual(_surface).TransformPoint(new Point(pic.X, pic.Y)); } catch (Exception) { return; }
        var others = new List<(BoxFrame F, Rect R)>();
        foreach (var f in _frames.Values)
        {
            if (ReferenceEquals(f, from) || f.Box?.Id is null || !f.View.IsLoaded || !f.View.Editable) continue;
            try
            {
                var o = f.View.Host.TransformToVisual(_surface).TransformPoint(new Point(0, 0));
                others.Add((f, new Rect(o.X, o.Y, f.View.Host.ActualWidth, f.View.Host.ActualHeight)));
            }
            catch (Exception) { }
        }
        static double Distance(Rect r, Point p)
        {
            var dx = p.X < r.Left ? r.Left - p.X : p.X > r.Right ? p.X - r.Right : 0;
            var dy = p.Y < r.Top ? r.Top - p.Y : p.Y > r.Bottom ? p.Y - r.Bottom : 0;
            return Math.Sqrt(dx * dx + dy * dy);
        }
        var to = others.Where(o => o.R.Contains(tl)).OrderByDescending(o => o.F.Box!.Z).Select(o => o.F).FirstOrDefault()
                 ?? others.Where(o => o.F.Box!.Wide).Select(o => o.F).FirstOrDefault()
                 ?? others.OrderBy(o => Distance(o.R, tl)).Select(o => o.F).FirstOrDefault();
        if (to?.Box?.Id is not { } toId) { Host?.Toast("There is no text box to put the picture in", true); return; }
        if (InsertIndexAt(to.View, tl.Y) is not { } at) return;
        MovePicture(pageId, id, index, new N.ImageTarget.InBox(toId, at));
    }

    /// <summary>Before the first top-level block of <paramref name="v"/> whose top is below <paramref name="y"/> (surface coordinates), else after its last one.</summary>
    private uint? InsertIndexAt(BoxTextView v, double y)
    {
        if (_surface is null) return null;
        Point vtl;
        try { vtl = v.TransformToVisual(_surface).TransformPoint(new Point(0, 0)); } catch (Exception) { return null; }
        uint? prev = null;
        for (var i = 0; i < v.LineCount; i++)
        {
            if (v.BlockIndexOfLine(i, false) is not { } idx || idx == prev) continue;
            prev = idx;   // line i starts top-level block idx
            if (v.LineBand(i) is { } band && vtl.Y + band.Top > y) return idx;
        }
        return v.LineCount > 0 ? v.BlockIndexOfLine(v.LineCount - 1, true) : (uint?)0;
    }

    /// <summary>One MoveImage, then every box reads its text again (the picture left one box and joined another) and the undo buttons follow.</summary>
    private void MovePicture(string pageId, string fromId, uint index, N.ImageTarget to)
    {
        var r = _source.MoveImage(pageId, fromId, index, to);
        if (!r.Ok) Host?.Toast(r.Error ?? "The picture can't go there", true);
        foreach (var v in _views.Values.ToList()) v.OnPageChanged(true);
        UndoStateChanged?.Invoke();
    }

    // ---- the drag ----

    private sealed class PictureDrag
    {
        public BoxTextView View = null!;
        public BoxFrame Frame = null!;
        public uint Index;
        /// <summary>The picture's rectangle on the surface when the drag started.</summary>
        public Rect Pic;
        public Point Start;
        public bool InPictureBox;
        public double OrigX, OrigY;
        public Border? Ghost;
    }

    private PictureDrag? _picDrag;

    /// <summary>A press on a picture moved past 4 px (BoxTextView.PictureDrag.cs): the drag starts. False when the page can't move it (the box keeps the press).</summary>
    internal bool BeginPictureDrag(BoxTextView view, UIElement text, Rect pic, uint index, PointerRoutedEventArgs e)
    {
        if (PageId is not { } pageId || _surface is null || !_source.CanEditBoxes(pageId) || _dragging is not null || _picDrag is not null) return false;
        if (FrameOf(view) is not { } f || f.Box?.Id is null) return false;
        Rect r;
        try
        {
            var tl = text.TransformToVisual(_surface).TransformPoint(new Point(pic.X, pic.Y));
            r = new Rect(tl.X, tl.Y, pic.Width, pic.Height);
        }
        catch (Exception) { return false; }
        FlushNudge();
        BoxTextView.CloseLinkEditor();
        var d = new PictureDrag { View = view, Frame = f, Index = index, Pic = r, Start = e.GetCurrentPoint(_surface).Position, InPictureBox = f.Picture, OrigX = f.X, OrigY = f.Y };
        if (!d.InPictureBox)
        {
            // the picture's outline follows the pointer (the picture itself stays in its line until the drop)
            d.Ghost = new Border
            {
                Width = r.Width, Height = r.Height, BorderThickness = new Thickness(2), CornerRadius = new CornerRadius(2), BorderBrush = B("Accent"),
                Background = new SolidColorBrush(global::Windows.UI.Color.FromArgb(0x22, 0x80, 0x80, 0x80)), IsHitTestVisible = false,
            };
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(d.Ghost, "picture-drag-ghost");
            Canvas.SetLeft(d.Ghost, r.X); Canvas.SetTop(d.Ghost, r.Y); Canvas.SetZIndex(d.Ghost, 9001);
            _surface.Children.Add(d.Ghost);
        }
        _picDrag = d;
        _dragging = f;   // the page isn't rebuilt under the drag
        return true;
    }

    internal void MovePictureDrag(PointerRoutedEventArgs e)
    {
        if (_picDrag is not { } d || _surface is null) return;
        var p = e.GetCurrentPoint(_surface).Position;
        double dx = p.X - d.Start.X, dy = p.Y - d.Start.Y;
        if (d.InPictureBox)
            d.Frame.SetGeometry(Math.Max(d.OrigX + dx, 0), Notivelo.Windows.Text.PageSettingsRules.BoxY(Math.Max(d.OrigY + dy, 0), _rules), d.Frame.BoxWidth);
        else if (d.Ghost is { } g) { Canvas.SetLeft(g, d.Pic.X + dx); Canvas.SetTop(g, d.Pic.Y + dy); }
        if (_dropRing is not null) _dropRing.Visibility = Visibility.Collapsed;
        if (_dropHint is not null) _dropHint.Visibility = Visibility.Collapsed;
        if (_dropLine is null) return;
        if (PictureDropAt(d, p) is { } t)
        {
            Canvas.SetLeft(_dropLine, t.X); Canvas.SetTop(_dropLine, t.Y - 1);
            _dropLine.Width = t.Width; _dropLine.Visibility = Visibility.Visible;
        }
        else _dropLine.Visibility = Visibility.Collapsed;
    }

    /// <summary>The drag ends: dropped (<paramref name="e"/> the release) or cancelled (Esc, the pointer lost). A cancelled drag puts a moved picture box back.</summary>
    internal void EndPictureDrag(PointerRoutedEventArgs? e, bool cancelled)
    {
        if (_picDrag is not { } d) return;
        _picDrag = null;
        if (ReferenceEquals(_dragging, d.Frame)) _dragging = null;
        HideDropLine();
        if (d.Ghost is { Parent: Panel gp } ghost) gp.Children.Remove(ghost);
        void PutFrameBack() { if (d.InPictureBox) d.Frame.SetGeometry(d.OrigX, d.OrigY, d.Frame.BoxWidth); }
        if (cancelled || e is null || _surface is null || PageId is not { } pageId || d.Frame.Box?.Id is not { } fromId) { PutFrameBack(); return; }
        var p = e.GetCurrentPoint(_surface).Position;
        double dx = p.X - d.Start.X, dy = p.Y - d.Start.Y;
        if (PictureDropAt(d, p) is { } t)
        {
            // over a box's text: the picture joins it at the drop line (its own line, or the one after it: where it was, nothing changes)
            if (t.Frame.Box?.Id is not { } toId || t.Frame.View.BlockIndexOfLine(t.Line, t.After) is not { } at) { PutFrameBack(); return; }
            if (ReferenceEquals(t.Frame, d.Frame) && (at == d.Index || at == d.Index + 1)) { PutFrameBack(); return; }
            PutFrameBack();
            MovePicture(pageId, fromId, d.Index, new N.ImageTarget.InBox(toId, at));
            return;
        }
        if (d.InPictureBox)
        {
            // the picture box moved: the box move (one step), and it comes to the front as any moved box does
            if (Math.Abs(dx) < 1 && Math.Abs(dy) < 1) { PutFrameBack(); return; }
            _source.MoveBox(pageId, fromId, Math.Round(d.Frame.X), Notivelo.Windows.Text.PageSettingsRules.BoxY(Math.Round(d.Frame.Y), _rules));
            _source.BringBoxToFront(pageId, fromId);
            UndoStateChanged?.Invoke();
            return;
        }
        // a picture of a box's text over empty canvas: a picture box with its top-left where the dragged picture's is; over a box but not its text: nothing
        if (OverAnyBox(p)) return;
        var x = Math.Max(0, Math.Round(d.Pic.X + dx));
        var y = Math.Max(0, Math.Round(d.Pic.Y + dy));
        MovePicture(pageId, fromId, d.Index, new N.ImageTarget.Canvas(x, y, Math.Round(d.Pic.Width)));
    }

    private bool OverAnyBox(Point p)
    {
        if (_surface is null) return false;
        foreach (var f in _frames.Values)
        {
            try
            {
                var o = f.View.Host.TransformToVisual(_surface).TransformPoint(new Point(0, 0));
                if (new Rect(o.X, o.Y, f.View.Host.ActualWidth, f.View.Host.ActualHeight).Contains(p)) return true;
            }
            catch (Exception) { }
        }
        return false;
    }

    /// <summary>The drop line under a point (surface coordinates) for a picture drag: as <see cref="DropTargetAt"/>, the topmost box first, never the
    /// dragged picture box itself.</summary>
    private Target? PictureDropAt(PictureDrag d, Point p)
    {
        if (_surface is null) return null;
        Target? best = null;
        var bestZ = int.MinValue;
        foreach (var f in _frames.Values)
        {
            if (d.InPictureBox && ReferenceEquals(f, d.Frame)) continue;
            var v = f.View;
            if (!v.IsLoaded || !v.Editable) continue;
            var z = Canvas.GetZIndex(f);
            if (best is not null && z < bestZ) continue;
            Point tl;
            try { tl = v.TransformToVisual(_surface).TransformPoint(new Point(0, 0)); } catch (Exception) { continue; }
            if (p.X < tl.X - 14 || p.X > tl.X + v.ActualWidth + 14 || p.Y < tl.Y - 8 || p.Y > tl.Y + v.ActualHeight + 8) continue;
            var ly = p.Y - tl.Y;
            var line = Math.Max(0, v.LineAtY(ly));
            if (v.LineBand(line) is not { } band || v.BlockSpanAt(line) is not { } span) continue;
            var after = ly >= band.Top && Notivelo.Windows.Text.PickRules.After(band.Top, band.Height, ly);
            double y;
            if (after) { var lb = v.LineBand(span.LastLine) ?? band; y = lb.Top + lb.Height; }
            else { var fb = v.LineBand(span.FirstLine) ?? band; y = fb.Top; }
            best = new Target(f, line, after, tl.X, tl.Y + y, v.ActualWidth);
            bestZ = z;
        }
        return best;
    }

    // ---- the frame of a picture box ----

    private sealed partial class BoxFrame
    {
        /// <summary>A picture box: drawn without a frame, border, background or inset while not selected, as wide as its picture.</summary>
        public bool Picture { get; private set; }
        private bool _pictureHooked;

        public void SetPicture(bool on)
        {
            if (on == Picture) return;
            Picture = on;
            var host = View.Host;
            // no inset: the picture's top-left is the box's (the 1 px border stays, for the selection, pulled out by a -1 margin)
            host.Padding = on ? new Thickness(0) : new Thickness(10, 6, 10, 6);
            host.Margin = on ? new Thickness(-1, -1, 0, 0) : new Thickness(0);
            if (on && !_pictureHooked)
            {
                _pictureHooked = true;
                // the picture loaded (or was resized): the box follows its width
                host.SizeChanged += (_, _) =>
                {
                    if (Picture && View.PictureWidth() is { } pw && Math.Abs(pw + 2 - BoxWidth) >= 0.5) SetGeometry(X, Y, BoxWidth);
                };
            }
            Apply();
            SetGeometry(X, Y, on ? BoxWidth : Box is { } b ? b.Width : BoxWidth);
        }

        /// <summary>The width a frame is laid out at: a picture box's is its picture's (and the 1 px border each side).</summary>
        private double PictureGeometryWidth(double w) => Picture && View.PictureWidth() is { } pw ? pw + 2 : w;

        private void ApplyPicture()
        {
            var host = View.Host;
            host.BorderBrush = _selected ? _b("Accent") : new SolidColorBrush(Colors.Transparent);
            host.Background = new SolidColorBrush(Colors.Transparent);
            if (!CanDrag) return;
            Bar.Background = _b("BgPressed");
            // selected: the normal box selection (its move bar); no width handles (the width is the picture's)
            Bar.Visibility = _selected ? Visibility.Visible : Visibility.Collapsed;
            Handle.Visibility = Visibility.Collapsed;
            Corner.Visibility = Visibility.Collapsed;
        }
    }
}
