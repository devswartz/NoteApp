using System.Globalization;
using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

// Unified workspaces over the core (phase 5; the contract is docs/design/unified-workspaces-native-api.md). Every workspace is synced and stored; the tree of each
// is kept in _trees and the task list spans them all. With the phase-4 core (NV_UNIFIED: the bindings have sync_all) the account-wide calls are used: sync_all /
// resync_all, cached_account_tree (my_role, only_me, admins' other notebooks, the default workspace), search_all, the notebook grants, create_task_with_audience.
// Without it (an older core) the same screens run on the per-workspace calls: sync_workspace in turn, search per workspace, grants mapped onto notebook visibility +
// shares (a Team can't be granted), roles derived the old way.
internal sealed partial class CoreNotesSource
{
    private readonly Dictionary<string, (GrantLevel Role, bool OnlyMe)> _access = new();
    private readonly Dictionary<string, IReadOnlyList<OtherNotebookInfo>> _others = new();
    private Dictionary<string, N.PageMeta> _allPages = new();
    private Dictionary<string, string> _pageWs = new();
    private readonly Dictionary<string, N.TaskTeam> _teamsAll = new();
    private readonly Dictionary<string, N.TaskTag> _tagsAll = new();
    private string? _defaultWs, _adminWs;
    private bool _unified;
    private List<string> _taskWs = new();

    public bool UnifiedServer => _unified;
    public string? DefaultWorkspaceId => _defaultWs is { } d && _workspaces.Any(w => w.Id == d) ? d : _workspaces.FirstOrDefault()?.Id;

    /// <summary>Where Settings › Workspaces' panels act: the workspace opened there, else the one in hand.</summary>
    private string? AdminWs => _adminWs is { } a && _workspaces.Any(w => w.Id == a) ? a : _wsId;
    public string? FocusedWorkspaceId => AdminWs;
    private N.WorkspaceMember[]? _adminMembers;
    public void FocusWorkspace(string? workspaceId)
    {
        if (workspaceId == _adminWs) return;
        _adminWs = workspaceId; _adminMembers = null;
        if (workspaceId is { } ws && ws != _wsId) _ = LoadFocusMembers(ws);
    }

    private async Task LoadFocusMembers(string ws)
    {
        try
        {
            var list = await _session.CallAsync(c => c.Members(ws));
            if (ws == _adminWs && !_disposed) { _adminMembers = list; Raise(); }
        }
        catch (Exception) { }
    }

    public IReadOnlyList<string> TaskWorkspaceFilter => _taskWs;
    public void SetTaskWorkspaceFilter(IReadOnlyList<string> workspaceIds)
    {
        _taskWs = workspaceIds.Where(id => _workspaces.Any(w => w.Id == id)).Distinct().ToList();
        if (_taskWs.Count == _workspaces.Length) _taskWs.Clear();   // every chip on is "All workspaces"
        _tasksVersion++;
        Raise();
    }

    public string? WorkspaceOfPage(string pageId) => _pageWs.GetValueOrDefault(pageId) ?? (_tree?.Pages.Any(p => p.Id == pageId) == true ? _wsId : null);
    public string? WorkspaceOfNotebook(string notebookId) => _trees.FirstOrDefault(kv => kv.Value.Notebooks.Any(n => n.Id == notebookId)).Key;
    /// <summary>A page of another workspace is opened (search, a task, a link): that workspace is the one in hand and its notebook shows in the sidebar.</summary>
    public void FollowPage(string pageId)
    {
        if (WorkspaceOfPage(pageId) is not { } ws || ws == _wsId) return;
        SelectWorkspace(ws);
        if (_tree is { } t && t.Pages.FirstOrDefault(p => p.Id == pageId) is { } pg && t.Sections.FirstOrDefault(x => x.Id == pg.SectionId) is { } sec) SelectNotebook(sec.NotebookId);
    }

    public bool IsLocalId(string id) => IsLocalPage(id);

