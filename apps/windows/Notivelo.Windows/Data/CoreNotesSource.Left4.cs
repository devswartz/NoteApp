using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

// Saved task views and backlinks over the core. Tasks across workspaces (rewrite/tasks-ws-core, docs/rewrite/tasks-workspaces-calendar.md §2): a view belongs to the
// user and spans workspaces (saved_views / create / update / delete_saved_view); a shared view belongs to one workspace and is listed only while that workspace is
// in the Tasks filter. Servers without "saved-views" are served by the core from the old per-workspace calls. The stored list answers at once
// (cached_saved_views), the server's follows; the core's SavedViewsListener (server events, started after sign-in) reloads it. A call answers one sentence on failure.
internal sealed partial class CoreNotesSource
{
    private IReadOnlyList<SavedView> _views = Array.Empty<SavedView>();
    private string? _viewsFor;
    private string? _viewsAsked;
    private DateTime _viewsTried = DateTime.MinValue;
    private bool _eventsStarted;

    public bool CanSaveViews => true;
    /// <summary>Every personal view and the shared views of the selected workspaces, as last read.</summary>
    public IReadOnlyList<SavedView> SavedViews => _views.Where(v => TasksAcrossRules.Listed(v, _taskWs)).ToList();

    private static SavedView Map(N.SavedViewInfo v) => new(v.Id, v.Name, v.QueryJson, v.SharedWorkspaceId is not null, v.OwnerId, v.Position,
        v.AllWorkspaces ? Array.Empty<string>() : v.WorkspaceIds, v.SharedWorkspaceId, v.ScopeGone, v.Presentation == N.SavedViewPresentation.Calendar,
        v.CalendarMode switch { N.SavedViewCalendarMode.Week => "week", N.SavedViewCalendarMode.Month => "month", _ => null }, v.CanEdit);

    private static N.SavedViewCalendarMode? Mode(bool calendar, string? mode) =>
        !calendar ? null : mode == "week" ? N.SavedViewCalendarMode.Week : N.SavedViewCalendarMode.Month;

    /// <summary>The key of the list asked for: the views are read for all workspaces (shared ones are filtered on the device), once per sign-in unless forced.</summary>
    private const string ViewsKey = "all";

    public async void LoadSavedViews(bool force = false)
    {
        if (_disposed) return;
        StartServerEvents();
        if (!force && (_viewsFor == ViewsKey || _viewsAsked == ViewsKey && DateTime.UtcNow - _viewsTried < TimeSpan.FromSeconds(30))) return;
        _viewsAsked = ViewsKey; _viewsTried = DateTime.UtcNow;
        try
        {
            // the stored list first (offline, or while the server answers)
            if (_viewsFor is null && await Task.Run(() => Try(() => _session.Core.CachedSavedViews(Array.Empty<string>()))) is { } stored && !_disposed)
            {
                _views = stored.Select(Map).ToList();
                Raise();
            }
            var list = await _session.CallAsync(c => c.SavedViews(Array.Empty<string>()));
            if (_disposed) return;
            _views = list.Select(Map).ToList();
            _viewsFor = ViewsKey;
            Raise();
        }
        catch (Exception) { }   // offline or signed out: the stored list stays, the next ask (30 s later) tries again
    }

    /// <summary>Server events (the core's events socket): a view changed on another device or by an admin, so the list is read again. Once per source.</summary>
    private void StartServerEvents()
    {
        if (_eventsStarted || _disposed || _session.Unconfirmed) return;
        _eventsStarted = true;
        try
        {
            _session.Core.SetSavedViewsListener(new ViewsHook(this));
            _session.Core.StartServerEvents();
        }
        catch (Exception e) { System.Diagnostics.Debug.WriteLine("server events: " + e.Message); }
    }

    private void StopServerEvents()
    {
        if (!_eventsStarted) return;
        try { _session.Core.SetSavedViewsListener(null); _session.Core.StopServerEvents(); } catch (Exception) { }
        _eventsStarted = false;
    }

