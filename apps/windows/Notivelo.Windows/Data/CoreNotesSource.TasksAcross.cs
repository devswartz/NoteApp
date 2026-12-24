using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

// Tasks across workspaces over the core (rewrite/tasks-ws-core; docs/rewrite/tasks-workspaces-calendar.md §4): the filter lists of the selected workspaces
// (task_facets: tags and teams merged by name, people by user id), quick add's targets, bulk changes per task with what was skipped (bulk_*_across), bulk Assign's
// candidates and each task's edit right from its own workspace (task_permissions). The stored facets answer at once, the server's follow.
internal sealed partial class CoreNotesSource
{
    private N.TaskFacets? _facets;
    private string? _facetsFor;
    private string? _facetsAsked;
    private DateTime _facetsTried = DateTime.MinValue;
    private Dictionary<string, N.TaskPermission> _perms = new();
    private long _permsAt = -1;

    private string FacetsKey => string.Join(",", TasksAcrossRules.Selected(_taskWs, Workspaces));

    /// <summary>The facets of the selected workspaces, if read for this selection.</summary>
    private N.TaskFacets? Facets => _facetsFor == FacetsKey ? _facets : null;

    public async void LoadTaskFacets()
    {
        if (_disposed || _workspaces.Length == 0) return;
        var key = FacetsKey;
        var ids = _taskWs.ToArray();
        if (_facetsFor == key || _facetsAsked == key && DateTime.UtcNow - _facetsTried < TimeSpan.FromSeconds(30)) return;
        _facetsAsked = key; _facetsTried = DateTime.UtcNow;
        try
        {
            if (await Task.Run(() => Try(() => _session.Core.CachedTaskFacets(ids))) is { } stored && !_disposed && FacetsKey == key)
            {
                _facets = stored; _facetsFor = key; _tasksVersion++; Raise();
            }
            var fresh = await _session.CallAsync(c => c.TaskFacets(ids));
            if (_disposed || FacetsKey != key) return;
            _facets = fresh; _facetsFor = key; _tasksVersion++;
            Raise();
        }
        catch (Exception) { }
    }

    /// <summary>Every tag of the selected workspaces, one per id, in the merged colour (the facets), else the tags this device has read.</summary>
    public IReadOnlyList<TagInfo> TaskTags()
    {
        if (Facets is { } f) return f.Tags.SelectMany(t => t.Ids.Select(id => new TagInfo(id, t.Name, t.Color))).ToList();
        var all = _tags.Concat(_tagsAll.Values).GroupBy(t => t.Id).Select(g => g.First());
        return all.OrderBy(t => t.Name, StringComparer.CurrentCultureIgnoreCase).Select(t => new TagInfo(t.Id, t.Name, t.Color)).ToList();
    }

    /// <summary>Every team of the selected workspaces, one per id with its parent in the same workspace (subteams match per workspace).</summary>
    public IReadOnlyList<TeamInfo> TaskTeams()
    {
        if (Facets is not { } f) return Teams();
        var wsOf = new Dictionary<string, string>();
        foreach (var t in f.Teams) for (var i = 0; i < t.Ids.Length && i < t.WorkspaceIds.Length; i++) wsOf[t.Ids[i]] = t.WorkspaceIds[i];
        var parentOf = new Dictionary<string, string>();
        foreach (var t in f.Teams)
            foreach (var sub in t.SubteamIds)
                if (wsOf.TryGetValue(sub, out var ws) && Array.IndexOf(t.WorkspaceIds, ws) is var at and >= 0 && at < t.Ids.Length) parentOf[sub] = t.Ids[at];
        var list = f.Teams.SelectMany(t => t.Ids.Select(id => new TeamInfo(id, t.Name, TaskLogic.TeamLabel(t.Name, t.ParentName), t.Color, parentOf.GetValueOrDefault(id)))).ToList();
        return TaskLogic.Order(list);
    }

    /// <summary>The people of the selected workspaces, once each.</summary>
    public IReadOnlyList<MemberInfo> TaskMembers()
    {
        if (Facets is not { } f) return Members();
        var mine = Members().ToDictionary(m => m.Id);
        return f.Members.Select(p => new MemberInfo(p.Id, p.Name, p.Email, p.Color, mine.TryGetValue(p.Id, out var m) ? m.Role : "member")).ToList();
    }

    public string? RoleIn(string? workspaceId) => workspaceId is null ? WorkspaceRole : _workspaces.FirstOrDefault(w => w.Id == workspaceId)?.Role;

    // ---- quick add ----

    private QuickAddTargetsInfo? _targets;
    private string? _targetsFor;

