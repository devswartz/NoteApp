namespace Notivelo.Windows.Data;

// Tasks across workspaces (docs/rewrite/tasks-workspaces-calendar.md §4, the web's src/pages/tasks/scope.ts and presentation.ts): the pure rules every Tasks
// control follows once the list spans several workspaces. "Selected" = the workspaces in the Tasks filter (empty = every membership). No WinUI, so the unit
// tests compile this file.

/// <summary>A section of the saved views list: "My views", then "Shared in &lt;Workspace&gt;" per workspace (<see cref="WorkspaceId"/> null for My views).</summary>
public sealed record SavedViewSection(string? WorkspaceId, string WorkspaceName, IReadOnlyList<SavedView> Views);

/// <summary>Where quick add may put a task: the workspaces offered (never a viewer's) and the one it starts on.</summary>
public sealed record QuickAddTargetsInfo(IReadOnlyList<WorkspaceInfo> Workspaces, string? DefaultWorkspaceId)
{
    /// <summary>Quick add shows its "Add to" picker only when there is a choice.</summary>
    public bool Asks => Workspaces.Count > 1;
}

/// <summary>A person bulk Assign offers: <see cref="MissingWorkspaceIds"/> non-empty = not a member of every picked task's workspace ("Not in X", disabled).</summary>
public sealed record AssignCandidateInfo(string Id, string Name, string Email, string Color, IReadOnlyList<string> MissingWorkspaceIds);

/// <summary>What a bulk change across workspaces did: <see cref="Changed"/> tasks changed, <see cref="ViewOnly"/> skipped as view only, <see cref="Missing"/> skipped
/// because their workspace has no tag or team of that name, <see cref="Other"/> skipped for another reason. <see cref="Undo"/> takes back what changed (a sentence when it can't); <see cref="Again"/> makes the change once more (Redo).</summary>
public sealed record BulkReport(string? Error, int Changed, int ViewOnly = 0, int Missing = 0, int Other = 0, Func<Task<string?>>? Undo = null, Func<Task<BulkReport>>? Again = null)
{
    public bool Ok => Error is null;
    public int Skipped => ViewOnly + Missing + Other;
    public static BulkReport Fail(string error) => new(error, 0);
}

/// <summary>A change to a saved view (null: keep): its name, query, workspaces (empty: all), list or calendar (and week or month), sharing it in one workspace
/// (narrows its scope to that workspace: confirm first), or making it personal again.</summary>
public sealed record SavedViewChange(string? Name = null, string? QueryJson = null, IReadOnlyList<string>? WorkspaceIds = null, bool? Calendar = null, string? CalendarMode = null,
    string? ShareIn = null, bool Unshare = false);

/// <summary>One tag or team name across the selected workspaces: every id with that name (first workspace's spelling and colour).</summary>
public sealed record MergedName(string Key, string Name, string Color, IReadOnlyList<string> Ids);

public static class TasksAcrossRules
{
    /// <summary>The workspaces the task list shows: the filter's (those the user is still in), else all of them, in the user's order.</summary>
    public static IReadOnlyList<string> Selected(IReadOnlyList<string> filter, IReadOnlyList<WorkspaceInfo> all)
    {
        var picked = filter.Where(id => all.Any(w => w.Id == id)).ToHashSet();
        return picked.Count == 0 ? all.Select(w => w.Id).ToList() : all.Where(w => picked.Contains(w.Id)).Select(w => w.Id).ToList();
    }

    /// <summary>The chip/menu's words: "All workspaces", the one workspace's name, or "{n} workspaces" (from the caller's catalog).</summary>
    public static string FilterLabel(IReadOnlyList<string> filter, IReadOnlyList<WorkspaceInfo> all, string allWords, Func<int, string> some)
    {
        var picked = filter.Where(id => all.Any(w => w.Id == id)).ToList();
        if (picked.Count == 0 || picked.Count == all.Count) return allWords;
        if (picked.Count == 1) return all.First(w => w.Id == picked[0]).Name;
        return some(picked.Count);
    }

    /// <summary>Names match case-insensitively, ignoring surrounding spaces.</summary>
    public static string NameKey(string name) => name.Trim().ToLowerInvariant();

