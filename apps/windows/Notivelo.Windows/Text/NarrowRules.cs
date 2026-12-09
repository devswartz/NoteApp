namespace Notivelo.Windows.Text;

/// <summary>Narrow windows (the web's pushDown in src/editor/canvasGeom.ts, docs/rewrite/LOOK.md "Narrow windows"): view only, saved positions never change.
/// A wide box drawn narrower than its normal width wraps its text and grows taller, so it would run over the boxes below it. Each box, in reading order,
/// is drawn just under (<see cref="Gap"/>) any box above it that is squeezed or was itself moved, when they share columns and would overlap.
/// Nothing moves when no wide box is squeezed, so a wide window shows the page as saved.</summary>
public static class NarrowRules
{
    /// <summary>Room kept under a box that pushes the one below it down (page px).</summary>
    public const double Gap = 16;

    /// <summary>A box as drawn: its saved top, drawn left and width, rendered height, and its width when not squeezed.</summary>
    public readonly record struct Drawn(string Id, double X, double Y, double W, double H, bool Wide, double NormalW);

    /// <summary>The top each box is drawn at, by id.</summary>
    public static Dictionary<string, double> PushDown(IEnumerable<Drawn> boxes)
    {
        var ys = new Dictionary<string, double>();
        var pushers = new List<(Drawn B, double Y)>();
        foreach (var b in boxes.OrderBy(b => b.Y).ThenBy(b => b.X).ThenBy(b => b.Id, StringComparer.Ordinal))
        {
            var y = b.Y;
            foreach (var (a, ay) in pushers)
            {
                if (a.Y >= b.Y || a.X >= b.X + b.W || b.X >= a.X + a.W) continue;
                var bottom = ay + a.H;
                if (bottom > y) y = bottom + Gap;
            }
            ys[b.Id] = y;
            if (y != b.Y || (b.Wide && b.W < b.NormalW)) pushers.Add((b, y));
        }
        return ys;
    }
}
