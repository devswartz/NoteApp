using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

// M7 local-first sync over the core (docs/rewrite/status/notes/m7-uniffi.md): the change feed is pulled (and the queue pushed) with
// SyncWorkspace on launch, when the window comes to the front, when the network comes back, every 45 s while in front and from the palette;
// tree writes go through the core's queue_* calls (they change the stored tree at once and send when they can); ids made offline are
// remapped through the SyncListener; locked / removed pages and a forgotten workspace are handled; queued edits of pages that are not
// open are flushed in the background. The open page is opened with OpenLivePage, which keeps working (and editable) offline.
internal sealed partial class CoreNotesSource
{
    private bool _coreOffline, _syncing, _syncAgain, _syncLoop, _netHooked;
    private int _pendingTotal;
    private DateTime? _syncedAt;
    private readonly HashSet<string> _flushing = new();

    /// <summary>Changes made on this device that the server doesn't have yet (tree, tasks, pages with edits), as last read.</summary>
    public int PendingChanges => _pendingTotal;

    public Task<Unsent?> PrepareSignOut() => _session.PrepareSignOut();

    /// <summary>The open page was made offline and is waiting for its server id: the shell switches its selection (<c>(local, server)</c>).</summary>
    public event Action<string, string>? PageIdRemapped;

    /// <summary>Start the timer, the network watch and the core's sync listener (once per source).</summary>
    private void StartSync()
    {
        if (_syncLoop || _disposed) return;
        _syncLoop = true;
        try { _session.Core.SetSyncListener(new SyncHook(this)); } catch (Exception e) { System.Diagnostics.Debug.WriteLine("sync listener: " + e.Message); }
        try { global::Windows.Networking.Connectivity.NetworkInformation.NetworkStatusChanged += OnNetworkChanged; _netHooked = true; } catch (Exception) { }
        SyncLoop();
    }

    private void StopSync()
    {
        if (_netHooked) { try { global::Windows.Networking.Connectivity.NetworkInformation.NetworkStatusChanged -= OnNetworkChanged; } catch (Exception) { } _netHooked = false; }
        try { _session.Core.ClearSyncListener(); } catch (Exception) { }
    }

    private void OnNetworkChanged(object sender) => _session.Post(() => { if (!_disposed) _ = SyncNow(false); });

    private async void SyncLoop()
    {
        while (!_disposed)
        {
            await Task.Delay(TimeSpan.FromSeconds(5));
            if (_disposed) return;
            if (OfflineRules.SyncDue(_syncedAt, DateTime.UtcNow, MainWindow.InFront)) await SyncNow(false);
        }
    }

    /// <summary>Push the queue and pull every workspace (unified workspaces: <c>sync_all</c>, or each workspace's feed in turn on a core without it;
    /// <paramref name="everything"/>: a full refetch, "Refresh everything"). Answers a sentence for a toast. Calls made while one runs are folded into one more run.</summary>
    public async Task<string?> SyncNow(bool everything)
    {
        if (_disposed || _workspaces.Length == 0) return null;
        if (_session.Unconfirmed) { _session.RetryRestoreNow(); return OfflineRules.SyncResult(true, _pendingTotal, null); }   // not signed in yet: the background restore goes first (now: the network may be back)
        if (_syncing) { _syncAgain = true; return null; }
        _syncing = true;
        string? error = null;
        try
        {
            var full = everything;
            do
            {
                _syncAgain = false;
                error = await SyncOnce(full);
                full = false;
            } while (_syncAgain && !_disposed);
        }
        catch (OperationCanceledException) { return null; }
        finally { _syncing = false; }
        await RefreshPending();
        return OfflineRules.SyncResult(_coreOffline || _netDown, _pendingTotal, error);
    }

    /// <summary>One sync of every workspace; null or the error's sentence. Offline is not an error (the summary says so).</summary>
    private async Task<string?> SyncOnce(bool everything)
    {
        _syncedAt = DateTime.UtcNow;
        (N.SyncSummary Summary, string[] Forgotten, bool Unified) r;
        var ids = SyncOrder();
        try { r = await _session.CallAsync(c => SyncAllOn(c, everything, ids)); }
        catch (OperationCanceledException) { throw; }
        catch (Exception e) { NoteNetwork(e); return ErrorText.Message(e); }
        if (_disposed) return null;
        _unified = r.Unified;
        await ApplySummary(r.Summary, r.Forgotten);
        return null;
    }

