namespace Notivelo.Windows.Text;

// left14: the XAML-free rules of the batch. Unit tested in Left14RulesTests.

/// <summary>Toggle blocks open and close on the reader's side only (the web's Toggle is <c>persist: false</c>: the open state is not part of the page).</summary>
internal static class ToggleRules
{
    /// <summary>Which toggle (in document order, as <c>DocInfo.DetailsOpen</c> counts them) a line belongs to: the summary line itself, or a line of its content.
    /// -1 for any other line. A summary counts once per line, as the layout does.</summary>
    public static int IndexOfLine(IReadOnlyList<(bool Summary, bool Content)> lines, int line)
    {
        if (line < 0 || line >= lines.Count) return -1;
        if (!lines[line].Summary && !lines[line].Content) return -1;
        var idx = -1;
        for (var i = 0; i <= line; i++) if (lines[i].Summary) idx++;
        return idx;
    }

    /// <summary>Whether a toggle shows its content: what the document says, turned over once per click.</summary>
    public static bool IsOpen(bool inDocument, bool flipped) => inDocument != flipped;

    /// <summary>The flips that still mean something after the document's toggles changed in number (a toggle was added or removed): none, so no toggle shows the wrong state.</summary>
    public static HashSet<int> KeepFlips(HashSet<int> flips, int oldCount, int newCount) => oldCount == newCount ? flips : new HashSet<int>();

    public static string MenuText(bool open) => open ? "Collapse toggle" : "Expand toggle";
}

/// <summary>One row of a filter popover (the web's FilterChips <c>Option</c>): a value to tick, or a caption (<see cref="Heading"/>), or a team heading that ticks its people (<see cref="Group"/>).</summary>
public sealed record PopOption(string Value, string Label, string? Sub = null, int Depth = 0, bool Heading = false, IReadOnlyList<string>? Group = null, string? Hint = null, string? Id = null, string? Parent = null);

/// <summary>The filter popover's rules: what it says about the ticked values and what "Select all" does (the web's KindMenu).</summary>
internal static class FilterPopoverRules
{
    /// <summary>The distinct values a person can tick (not captions, not team headings), first row of each value.</summary>
    public static IReadOnlyList<PopOption> Pickable(IEnumerable<PopOption> options) =>
        options.Where(o => !o.Heading && o.Group is null).GroupBy(o => o.Value).Select(g => g.First()).ToList();

    /// <summary>"None selected", "3 selected" or, for an "is not" filter, "3 left out".</summary>
    public static string Count(int n, bool not) => n == 0 ? "None selected" : $"{n} {(not ? "left out" : "selected")}";

    /// <summary>The ticked values with everything listed ticked too.</summary>
    public static IReadOnlyList<string> SelectAll(IEnumerable<string> current, IEnumerable<PopOption> shown) =>
        current.Concat(Pickable(shown).Select(o => o.Value)).Distinct().ToList();

    /// <summary>"Select all" does nothing once every listed value is ticked (or none is listed).</summary>
    public static bool CanSelectAll(IReadOnlyCollection<string> current, IEnumerable<PopOption> shown)
    {
        var pick = Pickable(shown);
        return pick.Count > 0 && !pick.All(o => current.Contains(o.Value));
    }

    /// <summary>The search box shows once more than seven values can be ticked (the web's rule).</summary>
    public static bool OffersSearch(IEnumerable<PopOption> options) => Pickable(options).Count > 7;

    /// <summary>What the list shows for a search: everything (with its structure) when empty, else a flat list of matches on name and sub text, each value once, no headings.</summary>
    public static IReadOnlyList<PopOption> Visible(IReadOnlyList<PopOption> options, string query)
    {
        var q = (query ?? "").Trim().ToLowerInvariant();
        if (q.Length == 0) return options;
        var seen = new HashSet<string>();
        return options.Where(o => !o.Heading && o.Group is null && $"{o.Label} {o.Sub}".ToLowerInvariant().Contains(q) && seen.Add(o.Value)).Select(o => o with { Depth = 0 }).ToList();
    }

    /// <summary>A row covered by a ticked parent without being ticked itself (a subteam with Include subteams on, a subsection): it shows a soft tick (the web's coveredByParent).</summary>
    public static bool CoveredByParent(PopOption row, IEnumerable<PopOption> options, IReadOnlyCollection<string> ticked)
    {
        if (row.Group is not null || row.Heading || ticked.Contains(row.Value)) return false;
        var parents = options.Where(o => o.Parent is not null).GroupBy(o => o.Value).ToDictionary(g => g.Key, g => g.First().Parent!);
        var p = row.Parent;
        for (var guard = 0; p is not null && guard < 5; guard++)
        {
            if (ticked.Contains(p)) return true;
            p = parents.GetValueOrDefault(p);
        }
        return false;
    }

    /// <summary>Where Up / Down / Home / End take the keyboard among the popover's rows: the new index, or -1 when the key does nothing (the list is empty, or Up on the first row).
    /// From outside the list (<paramref name="current"/> -1) Down goes to the first row and Up to the last.</summary>
    public static int Step(int count, int current, string key)
    {
        if (count <= 0) return -1;
        switch (key)
        {
            case "Home": return 0;
            case "End": return count - 1;
            case "Down": return current < 0 ? 0 : Math.Min(count - 1, current + 1);
            case "Up": return current < 0 ? count - 1 : current == 0 ? -1 : current - 1;
            default: return -1;
        }
    }

    /// <summary>Include subteams is offered once a ticked team has subteams (the web's hasSubteams).</summary>
    public static bool OffersSubteams(IReadOnlyCollection<string> ticked, IEnumerable<(string Id, string? ParentId)> teams) => teams.Any(t => t.ParentId is not null && ticked.Contains(t.ParentId));
}
