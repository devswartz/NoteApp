namespace Notivelo.Windows.Text;

// left13: the XAML-free rules of the batch (box keys, code copy, team order, assignee counts). Unit tested in Left13RulesTests.

/// <summary>Keys on a selected canvas box (the web's CanvasEditor onBoxKey and canvasGeom.ts).</summary>
internal static class BoxKeyRules
{
    /// <summary>Arrow keys move a selected box this far (Shift: the fine step).</summary>
    public const double Step = 10, FineStep = 1, MaxCoord = 20_000;

    private static double Clamp(double v) => Math.Round(Math.Min(Math.Max(v, 0), MaxCoord), MidpointRounding.AwayFromZero);

    /// <summary>Where a box goes when an arrow key (a VirtualKey name: Left, Right, Up, Down) nudges it; null for any other key.
    /// On a ruled page up and down move a whole rule-line unit on the grid (<c>nudgeOnGrid</c>).</summary>
    public static (double X, double Y)? Nudge(double x, double y, string key, bool fine, bool ruled)
    {
        var s = fine ? FineStep : Step;
        if (ruled && (key == "Up" || key == "Down")) return (Clamp(x), Clamp(PageSettingsRules.NudgeY(y, key == "Up")));
        return key switch
        {
            "Left" => (Clamp(x - s), Clamp(y)),
            "Right" => (Clamp(x + s), Clamp(y)),
            "Up" => (Clamp(x), Clamp(y - s)),
            "Down" => (Clamp(x), Clamp(y + s)),
            _ => null,
        };
    }

    /// <summary>The box after (dir 1) or before (dir -1) <paramref name="id"/> in reading order (top to bottom, then left to right, the id breaking ties);
    /// null at either end. With no current box, the first or the last (the web's adjacentBox).</summary>
    public static string? Adjacent(IEnumerable<(string Id, double X, double Y)> boxes, string? id, int dir)
    {
        var order = boxes.OrderBy(b => b.Y).ThenBy(b => b.X).ThenBy(b => b.Id, StringComparer.Ordinal).Select(b => b.Id).ToList();
        if (order.Count == 0) return null;
        var i = id is null ? -1 : order.IndexOf(id);
        if (i < 0) return dir == 1 ? order[0] : order[^1];
        var j = i + dir;
        return j >= 0 && j < order.Count ? order[j] : null;
    }
}