    private async Task ApplySummary(N.SyncSummary s, IReadOnlyList<string> forgotten)
    {
        _coreOffline = s.Offline;
        if (!s.Offline) _netDown = false;
        ApplyRemaps(s.Remapped);
        if (forgotten.Count > 0)
        {
            if (!await ShowRemovedWorkspacesAsync()) Notice?.Invoke(OfflineRules.ForgottenText);   // the core's notice names the workspace (and any dropped changes)
            if (_disposed) return;
            foreach (var gone in forgotten) { _trees.Remove(gone); _tasks = _tasks.Where(t => t.WorkspaceId != gone).ToArray(); }
            if (_wsId is { } cur && forgotten.Contains(cur)) { _notebooks = Array.Empty<Notebook>(); OpenPage(null); }
            Start();   // the workspace list again (another workspace is in hand when this one went)
            return;
        }
        var tasks = s.TasksChanged || s.Resynced || s.Legacy;
        if (s.TreeChanged || tasks || s.Remapped.Any() || _tree is null || _trees.Count < _workspaces.Length)
            await LoadAllStored(tasks || _trees.Count < _workspaces.Length);
        Rebuild();
        if (_openId is { } open)
        {
            if (s.LockedPages.Contains(open)) { CloseLive(); _info = null; _state = PageState.Connecting; _attempts = 0; StartOpen(); }   // its stored copy was dropped: the lock screen
            else if (s.RemovedPages.Contains(open)) Notice?.Invoke(OfflineRules.RemovedText);   // the shell closes it (no longer in the tree)
        }
        if (OfflineRules.RefusedNotice(s.Refused.ToList()) is { } refused) Notice?.Invoke(refused);
        foreach (var p in s.QueuedPages) if (p != _openId) FlushInBackground(p);
        if (!s.Offline && _wsId is { } ws) PrefetchInBackground(ws);
        if (!s.Offline && !_session.Unconfirmed) RescueTauriEdits();
        Raise();
        if (!s.Offline) _ = ShowRemovedWorkspacesAsync();
    }

    /// <summary>The tree (and tasks) of the workspace in hand as the store has them now.</summary>
    private async Task ReloadStored(string ws, bool tasks)
    {
        var (t, ts, ds) = await Task.Run(() => (_session.Core.CachedTree(ws), tasks ? _session.Core.CachedTasks(ws) : null, tasks ? _session.Core.CachedTaskDetails(ws) : null));
        if (_disposed) return;
        if (t is not null) { _trees[ws] = t; if (ws == _wsId) { LoadError = null; Loading = false; } }
        if (ts is not null) { SetWorkspaceTasks(ws, ts, ds); _tasksVersion++; }
        Rebuild();
    }

    /// <summary>Ids made offline got the server's: the open page, the notebook shown and the shell's selection follow.</summary>
    private void ApplyRemaps(IEnumerable<N.IdRemap> remaps)
    {
        var map = new Dictionary<string, string>();
        foreach (var r in remaps) map[r.LocalId] = r.ServerId;
        if (map.Count == 0) return;
        _notebookId = OfflineRules.Remap(_notebookId, map);
        if (_openId is { } open && map.TryGetValue(open, out var server))
        {
            PageIdRemapped?.Invoke(open, server);
            OpenPage(server);
        }
        _ = ReloadAfterRemap();
    }

    private async Task ReloadAfterRemap() { await LoadAllStored(true); Rebuild(); Raise(); }

    private bool _prefetching;
    private DateTime? _prefetchedAt;

    /// <summary>Store the documents of the workspace's pages never opened here (or changed since), so they open offline too (core <c>PrefetchPages</c>): after an
    /// online sync, beside the call queue (it blocks on downloads; page opens never wait for it), one run at a time, recent pages first, 40 pages a run, and
    /// again at most every 5 minutes unless the last run left pages for later.</summary>
    private void PrefetchInBackground(string ws)
    {
        if (_prefetching || _disposed || _session.Unconfirmed) return;
        if (_prefetchedAt is { } at && DateTime.UtcNow - at < TimeSpan.FromMinutes(5)) return;
        _prefetching = true;
        var core = _session.Core;
        var first = RecentPages(10).Select(r => r.Page.Id).Where(id => !IsLocalPage(id)).ToArray();
        _ = Task.Run<N.PrefetchReport?>(() => { try { return core.PrefetchPages(ws, first, 40u); } catch (Exception) { return null; } })
            .ContinueWith(t => _session.Post(() =>
            {
                _prefetching = false;
                var r = t.Result;
                // pages left (cap reached): go on after the next sync; the network went: try again after the next sync too
                _prefetchedAt = r is { Remaining: 0, Offline: false } ? DateTime.UtcNow : null;
            }));
    }