    private N.PageMeta? AnyPage(string pageId) => _allPages.GetValueOrDefault(pageId);

    public PageSummary? PageElsewhere(string pageId) => AnyPage(pageId) is { } p
        ? new PageSummary(p.Id, p.Title.Length == 0 ? "Untitled" : p.Title, _tasks.Count(t => !t.Done && t.PageId == p.Id), p.Icon, p.Locked)
        : null;

    private void RebuildIndex()
    {
        var pages = new Dictionary<string, N.PageMeta>();
        var where = new Dictionary<string, string>();
        foreach (var (ws, tree) in _trees)
            foreach (var p in tree.Pages) { pages[p.Id] = p; where[p.Id] = ws; }
        _allPages = pages; _pageWs = where;
    }

    /// <summary>Replace one workspace's share of the task list.</summary>
    private void SetWorkspaceTasks(string ws, N.Task[] fresh, N.TaskDetail[]? details)
    {
        _tasks = _tasks.Where(t => t.WorkspaceId != ws).Concat(fresh).ToArray();
        KeepDetails(details);
    }

    /// <summary>The list rows don't say who created a task, and that decides whether an unassigned one is mine: every list comes with its details, from the store.</summary>
    private void KeepDetails(IEnumerable<N.TaskDetail>? details)
    {
        if (details is not null) foreach (var d in details) _details[d.Id] = d;
    }

    /// <summary>A workspace's tasks from the server, with the details the core stored with them. Runs on the core's call queue.</summary>
    private static (N.Task[] Tasks, N.TaskDetail[]? Details) TasksWithDetails(N.Core c, string ws)
    {
        var tasks = c.Tasks(ws);
        return (tasks, Try(() => c.CachedTaskDetails(ws)));
    }

    /// <summary>Every workspace's tree (and tasks) as the store has them, plus the account extras (roles, default workspace, admins' other notebooks).</summary>
    private async Task LoadAllStored(bool tasks)
    {
        var ids = _workspaces.Select(w => w.Id).ToArray();
        if (ids.Length == 0 || _disposed) return;
        var core = _session.Core;
        var r = await Task.Run(() =>
        {
            var per = ids.Select(id => (Id: id, Tree: Try(() => core.CachedTree(id)), Tasks: tasks ? Try(() => core.CachedTasks(id)) : null,
                Details: tasks ? Try(() => core.CachedTaskDetails(id)) : null)).ToList();
#if NV_UNIFIED
            var acct = Try(() => core.CachedAccountTree());
#else
            object? acct = null;
#endif
            return (per, acct);
        });
        if (_disposed) return;
        foreach (var p in r.per) if (p.Tree is not null) _trees[p.Id] = p.Tree;
        if (tasks)
        {
            var merged = new List<N.Task>();
            foreach (var p in r.per) { merged.AddRange(p.Tasks ?? _tasks.Where(t => t.WorkspaceId == p.Id)); KeepDetails(p.Details); }
            _tasks = merged.ToArray(); _tasksVersion++;
        }
#if NV_UNIFIED
        if (r.acct is { } a) ApplyAccount(a);
#endif
        if (_tree is not null) { Loading = false; LoadError = null; }
    }

#if NV_UNIFIED
    private static GrantLevel Level(N.GrantRole r) => r switch { N.GrantRole.View => GrantLevel.View, N.GrantRole.Edit => GrantLevel.Edit, _ => GrantLevel.Manage };
    private static N.GrantRole Role(GrantLevel r) => r switch { GrantLevel.View => N.GrantRole.View, GrantLevel.Edit => N.GrantRole.Edit, _ => N.GrantRole.Manage };
    private static GrantKind Kind(N.GrantPrincipalKind k) => k switch { N.GrantPrincipalKind.Team => GrantKind.Team, N.GrantPrincipalKind.Workspace => GrantKind.Workspace, _ => GrantKind.User };
    private static N.GrantPrincipalKind Kind(GrantKind k) => k switch { GrantKind.Team => N.GrantPrincipalKind.Team, GrantKind.Workspace => N.GrantPrincipalKind.Workspace, _ => N.GrantPrincipalKind.User };

