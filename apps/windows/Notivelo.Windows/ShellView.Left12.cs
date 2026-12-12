using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows;

/// <summary>left12: deep links (notivelo://... and the web's own paths) followed inside the shell.</summary>
public sealed partial class ShellView
{
    private DeepLink? _pendingLink;

    /// <summary>Go where a link points (Apple's Shell.follow): its workspace first, then the page, task, list, settings or trash. While the workspaces are still loading (a cold start) the link waits for them.</summary>
    public void FollowLink(DeepLink link)
    {
        if (_source.Workspaces.Count == 0)
        {
            if (_pendingLink is null) _source.Changed += RetryLink;
            _pendingLink = link;
            return;
        }
        _pendingLink = null;
        _overlay.CloseAll();
        if (link.WorkspaceId is { } ws && ws != _source.CurrentWorkspaceId)
        {
            if (_source.Workspaces.All(w => w.Id != ws)) { _host.Toast("You don’t have access to that workspace.", true); return; }
            _pageId = null; _source.SelectWorkspace(ws);
        }
        switch (link.Kind)
        {
            case DeepLinkKind.Page when link.Id is { } id: _host.OpenPage(id); break;
            case DeepLinkKind.Notes: RunShellKey(ShellKey.Notes); break;
            case DeepLinkKind.Tasks: RunShellKey(Left12Rules.TasksKey(link.Id)); break;
            case DeepLinkKind.Task when link.Id is { } id: RunShellKey(ShellKey.Today); _host.OpenTask(id); break;
            case DeepLinkKind.Settings: _host.OpenSettings(); break;
            case DeepLinkKind.Trash: _host.OpenTrash(); break;
        }
    }

    private void RetryLink(object? s, EventArgs e)
    {
        if (_source.Workspaces.Count == 0) return;
        _source.Changed -= RetryLink;
        if (_pendingLink is { } l) FollowLink(l);
    }
}