    /// <summary>Once per launch after an online sync (the stored trees say which pages are this account's): the old Tauri app's unsynced page edits are
    /// queued (<see cref="Views.TauriRescue"/>), then sent like any queued page edit.</summary>
    private async void RescueTauriEdits()
    {
        try
        {
            var queued = await Views.TauriRescue.RunAsync(_session.Core, _session.Preview);
            if (_disposed) return;
            foreach (var p in queued) if (p != _openId) FlushInBackground(p);
            if (queued.Count > 0) _ = RefreshPending();
        }
        catch (Exception e) { System.Diagnostics.Debug.WriteLine("tauri rescue: " + e.Message); }
    }

    /// <summary>Send a page's queued offline edits when it isn't open (m7-uniffi.md item 6); blocks up to 15 s, so off the call queue.</summary>
    private void FlushInBackground(string pageId)
    {
        if (!_flushing.Add(pageId)) return;
        var core = _session.Core;
        _ = Task.Run(() => { try { core.FlushPageEdits(pageId, 15000); } catch (Exception) { } })
            .ContinueWith(_ => _session.Post(() => { _flushing.Remove(pageId); _ = RefreshPending(); }));
    }

    /// <summary>The pending count and the core's offline flag (cheap, local).</summary>
    private async Task RefreshPending()
    {
        if (_disposed) return;
        try
        {
            var core = _session.Core;
            var (total, off) = await Task.Run(() => ((int)core.PendingChanges().Total, core.IsOffline()));
            if (_disposed) return;
            if (total != _pendingTotal || off != _coreOffline) { _pendingTotal = total; _coreOffline = off; if (!off && _netDown) _netDown = false; Raise(); }
        }
        catch (Exception) { }
    }

    /// <summary>Hears the core's sync on its calling thread; hops to the UI thread.</summary>
    private sealed class SyncHook : N.SyncListener
    {
        private readonly CoreNotesSource _owner;
        public SyncHook(CoreNotesSource owner) { _owner = owner; }

        public void OnIdsRemapped(N.IdRemap[] remaps)
        {
            var copy = remaps.ToArray();
            try { _owner._session.Post(() => { if (!_owner._disposed) _owner.ApplyRemaps(copy); }); } catch { }
        }

        public void OnOfflineChanged(bool offline)
        {
            try
            {
                _owner._session.Post(() =>
                {
                    if (_owner._disposed) return;
                    var was = _owner.IsOffline;
                    _owner._coreOffline = offline;
                    if (!offline) _owner._netDown = false;
                    if (was != _owner.IsOffline) _owner.Raise();
                    if (!offline && !_owner._syncing) _ = _owner.SyncNow(false);   // back online: send what waits
                });
            }
            catch { }
        }
    }

    // ---- tree writes through the queue: they work offline, change the stored tree at once and send when they can ----

    /// <summary>One queued tree write on the core thread, then the stored tree (which already shows it).</summary>
    private async Task<TreeResult> Queue(Func<N.Core, string?> call, string? inWorkspace = null)
    {
        var ws = inWorkspace ?? _wsId;
        if (ws is null) return new TreeResult(Error: "No workspace is open.");
        try
        {
            var (id, tree) = await _session.CallAsync(c => { var x = call(c); return (x, c.CachedTree(ws) ?? c.Tree(ws)); });
            _trees[ws] = tree; Rebuild(); Raise();
            _ = RefreshPending();
            return new TreeResult(id, null, null);
        }
        catch (OperationCanceledException) { return new TreeResult(Error: "Cancelled."); }
        catch (Exception e)
        {
            NoteNetwork(e);
            // refused at once: the core did not keep it and read the workspace again; show the stored tree
            if (e is N.CoreException.Server) { await ReloadStored(ws, false); Raise(); }
            return new TreeResult(Error: ErrorText.Message(e));
        }
    }

    /// <summary>The open page was made offline (a local id): not opened live until it has the server's id.</summary>
    private bool IsLocalPage(string id)
    {
        try { return _session.Core.IsLocalNode(id); } catch (Exception) { return false; }
    }
}
