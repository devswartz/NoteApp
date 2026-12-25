using Notivelo.Windows.Data;

namespace Notivelo.Windows.Text;

/// <summary>The "Move to…" picker's rules (the web's MoveDialog.tsx and shared/sections.ts): which sections a section may go under, and the filter over the list.</summary>
internal static class MoveRules
{
    /// <summary>Sections nest this many levels (MAX_SECTION_DEPTH).</summary>
    public const int MaxSectionDepth = 3;

    /// <summary>The words of a notebook's own row for a section: the top of that notebook.</summary>
    public const string TopLevel = "Top level";

    /// <summary>The levels a section takes with it: 1 for one with no subsections (subtreeHeight).</summary>
    public static int Height(Section s) => 1 + (s.Children.Count == 0 ? 0 : s.Children.Max(Height));

    /// <summary>Whether a section of that height fits under a section at <paramref name="parentDepth"/> (1 = the top of a notebook), as canNestUnder.</summary>
    public static bool CanNest(int parentDepth, int height) => parentDepth + height <= MaxSectionDepth;

    /// <summary>What the filter looks in for a section: "Notebook › Section › Sub" (sectionPathLabel).</summary>
    public static string Path(string notebook, IEnumerable<string> sections) => string.Join(" › ", new[] { notebook }.Concat(sections));

    /// <summary>The rows the filter leaves: those whose text holds it (any case), and a heading only while a row under it is left. An empty filter leaves all.</summary>
    public static IReadOnlyList<T> Filter<T>(IReadOnlyList<T> rows, Func<T, bool> heading, Func<T, string> text, string? filter)
    {
        var needle = (filter ?? "").Trim();
        if (needle.Length == 0) return rows;
        var kept = new List<T>();
        var pending = default(T);
        var has = false;
        foreach (var r in rows)
        {
            if (heading(r)) { pending = r; has = true; continue; }
            if (!text(r).Contains(needle, StringComparison.OrdinalIgnoreCase)) continue;
            if (has) { kept.Add(pending!); has = false; }
            kept.Add(r);
        }
        return kept;
    }
}
