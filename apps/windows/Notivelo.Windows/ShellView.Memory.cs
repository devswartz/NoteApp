using Notivelo.Windows.Data;
using Notivelo.Windows.Views;
using N = Notivelo.Native;

namespace Notivelo.Windows;

/// <summary>The last place per workspace and per user (the web's wsMem): the shell records where you are as you move and, when a workspace opens, goes back to it
/// (page, else section, else notebook; the Tasks list or Calendar when that was the view). The rules and the JSON live in the core (ws_memory_*); a deep link wins.</summary>
public sealed partial class ShellView
{
    /// <summary>The workspace whose remembered place is still to be restored once its tree has loaded (null: nothing pending).</summary>
    private string? _restoreFor;

    private string? MemKey => _source.CurrentWorkspaceId is { } ws ? N.NvCore.WsMemoryKey(_source.UserId, ws) : null;

    /// <summary>A workspace was entered (switch, or the launch): restore its place when the tree is there.</summary>
    private void BeginRestore()
    {
        // "" at launch: the workspace is not known yet, the first one to load is the one
        _restoreFor = _pendingLink is null ? _source.CurrentWorkspaceId ?? "" : null;
    }

    private (string? Section, string? Notebook) PlaceOf(string pageId)
    {
        foreach (var nb in _source.Notebooks)
            if (Find(nb.Sections) is { } sec) return (sec, nb.Id);
        return (null, null);
        string? Find(IReadOnlyList<Section> list)
        {
            foreach (var s in list)
            {
                if (s.Pages.Any(p => p.Id == pageId)) return s.Id;
                if (Find(s.Children) is { } c) return c;
            }
            return null;
        }
    }

    private static Section? SectionById(IReadOnlyList<Section> list, string id)
    {
        foreach (var s in list)
        {
            if (s.Id == id) return s;
            if (SectionById(s.Children, id) is { } c) return c;
        }
        return null;
    }

    /// <summary>Remember where we are (called at the end of Refresh; the core says "no change" so an unchanged place writes nothing).</summary>
    private void RememberPlace()
    {
        if (_restoreFor is not null || _source.Loading || MemKey is not { } key || _source.CurrentWorkspaceId is not { } ws || _source.UserId is null) return;
        N.WsMemory? patch = null;
        switch (_route)
        {
            case AppRoute.Notes when _pageId is { } pid && _source.PageTitleOf(pid) is not null:
            {
                var (sec, nb) = PlaceOf(pid);
                patch = new N.WsMemory("notes", N.NvCore.WsPagePath(ws, pid), null, nb, sec);
                break;
            }
            case AppRoute.Notes when _pageId is null:
                patch = new N.WsMemory("notes", null, null, _source.CurrentNotebookId, null);
                break;
            case AppRoute.Tasks:
                patch = new N.WsMemory("tasks", null, N.NvCore.WsTasksPath(ws, _taskView switch
                {
                    TaskViewKind.Today => "today", TaskViewKind.MyTasks => "my", TaskViewKind.Upcoming => "upcoming", TaskViewKind.Team => "team", _ => "all",
                }), null, null);
                break;
            case AppRoute.Calendar:
                patch = new N.WsMemory("tasks", null, N.NvCore.WsTasksPath(ws, "calendar"), null, null);
                break;
        }
        if (patch is null) return;
        if (N.NvCore.WsMemoryPatch(AppSettings.WsMem ?? "{}", key, patch) is { } json) AppSettings.WsMem = json;
    }

    /// <summary>Once the workspace's tree has loaded, go to its remembered place (once). Does nothing when a link is pending or the person has gone to Settings.</summary>
    private void TryRestore()
    {
        if (_restoreFor is not { } ws) return;
        if (ws.Length == 0) { if (_source.CurrentWorkspaceId is not { } cur) return; ws = _restoreFor = cur; }
        if (_source.CurrentWorkspaceId != ws) { _restoreFor = null; return; }
        if (_source.Loading) return;
        _restoreFor = null;
        if (_pendingLink is not null || _route == AppRoute.Settings || MemKey is not { } key) return;
        var mem = N.NvCore.WsMemoryLoad(AppSettings.WsMem ?? "{}", key);
        if (mem is null) return;
        DispatcherQueue.TryEnqueue(() =>
        {
            if (mem.View == "tasks")
            {
                var list = mem.Tasks is null ? null : N.NvCore.WsTasksList(ws, mem.Tasks);
                var k = list switch
                {
                    "today" => ShellKey.Today, "my" => ShellKey.MyTasks, "upcoming" => ShellKey.Upcoming, "team" => ShellKey.Team,
                    "calendar" => ShellKey.Calendar, "all" => ShellKey.AllTasks, _ => ShellKey.None,
                };
                if (k != ShellKey.None) RunShellKey(k);
                return;
            }
            // page, else section (its first page), else notebook; what no longer exists is skipped
            if (mem.Notes is { } path && N.NvCore.WsPathPage(path) is { } page && _source.PageTitleOf(page) is not null) { _host.OpenPage(page); return; }
            if (mem.Sec is { } sid)
                foreach (var nb in _source.Notebooks)
                    if (SectionById(nb.Sections, sid) is { } sec)
                    {
                        if (sec.Pages.Count > 0) _host.OpenPage(sec.Pages[0].Id);
                        else { _source.SelectNotebook(nb.Id); RunShellKey(ShellKey.Notes); }
                        return;
                    }
            if (mem.Nb is { } nid && _source.Notebooks.Any(n => n.Id == nid)) { _source.SelectNotebook(nid); RunShellKey(ShellKey.Notes); }
        });
    }
}
