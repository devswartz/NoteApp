using Tsk = System.Threading.Tasks.Task;

namespace Notivelo.Windows.Data;

// left4 on the sample data (offline test mode and screenshots): saved task views, backlinks and real task removal, all in memory.
public sealed partial class SampleNotesSource
{
    public bool CanSaveViews => true;

    private static string Query(Action<TaskViewState> set)
    {
        var s = new TaskViewState { Group = TaskGrouping.None };
        set(s);
        return SavedViewRules.ToQueryJson(s);
    }

    private readonly List<SavedView> _savedViews = new()
    {
        new("view-urgent", "Urgent this week", Query(s => { s.Priority.Add(1); s.Priority.Add(2); s.Due = TaskDueFilter.Week; s.Sort = TaskSort.Priority; }), false, Me, 1),
        new("view-mine", "Mine, by page", Query(s => { s.Assignee.Add("me"); s.Group = TaskGrouping.Page; }), true, Me, 2, SharedWorkspaceId: "sample"),
        // tasks across workspaces (NOTIVELO_SAMPLE_WORKSPACES=2): a view shared in the second workspace, listed only while that workspace is in the filter, and a
        // personal calendar view whose only workspace was deleted (kept, asks to pick again)
        new("view-side", "Side triage", Query(s => s.Due = TaskDueFilter.Overdue), true, "u2", 3, SharedWorkspaceId: "side", CanEdit: false),
        new("view-gone", "Old project", Query(_ => { }), false, Me, 4, WorkspaceIds: new[] { "gone" }, ScopeGone: true, Calendar: true, CalendarMode: "week"),
    };

    /// <summary>A second workspace (a viewer's) for the tasks-across-workspaces UI tests: NOTIVELO_SAMPLE_WORKSPACES=2. Without it the sample has one workspace, as before.</summary>
    private static bool TwoWorkspaces => Environment.GetEnvironmentVariable("NOTIVELO_SAMPLE_WORKSPACES") == "2";

    private List<string> _taskWs = new();
    public IReadOnlyList<string> TaskWorkspaceFilter => _taskWs;
    public void SetTaskWorkspaceFilter(IReadOnlyList<string> workspaceIds)
    {
        _taskWs = workspaceIds.Where(id => Workspaces.Any(w => w.Id == id)).Distinct().ToList();
        if (_taskWs.Count == Workspaces.Count) _taskWs.Clear();
        Log("task workspaces " + (_taskWs.Count == 0 ? "all" : string.Join(",", _taskWs)));
        _tasksVersion++;
        Raise();
    }

    public IReadOnlyList<SavedView> SavedViews => _savedViews
        .Where(v => TwoWorkspaces || v.SharedWorkspaceId != "side" && !v.ScopeGone)
        .Where(v => TasksAcrossRules.Listed(v, _taskWs)).ToList();
    public void LoadSavedViews(bool force = false) { }

    public Task<PageToolResult<SavedView>> CreateSavedView(string name, string queryJson, bool shared) =>
        CreateSavedViewIn(name, queryJson, TasksAcrossRules.ScopeOf(_taskWs, Workspaces), false, null);

    public Task<PageToolResult<SavedView>> CreateSavedViewIn(string name, string queryJson, IReadOnlyList<string> workspaceIds, bool calendar, string? calendarMode)
    {
        if (SavedViewRules.CleanName(name) is not { } clean) return Tsk.FromResult(PageToolResult<SavedView>.Fail("Give the view a name."));
        var v = new SavedView(NewId("view"), clean, queryJson, false, Me, _savedViews.Count == 0 ? 1 : _savedViews.Max(x => x.Position) + 1,
            workspaceIds.ToList(), Calendar: calendar, CalendarMode: calendar ? calendarMode ?? "month" : null);
        _savedViews.Add(v);
        Log("view create " + clean + (workspaceIds.Count > 0 ? " in " + string.Join(",", workspaceIds) : "") + (calendar ? " calendar" : ""));
        Raise();
        return Tsk.FromResult(new PageToolResult<SavedView>(v));
    }

    public Task<string?> UpdateSavedView(string id, string? name = null, string? queryJson = null, bool? shared = null) =>
        ChangeSavedView(id, new SavedViewChange(name, queryJson, ShareIn: shared == true ? CurrentWorkspaceId ?? "sample" : null, Unshare: shared == false));

    public Task<string?> ChangeSavedView(string id, SavedViewChange change)
    {
        var i = _savedViews.FindIndex(v => v.Id == id);
        if (i < 0) return Tsk.FromResult<string?>("That view is gone.");
        var cur = _savedViews[i];
        string? clean = null;
        if (change.Name is not null && (clean = SavedViewRules.CleanName(change.Name)) is null) return Tsk.FromResult<string?>("Give the view a name.");
        var next = cur with { Name = clean ?? cur.Name, QueryJson = change.QueryJson ?? cur.QueryJson };
        if (change.WorkspaceIds is { } ws) next = next with { WorkspaceIds = ws.ToList(), ScopeGone = false };
        if (change.Calendar is { } cal) next = next with { Calendar = cal, CalendarMode = cal ? change.CalendarMode ?? "month" : null };
        if (change.ShareIn is { } shareWs) next = next with { Shared = true, SharedWorkspaceId = shareWs, WorkspaceIds = new[] { shareWs } };
        if (change.Unshare) next = next with { Shared = false, SharedWorkspaceId = null };
        _savedViews[i] = next;
        Log("view update " + next.Name + (change.WorkspaceIds is { } w2 ? " workspaces " + (w2.Count == 0 ? "all" : string.Join(",", w2)) : "")
            + (change.Calendar is { } c2 ? (c2 ? " calendar " + next.CalendarMode : " list") : "") + (change.ShareIn is { } si ? " shared in " + si : ""));
        Raise();
        return Tsk.FromResult<string?>(null);
    }

    public Task<string?> DeleteSavedView(string id)
    {
        var gone = _savedViews.RemoveAll(v => v.Id == id) > 0;
        if (gone) { Log("view delete " + id); Raise(); }
        return Tsk.FromResult<string?>(gone ? null : "That view is gone.");
    }

    // ---- backlinks: which sample pages link to which ----

    private static readonly Dictionary<string, string[]> Links = new()
    {
        ["canvas"] = new[] { "sandbox", "tasks" }, ["blocks"] = new[] { "lists" }, ["uitest"] = new[] { "canvas" },
    };

    public Task<PageToolResult<IReadOnlyList<BacklinkItem>>> LoadBacklinks(string pageId)
    {
        IReadOnlyList<BacklinkItem> list = !Links.TryGetValue(pageId, out var from)
            ? Array.Empty<BacklinkItem>()
            : from.Where(id => _pages.ContainsKey(id)).Select(id => new BacklinkItem(id, _pages[id].Title, null, "Look reference › Corpus", "2h ago")).ToList();
        return Tsk.FromResult(new PageToolResult<IReadOnlyList<BacklinkItem>>(list));
    }

    // ---- tasks gone for good (the bulk bar, the task sheet) ----

    private bool RemoveTask(string id)
    {
        var found = false;
        foreach (var key in _groups.Keys.ToList())
            _groups[key] = _groups[key].Select(g =>
            {
                var rest = g.Tasks.Where(t => t.Id != id).ToList();
                if (rest.Count != g.Tasks.Count) found = true;
                return g with { Tasks = rest, Count = rest.Count };
            }).Where(g => g.Tasks.Count > 0).ToList();
        _made.Remove(id);
        foreach (var l in _onPage.Values) l.Remove(id);
        return found;
    }
}
