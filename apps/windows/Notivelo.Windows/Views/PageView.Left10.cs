using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Text;
using Windows.Foundation;

namespace Notivelo.Windows.Views;

// Picked lines across the page's boxes, and dragging a block (with its nested lines) from its handle to anywhere, into another box too (left10; the web's linePicks.ts and blockMove drag).
// Picks live in each box's engine session; the page lists the boxes that hold some, in reading order, so a key acts on all of them. A drag is take and insert (BoxTextView.MoveAcross)
// across boxes, the engine's own moveBlock / pickMoveTo inside one. The drop cursor is a 2 px accent line (the web's .prosemirror-dropcursor-block, accent).
internal sealed partial class PageView
{
    /// <summary>The page's boxes in reading order.</summary>
    internal IReadOnlyList<BoxTextView> OrderedViews() =>
        PickRules.ReadingOrder(_frames.Values.Where(f => f.View.IsLoaded), f => (f.X, f.Y)).Select(f => f.View).ToList();

    /// <summary>Whether any box of the page holds picks.</summary>
    internal bool PicksOnPage() => _views.Values.Any(v => v.HasPicks);

    /// <summary>The boxes a pick key acts on: those with picks, in reading order, and the box that has the keyboard (its live selection is part of the picks).</summary>
    internal IReadOnlyList<BoxTextView> PickViews(BoxTextView? with) =>
        OrderedViews().Where(v => v.HasPicks || (ReferenceEquals(v, with) && v.Editable)).ToList();

    /// <summary>Drop every box's picks (a plain click, Escape).</summary>
    internal void ClearAllPicks(bool collapse)
    {
        foreach (var v in _views.Values) if (v.HasPicks || collapse) v.ClearPicks(collapse);
    }

    private bool MoveToBox(BoxTextView from, int line, BoxTextView to, bool next)
    {
        var toLine = next ? 0 : Math.Max(0, to.LineCount - 1);
        return BoxTextView.MoveAcross(from, line, false, to, toLine, !next, PageId is null ? null : _source.LivePageOf(PageId));
    }

    // ---- the drag ----

    private Microsoft.UI.Xaml.Controls.Border? _dropLine, _dropRing, _dropHint;
    private (BoxFrame Frame, int Line, bool Picks)? _dragSrc;
    private Point _dragStart;
    private bool _dragMoving, _suppressClick;

    private UIElement NewDropLine()
    {
        var l = new Microsoft.UI.Xaml.Controls.Border { Height = 2, CornerRadius = new CornerRadius(1), Visibility = Visibility.Collapsed, IsHitTestVisible = false, Background = B("Accent") };
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(l, "drop-line");
        _dropLine = l;
        // the line drag's extras (the web's .line-drop-indicator): a ring at the line's start, the hint above its right end
        _dropRing = new Microsoft.UI.Xaml.Controls.Border { Width = 8, Height = 8, CornerRadius = new CornerRadius(4), BorderThickness = new Thickness(2), BorderBrush = B("Accent"), Background = B("BgElevated"), Visibility = Visibility.Collapsed, IsHitTestVisible = false };
        _dropHint = new Microsoft.UI.Xaml.Controls.Border
        {
            Height = 18, Padding = new Thickness(7, 0, 7, 0), CornerRadius = new CornerRadius(9), Background = B("Accent"), Visibility = Visibility.Collapsed, IsHitTestVisible = false,
            Child = new TextBlock { FontSize = 12, LineHeight = 18, Foreground = new Microsoft.UI.Xaml.Media.SolidColorBrush(Microsoft.UI.Colors.White), VerticalAlignment = VerticalAlignment.Center, TextTrimming = TextTrimming.CharacterEllipsis },
        };
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(_dropHint, "drop-hint");
        var layer = new Microsoft.UI.Xaml.Controls.Canvas { IsHitTestVisible = false };
        layer.Children.Add(l); layer.Children.Add(_dropRing); layer.Children.Add(_dropHint);
        Microsoft.UI.Xaml.Controls.Canvas.SetZIndex(layer, 9000);
        return layer;
    }

    private void HideDropLine()
    {
        if (_dropLine is not null) _dropLine.Visibility = Visibility.Collapsed;
        if (_dropRing is not null) _dropRing.Visibility = Visibility.Collapsed;
        if (_dropHint is not null) _dropHint.Visibility = Visibility.Collapsed;
    }