    private void ApplyAccount(N.AccountTree a)
    {
        _unified = a.Unified;
        _defaultWs = a.DefaultWorkspaceId;
        _access.Clear();
        foreach (var w in a.Workspaces)
        {
            foreach (var n in w.Notebooks) _access[n.Id] = (Level(n.MyRole), n.OnlyMe);
            _others[w.Id] = w.OtherNotebooks.Select(o => new OtherNotebookInfo(o.Id, o.WorkspaceId, o.Name, o.Color, o.CreatedByName)).ToList();
        }
    }
#endif

    /// <summary>Your role on a notebook: the server's (unified), else derived the old way (viewer: View; a private notebook you see is yours or shared with you;
    /// shared: owners/admins Manage, members Edit).</summary>
    private (GrantLevel Role, bool OnlyMe) AccessOf(N.Notebook n, string wsRole)
    {
        if (_access.TryGetValue(n.Id, out var a)) return a;
        if (wsRole == "viewer") return (GrantLevel.View, false);
        if (n.Visibility == "private") return (GrantLevel.Manage, true);
        return (wsRole is "owner" or "admin" ? GrantLevel.Manage : GrantLevel.Edit, false);
    }

    private IReadOnlyList<Notebook> NotebooksOf(string ws, N.Tree tree, Func<N.Section, Section>? build)
    {
        var role = _workspaces.FirstOrDefault(w => w.Id == ws)?.Role ?? "member";
        return tree.Notebooks.OrderBy(n => n.Position).Select(n =>
        {
            var (lvl, only) = AccessOf(n, role);
            return new Notebook(n.Id, n.Name, n.Name.Length > 0 ? n.Name[..1].ToUpperInvariant() : "N", n.Color, n.Visibility == "private",
                build is null ? Array.Empty<Section>() : tree.Sections.Where(s => s.NotebookId == n.Id && s.ParentId is null).OrderBy(s => s.Position).Select(build).ToList(),
                lvl, only, ws);
        }).ToList();
    }

    public IReadOnlyList<WorkspaceGroup> NotebookGroups => _workspaces.Select(w => new WorkspaceGroup(w.Id, w.Name, w.Role, w.Id == DefaultWorkspaceId,
        w.Id == _wsId ? _notebooks : _trees.TryGetValue(w.Id, out var t) ? NotebooksOf(w.Id, t, null) : Array.Empty<Notebook>(),
        _others.GetValueOrDefault(w.Id) ?? Array.Empty<OtherNotebookInfo>())).ToList();

    public void OpenNotebook(string workspaceId, string notebookId)
    {
        if (workspaceId != _wsId) SelectWorkspace(workspaceId);
        SelectNotebook(notebookId);
    }

    /// <summary>One sync of every workspace on the core thread: sync_all, or each workspace's feed in turn (the one in hand first) merged into one summary.</summary>
    private static (N.SyncSummary Summary, string[] Forgotten, bool Unified) SyncAllOn(N.Core c, bool everything, string[] ids)
    {
#if NV_UNIFIED
        var a = everything ? c.ResyncAll() : c.SyncAll();
        return (a.Summary, a.ForgottenWorkspaceIds, a.Unified);
#else
        N.SyncSummary? merged = null;
        var forgotten = new List<string>();
        foreach (var ws in ids)
        {
            var s = everything ? c.ResyncWorkspace(ws) : c.SyncWorkspace(ws);
            if (s.Forgotten) forgotten.Add(ws);
            merged = merged is null ? s : merged with
            {
                TreeChanged = merged.TreeChanged || s.TreeChanged, TasksChanged = merged.TasksChanged || s.TasksChanged,
                Pages = merged.Pages.Concat(s.Pages).ToArray(), LockedPages = merged.LockedPages.Concat(s.LockedPages).ToArray(),
                RemovedPages = merged.RemovedPages.Concat(s.RemovedPages).ToArray(), Resynced = merged.Resynced || s.Resynced, Forgotten = false,
                Legacy = merged.Legacy || s.Legacy, Offline = merged.Offline || s.Offline, Sent = merged.Sent + s.Sent, Waiting = s.Waiting,
                Refused = merged.Refused.Concat(s.Refused).ToArray(), Remapped = merged.Remapped.Concat(s.Remapped).ToArray(), QueuedPages = merged.QueuedPages.Concat(s.QueuedPages).Distinct().ToArray(),
            };
            if (s.Offline) break;   // the network is down: the others would only wait for it too
        }
        merged ??= new N.SyncSummary(false, false, Array.Empty<string>(), Array.Empty<string>(), Array.Empty<string>(), false, false, false, false, 0, 0,
            Array.Empty<string>(), Array.Empty<N.IdRemap>(), Array.Empty<string>());
        return (merged, forgotten.ToArray(), false);
#endif
    }

