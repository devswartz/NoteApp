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
            _pageId = null;
            // a link to the workspace alone: the place kept for it opens (ShellView.Memory), set before the switch redraws
            if (link.Kind == DeepLinkKind.Notes) { _pendingWorkspace = ws; _route = Views.AppRoute.Notes; }
            _source.SelectWorkspace(ws);
        }
        switch (link.Kind)
        {
            case DeepLinkKind.Page when link.Id is { } id: _host.OpenPage(id); break;
            case DeepLinkKind.Notes:
                // also when the workspace was the open one already: its kept place, unless a page is showing (opened by the redraw)
                if (link.WorkspaceId is { } here && _pageId is null) _pendingWorkspace = here;
                RunShellKey(ShellKey.Notes);
                break;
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