    /// <summary>Merge tags (or teams) by name, in the order met (callers give them in the user's workspace order): one entry per name with every id.</summary>
    public static IReadOnlyList<MergedName> MergeByName(IEnumerable<(string Id, string Name, string Color)> items)
    {
        var order = new List<string>();
        var map = new Dictionary<string, (string Name, string Color, List<string> Ids)>();
        foreach (var (id, name, color) in items)
        {
            var key = NameKey(name);
            if (!map.TryGetValue(key, out var m)) { map[key] = m = (name.Trim(), color, new List<string>()); order.Add(key); }
            if (!m.Ids.Contains(id)) m.Ids.Add(id);
        }
        return order.Select(k => new MergedName(k, map[k].Name, map[k].Color, map[k].Ids)).ToList();
    }

    /// <summary>Stored ids → every id with the same names in <paramref name="items"/> (the selected workspaces' tags or teams). An id that isn't in
    /// <paramref name="items"/> (a workspace not selected now) stays, so it still matches when that workspace is back.</summary>
    public static HashSet<string> ExpandByName(IEnumerable<string> ids, IEnumerable<(string Id, string Name)> items)
    {
        var list = items.ToList();
        var outSet = new HashSet<string>(ids);
        var names = outSet.Select(id => list.FirstOrDefault(x => x.Id == id)).Where(x => x.Id is not null).Select(x => NameKey(x.Name)).ToHashSet();
        if (names.Count == 0) return outSet;
        foreach (var x in list) if (names.Contains(NameKey(x.Name))) outSet.Add(x.Id);
        return outSet;
    }

    // ---- saved views above workspaces ----

    /// <summary>Personal views are always listed; a shared view only while its workspace is in the filter (All counts).</summary>
    public static bool Listed(SavedView v, IReadOnlyList<string> filter) =>
        v.SharedWorkspaceId is not { } ws || filter.Count == 0 || filter.Contains(ws);

    /// <summary>"My views" (always there, even empty) then one "Shared in X" section per workspace (in the user's order) that has listed shared views.</summary>
    public static IReadOnlyList<SavedViewSection> Sections(IEnumerable<SavedView> views, IReadOnlyList<string> filter, IReadOnlyList<WorkspaceInfo> workspaces, string? me)
    {
        var listed = views.Where(v => Listed(v, filter)).ToList();
        var mine = SavedViewRules.Ordered(listed.Where(v => v.SharedWorkspaceId is null), me);
        var outList = new List<SavedViewSection> { new(null, "", mine) };
        var rank = workspaces.Select((w, i) => (w.Id, i)).ToDictionary(x => x.Id, x => x.i);
        foreach (var g in listed.Where(v => v.SharedWorkspaceId is not null).GroupBy(v => v.SharedWorkspaceId!).OrderBy(g => rank.GetValueOrDefault(g.Key, int.MaxValue)))
            outList.Add(new SavedViewSection(g.Key, workspaces.FirstOrDefault(w => w.Id == g.Key)?.Name ?? "", SavedViewRules.Ordered(g, me)));
        return outList;
    }

    /// <summary>The workspace filter a view opens with: a shared view's workspace, a personal view's picks (those that still exist), or all (empty).
    /// Null: a picked view whose workspaces are all gone (the user picks again).</summary>
    public static IReadOnlyList<string>? FilterOf(SavedView v, IReadOnlyList<WorkspaceInfo> all)
    {
        if (v.SharedWorkspaceId is { } ws) return all.Any(w => w.Id == ws) ? new[] { ws } : null;
        if (v.ScopeGone) return null;
        var picks = v.WorkspaceIds ?? Array.Empty<string>();
        if (picks.Count == 0) return Array.Empty<string>();
        var live = all.Where(w => picks.Contains(w.Id)).Select(w => w.Id).ToList();
        if (live.Count == 0) return null;
        return live.Count == all.Count ? Array.Empty<string>() : live;
    }