    /// <summary>A drag of one block (no picks) inside its own box, the pointer over that box or its gutter: the shared line-drop rules (<see cref="BoxTextView.LineDropAt"/>) with the
    /// indicator's place on the surface. Null: not in its box (another box, or away): the block drop decides.</summary>
    private (LineDropTarget T, Point Origin, double Right)? LineTargetAt((BoxFrame Frame, int Line, bool Picks) src, Point p)
    {
        if (src.Picks || _surface is null) return null;
        var v = src.Frame.View;
        if (!v.IsLoaded || !v.Editable) return null;
        Point tl;
        try { tl = v.TransformToVisual(_surface).TransformPoint(new Point(0, 0)); } catch (Exception) { return null; }
        if (p.X < tl.X - BoxTextView.LineDropGutter || p.X > tl.X + v.ActualWidth + 16 || p.Y < tl.Y - 16 || p.Y > tl.Y + v.ActualHeight + 16) return null;
        // over another box: that box's drop (between boxes)
        if (DropTargetAt(p) is { } other && !ReferenceEquals(other.Frame, src.Frame)) return null;
        if (v.LineDropAt(src.Line, new Point(p.X - tl.X, p.Y - tl.Y)) is not { } t) return null;
        return (t, tl, tl.X + v.ActualWidth);
    }

    private void ShowLineDrop((LineDropTarget T, Point Origin, double Right) d)
    {
        if (_dropLine is null || _dropRing is null || _dropHint is null) return;
        double x = d.Origin.X + d.T.X, y = d.Origin.Y + d.T.Y, w = Math.Max(24, d.Right - x);
        Microsoft.UI.Xaml.Controls.Canvas.SetLeft(_dropLine, x); Microsoft.UI.Xaml.Controls.Canvas.SetTop(_dropLine, y - 1);
        _dropLine.Width = w; _dropLine.Visibility = Visibility.Visible;
        Microsoft.UI.Xaml.Controls.Canvas.SetLeft(_dropRing, x - 4); Microsoft.UI.Xaml.Controls.Canvas.SetTop(_dropRing, y - 4);
        _dropRing.Visibility = Visibility.Visible;
        if (d.T.Hint is { } hint && _dropHint.Child is TextBlock tb)
        {
            tb.Text = hint;
            _dropHint.MaxWidth = Math.Max(60, w);
            _dropHint.Measure(new Size(double.PositiveInfinity, 18));
            var hw = Math.Min(_dropHint.DesiredSize.Width, _dropHint.MaxWidth);
            Microsoft.UI.Xaml.Controls.Canvas.SetLeft(_dropHint, x + w - hw); Microsoft.UI.Xaml.Controls.Canvas.SetTop(_dropHint, y - 1 - 5 - 18);
            _dropHint.Visibility = Visibility.Visible;
        }
        else _dropHint.Visibility = Visibility.Collapsed;
    }

    private void BeginHandleDrag(PointerRoutedEventArgs e)
    {
        _dragSrc = null; _dragMoving = false;
        if (_surface is null || !e.GetCurrentPoint(_handle).Properties.IsLeftButtonPressed || HandleTarget() is not { } t || t.Line < 0 || !t.Frame.View.Editable) return;
        var picks = t.Frame.View.HasPicks && t.Frame.View.BlockSpanAt(t.Line) is { } s && PickRules.Touches(t.Frame.View.PickSpans, s.From, s.To);
        _dragSrc = (t.Frame, t.Line, picks);
        _dragStart = e.GetCurrentPoint(_surface).Position;
        if (_handle is { } h) h.Cursor = GrabCursors.Closed(h.Scale);
    }

    private void MoveHandleDrag(PointerRoutedEventArgs e)
    {
        if (_dragSrc is not { } src || _surface is null || _dropLine is null) return;
        var p = e.GetCurrentPoint(_surface).Position;
        if (!_dragMoving)
        {
            if (Math.Abs(p.X - _dragStart.X) < 6 && Math.Abs(p.Y - _dragStart.Y) < 6) return;
            _dragMoving = true;
            src.Frame.View.SetDragHighlight(src.Picks ? -1 : src.Line);
        }
        if (LineTargetAt(src, p) is { } lt) { ShowLineDrop(lt); return; }
        if (_dropRing is not null) _dropRing.Visibility = Visibility.Collapsed;
        if (_dropHint is not null) _dropHint.Visibility = Visibility.Collapsed;
        if (DropTargetAt(p) is { } d)
        {
            Microsoft.UI.Xaml.Controls.Canvas.SetLeft(_dropLine, d.X); Microsoft.UI.Xaml.Controls.Canvas.SetTop(_dropLine, d.Y - 1);
            _dropLine.Width = d.Width; _dropLine.Visibility = Visibility.Visible;
        }
        else _dropLine.Visibility = Visibility.Collapsed;
    }