    private string[] SyncOrder() => _workspaces.Select(w => w.Id).OrderBy(id => id == _wsId ? 0 : 1).ToArray();

    // ---- default workspace ----

    public async Task<string?> SetDefaultWorkspace(string workspaceId)
    {
#if NV_UNIFIED
        var err = await Do(c => { c.SetDefaultWorkspace(workspaceId); return null; });
        if (err is null) { _defaultWs = workspaceId; Raise(); }
        return err;
#else
        await Task.CompletedTask;
        return "Choosing a default workspace needs a newer server.";
#endif
    }

    // ---- notebooks: create (private to you, Share next), grants, the admin list ----

    public async Task<TreeResult> CreateNotebookIn(string workspaceId, string name)
    {
        var r = await Queue(c => c.QueueCreateNotebook(workspaceId, name, "", "private"), workspaceId);
        if (r.Ok && r.Id is { } id)
        {
            if (workspaceId != _wsId) SelectWorkspace(workspaceId);
            if (_notebooks.Any(n => n.Id == id)) { _notebookId = id; Raise(); }
        }
        return r;
    }

    private async Task<PageToolResult<T>> GrantTool<T>(Func<Task<T>> call)
    {
        try { return new PageToolResult<T>(await call()); }
        catch (OperationCanceledException) { return PageToolResult<T>.Fail("You were signed out. Sign in again."); }
        catch (N.CoreException.Server s) when (UnifiedRules.GrantError(s.code) is { } words) { return PageToolResult<T>.Fail(words); }
        catch (Exception e) { NoteNetwork(e); return PageToolResult<T>.Fail(ErrorText.Message(e)); }
    }

    /// <summary>After a grant change: the stored tree (my_role / only_me) again.</summary>
    private async Task AfterGrantChange(string notebookId)
    {
#if NV_UNIFIED
        await LoadAllStored(false);
        Rebuild(); Raise();
#else
        var ws = WorkspaceOfNotebook(notebookId) ?? _wsId;
        if (ws is null) return;
        try { var tree = await _session.CallAsync(c => c.Tree(ws)); _trees[ws] = tree; Rebuild(); Raise(); } catch (Exception) { }
#endif
    }

#if NV_UNIFIED
    private static NotebookGrantsInfo Map(N.NotebookGrants g) => new(g.NotebookId, g.WorkspaceId, g.CreatedBy,
        g.Grants.Select(x => new GrantInfo(Kind(x.PrincipalKind), x.PrincipalId, Level(x.Role), x.Name ?? "")).ToList());

    public Task<PageToolResult<NotebookGrantsInfo>> LoadGrants(string notebookId) => GrantTool(async () => Map(await _session.CallAsync(c => c.NotebookGrants(notebookId))));

