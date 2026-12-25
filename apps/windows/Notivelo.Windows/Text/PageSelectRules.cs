namespace Notivelo.Windows.Text;

/// <summary>Several pages picked in the page list (the web's treeDnd.ts usePageSel, Apple's PageSelection): Ctrl-click adds or removes a page, Shift-click picks
/// the range from the anchor, a plain click goes back to just the open page. A drag of a picked row, or "Move to…" from its menu, takes all of them.</summary>
public static class PageSelectRules
{
    /// <summary>The picked pages (empty: just the open page) and the page a Shift-click ranges from.</summary>
    public sealed record Selection(IReadOnlyList<string> Ids, string? Anchor)
    {
        public static readonly Selection None = new(Array.Empty<string>(), null);
        public bool Has(string id) => Ids.Contains(id);
    }

    /// <summary>Ctrl-click on a page row. The first one also keeps the open page picked (it looked picked already); the row becomes the anchor.</summary>
    public static Selection Toggle(Selection sel, string id, string? openPage)
    {
        IReadOnlyList<string> start = sel.Ids.Count > 0 ? sel.Ids : openPage is not null && openPage != id ? new[] { openPage } : Array.Empty<string>();
        var ids = start.Contains(id) ? start.Where(x => x != id).ToList() : start.Append(id).ToList();
        return new Selection(ids, id);
    }

    /// <summary>Shift-click on a page row: the rows from the anchor (else the open page, else this row) to it, in the list's order <paramref name="visible"/>.
    /// Just this row when either end is not in the list.</summary>
    public static Selection Range(Selection sel, string id, string? openPage, IReadOnlyList<string> visible)
    {
        var anchor = sel.Anchor ?? openPage ?? id;
        int a = IndexOf(visible, anchor), b = IndexOf(visible, id);
        IReadOnlyList<string> ids = a < 0 || b < 0 ? new[] { id } : visible.Skip(Math.Min(a, b)).Take(Math.Abs(a - b) + 1).ToList();
        return new Selection(ids, anchor);
    }

    /// <summary>The pages a drag of <paramref name="row"/> or its menu's "Move to…" acts on: all the picked ones when the row is one of several, in the order
    /// <paramref name="order"/> lists them (what it does not list goes last); else just the row.</summary>
    public static IReadOnlyList<string> Acting(Selection sel, string row, IReadOnlyList<string> order)
    {
        if (sel.Ids.Count < 2 || !sel.Has(row)) return new[] { row };
        int Rank(string id) { var i = IndexOf(order, id); return i < 0 ? int.MaxValue : i; }
        return sel.Ids.Distinct().OrderBy(Rank).ToList();
    }

    /// <summary>The single-page moves that put <paramref name="moving"/> (in that order, kept together) into a section whose pages are <paramref name="target"/>,
    /// at <paramref name="index"/> among its pages that are not moving (null: at the end). Each move's index is among the section's other pages at that moment
    /// (the core's move_page), so pages that are in the section already and are still to move are counted where they sit.</summary>
    public static IReadOnlyList<(string Id, int Index)> Steps(IReadOnlyList<string> target, IReadOnlyList<string> moving, int? index)
    {
        var set = moving.ToHashSet();
        var stay = target.Where(x => !set.Contains(x)).ToList();
        var at = index is { } i ? Math.Clamp(i, 0, stay.Count) : stay.Count;
        var now = target.ToList();
        var steps = new List<(string, int)>();
        for (var k = 0; k < moving.Count; k++)
        {
            now.Remove(moving[k]);
            var to = k > 0 ? now.IndexOf(moving[k - 1]) + 1 : at < stay.Count ? now.IndexOf(stay[at]) : now.Count;
            now.Insert(to, moving[k]);
            steps.Add((moving[k], to));
        }
        return steps;
    }

    /// <summary>The picked pages that are still there (a page deleted or moved out of reach meanwhile is dropped; so is the anchor).</summary>
    public static Selection Keep(Selection sel, Func<string, bool> exists)
    {
        if (sel.Ids.All(exists) && (sel.Anchor is null || exists(sel.Anchor))) return sel;
        return new Selection(sel.Ids.Where(exists).ToList(), sel.Anchor is { } a && exists(a) ? a : null);
    }

    /// <summary>"3 pages": the caption of a drag of several pages (the web's drag badge).</summary>
    public static string Badge(int count) => $"{count} pages";

    private static int IndexOf(IReadOnlyList<string> list, string id)
    {
        for (var i = 0; i < list.Count; i++) if (list[i] == id) return i;
        return -1;
    }
}
