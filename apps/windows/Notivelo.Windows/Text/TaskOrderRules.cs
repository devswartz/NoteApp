namespace Notivelo.Windows.Text;

/// <summary>Manual order on the Tasks lists (the web's taskOrder.ts, same design): a row moves within its group, a drop picks its gap from the pointer's height
/// alone (docs/design/drag-drop-rules.md: the row under the pointer, top half above, bottom half below), and the stored order is the list as shown after the
/// move followed by the ids it held that aren't shown now (filtered out, completed), at most <see cref="Max"/>.</summary>
public static class TaskOrderRules
{
    public const int Max = 1500;
    /// <summary>The pointer travel before a press on the grip becomes a drag.</summary>
    public const double Slop = 6;

    /// <summary>The gap a pointer height picks among the group's rows (tops and heights in one coordinate space, in order): the index of the row the drop
    /// goes in front of (rows.Count: after the last). Above the first row: 0; below the last: rows.Count.</summary>
    public static int GapAt(IReadOnlyList<(double Top, double Height)> rows, double y)
    {
        if (rows.Count == 0) return 0;
        for (var i = 0; i < rows.Count; i++)
        {
            var (top, h) = rows[i];
            if (y < top + h / 2) return i;
            if (y < top + h) return i + 1;
        }
        return rows.Count;
    }

    /// <summary>A drop at gap <paramref name="gap"/> of <paramref name="group"/> (the dragged row is in it) changes nothing: the gap is right above or below it.</summary>
    public static bool InPlace(IReadOnlyList<string> group, string id, int gap)
    {
        var at = IndexOf(group, id);
        return at < 0 || gap == at || gap == at + 1;
    }

    /// <summary>The gap one place up (-1) or down (+1) from the row, in its group; null at the edge.</summary>
    public static int? StepGap(IReadOnlyList<string> group, string id, int step)
    {
        var at = IndexOf(group, id);
        if (at < 0) return null;
        if (step < 0) return at == 0 ? null : at - 1;
        return at >= group.Count - 1 ? null : at + 2;
    }

    /// <summary>The new order: <paramref name="shown"/> (every listed row, all groups, in order) with <paramref name="id"/> taken out and put in front of the
    /// group row at <paramref name="gap"/> (or after the group's last row), then the ids of <paramref name="previous"/> not shown; at most <see cref="Max"/>.</summary>
    public static List<string> Move(IReadOnlyList<string> shown, IReadOnlyList<string> group, string id, int gap, IReadOnlyList<string>? previous)
    {
        var list = shown.Distinct().Where(x => x != id).ToList();
        int at;
        var rest = group.Where(x => x != id).ToList();
        var g = gap > IndexOf(group, id) && IndexOf(group, id) >= 0 ? gap - 1 : gap;   // the gap counted without the dragged row
        if (g < rest.Count) at = list.IndexOf(rest[g]);
        else if (rest.Count > 0) at = list.IndexOf(rest[^1]) + 1;
        else at = -1;
        if (at < 0) at = list.Count;
        list.Insert(at, id);
        if (previous is not null)
        {
            var seen = list.ToHashSet();
            list.AddRange(previous.Where(x => seen.Add(x)));
        }
        return list.Count > Max ? list.GetRange(0, Max) : list;
    }

    private static int IndexOf(IReadOnlyList<string> l, string id) { for (var i = 0; i < l.Count; i++) if (l[i] == id) return i; return -1; }
}