    /// <summary>The core's answer for this selection (it knows the workspace used last), else the same rule on the device.</summary>
    public QuickAddTargetsInfo QuickAddTargets()
    {
        var key = FacetsKey;
        if (_targetsFor != key) { _targetsFor = key; _targets = null; _ = LoadQuickAddTargets(key); }
        return _targets ?? TasksAcrossRules.QuickAddTargets(Workspaces, _taskWs, null, DefaultWorkspaceId);
    }

    private async Task LoadQuickAddTargets(string key)
    {
        try
        {
            var ids = _taskWs.ToArray();
            var t = await _session.CallAsync(c => c.QuickAddTargets(ids));
            if (_disposed || _targetsFor != key) return;
            _targets = new QuickAddTargetsInfo(t.Workspaces.Select(w => new WorkspaceInfo(w.Id, w.Name, w.Role)).ToList(), t.DefaultWorkspaceId);
        }
        catch (Exception) { }
    }

    // ---- edit rights per task ----

    /// <summary>The task's own permission (role in its workspace, the notebook's role for a task on a page), from the store; null when the core can't say.</summary>
    private N.TaskPermission? PermissionOf(string taskId)
    {
        if (_permsAt != _tasksVersion)
        {
            _permsAt = _tasksVersion;
            try { _perms = _session.Core.TaskPermissions(_tasks.Select(t => t.Id).ToArray()).ToDictionary(p => p.TaskId); }
            catch (Exception) { _perms = new(); }
        }
        return _perms.GetValueOrDefault(taskId);
    }

    // ---- bulk across workspaces ----

    private static N.TaskChanges ChangesOf(TaskPatch p) => new(
        Title: p.Title, Description: p.Description, Done: p.Done, Priority: p.Priority is { } q ? (byte)q : null,
        DueDate: p.DueDate, ClearDueDate: p.ClearDue, DueTime: p.DueTime, ClearDueTime: p.ClearDueTime, AssigneeId: p.AssigneeId, ClearAssignee: p.ClearAssignee,
        TeamId: p.TeamId, ClearTeam: p.ClearTeam, TagIds: p.TagIds, Recurrence: p.Recurrence, ClearRecurrence: p.ClearRecurrence);

    private async Task<BulkReport> Across(Func<N.Core, N.TaskBulkOutcome> work, int asked)
    {
        try
        {
            var r = await _session.CallAsync(work);
            await AfterTaskChange(r.Result, null);
            var undo = r.Result.Undo;
            int Count(N.TaskBulkSkipReason why) => r.Skipped.Count(s => s.Reason == why);
            var missing = Count(N.TaskBulkSkipReason.NoSuchTag) + Count(N.TaskBulkSkipReason.NoSuchTeam);
            var viewOnly = Count(N.TaskBulkSkipReason.ViewOnly);
            var changed = Math.Max(0, asked - r.Skipped.Length);
            return new BulkReport(null, changed, viewOnly, missing, r.Skipped.Length - viewOnly - missing,
                changed == 0 ? null : () => UndoTasks(undo), () => Across(work, asked));
        }
        catch (Exception e)
        {
            await AfterTaskChange(null, null);
            return BulkReport.Fail(Failed(e).Error ?? ErrorText.Message(e));
        }
    }

    public Task<BulkReport> BulkPatchAcross(IReadOnlyList<string> ids, TaskPatch patch)
    {
        var arr = ids.ToArray(); var ch = ChangesOf(patch);
        return Across(c => c.BulkSetTasksAcross(arr, ch), arr.Length);
    }

    public Task<BulkReport> BulkCompleteAcross(IReadOnlyList<string> ids, bool done)
    {
        var arr = ids.ToArray();
        return Across(c => c.BulkTasksAcross(arr, done ? N.TaskBulkAction.Complete : N.TaskBulkAction.Reopen), arr.Length);
    }

    public Task<BulkReport> BulkTagAcross(IReadOnlyList<string> ids, string tagName, bool add)
    {
        var arr = ids.ToArray();
        return Across(c => c.BulkTagTasksAcross(arr, tagName, add), arr.Length);
    }

    public async Task<IReadOnlyList<AssignCandidateInfo>> AssignCandidates(IReadOnlyList<string> ids)
    {
        try
        {
            var arr = ids.ToArray();
            var list = await _session.CallAsync(c => c.BulkAssignCandidates(arr));
            return list.Select(a => new AssignCandidateInfo(a.Id, a.Name, a.Email, a.Color, a.MissingWorkspaceIds)).ToList();
        }
        catch (Exception)
        {
            return TaskMembers().Where(m => m.Role != "viewer").Select(m => new AssignCandidateInfo(m.Id, m.Name, m.Email, m.Color, Array.Empty<string>())).ToList();
        }
    }
}