    /// <summary>Hears the core's "views changed" off the UI thread; hops to it and reads the list again.</summary>
    private sealed class ViewsHook : N.SavedViewsListener
    {
        private readonly CoreNotesSource _owner;
        public ViewsHook(CoreNotesSource owner) { _owner = owner; }

        public void OnSavedViewsChanged()
        {
            try { _owner._session.Post(() => { if (!_owner._disposed) _owner.LoadSavedViews(true); }); } catch { }
        }
    }

    private void PutView(SavedView v)
    {
        _views = _views.Where(x => x.Id != v.Id).Append(v).OrderBy(x => x.Position).ToList();
        Raise();
    }

    public Task<PageToolResult<SavedView>> CreateSavedView(string name, string queryJson, bool shared) =>
        CreateSavedViewIn(name, queryJson, TasksAcrossRules.ScopeOf(_taskWs, Workspaces), false, null);

    public async Task<PageToolResult<SavedView>> CreateSavedViewIn(string name, string queryJson, IReadOnlyList<string> workspaceIds, bool calendar, string? calendarMode)
    {
        if (SavedViewRules.CleanName(name) is not { } clean) return PageToolResult<SavedView>.Fail("Give the view a name.");
        var ids = workspaceIds.ToArray();
        var r = await Tool(async () => Map(await _session.CallAsync(c => c.CreateSavedView(clean, queryJson, ids,
            calendar ? N.SavedViewPresentation.Calendar : N.SavedViewPresentation.List, Mode(calendar, calendarMode), null))));
        if (r.Ok && r.Value is { } v) PutView(v);
        return r;
    }

    public Task<string?> UpdateSavedView(string id, string? name = null, string? queryJson = null, bool? shared = null)
    {
        // the old "Share with the workspace": the workspace in hand, or the view's single one
        string? shareIn = null;
        if (shared == true) shareIn = _views.FirstOrDefault(v => v.Id == id) is { WorkspaceIds: { Count: 1 } one } ? one[0] : _wsId;
        return ChangeSavedView(id, new SavedViewChange(name, queryJson, ShareIn: shareIn, Unshare: shared == false));
    }

    public async Task<string?> ChangeSavedView(string id, SavedViewChange change)
    {
        string? clean = null;
        if (change.Name is not null && (clean = SavedViewRules.CleanName(change.Name)) is null) return "Give the view a name.";
        var changes = new N.SavedViewChanges(
            Name: clean, QueryJson: change.QueryJson, WorkspaceIds: change.WorkspaceIds?.ToArray(),
            Presentation: change.Calendar is { } cal ? (cal ? N.SavedViewPresentation.Calendar : N.SavedViewPresentation.List) : null,
            CalendarMode: change.Calendar == true ? Mode(true, change.CalendarMode) : null, ClearCalendarMode: change.Calendar == false,
            Position: null, ShareInWorkspace: change.ShareIn, Unshare: change.Unshare);
        var r = await Tool(async () => Map(await _session.CallAsync(c => c.UpdateSavedView(id, changes))));
        if (!r.Ok) return r.Error;
        if (r.Value is { } v) PutView(v);
        return null;
    }

    public async Task<string?> DeleteSavedView(string id)
    {
        var err = await Do(c => { c.DeleteSavedView(id); return null; });
        if (err is not null) return err;
        _views = _views.Where(x => x.Id != id).ToList();
        Raise();
        return null;
    }

    public Task<PageToolResult<IReadOnlyList<BacklinkItem>>> LoadBacklinks(string pageId) => Tool<IReadOnlyList<BacklinkItem>>(async () =>
    {
        var list = await _session.CallAsync(c => c.Backlinks(pageId));
        return list.Select(b => new BacklinkItem(b.PageId, b.Title, b.Icon, b.NotebookName.Length > 0 ? b.NotebookName + " › " + b.SectionName : b.SectionName, Ago(b.UpdatedAt))).ToList();
    });
}