    public async Task<PageToolResult<NotebookGrantsInfo>> AddGrant(string notebookId, GrantKind kind, string principalId, GrantLevel role)
    {
        var r = await GrantTool(async () => Map(await _session.CallAsync(c => c.AddNotebookGrant(notebookId, Kind(kind), principalId, Role(role)))));
        if (r.Ok) await AfterGrantChange(notebookId);
        return r;
    }

    public async Task<PageToolResult<NotebookGrantsInfo>> RemoveGrant(string notebookId, GrantKind kind, string principalId)
    {
        var r = await GrantTool(async () => Map(await _session.CallAsync(c => c.RemoveNotebookGrant(notebookId, Kind(kind), principalId))));
        if (r.Ok) await AfterGrantChange(notebookId);
        return r;
    }

    public Task<PageToolResult<ShareCandidatesInfo>> LoadShareCandidates(string workspaceId) => GrantTool(async () =>
    {
        var s = await _session.CallAsync(c => c.ShareCandidates(workspaceId));
        return new ShareCandidatesInfo(s.WorkspaceId, s.WorkspaceName, s.People.Select(m => new MemberInfo(m.Id, m.Name, m.Email, m.Color, m.Role)).ToList(),
            s.Teams.Select(t => new TeamDetail(t.Id, t.Name, t.Color, t.ParentId, t.MemberIds)).ToList());
    });

    public Task<PageToolResult<IReadOnlyList<AdminNotebookInfo>>> LoadAdminNotebooks(string workspaceId) => GrantTool<IReadOnlyList<AdminNotebookInfo>>(async () =>
    {
        var (list, people) = await _session.CallAsync(c => (c.AdminNotebooks(workspaceId), Try(() => c.WorkspacePeople(workspaceId))));
        string? Name(string id) => people?.Members.FirstOrDefault(m => m.Id == id) is { } m ? (m.Name.Length > 0 ? m.Name : m.Email) : null;
        return list.Select(n => new AdminNotebookInfo(n.Id, n.Name, n.Color, n.CreatedBy, Name(n.CreatedBy), n.Mine, n.InTrash,
            n.Grants.Select(x => new GrantInfo(Kind(x.PrincipalKind), x.PrincipalId, Level(x.Role), x.Name ?? (x.PrincipalKind == N.GrantPrincipalKind.User ? Name(x.PrincipalId) ?? "" : ""))).ToList())).ToList();
    });

    public async Task<PageToolResult<NotebookMovePlan>> MoveNotebookToWorkspace(string notebookId, string workspaceId, bool dryRun)
    {
        try
        {
            var m = await _session.CallAsync(c => c.MoveNotebookToWorkspace(notebookId, workspaceId, dryRun));
            if (!dryRun) { await LoadAllStored(true); Rebuild(); Raise(); }
            return new(new NotebookMovePlan(m.RemovedAccess.ToList(), m.TeamsRemovedFromSharing.ToList(), m.Unassigned.Select(u => (u.Title, u.Name)).ToList(), m.DroppedTags.ToList(),
                m.TaskTeamsRemoved, m.SharedWithWorkspace, m.MovedTasks));
        }
        // a server from before the call answers 404 with no code
        catch (N.CoreException.Server s) when (s.status == 404 && s.code is null) { return PageToolResult<NotebookMovePlan>.Fail(Notivelo.Windows.Text.L10n.MoveNotebookOldServer); }
        catch (Exception e) { NoteNetwork(e); return PageToolResult<NotebookMovePlan>.Fail(ErrorText.Message(e)); }
    }

