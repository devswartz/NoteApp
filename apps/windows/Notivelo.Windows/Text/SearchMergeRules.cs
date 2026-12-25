using Notivelo.Windows.Data;

namespace Notivelo.Windows.Text;

/// <summary>A page row of the search palette: <paramref name="Snippet"/> is the matching text of a content hit (null for a title match).</summary>
public sealed record SearchPageRow(string Id, string Title, string Sub, IReadOnlyList<(string Text, bool Matched)>? Snippet);

/// <summary>A task row of the search palette.</summary>
public sealed record SearchTaskRow(string Id, string Title, string Sub, bool Done);

/// <summary>What the search palette lists once the server has answered (the web's CommandPalette.tsx): the title matches found on the device stay, and the server's
/// hits are added to them. Before, the server's answer replaced the list, so a title match could vanish (parity gap 30). No WinUI: the unit tests compile this file.</summary>
public static class SearchMergeRules
{
    /// <summary>The most task rows shown (the web's slice(0, 8)).</summary>
    public const int MaxTasks = 8;

    /// <summary>Pages: the device's title matches first, then the server's hits that are not among them (with their snippet). A title match the server also found
    /// takes the server's place text (it names the workspace when several are searched) but shows no snippet, as on the web.</summary>
    public static IReadOnlyList<SearchPageRow> Pages(IReadOnlyList<(string Id, string Title, string Crumb)> local, IReadOnlyList<SearchPageHit>? remote)
    {
        var found = new Dictionary<string, SearchPageHit>();
        foreach (var p in remote ?? Array.Empty<SearchPageHit>()) found.TryAdd(p.PageId, p);
        var rows = new List<SearchPageRow>();
        var seen = new HashSet<string>();
        foreach (var (id, title, crumb) in local)
        {
            if (!seen.Add(id)) continue;
            rows.Add(new SearchPageRow(id, title, found.TryGetValue(id, out var hit) ? Place(hit) : crumb, null));
        }
        foreach (var p in remote ?? Array.Empty<SearchPageHit>())
            if (seen.Add(p.PageId)) rows.Add(new SearchPageRow(p.PageId, p.Title, Place(p), p.Snippet));
        return rows;
    }

    /// <summary>Tasks: the device's title matches and the server's hits, each task once, open tasks before completed ones, at most <see cref="MaxTasks"/>.
    /// The device knows best whether a task is done (a tick may not have reached the server yet); the server's row names the workspace.</summary>
    public static IReadOnlyList<SearchTaskRow> Tasks(IReadOnlyList<SearchTaskRow> local, IReadOnlyList<SearchTaskHit>? remote)
    {
        var rows = new List<SearchTaskRow>();
        var at = new Dictionary<string, int>();
        foreach (var t in local)
        {
            if (at.ContainsKey(t.Id)) continue;
            at[t.Id] = rows.Count;
            rows.Add(t);
        }
        foreach (var t in remote ?? Array.Empty<SearchTaskHit>())
        {
            var sub = string.Join(" · ", new[] { t.WorkspaceName, t.DueLabel }.Where(x => !string.IsNullOrEmpty(x)));
            if (at.TryGetValue(t.TaskId, out var i)) { rows[i] = rows[i] with { Sub = sub }; continue; }
            at[t.TaskId] = rows.Count;
            rows.Add(new SearchTaskRow(t.TaskId, t.Title, sub, t.Done));
        }
        // OrderBy is stable: within open and within done the order found is kept
        return rows.OrderBy(t => t.Done ? 1 : 0).Take(MaxTasks).ToList();
    }

    /// <summary>Whether the device's matches from <paramref name="workspaceId"/> belong in the list: always without workspace chips, otherwise only for a picked workspace.</summary>
    public static bool InChips(string? workspaceId, IReadOnlyList<string> chips) => chips.Count == 0 || (workspaceId is not null && chips.Contains(workspaceId));

    private static string Place(SearchPageHit p) => p.WorkspaceName is { } wn ? wn + " · " + p.Path : p.Path;
}
