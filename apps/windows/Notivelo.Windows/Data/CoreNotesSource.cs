using System.Globalization;
using Notivelo.Windows.Text;
using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

/// <summary>
/// <see cref="INotesSource"/> over the Rust core: workspaces, the notebook/section/page tree and the task list are loaded in the
/// background (the on-device copy first, then the server's) and the open page is a core <c>LivePage</c>. Everything here runs on the UI
/// thread except the core calls themselves (<see cref="AppSession.CallAsync"/>) and the live page's listener, which hops back through
/// <see cref="AppSession.Post"/>. <see cref="Changed"/> is raised on the UI thread.
/// </summary>
internal sealed partial class CoreNotesSource : INotesSource, IDisposable
{
    private readonly AppSession _session;
    private N.User _user;
    private N.Workspace[] _workspaces = Array.Empty<N.Workspace>();
    private string? _wsId;
    /// <summary>Every workspace's stored tree (unified workspaces: all of them are synced); <see cref="_tree"/> is the one in hand.</summary>
    private readonly Dictionary<string, N.Tree> _trees = new();
    private N.Tree? _tree
    {
        get => _wsId is { } w ? _trees.GetValueOrDefault(w) : null;
        set { if (_wsId is not { } w) return; if (value is null) _trees.Remove(w); else _trees[w] = value; }
    }
    /// <summary>Every workspace's tasks (one list across workspaces; the chips filter <see cref="Visible"/>).</summary>
    private N.Task[] _tasks = Array.Empty<N.Task>();
    private IReadOnlyList<Notebook> _notebooks = Array.Empty<Notebook>();
    private string? _notebookId;
    private bool _disposed;

    // the open page
    private string? _openId;
    private N.LivePage? _live;
    private N.PageInfo? _info;
    private PageState _state = PageState.Connecting;
    private string? _stateMessage;
    private int _gen, _attempts;

    public event EventHandler? Changed;

    public CoreNotesSource(AppSession session, N.User user)
    {
        _session = session;
        _user = user;
        ContentMapper.Unknown ??= new Action<string>(what => Notivelo.Windows.Controls.BoxTextView.LogText("content shown as plain text", what));
        Workspace = new Workspace("Workspace", "W", Initials(user.Name, user.Email), user.Name, user.Email);
        Loading = true;
    }

    public Workspace Workspace { get; private set; }
    public IReadOnlyList<WorkspaceInfo> Workspaces => _workspaces.Select(w => new WorkspaceInfo(w.Id, w.Name, w.Role)).ToList();
    public string? CurrentWorkspaceId => _wsId;
    public IReadOnlyList<Notebook> Notebooks => _notebooks;
    public string? CurrentNotebookId => _notebookId;
    public bool Loading { get; private set; }
    public string? LoadError { get; private set; }
    public string? InitialPageId => null;

    private void Raise() { if (!_disposed) { Changed?.Invoke(this, EventArgs.Empty); TryApplyPending(); } }