    public async Task<string?> TakeOverNotebook(string notebookId)
    {
        var r = await GrantTool(async () => Map(await _session.CallAsync(c => c.TakeOverNotebook(notebookId))));
        if (r.Ok) await AfterGrantChange(notebookId);
        return r.Error;
    }
#else
    /// <summary>The old model as grants: the creator Manage, each shared person Edit, "Everyone" (Edit) when the notebook is shared.</summary>
    private NotebookGrantsInfo MapShares(string notebookId, N.NotebookShares s)
    {
        var ws = WorkspaceOfNotebook(notebookId) ?? _wsId ?? "";
        var list = new List<GrantInfo> { new(GrantKind.User, s.CreatedBy, GrantLevel.Manage, "") };
        list.AddRange(s.UserIds.Where(u => u != s.CreatedBy).Select(u => new GrantInfo(GrantKind.User, u, GrantLevel.Edit, "")));
        if (s.Visibility != "private") list.Add(new GrantInfo(GrantKind.Workspace, ws, GrantLevel.Edit, ""));
        return new NotebookGrantsInfo(notebookId, ws, s.CreatedBy, list);
    }

    public Task<PageToolResult<NotebookGrantsInfo>> LoadGrants(string notebookId) =>
        GrantTool(async () => MapShares(notebookId, await _session.CallAsync(c => c.NotebookShares(notebookId))));

    public async Task<PageToolResult<NotebookGrantsInfo>> AddGrant(string notebookId, GrantKind kind, string principalId, GrantLevel role)
    {
        if (kind == GrantKind.Team) return PageToolResult<NotebookGrantsInfo>.Fail(UnifiedRules.GrantError("unified_required")!);
        var r = await GrantTool(async () => MapShares(notebookId, await _session.CallAsync(c =>
        {
            if (kind == GrantKind.Workspace) c.SetNotebookVisibility(notebookId, "shared");
            else { var s = c.NotebookShares(notebookId); if (!s.UserIds.Contains(principalId) && principalId != s.CreatedBy) c.SetNotebookShares(notebookId, s.UserIds.Append(principalId).ToArray()); }
            return c.NotebookShares(notebookId);
        })));
        if (r.Ok) await AfterGrantChange(notebookId);
        return r;
    }

    public async Task<PageToolResult<NotebookGrantsInfo>> RemoveGrant(string notebookId, GrantKind kind, string principalId)
    {
        var r = await GrantTool(async () => MapShares(notebookId, await _session.CallAsync(c =>
        {
            if (kind == GrantKind.Workspace) c.SetNotebookVisibility(notebookId, "private");
            else if (kind == GrantKind.User) { var s = c.NotebookShares(notebookId); c.SetNotebookShares(notebookId, s.UserIds.Where(u => u != principalId).ToArray()); }
            return c.NotebookShares(notebookId);
        })));
        if (r.Ok) await AfterGrantChange(notebookId);
        return r;
    }

    public Task<PageToolResult<ShareCandidatesInfo>> LoadShareCandidates(string workspaceId) => GrantTool(async () =>
    {
        var (people, teams) = await _session.CallAsync(c => (c.WorkspacePeople(workspaceId), Try(() => c.Teams(workspaceId))));
        return new ShareCandidatesInfo(workspaceId, _workspaces.FirstOrDefault(w => w.Id == workspaceId)?.Name ?? "the workspace",
            people.Members.Select(m => new MemberInfo(m.Id, m.Name, m.Email, m.Color, m.Role)).ToList(),
            (teams ?? Array.Empty<N.TaskTeam>()).Select(t => new TeamDetail(t.Id, t.Name, t.Color, t.ParentId, t.MemberIds)).ToList());
    });
#endif

    // ---- tasks: the audience of a new standalone task, the Teams of any workspace ----

    private Task<N.Task> CreateWithAudience(string ws, N.NewTaskInput input, TaskAudienceKind audience)
    {
#if NV_UNIFIED
        var a = audience switch { TaskAudienceKind.Team => N.TaskAudience.Team, TaskAudienceKind.Workspace => N.TaskAudience.Workspace, _ => N.TaskAudience.Private };
        if (a == N.TaskAudience.Team && input.TeamId is null) a = N.TaskAudience.Private;
        return _session.CallAsync(c => c.CreateTaskWithAudience(ws, input, a));
#else
        return _session.CallAsync(c => c.CreateTaskWith(ws, input));
#endif
    }

