using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

// The audit batch over the core: task facts for the filters, the notification inbox, the save state, the public share link and account deletion.
// Each call runs on the core's call queue (off the UI thread) and an error is one sentence.
internal sealed partial class CoreNotesSource
{
    public IReadOnlyList<TaskFact> TaskFacts() => Facts(Visible());

    private IReadOnlyList<TaskFact> Facts(IEnumerable<N.Task> tasks)
    {
        var today = Today();
        return tasks.Select(t =>
        {
            var full = _details.GetValueOrDefault(t.Id);
            return new TaskFact(ToItem(t, today), t.Priority, t.DueDate, t.DueTime, t.AssigneeId, full?.TeamId, t.TagIds, t.PageId, t.CreatedAt, t.CompletedAt,
                t.Description, t.AssignedBy, t.WorkspaceId, full?.CreatedBy, full?.CompletedBy);
        }).ToList();
    }

    /// <summary>What the counts read: who I am and the day.</summary>
    private TaskContext CountContext() => new(_user.Id, Today(), Array.Empty<MemberInfo>(), Array.Empty<TeamInfo>(), _ => null);

    public void LoadTaskTeams() => _ = LoadAllTeamsAndTags();

    // ---- inbox ----

    private InboxItem Map(N.AppNotification n)
    {
        var actor = n.ActorId is null ? null : n.ActorId == _user.Id ? (_user.Name, (string?)null) : _members.FirstOrDefault(m => m.Id == n.ActorId) is { } m ? (m.Name.Length > 0 ? m.Name : m.Email, m.Color) : default((string, string?)?);
        return new InboxItem(n.Id, n.Kind, actor?.Item1, actor?.Item2, n.Title, n.Body, n.CreatedAt, n.IsRead, n.WorkspaceId, n.PageId, n.TaskId, AccessRequestRules.RequestIdOf(n.Kind, n.Link));
    }

    public Task<PageToolResult<InboxPage>> LoadInbox(string? before) => Tool(async () =>
    {
        var p = await _session.CallAsync(c => c.Notifications(30, before));
        return new InboxPage(p.Items.Select(Map).ToList(), (int)p.Unread, p.NextBefore);
    });

    public async Task<int?> UnreadCount()
    {
        try { return (int)await _session.CallAsync(c => c.UnreadNotificationCount()); }
        catch (Exception) { return null; }
    }

    public async Task MarkNotificationRead(string id) { try { await _session.CallAsync(c => { c.MarkNotificationRead(id); return 0; }); } catch (Exception) { } }
    public async Task<Notivelo.Windows.Text.MentionNotice?> MentionCatchUp(string? seenAfter)
    {
        try
        {
            var m = await _session.CallAsync(c => c.MentionCatchUp(seenAfter));
            return m is null ? null : new Notivelo.Windows.Text.MentionNotice(m.Count, m.NotificationId, m.Title, m.PageTitle, m.Link, m.PageId, m.CreatedAt, m.Unread);
        }
        catch (Exception) { return null; }
    }

    public string? MentionMarkerKey => UserId is { Length: > 0 } id ? Notivelo.Windows.Text.MentionCatchUpRules.MarkerKey(_session.ServerUrl, id) : null;

    public async Task MarkAllNotificationsRead() { try { await _session.CallAsync(c => { c.MarkAllNotificationsRead(); return 0; }); } catch (Exception) { } }
    public async Task DismissNotification(string id) { try { await _session.CallAsync(c => { c.DismissNotification(id); return 0; }); } catch (Exception) { } }
    public async Task ClearReadNotifications() { try { await _session.CallAsync(c => { c.ClearReadNotifications(); return 0; }); } catch (Exception) { } }

    // ---- save state ----

    private SaveState _save = SaveState.Saved;
    public SaveState SaveState => _save;

    public async Task RefreshSaveState()
    {
        if (_disposed) return;
        var live = _live;
        try
        {
            var (updates, pages) = await _session.CallAsync(c => (live is null ? 0u : live.UnsentUpdates(), c.UnsentPages().Length));
            _save = AuditRules.SaveOf(IsOffline, updates, pages);
        }
        catch (Exception) { _save = AuditRules.SaveOf(IsOffline, 0, 0); }
        await RefreshPending();   // M7: the waiting count for the pill and the save status's tooltip
    }

    // ---- public share link ----

    /// <summary>"From the note": the markdown under the task on its page; "" when there is none, the task is standalone, or the core can't reach the server.</summary>
    public async Task<string> LoadTaskNotes(string taskId)
    {
        try { return await _session.CallAsync(c => c.TaskNotes(taskId)); }
        catch (Exception) { return ""; }
    }

    public Task<PageToolResult<string?>> LoadShareLink(string pageId) => Tool<string?>(async () => (await _session.CallAsync(c => c.PageShareLink(pageId)))?.Url);
    public Task<PageToolResult<string>> CreateShareLink(string pageId) => Tool(async () => (await _session.CallAsync(c => c.CreatePageShareLink(pageId))).Url);
    public Task<PageToolResult<bool>> DeleteShareLink(string pageId) => Tool(async () => { await _session.CallAsync(c => { c.DeletePageShareLink(pageId); return 0; }); return true; });

    // ---- delete account ----

    public async Task<AccountResult<DeletionPreviewInfo>> LoadDeletionPreview() => await Account(c =>
    {
        var p = c.AccountDeletionPreview();
        return new DeletionPreviewInfo(p.DeletedWorkspaces.Where(w => w.HasOthers != false).Select(w => w.Name).ToList(), p.TransferredWorkspaces.Select(w => (w.Name, w.NewOwnerName)).ToList(),
            p.SharedOwnership.Select(w => w.Name).ToList(), p.LeftWorkspaces.Select(w => w.Name).ToList(), (int)p.PrivateNotebooks,
            p.DeleteConfirm, p.SharedDeleteUrl, p.SharedProvider,
            p.DeletedWorkspaces.Where(w => w.HasOthers == false).Select(w => w.Name).ToList(), p.ClosingWorkspaces.Select(w => w.Name).ToList(), p.BlockedWorkspaces.Select(w => w.Name).ToList());
    });

    public async Task<AccountResult<bool>> DeleteAccount(string password) => await Account(c =>
    {
        var channel = PushRegistration.Uri;
        PushRegistration.Unregister(c);   // the account's channel goes with it; put back when the deletion is refused (wrong password)
        try { c.DeleteAccount(password); }
        catch (Exception) { PushRegistration.Reregister(c, channel); throw; }
        return true;
    });
}
