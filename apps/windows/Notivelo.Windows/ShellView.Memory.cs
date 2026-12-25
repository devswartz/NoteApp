using Notivelo.Native;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Notivelo.Windows.Views;
using Notebook = Notivelo.Windows.Data.Notebook;

namespace Notivelo.Windows;

/// <summary>The place last visited in each workspace (WorkspaceMemoryRules; the core's ws_memory, as on the web). Every Notes place shown is kept for its
/// workspace; a link to a workspace alone opens that place again, and at start-up a last page that is gone falls back to its section, then its notebook.
/// Picking a notebook, Back and Forward and links to a page are not changed by this.</summary>
public sealed partial class ShellView
{
    /// <summary>The workspace a link named with nothing else: its kept place opens once its tree is here.</summary>
    private string? _pendingWorkspace;
    private NavPlace? _memoryAt;

    private IReadOnlyList<Notebook> NotebooksOf(string workspace) =>
        _source.NotebookGroups.FirstOrDefault(g => g.Id == workspace)?.Notebooks ?? Array.Empty<Notebook>();

    /// <summary>From RememberPlace, in Notes: keep the place shown for its workspace (only a change is written).</summary>
    private void RememberWorkspacePlace()
    {
        if (_pendingWorkspace is not null || _source.Loading) return;
        if (PlaceShown() is not { } at || at == _memoryAt || at.Id.Length == 0) return;
        MemoryKind kind;
        switch (at.Kind)
        {
            case NavKind.Page: kind = MemoryKind.Page; break;
            case NavKind.Section: kind = MemoryKind.Section; break;
            case NavKind.Notebook: kind = MemoryKind.Notebook; break;
            default: return;
        }
        var ws = (kind == MemoryKind.Page ? _source.WorkspaceOfPage(at.Id) : at.Notebook is { } n ? _source.WorkspaceOfNotebook(n) : null) ?? _source.CurrentWorkspaceId;
        if (ws is null) return;
        _memoryAt = at;
        var section = kind switch { MemoryKind.Page => _host.Tree.SectionOfPage(at.Id), MemoryKind.Section => at.Id, _ => null };
        if (WorkspaceMemoryRules.Record(AppSettings.WorkspaceMemory, AppSettings.Account, ws, new MemoryPlace(kind, at.Id), section, at.Notebook) is { } json)
            AppSettings.WorkspaceMemory = json;
    }

    /// <summary>From Refresh, after a link to a workspace alone: open the place kept for it. Waits while its tree loads; dropped once the person has gone elsewhere.</summary>
    private void OpenWorkspacePlace()
    {
        if (_pendingWorkspace is not { } ws) return;
        if (_route != AppRoute.Notes || _pageId is not null || _source.CurrentWorkspaceId != ws) { _pendingWorkspace = null; return; }
        var to = WorkspaceMemoryRules.Open(AppSettings.WorkspaceMemory, AppSettings.Account, ws, NotebooksOf(ws));
        if (to is null && _source.Loading) return;
        _pendingWorkspace = null;
        if (to is not null) ShowPlace(to);
    }

    /// <summary>Show a kept place (no redraw: the caller is one). A section opens its last page, else its first, else itself; a notebook opens as when it is picked.</summary>
    private void ShowPlace(MemoryPlace to)
    {
        _shownTrashed = null; _route = AppRoute.Notes;
        _openSection = _sectionPlace = null; _openSectionAt = null;
        switch (to.Kind)
        {
            case MemoryKind.Page:
                _source.FollowPage(to.Id);
                ShowNotebook(OpeningRules.NotebookOf(AllNotebooks(), to.Id)?.Id);
                _pageId = to.Id;
                break;
            case MemoryKind.Section:
                var nb = AllNotebooks().FirstOrDefault(n => WorkspaceMemoryRules.Sections(n).Any(s => s.Id == to.Id));
                if (nb is null) break;
                ShowNotebook(nb.Id);
                _pageId = WorkspaceMemoryRules.SectionPage(WorkspaceMemoryRules.Sections(nb).First(s => s.Id == to.Id), AppSettings.SectionPage(to.Id));
                if (_pageId is null) _openSection = _sectionPlace = to.Id;
                break;
            case MemoryKind.Notebook:
                ShowNotebook(to.Id);
                _pageId = AllNotebooks().FirstOrDefault(n => n.Id == to.Id) is { } book
                    ? OpeningRules.Target(OpeningRules.Parse(AppSettings.NotebookOpening), book, AppSettings.NotebookPage(to.Id)) : null;
                break;
        }
    }
}