    private static string Initials(string name, string email)
    {
        var parts = name.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length >= 2) return (parts[0][..1] + parts[^1][..1]).ToUpperInvariant();
        if (parts.Length == 1) return parts[0][..Math.Min(2, parts[0].Length)].ToUpperInvariant();
        return string.IsNullOrEmpty(email) ? "?" : email[..1].ToUpperInvariant();
    }

    // ---- loading ----------------------------------------------------------------------------------------------

    /// <summary>Workspaces (the stored copy first), then the chosen workspace's tree and tasks. Opened from the store while the session is restored in the
    /// background (<see cref="AppSession.Unconfirmed"/>): the stored copy only, no network (<see cref="GoLive"/> loads from the server once it is back).
    /// Offline with a stored copy: the copy stays and the offline pill shows, not an error.</summary>
    public async void Start()
    {
        StartSync();
        try
        {
            if (_workspaces.Length == 0)
            {
                var cached = await Task.Run(() => _session.Core.CachedWorkspaces());
                if (cached is { Length: > 0 } && !_disposed) { _workspaces = cached; await LoadAllStored(true); PickWorkspace(); PrimeTaskPeople(); }
            }
            try { ShowLooks(await Task.Run(() => _session.Core.CachedWorkspaceLooks())); } catch (Exception) { }   // the stored icons and colours, also offline
            if (_session.Unconfirmed || _disposed) { Raise(); return; }
            var list = await _session.CallAsync(c => c.Workspaces());
            _workspaces = list;
            LoadError = list.Length == 0 ? "No workspaces yet. Create one in the web app." : null;
            Loading = false;
            await LoadAllStored(true);
            PickWorkspace();
            PrimeTaskPeople();
            Raise();
            _ = ShowRemovedWorkspacesAsync();   // workspaces the fresh list no longer has: "You no longer have access to …"
            _ = SyncNow(false);   // every workspace at once (unified workspaces)
            _ = LoadPageToolsAsync();
            _ = RefreshWorkspaceLooks();   // icons, colours and the account's workspace order
        }
        catch (OperationCanceledException) { }
        catch (Exception e) when (e is N.CoreException.Network && _workspaces.Length > 0)
        {
            NoteNetwork(e);   // the stored list stays; the offline pill says why
            Raise();
        }
        catch (Exception e)
        {
            Loading = false;
            LoadError = ErrorText.Message(e);
            Raise();
        }
    }

    private bool _hookDone, _nbHookDone;

    private void PickWorkspace()
    {
        if (_workspaces.Length == 0) return;
        var saved = AppSettings.Workspace(_session.ServerUrl);
        // dev hook: NOTIVELO_WORKSPACE=<part of a name> picks that workspace at startup (loopback servers only, like the sign-in hook)
        var hook = Environment.GetEnvironmentVariable("NOTIVELO_WORKSPACE");
        var hooked = hook is not null && _session.ServerUrl.Contains("127.0.0.1") && !_hookDone ? _workspaces.FirstOrDefault(w => w.Name.Contains(hook, StringComparison.OrdinalIgnoreCase)) : null;
        if (hooked is not null) _hookDone = true;
        var pick = hooked ?? _workspaces.FirstOrDefault(w => w.Id == _wsId) ?? _workspaces.FirstOrDefault(w => w.Id == saved) ?? _workspaces[0];
        if (pick.Id != _wsId || _tree is null) SelectWorkspace(pick.Id);
    }

    /// <summary>Make <paramref name="id"/> the workspace in hand (the notebook dropdown, a page or task of that workspace). Not a switch: every workspace is synced and
    /// the task list spans them all; this only decides which tree the sidebar's sections come from and where the per-workspace calls go.</summary>
    public async void SelectWorkspace(string id)
    {
        if (_disposed) return;
        var changed = id != _wsId;
        _wsId = id;
        AppSettings.SetWorkspace(_session.ServerUrl, id);
        var ws = _workspaces.FirstOrDefault(w => w.Id == id);
        if (ws is not null) Workspace = Workspace with { Name = ws.Name, Initial = ws.Name.Length > 0 ? ws.Name[..1].ToUpperInvariant() : "W" };
        if (changed)
        {
            _members = Array.Empty<N.WorkspaceMember>(); _teams = Array.Empty<N.TaskTeam>(); _tags = Array.Empty<N.TaskTag>(); _notebookId = null;
            if (_openId is { } open && !(_tree?.Pages.Any(p => p.Id == open) ?? false)) OpenPage(null);
        }
        Rebuild();
        Loading = _tree is null && _workspaces.Length > 0 && LoadError is null;
        Raise();
        try
        {
            if (_tree is null)
            {
                var t = await Task.Run(() => _session.Core.CachedTree(id));
                if (t is not null && !_disposed) { _trees[id] = t; if (id == _wsId) { Rebuild(); Loading = false; Raise(); } }
            }
            if (id != _wsId || _session.Unconfirmed) { if (_tree is not null) Loading = false; Raise(); return; }
            if (_tree is null)
            {
                var tree = await _session.CallAsync(c => c.Tree(id));
                _trees[id] = tree;
                if (id != _wsId) return;
                LoadError = null; Loading = false; _netDown = false;
                Rebuild();
                Raise();
            }
            _ = LoadMembersAsync(id);
        }
        catch (OperationCanceledException) { }
        catch (Exception e)
        {
            if (id != _wsId) return;
            Loading = false; NoteNetwork(e);
            LoadError = e is N.CoreException.Network && _tree is not null ? null : ErrorText.Message(e);
            Raise();
        }
    }

    public void SelectNotebook(string id)
    {
        if (_notebooks.All(n => n.Id != id)) return;
        _notebookId = id;
        Raise();
    }

    // ---- tree -------------------------------------------------------------------------------------------------

    private void Rebuild()
    {
        RefreshTrashedPages();
        RebuildIndex();
        if (_tree is null) { _notebooks = Array.Empty<Notebook>(); return; }
        var open = _tasks.Where(t => !t.Done && t.PageId is not null).GroupBy(t => t.PageId!).ToDictionary(g => g.Key, g => g.Count());
        Section Build(N.Section s)
        {
            var pages = _tree.Pages.Where(p => p.SectionId == s.Id).OrderBy(p => p.Position)
                .Select(p => new PageSummary(p.Id, p.Title.Length == 0 ? "Untitled" : p.Title, open.GetValueOrDefault(p.Id), p.Icon, p.Locked)).ToList();
            var kids = _tree.Sections.Where(c => c.ParentId == s.Id).OrderBy(c => c.Position).Select(Build).ToList();
            return new Section(s.Id, s.Name, s.Color, pages, kids);
        }
        _notebooks = NotebooksOf(_wsId!, _tree, Build);
        if (_notebookId is null || _notebooks.All(n => n.Id != _notebookId)) _notebookId = _notebooks.FirstOrDefault()?.Id;
        // dev hook: NOTIVELO_NOTEBOOK=<part of a name> shows that notebook first (loopback servers only)
        if (Environment.GetEnvironmentVariable("NOTIVELO_NOTEBOOK") is { } nbHook && !_nbHookDone && _session.ServerUrl.Contains("127.0.0.1")
            && _notebooks.FirstOrDefault(n => n.Name.Contains(nbHook, StringComparison.OrdinalIgnoreCase)) is { } nbPick) { _notebookId = nbPick.Id; _nbHookDone = true; }
    }

    private string PageTitle(string id)
    {
        var t = _tree?.Pages.FirstOrDefault(p => p.Id == id)?.Title;
        if (t is null && _trashed.TryGetValue(id, out var tt)) t = tt;
        return string.IsNullOrEmpty(t) ? "Untitled" : t;
    }

    public IReadOnlyList<(PageSummary Page, string Where, string Edited)> RecentPages(int count)
    {
        if (_tree is null) return Array.Empty<(PageSummary, string, string)>();
        var sections = _tree.Sections.ToDictionary(s => s.Id);
        var notebooks = _tree.Notebooks.ToDictionary(n => n.Id);
        string Where(string sectionId)
        {
            var names = new List<string>();
            var cur = sections.GetValueOrDefault(sectionId);
            for (var i = 0; cur is not null && i < 12; i++)
            {
                names.Insert(0, cur.Name);
                if (cur.ParentId is { } p) cur = sections.GetValueOrDefault(p);
                else { if (notebooks.TryGetValue(cur.NotebookId, out var nb)) names.Insert(0, nb.Name); cur = null; }
            }
            return string.Join(" › ", names);
        }
        var open = _tasks.Where(t => !t.Done && t.PageId is not null).GroupBy(t => t.PageId!).ToDictionary(g => g.Key, g => g.Count());
        return _tree.Pages.OrderByDescending(p => p.UpdatedAt, StringComparer.Ordinal).Take(count)
            .Select(p => (new PageSummary(p.Id, p.Title.Length == 0 ? "Untitled" : p.Title, open.GetValueOrDefault(p.Id), p.Icon, p.Locked), Where(p.SectionId), Ago(p.UpdatedAt)))
            .ToList();
    }

    private static string Ago(string iso)
    {
        if (!DateTimeOffset.TryParse(iso, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var t)) return "";
        var d = DateTimeOffset.UtcNow - t;
        if (d.TotalMinutes < 1) return "just now";
        if (d.TotalMinutes < 60) return $"{(int)d.TotalMinutes}m ago";
        if (d.TotalHours < 24) return $"{(int)d.TotalHours}h ago";
        if (d.TotalDays < 7) return $"{(int)d.TotalDays}d ago";
        return t.ToLocalTime().ToString("d MMM yyyy", CultureInfo.CurrentCulture);
    }

    // ---- the open page (core LivePage) ------------------------------------------------------------------------

    public void OpenPage(string? pageId)
    {
        if (pageId == _openId) return;
        if (_openId is { } left) _taskSteps.Forget(left);
        CloseLive();
        _openId = pageId;
        _people = Array.Empty<PagePerson>();
        _info = null; _attempts = 0; _stateMessage = null;
        _state = PageState.Connecting;
        _gen++;
        _openTrashed = pageId is not null && IsTrashedPage(pageId); _trashedDoc = null;
        if (_openTrashed) StartTrashed();
        else if (pageId is not null) { StartOpen(); _ = LoadComments(pageId); }
    }

    /// <summary>Close the page's connection off the UI thread (close may wait for the socket thread).</summary>
    private void CloseLive()
    {
        _gen++;
        var live = _live;
        _live = null;
        if (live is not null) CloseInBackground(live);
    }

    private static void CloseInBackground(N.LivePage page) => _ = Task.Run(() => { try { page.Close(); } catch { } });

    private async void StartOpen()
    {
        var id = _openId;
        if (id is null || _live is not null || _disposed) return;
        if (PageLockedNow(id)) { _state = PageState.Locked; _stateMessage = null; Raise(); return; }   // the lock screen asks for the password first
        // made offline: the server doesn't know the page yet, so it is not opened live (that would end it as "no access"); the sync's remap opens it
        if (IsLocalPage(id)) { _state = PageState.Offline; _stateMessage = OfflineRules.LocalPageText; Raise(); return; }
        var gen = ++_gen;
        var listener = new Listener(this, gen);
        _pageOffline = false;
        try
        {
            // beside the call queue: opening does not wait on the network (the page connects by itself), so a sync or a slow call never holds it up
            var live = await _session.CallBesideAsync(c => c.OpenLivePage(id, listener));
            if (gen != _gen || _disposed) { CloseInBackground(live); return; }
            _live = live;
            StartPresence(live, gen);
            ShowStored(live, gen);   // the stored copy at once (the core seeded the page with it)
            // Synced may have been heard before this hop (an empty page sends no change).
            if (_info is null && _state == PageState.Live) { _info = await Task.Run(() => live.Info()); Raise(); }
        }
        catch (OperationCanceledException) { }
        catch (Exception e)
        {
            if (gen != _gen) return;
            if (e is N.CoreException.Server s && (s.status == 403 || s.status == 404))
            {
                if (s.status == 403 && IsLockedPage(id)) { LockLapsed(); return; }
                _state = PageState.Ended; _stateMessage = s.status == 404 ? "This page was deleted." : "You don't have access to this page.";
                Raise(); return;
            }
            _state = PageState.Offline; _stateMessage = ErrorText.Message(e);
            Raise();
            RetryLater();
        }
    }

    private async void RetryLater()
    {
        _attempts++;
        var gen = _gen;
        await Task.Delay(TimeSpan.FromSeconds(Math.Min(30, Math.Pow(2, Math.Min(_attempts, 5)))));
        _session.Post(() => { if (gen == _gen && _live is null && !_disposed) StartOpen(); });
    }

    private void DropConnection() { CloseLive(); }

    /// <summary>The open page is not connected (it keeps reconnecting by itself); edits stay on this device until it is.</summary>
    private bool _pageOffline;

    private void Heard(N.LiveStatus status, int gen)
    {
        if (gen != _gen || _disposed) return;
        switch (status)
        {
            case N.LiveStatus.Synced:
            {
                var was = IsOffline;
                _attempts = 0; _pageOffline = false; _state = PageState.Live; _stateMessage = null;
                if (_info is null && _live is { } live) { _ = ReadInfoAsync(live, gen); if (was != IsOffline) Raise(); return; }
                Raise();
                break;
            }
            case N.LiveStatus.Reconnecting:
            {
                var was = IsOffline;
                _pageOffline = true;
                // never in sync this time: show (and edit) the copy stored on this device, or say there is none
                if (_state != PageState.Live && _live is { } live) ShowStored(live, gen);   // before the open returned: StartOpen shows it
                if (was != IsOffline) Raise();
                break;
            }
            case N.LiveStatus.Ended e:
                DropConnection();
                _pageOffline = false;
                if (e.Reason == N.LiveEnd.Closed) return;
                if (e.Reason == N.LiveEnd.NoAccess && _openId is { } lockedId && IsLockedPage(lockedId)) { LockLapsed(); return; }
                _state = PageState.Ended;
                _stateMessage = e.Reason == N.LiveEnd.NoAccess ? "You no longer have access to this page." : "You were signed out. Sign in again.";
                Raise();
                break;
        }
    }

    /// <summary>Show the page from the copy stored on this device at once (also offline), editable: the core starts the live page from that copy (not queued,
    /// not sent as an edit) and keeps it saved as it changes, so the app only decides when to show it. Without a stored copy or queued edits the page waits for
    /// its first sync; once the connection is known to be down (<see cref="_pageOffline"/>) it says the page isn't on this device.</summary>
    private async void ShowStored(N.LivePage live, int gen)
    {
        if (_openId is not { } id || _state == PageState.Live) return;
        try
        {
            var (stored, unsent) = await Task.Run(() => (_session.Core.CachedPageDocument(id) is not null, live.UnsentUpdates()));
            if (gen != _gen || _disposed || _state == PageState.Live) return;
            if (!stored && unsent == 0)
            {
                if (_pageOffline) { _state = PageState.Offline; _stateMessage = OfflineRules.NotOnDeviceText; Raise(); }
                return;
            }
            var info = await Task.Run(() => live.Info());
            if (gen != _gen || _disposed || _state == PageState.Live) return;
            _info = info; _state = PageState.Live; _stateMessage = null;
            Raise();
        }
        catch (Exception e)
        {
            if (gen != _gen || _disposed || _state == PageState.Live) return;
            if (_pageOffline) { _state = PageState.Offline; _stateMessage = ErrorText.Message(e); Raise(); }
        }
    }

    private async Task ReadInfoAsync(N.LivePage live, int gen)
    {
        var info = await Task.Run(() => live.Info());
        if (gen == _gen && _info is null) { _info = info; Raise(); }
    }

    private void Changed_(N.PageInfo page, int gen)
    {
        if (gen != _gen || _disposed) return;
        _info = page;
        // Live comes with Synced (OpenLivePage reports it after the first sync) or once the stored copy is shown (ShowStored): a change heard
        // before either (queued edits put back at open) must not make the page editable without its stored copy
        Raise();
    }

    /// <summary>Hears a live page on the core's sync thread; changes are coalesced (a newer one replaces one still waiting for the UI thread).</summary>
    private sealed class Listener : N.LivePageListener
    {
        private readonly CoreNotesSource _owner;
        private readonly int _gen;
        private readonly object _lock = new();
        private N.PageInfo? _pending;

        public Listener(CoreNotesSource owner, int gen) { _owner = owner; _gen = gen; }

        public void OnStatus(N.LiveStatus status)
        {
            try { _owner._session.Post(() => { Flush(); _owner.Heard(status, _gen); }); } catch { }
        }

        public void OnChange(N.PageInfo page)
        {
            bool schedule;
            lock (_lock) { schedule = _pending is null; _pending = page; }
            if (schedule) { try { _owner._session.Post(Flush); } catch { } }
        }

        private void Flush()
        {
            N.PageInfo? page;
            lock (_lock) { page = _pending; _pending = null; }
            if (page is not null) _owner.Changed_(page, _gen);
        }
    }

    public N.LivePage? LivePageOf(string pageId) => pageId == _openId && _state == PageState.Live && _info is not null ? _live : null;
    public bool? PageUndo(string pageId, bool undo)
    {
        if (LivePageOf(pageId) is not { } live) return null;
        try
        {
            if (PageTaskStep(pageId, live, undo) is { } task)
            {
                task.Stamp = Mark(live, false);
                _ = _taskSteps.Step(pageId, !undo);
                Raise();
                return true;
            }
            var changed = undo ? live.Undo() : live.Redo();
            _info = live.Info();
            Raise();
            return changed;
        }
        catch (Exception e) { System.Diagnostics.Debug.WriteLine("page undo: " + e.Message); return false; }
    }

    public bool? CanPageUndo(string pageId, bool undo)
    {
        if (LivePageOf(pageId) is not { } live) return null;
        try { return PageTaskStep(pageId, live, undo) is not null || (undo ? live.CanUndo() : live.CanRedo()); } catch (Exception) { return false; }
    }

    public TaskItem? FindTask(string taskId) => TaskLine(taskId);
    public string? PageTitleOf(string pageId) => _tree?.Pages.FirstOrDefault(p => p.Id == pageId)?.Title ?? AnyPage(pageId)?.Title ?? _shared.FirstOrDefault(s => s.Id == pageId)?.Title;
    public string? EmojiOfPage(string pageId) => (_tree?.Pages.FirstOrDefault(p => p.Id == pageId) ?? AnyPage(pageId))?.Icon is { Length: > 0 } i ? i : null;
    public string? UserId => OfflineStart.IsKnown(_user) ? _user.Id : null;

    /// <summary>The session answered after a start from the stored data with no kept user: fill the identity in.</summary>
    public void ConfirmUser(N.User user)
    {
        if (_disposed || OfflineStart.IsKnown(_user) || !OfflineStart.IsKnown(user)) return;
        _user = user;
        Workspace = Workspace with { UserInitials = Initials(user.Name, user.Email), UserName = user.Name, UserEmail = user.Email };
        Raise();
    }

    /// <summary>Pages for the [[ menu: titles starting with the query first, then words starting with it, then containing it (Apple's pageMatches); newest first within each.</summary>
    /// <param name="locked">Locked pages too: the search palette lists them by title, as web does.</param>
    public IReadOnlyList<(string Id, string Title, string Crumb)> SearchPages(string query, int max, bool locked = false)
    {
        if (_tree is null) return Array.Empty<(string, string, string)>();
        var q = query.Trim().ToLowerInvariant();
        int Score(string t) => q.Length == 0 ? 1 : t.StartsWith(q) ? 0 : t.Split(' ').Any(w => w.StartsWith(q)) ? 1 : t.Contains(q) ? 2 : -1;
        return _tree.Pages.Where(p => locked || !p.Locked)
            .Select(p => (P: p, Score: Score((p.Title.Length == 0 ? "Untitled" : p.Title).ToLowerInvariant())))
            .Where(x => x.Score >= 0).OrderBy(x => x.Score).ThenByDescending(x => x.P.UpdatedAt, StringComparer.Ordinal).Take(max)
            .Select(x => (x.P.Id, x.P.Title.Length == 0 ? "Untitled" : x.P.Title, CrumbOf(x.P))).ToList();
    }

    private string CrumbOf(N.PageMeta p)
    {
        var names = new List<string>();
        var sec = _tree!.Sections.FirstOrDefault(s => s.Id == p.SectionId);
        var nb = sec is null ? null : _tree.Notebooks.FirstOrDefault(n => n.Id == sec.NotebookId);
        if (nb is not null) names.Add(nb.Name);
        var path = new List<string>();
        for (var cur = sec; cur is not null;) { path.Insert(0, cur.Name); cur = cur.ParentId is { } pid ? _tree.Sections.FirstOrDefault(s => s.Id == pid) : null; }
        names.AddRange(path);
        return string.Join(" \u203A ", names);
    }

    /// <summary>The workspace's members (core call <c>members</c>, needs the network); until they load, only yourself.</summary>
    private N.WorkspaceMember[] _members = Array.Empty<N.WorkspaceMember>();

    private async Task LoadMembersAsync(string ws)
    {
        try
        {
            var list = await _session.CallAsync(c => c.Members(ws));
            if (ws == _wsId && !_disposed) _members = list;
        }
        catch (Exception) { }
    }

    public IReadOnlyList<(string Id, string Label, string Detail, string? ColorHex)> People(string query)
    {
        bool Match(string n) => query.Length == 0 || n.Contains(query, StringComparison.OrdinalIgnoreCase);
        var res = _members.Where(m => Match(m.Name) || Match(m.Email)).Take(8).Select(m => (m.Id, m.Name.Length > 0 ? m.Name : m.Email, m.Email, (string?)m.Color)).ToList();
        if (_members.Length == 0 && _user.Name is { Length: > 0 } n && Match(n)) res.Add((_user.Id, n, _user.Email, null));
        return res;
    }

    // ---- canvas boxes and ink ---------------------------------------------------------------------------------------

    public bool CanEditBoxes(string pageId) => LivePageOf(pageId) is not null && _info?.Kind == N.PageKind.Canvas && PageEditable(pageId);

    /// <summary>Whether this person may edit the page (the web's canEdit, <see cref="PageRights"/>): by the page's own notebook and workspace, or by its share
    /// when it is only shared with them (Mac audit #2: viewers got an editable canvas).</summary>
    private bool PageEditable(string pageId)
    {
        var (inTree, notebook) = (false, false);
        foreach (var (ws, tree) in _trees)
        {
            if (tree.Pages.FirstOrDefault(p => p.Id == pageId) is not { } meta) continue;
            var role = _workspaces.FirstOrDefault(w => w.Id == ws)?.Role ?? "member";
            var sec = tree.Sections.FirstOrDefault(s => s.Id == meta.SectionId);
            var nb = sec is null ? null : tree.Notebooks.FirstOrDefault(n => n.Id == sec.NotebookId);
            (inTree, notebook) = (true, role != "viewer" && (nb is null || AccessOf(nb, role).Role != GrantLevel.View));
            break;
        }
        var trashed = _openTrashed && pageId == _openId || IsTrashedPage(pageId);
        return PageRights.CanEdit(trashed, inTree, notebook, _shared.FirstOrDefault(s => s.Id == pageId)?.CanEdit);
    }

    public bool CanEditPage(string pageId) => PageEditable(pageId);

    /// <summary>One box call on the open page, then show the page as it is (the call is a local edit of the page document).</summary>
    private bool BoxCall(string pageId, Action<N.LivePage> call)
    {
        if (LivePageOf(pageId) is not { } live || !PageEditable(pageId)) return false;
        try { call(live); _info = live.Info(); Raise(); return true; }
        catch (Exception e) { System.Diagnostics.Debug.WriteLine("box call: " + e.Message); return false; }
    }

    public string? CreateBox(string pageId, double x, double y, double w, double z)
    {
        var id = N.NvCore.NewBoxId();
        return BoxCall(pageId, l => l.CreateBoxWithId(id, x, y, w, z)) ? id : null;
    }
    public void MoveBox(string pageId, string boxId, double x, double y) => BoxCall(pageId, l => l.MoveBox(boxId, x, y));
    public void ResizeBox(string pageId, string boxId, double w) => BoxCall(pageId, l => l.ResizeBox(boxId, w));
    public void BringBoxToFront(string pageId, string boxId) => BoxCall(pageId, l => l.BringToFront(boxId));
    public bool DeleteBox(string pageId, string boxId) => BoxCall(pageId, l => l.DeleteBox(boxId));

    private readonly Dictionary<string, float[]> _outlines = new();

    public IReadOnlyList<InkStroke> InkOf(string pageId)
    {
        if (LivePageOf(pageId) is not { } live) return Array.Empty<InkStroke>();
        var res = new List<InkStroke>();
        var kept = new Dictionary<string, float[]>();
        try
        {
            foreach (var s in live.InkStrokes())
            {
                if (!s.Readable || s.Bounds is not { } b) continue;
                var key = $"{s.Id}|{s.Data.Length}|{b.MinX}|{b.MinY}";
                if (!_outlines.TryGetValue(key, out var ops)) ops = N.NvCore.InkOutlineOps(s.Data);
                if (ops.Length == 0) continue;
                kept[key] = ops;
                res.Add(new InkStroke(s.Id, s.Tool == 1, s.Color, ops, b.MaxX, b.MaxY, b.MinX, b.MinY));
            }
        }
        catch (Exception) { }
        _outlines.Clear();
        foreach (var kv in kept) _outlines[kv.Key] = kv.Value;
        return res;
    }

    public IReadOnlyList<PrintoutPage> PrintoutsOf(string pageId)
    {
        if (LivePageOf(pageId) is not { } live) return Array.Empty<PrintoutPage>();
        try
        {
            return live.Printouts().Where(p => p.Src.Length > 0).Select(p => new PrintoutPage(p.Id, p.Set, p.File, p.Name, (int)p.Page, (int)p.Pages, p.Src, p.X, p.Y, p.W, p.H, p.Locked)).ToList();
        }
        catch (Exception) { return Array.Empty<PrintoutPage>(); }
    }

    public int MaxPrintoutPages { get { try { return (int)N.NvCore.MaxPrintoutPages(); } catch (Exception) { return 50; } } }

    public bool CanInsertPrintout(string pageId) => LivePageOf(pageId) is not null && PageEditable(pageId);

    public async Task<string?> InsertPrintout(string pageId, string file, string name, IReadOnlyList<PrintoutSheetIn> sheets, double below)
    {
        if (LivePageOf(pageId) is not { } live) return "Open the page first.";
        try
        {
            var arr = sheets.Select(s => new N.PrintoutSheet(s.Src, s.Pw, s.Ph)).ToArray();
            await Task.Run(() => live.InsertPrintout(file, name, arr, below));
            if (LivePageOf(pageId) is { } now) _info = now.Info();
            Raise();
            return null;
        }
        catch (Exception e) { return ErrorText.Message(e); }
    }

    // ink writes: the core's calls on the open live page (Apple's InkSession); no Changed is raised, the page reads InkOf again
    public bool CanInk(string pageId) => LivePageOf(pageId) is not null && PageEditable(pageId);

    private bool InkCall(string pageId, Action<N.LivePage> call)
    {
        if (LivePageOf(pageId) is not { } live || !PageEditable(pageId)) return false;
        try { call(live); return true; }
        catch (Exception e) { System.Diagnostics.Debug.WriteLine("ink call: " + e.Message); return false; }
    }

    public bool AddInkStroke(string pageId, N.InkStrokeBuilder builder, byte tool, uint color) => InkCall(pageId, l => l.AddInkStroke(builder));
    public bool EraseInk(string pageId, float[] track, float radius, bool partial) => InkCall(pageId, l => l.EraseInk(track, radius, partial));
    public bool DeleteInkStrokes(string pageId, IReadOnlyList<string> ids) => InkCall(pageId, l => l.DeleteInkStrokes(ids.ToArray()));

    public IReadOnlyList<string> InkHitLasso(string pageId, float[] polygon)
    {
        string[] r = Array.Empty<string>();
        InkCall(pageId, l => r = l.InkHitLasso(polygon, 0.5f));
        return r;
    }

    public IReadOnlyList<string> InkHitPoint(string pageId, float x, float y, float radius)
    {
        string[] r = Array.Empty<string>();
        InkCall(pageId, l => r = l.InkHitPoint(x, y, radius));
        return r;
    }

    public IReadOnlyList<(string OldId, string NewId)>? MoveInkStrokes(string pageId, IReadOnlyList<string> ids, float dx, float dy)
    {
        N.InkMovedStroke[]? r = null;
        return InkCall(pageId, l => r = l.MoveInkStrokes(ids.ToArray(), dx, dy)) && r is not null ? r.Select(m => (m.OldId, m.NewId)).ToList() : null;
    }

    /// <summary>One edit of the page's ink model, written as one transaction (<c>CommitInkEdit</c>); the ids of the strokes it made.</summary>
    private IReadOnlyList<string>? CommitInk(string pageId, Func<N.InkPageModel, N.InkEdit> make)
    {
        if (LivePageOf(pageId) is not { } live) return null;
        try
        {
            using var model = live.InkModel();
            var edit = make(model);
            live.CommitInkEdit(edit);
            return edit.Added.Select(b => b.Id).ToList();
        }
        catch (Exception e) { System.Diagnostics.Debug.WriteLine("ink edit: " + e.Message); return null; }
    }

    public IReadOnlyList<string>? TransformInk(string pageId, IReadOnlyList<string> ids, float[] matrix) => CommitInk(pageId, m => m.Transform(ids.ToArray(), matrix, true));
    public IReadOnlyList<string>? RestyleInk(string pageId, IReadOnlyList<string> ids, uint color) => CommitInk(pageId, m => m.Restyle(ids.ToArray(), color, null));
    public IReadOnlyList<string>? DuplicateInk(string pageId, IReadOnlyList<string> ids, float dx, float dy) => CommitInk(pageId, m => m.Duplicate(ids.ToArray(), dx, dy));
    public IReadOnlyList<string>? InkToFront(string pageId, IReadOnlyList<string> ids) => CommitInk(pageId, m => m.BringToFront(ids.ToArray()));
    public IReadOnlyList<string>? InkToBack(string pageId, IReadOnlyList<string> ids) => CommitInk(pageId, m => m.SendToBack(ids.ToArray()));

    /// <summary>Creates of box task lines still on their way, by task id (true once made): what must be through before the new task's settings are set.</summary>
    private readonly Dictionary<string, Task<bool>> _creating = new();

    public async void CreateTask(string id, string title, bool done, string? pageId)
    {
        var work = CreateTaskAsync(id, title, done, pageId);
        _creating[id] = work;
        await work;
        if (_creating.TryGetValue(id, out var w) && w == work) _creating.Remove(id);
    }

    private async Task<bool> CreateTaskAsync(string id, string title, bool done, string? pageId)
    {
        var ws = (pageId is null ? null : WorkspaceOfPage(pageId)) ?? _wsId;
        if (ws is null) return false;
        try
        {
            var made = await _session.CallAsync(c => c.CreateTaskWith(ws, new N.NewTaskInput(title, id, pageId, null, done)));
            await KeepDetailOf(made.Id);
            if (_disposed) return true;
            _tasks = _tasks.Where(t => t.Id != made.Id).Append(made).ToArray(); _tasksVersion++;
            Raise();
            return true;
        }
        catch (Exception) { return false; }
    }

    /// <summary>Enter on a task line: the new task takes the settings of the one above it. The core holds the rule (what is copied, a former member
    /// is not); here it only waits for the new task's create, then shows the task as the core has it.</summary>
    public async void CopyTaskSettings(string from, string to)
    {
        try
        {
            if (_creating.TryGetValue(to, out var making) && !await making) return;
            var now = await _session.CallAsync(c => { c.CopyTaskSettings(from, to); return c.CachedTask(to); });
            await KeepDetailOf(to);
            if (_disposed || now is null) return;
            var i = Array.FindIndex(_tasks, t => t.Id == to);
            if (i < 0) return;
            var copy = (N.Task[])_tasks.Clone();
            copy[i] = now;
            _tasks = copy; _tasksVersion++;
            Raise();
        }
        catch (Exception) { }
    }

    /// <summary>The core's task store for a page's task lines, made in the page's workspace (parity gap 7: the same store as Apple and Android).</summary>
    public N.TaskCallbacks? CorePageTasks(string pageId)
    {
        if (_disposed || _session.Preview || IsTrashedPage(pageId)) return null;
        if ((WorkspaceOfPage(pageId) ?? _wsId) is not { } ws) return null;
        try { return _session.Core.PageTasks(ws, pageId); }
        catch (Exception) { return null; }
    }

    private int _pageTasksChange;

    /// <summary>A box made, renamed, deleted or restored a task through the core's store: show the task list as the device's store has it now, then sync.
    /// One read and one sync after the last of a run of changes (typing a title).</summary>
    public async void PageTasksChanged(string pageId)
    {
        var mine = ++_pageTasksChange;
        try
        {
            await Task.Delay(PageTaskRefresh.StoredAfterMs);
            if (_disposed || mine != _pageTasksChange) return;
            if ((WorkspaceOfPage(pageId) ?? _wsId) is { } ws)
            {
                await ReloadStored(ws, true);
                if (_disposed) return;
                Raise();
            }
            await Task.Delay(PageTaskRefresh.SyncAfterMs - PageTaskRefresh.StoredAfterMs);
            if (_disposed || mine != _pageTasksChange) return;
            // online the core stores a task once the server has answered: read again what a slow answer brought, then sync
            if ((WorkspaceOfPage(pageId) ?? _wsId) is { } now) { await ReloadStored(now, true); if (_disposed) return; Raise(); }
            _ = SyncNow(false);
        }
        catch (Exception) { }
    }

    public async Task<string?> AddTask(NewTask t)
    {
        // a task on a page lands in the page's workspace; a standalone one in the chosen one (the single chip, else the default workspace)
        var ws = (t.PageId is { } pg ? WorkspaceOfPage(pg) : null) ?? t.WorkspaceId ?? UnifiedRules.TaskWorkspace(_taskWs, DefaultWorkspaceId, Workspaces) ?? _wsId;
        if (ws is null) return "Not signed in.";
        try
        {
            var title = t.Title;
            string? assignee = t.AssigneeId is { Length: 0 } ? null : t.AssigneeId ?? UserId;
            if (t.AssigneeId is null && t.AssigneeMention is { } mention)
            {
                if (N.NvCore.ResolveMember(mention, _members, UserId ?? "") is { } id) assignee = id; else title += " @" + mention;
            }
            string? teamId = t.TeamId;
            if (teamId is null && t.TeamText is { } team)
            {
                var teams = await _session.CallAsync(c => c.Teams(ws));
                if (N.NvCore.ResolveTeam(team, teams) is { } id) teamId = id; else title += " +" + team;
            }
            title = title.Trim();
            if (title.Length == 0) return "Give the task a title.";
            string[]? tagIds = null;
            if (t.Tags.Count > 0)
            {
                var known = await _session.CallAsync(c => c.Tags(ws));
                var ids = new List<string>();
                foreach (var name in t.Tags)
                {
                    var hit = known.FirstOrDefault(k => string.Equals(k.Name, name, StringComparison.OrdinalIgnoreCase));
                    ids.Add(hit?.Id ?? (await _session.CallAsync(c => c.CreateTag(ws, name, null))).Id);
                }
                tagIds = ids.ToArray();
            }
            var input = new N.NewTaskInput(title, null, t.PageId, null, false, t.Description.Length == 0 ? null : t.Description, t.Priority, t.DueDate, t.DueTime,
                t.Recurrence, null, assignee, teamId, tagIds);
            var made = await CreateWithAudience(ws, input, t.PageId is null ? t.Audience : TaskAudienceKind.Workspace);
            await KeepDetailOf(made.Id);
            if (!_disposed) { _tasks = _tasks.Where(x => x.Id != made.Id).Append(made).ToArray(); _tasksVersion++; Raise(); }
            return null;
        }
        catch (Exception e) { return ErrorText.Message(e); }
    }

    // ---- task sheet extras: the full task, teams, tags and your reminders (Apple's loadDetail, loadReminders) ----

    private readonly Dictionary<string, N.TaskDetail> _details = new();
    private readonly Dictionary<string, N.TaskReminder[]> _reminders = new();
    private N.TaskTeam[] _teams = Array.Empty<N.TaskTeam>();
    private N.TaskTag[] _tags = Array.Empty<N.TaskTag>();

    private static T? Try<T>(Func<T> f) where T : class { try { return f(); } catch (Exception) { return null; } }

    /// <summary>The details of a task just made (the list rows don't say who created it), from the store.</summary>
    private async Task KeepDetailOf(string id)
    {
        var core = _session.Core;
        if (await Task.Run(() => Try(() => core.CachedTaskDetail(id))) is { } d) _details[id] = d;
    }

    public async void LoadTaskExtras(string? taskId)
    {
        // the task's own workspace: its Team and tag pickers list that workspace's
        var ws = (taskId is null ? null : _tasks.FirstOrDefault(t => t.Id == taskId)?.WorkspaceId) ?? _wsId;
        if (ws is null) return;
        try
        {
            var r = await _session.CallAsync(c => (
                One: taskId is null ? null : Try(() => c.CachedTaskDetail(taskId)), All: taskId is null ? null : Try(() => c.TaskDetails(ws)),
                Teams: Try(() => c.Teams(ws)), Tags: Try(() => c.Tags(ws)), Rem: taskId is null ? null : Try(() => c.TaskReminders(taskId))));
            if (_disposed) return;
            if (r.One is not null && taskId is not null && !_details.ContainsKey(taskId)) _details[taskId] = r.One;
            if (r.All is not null) foreach (var d in r.All) _details[d.Id] = d;
            if (r.Teams is not null) _teams = r.Teams;
            if (r.Tags is not null) _tags = r.Tags;
            if (r.Rem is not null && taskId is not null) _reminders[taskId] = r.Rem;
            Raise();
        }
        catch (Exception) { }
    }

    public IReadOnlyList<TeamInfo> Teams()
    {
        var res = _teams.Select(t => new TeamInfo(t.Id, t.Name, TaskLogic.TeamLabel(t.Name, t.ParentId is { } p ? _teams.FirstOrDefault(x => x.Id == p)?.Name : null), t.Color, t.ParentId)).ToList();
        return TaskLogic.Order(res);
    }

    public IReadOnlyList<TagInfo> Tags() => _tags.OrderBy(t => t.Name, StringComparer.CurrentCultureIgnoreCase).Select(t => new TagInfo(t.Id, t.Name, t.Color)).ToList();

    public Task<TagInfo?> CreateTag(string name) => CreateTag(name, null);

    public async Task<TagInfo?> CreateTag(string name, string? color)
    {
        var ws = _wsId;
        if (ws is null) return null;
        try
        {
            var t = await _session.CallAsync(c => c.CreateTag(ws, name, color));
            if (ws == _wsId && _tags.All(x => x.Id != t.Id)) { _tags = _tags.Append(t).ToArray(); Raise(); }
            return new TagInfo(t.Id, t.Name, t.Color);
        }
        catch (Exception) { return null; }
    }

    public IReadOnlyList<ReminderInfo> Reminders(string taskId)
    {
        if (!_reminders.TryGetValue(taskId, out var list)) return Array.Empty<ReminderInfo>();
        var t = _tasks.FirstOrDefault(x => x.Id == taskId);
        return list.Select(r =>
        {
            var before = r.Spec as N.ReminderSpec.Before;
            var text = TaskLogic.ReminderText(before?.Minutes, (r.Spec as N.ReminderSpec.At)?.AtValue);
            return new ReminderInfo(r.Id, text, TaskLogic.ReminderNote(r.NextFireAt is not null, r.LastFiredAt is not null, t?.Done ?? false, before is not null, t?.DueDate is not null));
        }).ToList();
    }

    public async Task<string?> AddReminder(string taskId, ReminderInput input)
    {
        N.ReminderSpec spec = input.BeforeMinutes is { } m ? new N.ReminderSpec.Before(m) : new N.ReminderSpec.At(input.At ?? "");
        try
        {
            var r = await _session.CallAsync(c => c.AddReminder(taskId, spec));
            _reminders[taskId] = (_reminders.TryGetValue(taskId, out var cur) ? cur : Array.Empty<N.TaskReminder>()).Append(r).ToArray();
            Raise();
            return null;
        }
        catch (Exception e) { return ErrorText.Message(e); }
    }

    public async Task<string?> DeleteReminder(string taskId, string reminderId)
    {
        var before = _reminders.TryGetValue(taskId, out var cur) ? cur : Array.Empty<N.TaskReminder>();
        _reminders[taskId] = before.Where(r => r.Id != reminderId).ToArray();
        Raise();
        try { await _session.CallAsync(c => { c.DeleteReminder(reminderId); return 0; }); return null; }
        catch (Exception e) { _reminders[taskId] = before; Raise(); return ErrorText.Message(e); }
    }

    public async Task<string?> AddSubtask(string parentId, string title)
    {
        var parent = _tasks.FirstOrDefault(t => t.Id == parentId);
        var ws = parent?.WorkspaceId ?? _wsId;
        title = title.Trim();
        if (ws is null || parent is null || title.Length == 0) return null;
        try
        {
            // as the web's Subtasks: the line is read as quick add (date, time, priority, @someone); the assignee defaults to the parent's
            var q = N.NvCore.ParseQuickAdd(title, Today().ToString("yyyy-MM-dd"));
            var assignee = (q.Assignee is { } m ? N.NvCore.ResolveMember(m, _members, UserId ?? "") : null) ?? parent.AssigneeId;
            var input = new N.NewTaskInput(q.Title.Trim().Length > 0 ? q.Title.Trim() : title, null, parent.PageId, parentId, false,
                Priority: q.Priority ?? 4, DueDate: q.DueDate, DueTime: q.DueTime, AssigneeId: assignee);
            var made = await _session.CallAsync(c => c.CreateTaskWith(ws, input));
            await KeepDetailOf(made.Id);
            if (!_disposed) { _tasks = _tasks.Where(t => t.Id != made.Id).Append(made).ToArray(); _tasksVersion++; Raise(); }
            return null;
        }
        catch (Exception e) { return ErrorText.Message(e); }
    }

    public IReadOnlyList<TaskItem> PageTasks(string pageId)
    {
        var today = Today();
        return _tasks.Where(t => t.PageId == pageId && !t.Locked)
            .OrderBy(t => t.DueDate is null ? 1 : 0).ThenBy(t => t.DueDate, StringComparer.Ordinal).ThenBy(t => t.Priority)
            .Select(t => ToItem(t, today)).ToList();
    }

    public IReadOnlyList<CalendarTask> CalendarTasks(bool everyone) =>
        (everyone ? Visible() : Mine()).Select(t => new CalendarTask(t.DueDate, ToItem(t, Today()), t.DueTime)).ToList();

    public IReadOnlyList<CalendarTask> CalendarTasks() =>
        Mine().Where(t => !t.Done).Select(t => new CalendarTask(t.DueDate, ToItem(t, Today()), t.DueTime)).ToList();

    public async void DeleteTask(string id)
    {
        try
        {
            await _session.CallAsync(c => { c.DeleteTask(id); return 0; });
            _tasks = _tasks.Where(t => t.Id != id).ToArray(); _tasksVersion++;
            Raise();
        }
        catch (Exception) { }
    }

    public NotePage? GetPage(string pageId)
    {
        var meta = _tree?.Pages.FirstOrDefault(p => p.Id == pageId);
        var live = pageId == _openId;
        var boxes = live && _info is not null ? BoxesOf(_info) : Array.Empty<CanvasBox>();
        var settings = live ? _info?.Settings : null;
        if (meta is null)
        {
            if (IsTrashedPage(pageId))
            {
                var tt = _trashed[pageId];
                return new NotePage(pageId, tt.Length == 0 ? "Untitled" : tt, "In the Trash", "Trash", "#71717a", Array.Empty<string>(),
                    ParseColour(settings?.Color), ParseRules(settings?.Rules), boxes, _tasks.Count(x => !x.Done && x.PageId == pageId), 0,
                    live ? _state : PageState.Connecting, live ? _stateMessage : null, false, null, false, true);
            }
            // a page someone shared with you, from another workspace (or one not in this tree): its words come from the shared list
            if (_shared.FirstOrDefault(s => s.Id == pageId) is not { } sh) return null;
            return new NotePage(pageId, sh.Title.Length == 0 ? "Untitled" : sh.Title, sh.SharedBy is null ? "Shared with you" : "Shared by " + sh.SharedBy, sh.WorkspaceName, "#6366f1", Array.Empty<string>(),
                ParseColour(settings?.Color), ParseRules(settings?.Rules), boxes, 0, OpenCommentCount(pageId), live ? _state : PageState.Connecting, live ? _stateMessage : null,
                false, sh.Icon, PageEditable(pageId));
        }
        var sec = _tree!.Sections.FirstOrDefault(s => s.Id == meta.SectionId);
        var path = new List<string>();
        for (var cur = sec; cur is not null;) { path.Insert(0, cur.Name); cur = cur.ParentId is { } p ? _tree.Sections.FirstOrDefault(s => s.Id == p) : null; }
        var nb = sec is null ? null : _tree.Notebooks.FirstOrDefault(n => n.Id == sec.NotebookId);
        return new NotePage(
            pageId, meta.Title.Length == 0 ? "Untitled" : meta.Title, "Edited " + Ago(meta.UpdatedAt), nb?.Name ?? "", nb?.Color ?? "#6366f1", path,
            ParseColour(settings?.Color), ParseRules(settings?.Rules), boxes, _tasks.Count(t => !t.Done && t.PageId == pageId), OpenCommentCount(pageId),
            live ? _state : PageState.Connecting, live ? _stateMessage : null, meta.Locked, meta.Icon is { Length: > 0 } icon ? icon : null, PageEditable(pageId));
    }

    private static PageColour ParseColour(string? c) => Enum.TryParse<PageColour>(c, true, out var v) ? v : PageColour.None;
    private static RuleLines ParseRules(string? r) => Enum.TryParse<RuleLines>(r, true, out var v) ? v : RuleLines.None;

    private IReadOnlyList<CanvasBox> BoxesOf(N.PageInfo info) => PageBoxes.Of(info, new ContentMapper(TaskLine, PageTitle));

    // ---- tasks ------------------------------------------------------------------------------------------------

    private TaskItem? TaskLine(string id)
    {
        var t = _tasks.FirstOrDefault(x => x.Id == id);
        return t is null || t.Locked ? null : ToItem(t, Today());
    }

    private static DateOnly Today() => DateOnly.FromDateTime(DateTime.Now);

    private static DateOnly? Due(N.Task t) => t.DueDate is { } d && DateOnly.TryParseExact(d, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var v) ? v : null;

    private (N.Task[] Of, Dictionary<string, string> Titles)? _titles;

    /// <summary>A task's title, looked up in an index of the current list (rebuilt when the list is replaced): every subtask row asks for its parent's.</summary>
    private string? TitleOf(string id)
    {
        var now = _tasks;
        if (_titles is not { } x || !ReferenceEquals(x.Of, now))
        {
            var titles = new Dictionary<string, string>(now.Length);
            foreach (var t in now) titles.TryAdd(t.Id, t.Title);
            _titles = x = (now, titles);
        }
        return x.Titles.GetValueOrDefault(id);
    }

    private TaskItem ToItem(N.Task t, DateOnly today)
    {
        var due = Due(t);
        var (label, tone) = DueText(due, today);
        var page = t.PageId is null ? null : AnyPage(t.PageId)?.Title;
        if (page is null && t.PageId is not null && IsTrashedPage(t.PageId)) page = (_trashed[t.PageId].Length == 0 ? "Untitled" : _trashed[t.PageId]) + " (in Trash)";
        var full = _details.GetValueOrDefault(t.Id);
        var teamId = full?.TeamId;
        var team = teamId is null ? null : (_teams.FirstOrDefault(x => x.Id == teamId) ?? _teamsAll.GetValueOrDefault(teamId))?.Name;
        var mine = t.AssigneeId == _user.Id;
        var name = NameOnTask(t, t.AssigneeId);
        var state = TaskPeopleRules.State(t.AssigneeId, mine ? Workspace.UserInitials : name);
        var who = state != AssigneeState.Named ? null : mine ? Workspace.UserInitials : Initials(name!, "");
        return new TaskItem(t.Id, t.Title, t.Done, t.Priority >= 4 ? 0 : t.Priority, label, tone, full?.Recurrence is not null, string.IsNullOrEmpty(page) ? null : page, team,
            who, t.TagIds.Select(id => (_tags.FirstOrDefault(x => x.Id == id) ?? _tagsAll.GetValueOrDefault(id))?.Name).Where(n => n is not null).Select(n => n!).ToList(), (int)(t.ChecklistDone ?? 0), (int)(t.ChecklistTotal ?? 0),
            UnifiedRules.ShowWorkspaceLabel(_workspaces.Length, _taskWs) ? _workspaces.FirstOrDefault(w => w.Id == t.WorkspaceId)?.Name : null,
            t.ParentId, t.ParentId is { } pid ? TitleOf(pid) : null, t.DueDate is not null, t.PageId, CanEditTask(t), t.BoxId,
            t.Description.Length > 0, HasReminder(t.Id, full), t.DueTime, t.TagIds.ToList(), state == AssigneeState.SomeoneElse);
    }

    /// <summary>The row's bell (the web's TaskIndicators): a reminder still to come, from the task's reminders when they are loaded, else its reminder time.</summary>
    private bool HasReminder(string id, N.TaskDetail? full) =>
        _reminders.TryGetValue(id, out var rs) ? rs.Any(r => r.NextFireAt is not null)
        : full?.ReminderAt is { } at && DateTimeOffset.TryParse(at, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var when) && when > DateTimeOffset.Now;

    /// <summary>Whether the person may change this task (viewers can't; a locked task can't be changed here).
    /// Tasks across workspaces: the core's task_permissions (the role in the task's own workspace, the notebook's role for a task on a page) when it has the task.</summary>
    private bool CanEditTask(N.Task t) => !t.Locked && (PermissionOf(t.Id)?.CanEdit ?? (_workspaces.FirstOrDefault(w => w.Id == t.WorkspaceId)?.Role ?? "member") != "viewer");

    private static (string? Label, DueTone Tone) DueText(DateOnly? due, DateOnly today)
    {
        if (due is not { } d) return (null, DueTone.None);
        var diff = d.DayNumber - today.DayNumber;
        if (diff < 0) return (diff == -1 ? "Yesterday" : d.ToString("d MMM", CultureInfo.CurrentCulture), DueTone.Overdue);
        if (diff == 0) return ("Today", DueTone.Today);
        if (diff == 1) return ("Tomorrow", DueTone.Soon);
        if (diff < 7) return (d.ToString("ddd", CultureInfo.CurrentCulture), DueTone.Soon);
        return (d.ToString("d MMM", CultureInfo.CurrentCulture), DueTone.Later);
    }

    /// <summary>The tasks this person can see, subtasks too (task model). Which of them get a row of their own is TaskViewLogic.OwnRows': an undated subtask folds under
    /// its parent when that is listed.</summary>
    private IEnumerable<N.Task> Visible() => ListedTasks.Of(_tasks, NoteTasks.Supported, _taskWs);
    /// <summary>The web's isMine: assigned to me, or unassigned and created by me.</summary>
    private IEnumerable<N.Task> Mine() => Visible().Where(t => TaskViewLogic.IsMine(t.AssigneeId, _details.GetValueOrDefault(t.Id)?.CreatedBy, _user.Id));

    // ---- images and attachments: the core's upload_file / file_url / download_file (online only; each runs on the core's call queue, off the UI thread) ----

    public bool CanUpload(string pageId) => _wsId is not null && LivePageOf(pageId) is not null && PageEditable(pageId);

    public async Task<MediaResult<UploadedMedia>> UploadFile(string pageId, string name, byte[] data)
    {
        if (_wsId is not { } ws) return MediaResult<UploadedMedia>.Fail("Open a workspace first.");
        try
        {
            var up = await _session.CallAsync(c => c.UploadFile(ws, pageId, name, data));
            return new MediaResult<UploadedMedia>(new UploadedMedia(up.Url, up.Name, up.Mime, (long)up.Size));
        }
        catch (OperationCanceledException) { return MediaResult<UploadedMedia>.Fail("You were signed out. Sign in again."); }
        catch (Exception e) { return MediaResult<UploadedMedia>.Fail(ErrorText.Media(e, name)); }
    }

    public async Task<string?> FileUrl(string stored)
    {
        try { return await _session.CallAsync(c => c.FileUrl(stored)); }
        catch { return null; }
    }

    public async Task<MediaResult<MediaBytes>> DownloadFile(string stored)
    {
        try
        {
            var f = await _session.CallAsync(c => c.DownloadFile(stored));
            return new MediaResult<MediaBytes>(new MediaBytes(f.Bytes, f.Mime));
        }
        catch (OperationCanceledException) { return MediaResult<MediaBytes>.Fail("You were signed out. Sign in again."); }
        catch (Exception e) { return MediaResult<MediaBytes>.Fail(ErrorText.Media(e, Path.GetFileName(stored))); }
    }

    public TaskCounts GetTaskCounts() => TaskViewLogic.Counts(TaskFacts(), CountContext());

    public TodayStats GetTodayStats() => TaskViewLogic.Stats(TaskFacts(), CountContext());

    public string TasksSubtitle(TaskViewKind view) => view switch
    {
        TaskViewKind.Today => "What to do now: overdue and due today, assigned to you.",
        TaskViewKind.MyTasks => Workspaces.Count > 1 ? "Everything that’s yours, by workspace and page, dated or not." : "Everything that’s yours, by notebook and page, dated or not.",
        TaskViewKind.Upcoming => "What’s coming: your tasks due from tomorrow through the next two weeks.",
        TaskViewKind.All => _workspaces.Length > 1 ? "Every task across your workspaces. Filter by status, sort and group." : "Every task in this workspace.",
        _ => "Tasks assigned to your teams.",
    };

    /// <summary>The view's open tasks as it opens, and on All tasks the 20 finished last (the search palette lists those too). The Tasks page works its lists out itself.</summary>
    public IReadOnlyList<TaskGroup> GetTaskGroups(TaskViewKind view)
    {
        if (view == TaskViewKind.Team) return Array.Empty<TaskGroup>();
        var facts = TaskFacts(); var ctx = CountContext();
        var groups = TaskViewLogic.Grouped(TaskViewLogic.OwnRows(TaskViewLogic.Base(view, facts, ctx)), TaskGrouping.Due, TaskSort.Due, ctx, perDay: view == TaskViewKind.Upcoming).ToList();
        if (view == TaskViewKind.All && facts.Where(t => t.Done).OrderByDescending(t => t.CompletedAt, StringComparer.Ordinal).Take(20).Select(t => t.Item).ToList() is { Count: > 0 } done)
            groups.Add(new TaskGroup("Done", done.Count, false, done));
        return groups;
    }

    // ---- parity B: tree actions, Trash, search, task detail -----------------------------------------------------------

    public bool CanEditTree => _tree is not null && !_disposed;
    private long _tasksVersion;
    public long TasksVersion => _tasksVersion;

    // ---- account: online only; offline (Network) answers Offline and changes nothing ----

    private async Task<AccountResult<T>> Account<T>(Func<N.Core, T> call)
    {
        try { return new AccountResult<T>(await _session.CallAsync(call)); }
        catch (OperationCanceledException) { return new AccountResult<T>(Error: "Cancelled."); }
        catch (N.CoreException.Network) { return AccountResult<T>.Off(); }
        catch (N.CoreException.Server s) { return new AccountResult<T>(Error: ErrorText.Message(s), Code: s.code); }
        catch (Exception e) { return new AccountResult<T>(Error: ErrorText.Message(e)); }
    }

    private static AccountProfile Map(N.User u) => new(u.Name, u.Email, u.Color);
    private static NotificationPrefs Map(N.NotificationSettings n) => new(n.TimeZone, n.EmailEnabled, n.DefaultReminderTime, n.DigestEnabled, n.DigestTime);

    public async Task<AccountResult<AccountProfile>> LoadProfile() => Shown(await Account(c => Map(c.Profile())));

    public async Task<AccountResult<AccountProfile>> UpdateProfile(string? name, string? color) => Shown(await Account(c => Map(c.UpdateProfile(name, color))));

    /// <summary>The name the tree and rail show follows a saved profile.</summary>
    private AccountResult<AccountProfile> Shown(AccountResult<AccountProfile> r)
    {
        if (r is { Ok: true, Value: { } p } && !_disposed)
        {
            Workspace = Workspace with { UserInitials = Initials(p.Name, p.Email), UserName = p.Name, UserEmail = p.Email };
            Raise();
        }
        return r;
    }

    public async Task<AccountResult<bool>> ChangePassword(string current, string next)
    {
        var r = await Account(c => c.ChangePassword(current, next));
        if (r.Value is { } signedIn)
        {
            // the old refresh token no longer works: keep the new one now (CallAsync only stores what the core reports later)
            _session.KeepToken(signedIn.RefreshToken);
            return new AccountResult<bool>(true);
        }
        return r.Code == "wrong_password" ? new AccountResult<bool>(Error: "That is not your current password.", Code: r.Code) : new AccountResult<bool>(false, r.Error, r.Offline, r.Code);
    }

    public async Task<AccountResult<NotificationPrefs>> LoadNotifications() => await Account(c => Map(c.NotificationSettings()));

    public async Task<AccountResult<NotificationPrefs>> UpdateNotifications(NotificationChange ch) =>
        await Account(c => Map(c.UpdateNotificationSettings(new N.NotificationSettingsChange(ch.TimeZone, ch.EmailEnabled, ch.DefaultReminderTime, ch.DigestEnabled, ch.DigestTime))));

    public async Task<AccountResult<IReadOnlyList<ConnectedAppInfo>>> LoadConnectedApps() =>
        await Account<IReadOnlyList<ConnectedAppInfo>>(c => c.ConnectedApps().Select(a =>
            new ConnectedAppInfo(a.ClientId, a.Name, AccountRules.AccessLabel(a.Scopes), a.ConnectedAt, a.LastUsedAt)).ToList());

    public async Task<AccountResult<bool>> DisconnectApp(string clientId) => await Account(c => { c.DisconnectApp(clientId); return true; });

    /// <summary>One tree call on the core thread, then the tree again (Apple's changeTree): the views show the result when <see cref="Changed"/> fires.</summary>
    private async Task<TreeResult> Change(Func<N.Core, (string? Id, string? Note)> call, string? inWorkspace = null)
    {
        var ws = inWorkspace ?? _wsId;
        if (ws is null) return new TreeResult(Error: "No workspace is open.");
        try
        {
            var (r, tree) = await _session.CallAsync(c => { var x = call(c); return (x, c.Tree(ws)); });
            _netDown = false;
            _trees[ws] = tree; Rebuild(); Raise();
            return new TreeResult(r.Id, null, r.Note);
        }
        catch (OperationCanceledException) { return new TreeResult(Error: "Cancelled."); }
        catch (Exception e) { NoteNetwork(e); return new TreeResult(Error: ErrorText.Message(e)); }
    }

    public async Task<TreeResult> CreateNotebook(string name)
    {
        var ws = _wsId;
        var r = await Queue(c => c.QueueCreateNotebook(ws!, name, "", "private"));   // unified workspaces: private to you, the Share dialog opens next
        if (r.Ok && r.Id is not null && _notebooks.Any(n => n.Id == r.Id)) { _notebookId = r.Id; Raise(); }
        return r;
    }

    public Task<TreeResult> CreateSection(string notebookId, string? parentId, string name) => Queue(c => c.QueueCreateSection(notebookId, parentId, name, ""));
    public async Task<TreeResult> CreatePage(string sectionId, string title)
    {
        if (title.Length > 0) return await Queue(c => c.QueueCreatePage(sectionId, title));
        // the New page button: the section's default template (its own, else the nearest parent's) fills the page once it is open
        N.CreatedPage? created = null;
        var r = await Change(c => { created = c.CreatePageFromTemplate(sectionId, null, "default"); return (created.Id, null); });
        if (!r.Ok) return await Queue(c => c.QueueCreatePage(sectionId, title));   // offline (or refused): a plain page through the queue
        if (created?.PendingTemplate is not null && r.Id is not null) _pendingTemplate[r.Id] = "claim";
        return r;
    }

    public Task<TreeResult> Rename(TreeKind kind, string id, string name) => Queue(c =>
    {
        switch (kind)
        {
            case TreeKind.Notebook: c.QueueRenameNotebook(id, name); break;
            case TreeKind.Section: c.QueueRenameSection(id, name); break;
            default: c.QueueRenamePage(id, name); break;
        }
        return null;
    });

    public Task<TreeResult> Duplicate(TreeKind kind, string id) => Change(c => (kind == TreeKind.Section ? c.CopySection(id) : c.CopyPage(id), null));

    public Task<TreeResult> CopyPageTo(string pageId, string sectionId) => Change(c => (c.CopyPage(pageId, sectionId), null));

    public Task<TreeResult> Move(TreeKind kind, string id, string notebookId, string? sectionId) => Queue(c =>
    {
        if (kind == TreeKind.Page) { if (sectionId is not null) c.QueueMovePage(id, sectionId, null); }
        else if (kind == TreeKind.Section) c.QueueMoveSection(id, notebookId, sectionId, null);
        return null;
    });

    public async Task<int> OpenTasksOnPage(string pageId)
    {
        try { return (int)await _session.CallAsync(c => c.OpenTasksOnPage(pageId)); }
        catch (Exception) { return 0; }   // not known: the page is deleted without the question, its tasks go to the Trash with it
    }

    public Task<TreeResult> Delete(TreeKind kind, string id, bool keepOpenTasks = false)
    {
        if (kind == TreeKind.Page && _openId == id) OpenPage(null);
        return Queue(c =>
        {
            switch (kind)
            {
                case TreeKind.Notebook: c.QueueDeleteNotebook(id); break;
                case TreeKind.Section: c.QueueDeleteSection(id); break;
                default: c.QueueDeletePage(id, keepOpenTasks); break;
            }
            return null;
        });
    }

    private static N.TrashKind KindOf(TreeKind k) => k switch { TreeKind.Notebook => N.TrashKind.Notebook, TreeKind.Section => N.TrashKind.Section, _ => N.TrashKind.Page };

    public async Task<TrashList> LoadTrash()
    {
        var ws = AdminWs;
        if (ws is null) return new TrashList(Array.Empty<TrashItem>(), "No workspace is open.");
        try
        {
            var (list, tasks) = await _session.CallAsync(c => (c.Trash(ws), c.TrashedTasks(ws)));
            if (ws == _wsId) foreach (var e in list) if (e.Kind == N.TrashKind.Page) _trashed[e.Id] = e.Name;
            var items = list.Select(e => new TrashItem(
                e.Kind == N.TrashKind.Notebook ? TreeKind.Notebook : e.Kind == N.TrashKind.Section ? TreeKind.Section : TreeKind.Page,
                e.Id, e.Name.Length == 0 ? "Untitled" : e.Name, e.Path, e.DeletedByName ?? "", (int)e.DaysLeft, e.Icon,
                DeletedAt: e.DeletedAt, Pages: (int)e.Pages, Sections: (int)e.Sections)).ToList();
            // tasks deleted on their own (v1.5.26): listed with the rest, newest first, as the web's Trash
            items.AddRange(tasks.Select(t => new TrashItem(TreeKind.Page, t.Id, t.Title, t.Path, t.DeletedByName ?? "", (int)t.DaysLeft, IsTask: true, DeletedAt: t.DeletedAt, Tasks: (int)t.Subtasks)));
            return new TrashList(TrashListRules.Newest(items));
        }
        catch (Exception e) { return new TrashList(Array.Empty<TrashItem>(), ErrorText.Message(e)); }
    }

    public async Task<TreeResult> Restore(TrashItem item)
    {
        var ws = AdminWs;
        if (item.IsTask)
        {
            // the same call as a delete's Undo: the task comes back with its subtasks (and its line, when its page is there)
            try
            {
                var ok = await _session.CallAsync(c => c.RestoreTask(item.Id));
                if (!ok) return new TreeResult(Error: L10n.TrashRestoreFailed);
                await RefreshTasksNow();
                return new TreeResult(Note: L10n.TrashRestored);
            }
            catch (Exception e) { return new TreeResult(Error: ErrorText.Message(e)); }
        }
        return await Change(c => (null, c.RestoreFromTrash(ws!, KindOf(item.Kind), item.Id) is { } place ? "Restored to " + place : "Restored"), ws);
    }

    public async Task<TreeResult> DeleteForever(TrashItem item)
    {
        var ws = AdminWs;
        if (item.IsTask)
        {
            try { await _session.CallAsync(c => { c.DeleteTaskForever(item.Id); return 0; }); return new TreeResult(); }
            catch (Exception e) { return new TreeResult(Error: ErrorText.Message(e)); }
        }
        return await Change(c => { c.DeleteForever(ws!, KindOf(item.Kind), item.Id); return (null, null); }, ws);
    }
    public Task<TreeResult> EmptyTrash() { var ws = AdminWs; return Change(c => { c.EmptyTrash(ws!); return (null, null); }, ws); }

    public async Task<SearchOutcome?> SearchAsync(string query)
    {
        var ws = _wsId;
        if (ws is null || string.IsNullOrWhiteSpace(query)) return null;
        try
        {
            var r = await _session.CallAsync(c => c.Search(ws, query.Trim(), null));
            var today = Today();
            return new SearchOutcome(
                r.Pages.Select(h => new SearchPageHit(h.PageId, h.Title.Length == 0 ? "Untitled" : h.Title, h.Path, h.Snippet.Select(s => (s.Text, s.Matched)).ToList())).ToList(),
                r.Tasks.Select(h =>
                {
                    var due = h.Task.DueDate is { } d && DateOnly.TryParseExact(d, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var v) ? v : (DateOnly?)null;
                    var (label, tone) = DueText(due, today);
                    return new SearchTaskHit(h.Task.Id, h.Task.Title.Length == 0 ? "Untitled task" : h.Task.Title, label, tone, h.Task.Done);
                }).ToList());
        }
        catch (Exception) { return null; }
    }

    private string? NameOf(string? userId)
    {
        if (userId is null) return null;
        if (userId == _user.Id) return string.IsNullOrEmpty(_user.Name) ? "You" : _user.Name;
        return _members.FirstOrDefault(m => m.Id == userId) is { } m ? (m.Name.Length > 0 ? m.Name : m.Email) : null;
    }

    public TaskDetailItem? GetTaskDetail(string id)
    {
        var t = _tasks.FirstOrDefault(x => x.Id == id);
        if (t is null || t.Locked) return null;
        var (label, tone) = DueText(Due(t), Today());
        var page = t.PageId is null ? null : AnyPage(t.PageId)?.Title;
        _details.TryGetValue(id, out var full);
        var subs = _tasks.Where(x => x.ParentId == id).Select(x => new SubtaskInfo(x.Id, x.Title, x.Done, x.Priority)).ToList();
        var parent = t.ParentId is null ? null : _tasks.FirstOrDefault(x => x.Id == t.ParentId)?.Title;
        var role = Workspaces.FirstOrDefault(w => w.Id == t.WorkspaceId)?.Role;
        return new TaskDetailItem(t.Id, t.Title, t.Description, t.Done, t.Priority, t.DueDate, label, tone, t.AssigneeId, NameOnTask(t, t.AssigneeId),
            t.PageId, t.PageId is null ? null : (string.IsNullOrEmpty(page) ? "Untitled" : page), "Created by " + (NameOf(full?.CreatedBy ?? _user.Id) ?? "a former member") + " Â· " + Ago(t.CreatedAt),
            t.DueTime, full?.TeamId, t.TagIds, full?.Recurrence, full?.Recurrence is { } rule ? TaskLogic.Describe(rule, t.DueDate) : null,
            t.ParentId, t.ParentId is null ? null : (string.IsNullOrEmpty(parent) ? "a task" : parent), subs,
            full?.AssignedBy is { } by && by != t.AssigneeId ? NameOnTask(t, by) ?? TaskPeopleRules.FormerMember : null, role != "viewer");
    }

    public async void UpdateTask(string id, TaskPatch p)
    {
        var i = Array.FindIndex(_tasks, t => t.Id == id);
        if (i < 0) return;
        var old = _tasks[i];
        var ws = old.WorkspaceId;
        var now = old with
        {
            Title = p.Title ?? old.Title, Description = p.Description ?? old.Description, Done = p.Done ?? old.Done,
            Priority = p.Priority is { } pr ? (byte)pr : old.Priority,
            DueDate = p.ClearDue ? null : p.DueDate ?? old.DueDate, DueTime = p.ClearDue || p.ClearDueTime ? null : p.DueTime ?? old.DueTime,
            TagIds = p.TagIds ?? old.TagIds,
            AssigneeId = p.ClearAssignee ? null : p.AssigneeId ?? old.AssigneeId,
            CompletedAt = p.Done is true ? DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture) : p.Done is false ? null : old.CompletedAt,
        };
        var copy = (N.Task[])_tasks.Clone();
        copy[i] = now;
        _tasks = copy; _tasksVersion++;
        if (_details.TryGetValue(id, out var det))
            _details[id] = det with
            {
                TeamId = p.ClearTeam ? null : p.TeamId ?? det.TeamId, Recurrence = p.ClearRecurrence ? null : p.Recurrence ?? det.Recurrence,
                DueDate = now.DueDate, DueTime = now.DueTime,
            };
        Raise();
        var changes = new N.TaskChanges(
            Title: p.Title, Description: p.Description, Done: p.Done, Priority: p.Priority is { } q ? (byte)q : null,
            DueDate: p.DueDate, ClearDueDate: p.ClearDue, DueTime: p.DueTime, ClearDueTime: p.ClearDueTime, AssigneeId: p.AssigneeId, ClearAssignee: p.ClearAssignee,
            TeamId: p.TeamId, ClearTeam: p.ClearTeam, TagIds: p.TagIds, Recurrence: p.Recurrence, ClearRecurrence: p.ClearRecurrence);
        try
        {
            var d = await _session.CallAsync(c => c.UpdateTask(id, changes));
            if (_disposed) return;
            _details[id] = d;
            var j = Array.FindIndex(_tasks, t => t.Id == id);
            if (j < 0) return;
            var merged = (N.Task[])_tasks.Clone();
            merged[j] = merged[j] with
            {
                Title = d.Title, Description = d.Description, Done = d.Done, Priority = d.Priority, DueDate = d.DueDate, DueTime = d.DueTime,
                AssigneeId = d.AssigneeId, CompletedAt = d.CompletedAt, UpdatedAt = d.UpdatedAt, TagIds = d.TagIds,
            };
            _tasks = merged; _tasksVersion++;
            Raise();
            // the server completes a done task's open subtasks with it (and reopens a repeating task's): read them again, so they show
            // as the server has them without a reload (the web hears of them from the server)
            if (p.Done is not null && merged.Any(t => t.ParentId == id))
            {
                var (fresh, details) = await _session.CallAsync(c => TasksWithDetails(c, ws));
                if (!_disposed) { SetWorkspaceTasks(ws, fresh, details); _tasksVersion++; Raise(); }
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception)
        {
            // refused or offline beyond what the core queues: show the list as the server has it
            try
            {
                var (fresh, details) = await _session.CallAsync(c => TasksWithDetails(c, ws));
                if (!_disposed) { SetWorkspaceTasks(ws, fresh, details); _tasksVersion++; Raise(); }
            }
            catch (Exception) { }
        }
    }

    public void Dispose()
    {
        _disposed = true;
        StopServerEvents();
        StopSync();
        CloseLive();
    }
}