    private void EndHandleDrag(PointerRoutedEventArgs e, bool cancelled)
    {
        if (_handle is { } h) h.Cursor = GrabCursors.Open(h.Scale);
        if (_dragSrc is not { } src) return;
        var moved = _dragMoving;
        _dragSrc = null; _dragMoving = false;
        HideDropLine();
        src.Frame.View.SetDragHighlight(-1);
        if (!moved) return;
        _suppressClick = true;   // the press and release on the handle would otherwise open the block menu
        if (cancelled || _surface is null) return;
        var at = e.GetCurrentPoint(_surface).Position;
        if (LineTargetAt(src, at) is { } lt)
        {
            // in its own box: the shared line-drop rules (a refused drop there is "dropped where it was": nothing to say)
            if (src.Frame.View.LineDrop(lt.T)) PlaceHandle();
            return;
        }
        if (DropTargetAt(at) is not { } d) return;
        var ok = DropBlock(src.Frame.View, src.Line, src.Picks, d.Frame.View, d.Line, d.After);
        if (!ok.HasValue) return;
        if (!ok.Value) Host?.Toast("That block can't go there", true);
        PlaceHandle();
    }

    /// <summary>Do a drop: null when nothing was to happen (the block dropped on itself).</summary>
    internal bool? DropBlock(BoxTextView from, int line, bool picks, BoxTextView to, int toLine, bool after)
    {
        if (picks && OrderedViews().Where(v => v.HasPicks).ToList() is { Count: > 1 } holders)
        {
            // picks in several boxes: all of them go (the engine can not place a drop inside a box whose own picks leave, so that drop is refused)
            return to.HasPicks ? false : BoxTextView.MovePicksAcross(holders, to, toLine, after, PageId is null ? null : _source.LivePageOf(PageId));
        }
        var span = from.BlockSpanAt(line);
        if (span is null) return false;
        var plan = PickRules.Plan(ReferenceEquals(from, to), toLine, span.FirstLine, span.LastLine);
        if (plan == PickRules.Drop.None && !picks) return null;
        if (plan == PickRules.Drop.Across) return BoxTextView.MoveAcross(from, line, picks, to, toLine, after, PageId is null ? null : _source.LivePageOf(PageId));
        return picks ? from.PickMoveTo(toLine, after) : from.BlockMoveTo(line, toLine, after);
    }

    private sealed record Target(BoxFrame Frame, int Line, bool After, double X, double Y, double Width);

    /// <summary>The line a point (in the page surface's coordinates) is over, which side of its block it would drop on, and where the drop cursor goes.</summary>
    private Target? DropTargetAt(Point p)
    {
        if (_surface is null) return null;
        foreach (var f in _frames.Values)
        {
            var v = f.View;
            if (!v.IsLoaded || !v.Editable) continue;
            Point tl;
            try { tl = v.TransformToVisual(_surface).TransformPoint(new Point(0, 0)); } catch (Exception) { continue; }
            if (p.X < tl.X - 14 || p.X > tl.X + v.ActualWidth + 14 || p.Y < tl.Y - 8 || p.Y > tl.Y + v.ActualHeight + 8) continue;
            var ly = p.Y - tl.Y;
            var line = Math.Max(0, v.LineAtY(ly));
            if (v.LineBand(line) is not { } band || v.BlockSpanAt(line) is not { } span) continue;
            var after = ly >= band.Top && PickRules.After(band.Top, band.Height, ly);
            // the cursor sits at the block's edge: above its first line, or under its last (nested lines included)
            double y;
            if (after) { var lb = v.LineBand(span.LastLine) ?? band; y = lb.Top + lb.Height; }
            else { var fb = v.LineBand(span.FirstLine) ?? band; y = fb.Top; }
            return new Target(f, line, after, tl.X, tl.Y + y, v.ActualWidth);
        }
        return null;
    }
}