    /// <summary>The scope to save a personal view with: the filter as picked (empty = all; every workspace picked = all).</summary>
    public static IReadOnlyList<string> ScopeOf(IReadOnlyList<string> filter, IReadOnlyList<WorkspaceInfo> all)
    {
        var picked = filter.Where(id => all.Any(w => w.Id == id)).Distinct().ToList();
        return picked.Count == all.Count ? Array.Empty<string>() : picked;
    }

    /// <summary>Does the workspace filter on screen differ from the one the view opens with? (A shared view's is fixed: never.)</summary>
    public static bool ScopeDiffers(SavedView v, IReadOnlyList<string> filter, IReadOnlyList<WorkspaceInfo> all)
    {
        if (v.SharedWorkspaceId is not null) return false;
        var want = FilterOf(v, all);
        if (want is null) return false;
        var now = ScopeOf(filter, all);
        return !want.OrderBy(x => x, StringComparer.Ordinal).SequenceEqual(now.OrderBy(x => x, StringComparer.Ordinal));
    }

    /// <summary>Does what is on screen differ from what a saved view opens as? (A list view's calendar mode doesn't matter.) The web's presentationDiffers.</summary>
    public static bool PresentationDiffers(SavedView v, bool calendar, bool week) =>
        v.Calendar != calendar || calendar && (v.CalendarMode == "week") != week;

    /// <summary>The person may change the view: the server says so (<see cref="SavedView.CanEdit"/>), else their own, or a shared one as owner or admin of its
    /// workspace (<paramref name="roleOf"/> reads the role there).</summary>
    public static bool CanChange(SavedView v, string? me, Func<string?, string?> roleOf) =>
        v.CanEdit ?? (v.OwnerId == me || v.Shared && roleOf(v.SharedWorkspaceId) is "owner" or "admin");

    // ---- quick add, bulk ----

    /// <summary>Quick add's targets (the core's quick_add_targets): the selected workspaces the user may add to (never a viewer's), or every such workspace
    /// when none of the selected ones takes tasks. Starts on the only one, else the last used, else the default workspace, else the first.</summary>
    public static QuickAddTargetsInfo QuickAddTargets(IReadOnlyList<WorkspaceInfo> all, IReadOnlyList<string> filter, string? lastUsed, string? defaultWs)
    {
        var editable = all.Where(w => w.Role != "viewer").ToList();
        var picked = editable.Where(w => filter.Contains(w.Id)).ToList();
        var offered = picked.Count > 0 ? picked : editable;
        bool Has(string? id) => id is not null && offered.Any(w => w.Id == id);
        var start = offered.Count == 1 ? offered[0].Id : Has(lastUsed) ? lastUsed : Has(defaultWs) ? defaultWs : offered.FirstOrDefault()?.Id;
        return new QuickAddTargetsInfo(offered, start);
    }

    /// <summary>The picked tasks a bulk change may touch, and how many it leaves alone as view only (the task's own workspace role decides).</summary>
    public static (List<string> Editable, int ViewOnly) Partition(IEnumerable<string> ids, Func<string, bool?> editable)
    {
        var ok = new List<string>(); var viewOnly = 0;
        foreach (var id in ids)
        {
            if (editable(id) == false) viewOnly++;
            else ok.Add(id);
        }
        return (ok, viewOnly);
    }

    /// <summary>The first workspace (by name) a bulk Assign candidate is not in, for "Not in X"; null when they are in all.</summary>
    public static string? NotIn(AssignCandidateInfo c, IReadOnlyList<WorkspaceInfo> all) =>
        c.MissingWorkspaceIds.Count == 0 ? null : all.FirstOrDefault(w => c.MissingWorkspaceIds.Contains(w.Id))?.Name ?? "";

    /// <summary>The bulk tag menu across workspaces: one row per tag name (existing tags only); ticked when every picked task carries a tag of that name.</summary>
    public static IReadOnlyList<(MergedName Tag, bool All)> BulkTagRows(IReadOnlyList<MergedName> tags, IReadOnlyList<IReadOnlyList<string>> taskTagIds) =>
        tags.Select(t => (t, taskTagIds.Count > 0 && taskTagIds.All(own => own.Any(t.Ids.Contains)))).ToList();
}
