using System.Text.Json;

namespace Notivelo.Windows.Text;

// left16: the XAML-free rules of the batch (code block language, table column widths, the rule-line grid, Assigned by, Follow). Unit tested in Left16RulesTests.

/// <summary>The code block language select (the web's <c>.code-lang</c> in <c>CodeBlockView</c>): the label a block shows and the argument of the core's <c>setCodeLanguage</c>.</summary>
internal static class CodeLanguageRules
{
    /// <summary>What the select shows for a block's <c>language</c> attribute: the choice's label, "Auto-detect" for none, the raw name for one the list doesn't know (the web adds it as an option).</summary>
    public static string Label(string? id, IEnumerable<(string Id, string Label)> choices)
    {
        var want = id ?? "";
        foreach (var c in choices) if (c.Id == want) return c.Label;
        return want;
    }

    /// <summary>The choices of the menu: the core's list, plus the block's own language when the list lacks it (as the web does).</summary>
    public static IReadOnlyList<(string Id, string Label)> Menu(IEnumerable<(string Id, string Label)> choices, string? current)
    {
        var list = choices.ToList();
        var cur = current ?? "";
        if (cur.Length > 0 && !list.Any(c => c.Id == cur)) list.Insert(0, (cur, cur));
        return list;
    }

    public static string Args(string id) => JsonSerializer.Serialize(new { language = id });
}

/// <summary>Table column widths (the web's TipTap table with <c>resizable</c>: a cell's <c>colwidth</c> is one width in points per column it spans, written by dragging a column edge).</summary>
internal static class TableColumnRules
{
    /// <summary>The narrowest a drag makes a column (prosemirror-tables' cellMinWidth, also the core's limit).</summary>
    public const double MinWidth = 25;
    /// <summary>The narrowest a column with no stored width is laid out.</summary>
    public const double AutoMin = 60;

    /// <summary>The x of every column edge (cols + 1 values, the first 0): stored widths as they are, the others share what is left of <paramref name="total"/> (none less than <see cref="AutoMin"/>).
    /// With no stored width the columns are equal, as before.</summary>
    public static double[] Edges(IReadOnlyList<double>? widths, int cols, double total)
    {
        cols = Math.Max(1, cols);
        var w = new double[cols];
        var set = 0.0; var autos = 0;
        for (var c = 0; c < cols; c++)
        {
            var s = widths is not null && c < widths.Count ? widths[c] : 0;
            if (s > 0) { w[c] = Math.Max(MinWidth, s); set += w[c]; } else autos++;
        }
        var auto = autos == 0 ? 0 : Math.Max(AutoMin, (total - set) / autos);
        var edges = new double[cols + 1];
        for (var c = 0; c < cols; c++) edges[c + 1] = edges[c] + (w[c] > 0 ? w[c] : auto);
        return edges;
    }

    /// <summary>The width a dragged edge gives column <paramref name="col"/>: its width at the start plus the drag, whole points, not below <see cref="MinWidth"/>.</summary>
    public static double Dragged(double start, double dx) => Math.Max(MinWidth, Math.Round(start + dx));

    public static string Args(int col, double width) => JsonSerializer.Serialize(new { col, width });
}
