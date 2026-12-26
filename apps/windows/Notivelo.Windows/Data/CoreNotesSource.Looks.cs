using Notivelo.Windows.Text;
using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

// Workspace icon, colour and order over the core (workspace_look.rs; parity gap 54). The core keeps them on this device and lists the workspaces in the saved
// order; here they are held for the views and the workspace list is put in the new order after a change. The icons and the account's order are read at start and
// when Settings › Workspaces opens (not live: a change made elsewhere shows at the next of those).
internal sealed partial class CoreNotesSource
{
    private IReadOnlyDictionary<string, WsLook> _looks = WorkspaceLookRules.None;

    public IReadOnlyDictionary<string, WsLook> WorkspaceLooks => _looks;

    public string? WorkspaceEmojiIcon(string typed) => N.NvCore.WorkspaceEmojiIcon(typed);

    /// <summary>Show what the core answered: the looks, and the workspace list in its order.</summary>
    private void ShowLooks(N.WorkspaceLooks l)
    {
        if (_disposed) return;
        _looks = l.Looks.ToDictionary(x => x.WorkspaceId, x => new WsLook(x.Icon, WorkspaceLookRules.Color(x.IconColor)));
        if (l.Order.Length > 0) _workspaces = WorkspaceLookRules.InOrder(_workspaces, w => w.Id, l.Order).ToArray();
        Raise();
    }

    public async Task RefreshWorkspaceLooks()
    {
        try
        {
            if (_looks.Count == 0) ShowLooks(await _session.CallAsync(c => c.CachedWorkspaceLooks()));
            if (_session.Unconfirmed || _disposed) return;
            ShowLooks(await _session.CallAsync(c => c.RefreshWorkspaceLooks()));
        }
        catch (Exception) { }   // offline or refused: what is stored stays
    }

    public async Task<string?> CreateWorkspace(string name, string? icon, string? color)
    {
        if (icon is null && color is null) return await CreateWorkspace(name);
        var (n, bad) = AdminRules.CheckName(name, AdminRules.WorkspaceNameMax, "workspace");
        if (bad is not null) return bad;
        string? id = null;
        var err = await Do(c => { id = c.CreateWorkspaceWithLook(n!, icon, color); return null; });
        if (err is not null) return err;
        try
        {
            await ReloadWorkspacesAsync(id);
            ShowLooks(await _session.CallAsync(c => c.CachedWorkspaceLooks()));
        }
        catch (Exception e) { return ErrorText.Message(e); }
        return null;
    }

    public async Task<string?> SetWorkspaceLook(string workspaceId, string? icon, string? color)
    {
        N.WorkspaceLooks? l = null;
        var err = await Do(c => { l = c.SetWorkspaceLook(workspaceId, icon, color); return null; });
        if (err is null && l is not null) ShowLooks(l);
        return err;
    }

    public async Task<string?> MoveWorkspace(string workspaceId, int delta)
    {
        if (WorkspaceLookRules.Moved(_workspaces.Select(w => w.Id).ToList(), workspaceId, delta) is not { } next) return null;
        _workspaces = WorkspaceLookRules.InOrder(_workspaces, w => w.Id, next).ToArray();   // at once; the core stores it on this device before it asks the server
        Raise();
        N.WorkspaceLooks? l = null;
        var err = await Do(c => { l = c.SetWorkspaceOrder(next.ToArray()); return null; });
        if (err is null && l is not null) ShowLooks(l);
        return err;
    }
}
