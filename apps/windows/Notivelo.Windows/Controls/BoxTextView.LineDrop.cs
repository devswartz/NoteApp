using Notivelo.Windows.Text;
using Windows.Foundation;
using N = Notivelo.Native;

namespace Notivelo.Windows.Controls;

/// <summary>Where a line dragged by its handle lands in its own box: the core's rules (<c>lineDropRows / lineDropSpots / lineDrop</c>, docs/design/drag-drop-rules.md), the same on the
/// web, the Mac and the iPad. Before, the drop went before or after the block of the line under the pointer, and a task dropped on a list line went before or after the whole list, so it
/// couldn't be dropped midway through a bullet list. Now the pointer's height picks the gap between two rows anywhere across the box (gutter included), its x only snaps among the levels
/// valid there (child, same level, or out to the parents, never shallower than the line below), and one indicator line with a hint ("Subtask of …", "Under …") shows the result.</summary>
internal sealed record LineDropTarget(uint From, uint? Above, uint? Below, uint Spot, double X, double Y, string? Hint);

internal sealed partial class BoxTextView
{
    /// <summary>How far left of a box the drop zone reaches (its gutter: the grips and fold arrows).</summary>
    public static double LineDropGutter => N.NvCore.LineDropGutter();

    /// <summary>How far the containers indent a line's text (as <see cref="Metrics.Indent"/> lays lines out).</summary>
    private static double IndentOf(IEnumerable<string> containers)
    {
        double x = 0;
        foreach (var c in containers)
        {
            x += c switch
            {
                "bulletList" or "orderedList" => Metrics.ListIndent,
                "taskItem" => Metrics.CheckIndent,
                "blockquote" => Metrics.QuoteIndent,
                "callout" => Metrics.CalloutLeft + Metrics.CalloutBody,
                "taskRef" => Metrics.TaskNotesIndent,
                "detailsSummary" => Metrics.ToggleIndent,
                "detailsContent" => Metrics.ToggleIndent + 2,
                _ => 0,
            };
        }
        return x;
    }

    /// <summary>The line holding a view offset (the last line starting at or before it); -1 when there is none.</summary>
    private int LineIndexAt(uint offset)
    {
        var at = -1;
        for (var i = 0; i < _boxes.Count; i++) { if (_boxes[i].Line.Offset <= offset) at = i; else break; }
        return at;
    }

    /// <summary>Where the block of <paramref name="line"/> would land, dragged to <paramref name="p"/> (this view's coordinates). Null: no drop here.</summary>
    public LineDropTarget? LineDropAt(int line, Point p)
    {
        if (!Interactive || _r is null || line < 0) return null;
        try
        {
            var from = LineOffset(line);
            var rows = _session.LineDropRows(from);
            var shown = new List<(uint Index, double Top, double Bottom, double X, string[] Containers)>();
            for (var i = 0; i < rows.Length; i++)
            {
                var a = LineIndexAt(rows[i].Offset);
                // folded away (a collapsed task's notes, a closed toggle): not a row on screen
                if (a < 0 || _boxes[a].Hidden) continue;
                var b = LineIndexAt(rows[i].End);
                var last = b >= a && !_boxes[b].Hidden ? _boxes[b] : _boxes[a];
                shown.Add(((uint)i, _boxes[a].Y, last.Y + Math.Max(last.H, 20), _boxes[a].X, rows[i].Containers));
            }
            if (shown.Count == 0) return null;
            if (N.NvCore.LineDropGap(shown.Select(r => r.Top).ToArray(), shown.Select(r => r.Bottom).ToArray(), p.Y) is not { } g) return null;
            var gap = (int)g.Gap;
            (uint Index, double Top, double Bottom, double X, string[] Containers)? above = gap > 0 ? shown[gap - 1] : null;
            (uint Index, double Top, double Bottom, double X, string[] Containers)? below = gap < shown.Count ? shown[gap] : null;
            var spots = _session.LineDropSpots(from, above?.Index, below?.Index);
            if (spots.Length == 0) return null;
            // where a line with no containers starts: measured from a row, so any inset or zoom is right
            var origin = shown[0].X - IndentOf(shown[0].Containers);
            var xs = spots.Select(s => origin + IndentOf(s.Containers)).ToArray();
            if (N.NvCore.LineDropPick(xs, shown[(int)g.Hovered].X, p.X) is not { } pick) return null;
            var y = above is { } ab && below is { } bl ? (ab.Bottom + bl.Top) / 2 : above is { } a2 ? a2.Bottom + 2 : below!.Value.Top - 2;
            return new LineDropTarget(from, above?.Index, below?.Index, pick, xs[pick], y, spots[pick].Hint);
        }
        catch (Exception e) { Log("line drop target", e); return null; }
    }

    /// <summary>Drop the dragged line there (the engine's <c>lineDrop</c>, one undo step). False: nothing moved.</summary>
    public bool LineDrop(LineDropTarget t) => BlockEdit(s => s.LineDrop(t.From, t.Above, t.Below, t.Spot));
}