    public async Task<IReadOnlyList<TeamInfo>> TeamsOf(string workspaceId)
    {
        try
        {
            var teams = await _session.CallAsync(c => c.Teams(workspaceId));
            foreach (var t in teams) _teamsAll[t.Id] = t;
            return TaskLogic.Order(teams.Select(t => new TeamInfo(t.Id, t.Name, TaskLogic.TeamLabel(t.Name, t.ParentId is { } p ? teams.FirstOrDefault(x => x.Id == p)?.Name : null), t.Color, t.ParentId)).ToList());
        }
        catch (Exception) { return Array.Empty<TeamInfo>(); }
    }

    /// <summary>Teams, tags and full tasks of every workspace (task rows name a task's Team and tags whatever its workspace).</summary>
    private async Task LoadAllTeamsAndTags()
    {
        var ids = _workspaces.Select(w => w.Id).ToArray();
        try
        {
            var r = await _session.CallAsync(c => ids.Select(id => (Id: id, All: Try(() => c.TaskDetails(id)), Teams: Try(() => c.Teams(id)), Tags: Try(() => c.Tags(id)))).ToList());
            if (_disposed) return;
            foreach (var x in r)
            {
                if (x.All is not null) foreach (var d in x.All) _details[d.Id] = d;
                if (x.Teams is not null) { foreach (var t in x.Teams) _teamsAll[t.Id] = t; if (x.Id == _wsId) _teams = x.Teams; }
                if (x.Tags is not null) { foreach (var t in x.Tags) _tagsAll[t.Id] = t; if (x.Id == _wsId) _tags = x.Tags; }
            }
            _tasksVersion++;
            Raise();
        }
        catch (Exception) { }
    }

    // ---- search across workspaces ----

    public async Task<SearchOutcome?> SearchAllAsync(string query, IReadOnlyList<string> workspaceIds)
    {
        if (string.IsNullOrWhiteSpace(query) || _workspaces.Length == 0) return null;
        var q = query.Trim();
        var ids = workspaceIds.Count == 0 ? _workspaces.Select(w => w.Id).ToArray() : workspaceIds.ToArray();
        string WsName(string id) => _workspaces.FirstOrDefault(w => w.Id == id)?.Name ?? "";
        var label = UnifiedRules.ShowWorkspaceLabel(_workspaces.Length, workspaceIds);
        var today = Today();
        SearchTaskHit Task(N.TaskSearchHit h)
        {
            var due = h.Task.DueDate is { } d && DateOnly.TryParseExact(d, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var v) ? v : (DateOnly?)null;
            var (dl, tone) = DueText(due, today);
            return new SearchTaskHit(h.Task.Id, h.Task.Title.Length == 0 ? "Untitled task" : h.Task.Title, dl, tone, h.Task.Done, label ? WsName(h.Task.WorkspaceId) : null);
        }
        SearchPageHit Page(N.PageSearchHit h, string wsName) =>
            new(h.PageId, h.Title.Length == 0 ? "Untitled" : h.Title, h.Path, h.Snippet.Select(s => (s.Text, s.Matched)).ToList(), label ? wsName : null);
        try
        {
#if NV_UNIFIED
            var r = await _session.CallAsync(c => c.SearchAll(q, workspaceIds.ToArray(), null));
            return new SearchOutcome(r.Pages.Select(p => Page(p.Hit, p.WorkspaceName)).ToList(), r.Tasks.Select(Task).ToList());
#else
            var all = await _session.CallAsync(c => ids.Select(id => (Id: id, R: Try(() => c.Search(id, q, null)))).ToList());
            if (all.All(x => x.R is null)) return null;
            return new SearchOutcome(
                all.Where(x => x.R is not null).SelectMany(x => x.R!.Pages.Select(p => Page(p, WsName(x.Id)))).ToList(),
                all.Where(x => x.R is not null).SelectMany(x => x.R!.Tasks.Select(Task)).ToList());
#endif
        }
        catch (Exception) { return null; }
    }
}
