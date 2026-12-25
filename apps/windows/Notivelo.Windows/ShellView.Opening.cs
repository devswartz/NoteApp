using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Notivelo.Windows.Views;

namespace Notivelo.Windows;

/// <summary>Where the app reopens, on this device (OpeningRules; the web's navState.ts / sidebarState.ts): a relaunch opens the last main area (Notes, Tasks,
/// Calendar), the last Tasks view (its filters, search, group and sort are kept per view already; the saved view open on All tasks too) and the last notebook and page.
/// Each notebook remembers the page last open in it; picking a notebook opens the page Settings › Opening says (last page, overview or first page). Kept per account
/// (AppSettings.Place, <see cref="AppSettings.Account"/>). No server prefs store: AppSettings only.</summary>
public sealed partial class ShellView
{
    /// <summary>The last notebook and page are put back once the tree is there (the core source loads it in the background).</summary>
    private bool _restorePending;
    /// <summary>The last area was the old Calendar: the Tasks view starts as a calendar.</summary>
    private bool _startCalendar;

    /// <summary>Called from the constructor: the area and Tasks view at once, the page when the tree has loaded.</summary>
    private void RestoreStart()
    {
        var area = OpeningRules.Area(AppSettings.LastArea);
        _route = area switch { "tasks" or "calendar" => AppRoute.Tasks, _ => AppRoute.Notes };
        _taskView = OpeningRules.TaskView(AppSettings.LastTaskView, TaskViewKind.Today);
        // the old Calendar area reopens as Tasks shown as a calendar (My Tasks: the old Calendar's "Mine")
        if (area == "calendar") { _startCalendar = true; if (_taskView == TaskViewKind.Team) _taskView = TaskViewKind.MyTasks; }
        // a source with a start page of its own (the sample and test data) keeps it
        _restorePending = _source.InitialPageId is null && (AppSettings.LastPage is not null || AppSettings.LastNotebook is not null);
    }

    /// <summary>Put the last page (or else the last notebook) back, once. False while the tree is still loading.</summary>
    private void RestoreNotes()
    {
        var page = AppSettings.LastPage;
        var found = page is not null && _source.PageTitleOf(page) is not null && !_source.IsTrashedPage(page);
        if (!found && _source.Loading) return;
        _restorePending = false;
        if (found)
        {
            _pageId = page;
            _source.FollowPage(page!);
            if (OpeningRules.NotebookOf(_source.Notebooks, page) is { } nb && nb.Id != _source.CurrentNotebookId) _source.SelectNotebook(nb.Id);
            return;
        }
        // the page is gone: the section it was in, else its notebook (WorkspaceMemoryRules)
        if (page is not null && WorkspaceMemoryRules.Fallback(AppSettings.WorkspaceMemory, AppSettings.Account, page,
                _source.NotebookGroups.Select(g => (g.Id, g.Notebooks))) is { } kept) { ShowPlace(kept); return; }
        if (AppSettings.LastNotebook is not { } id || id == _source.CurrentNotebookId) return;
        if (_source.Notebooks.Any(n => n.Id == id)) _source.SelectNotebook(id);
        else if (_source.WorkspaceOfNotebook(id) is { } ws) _source.OpenNotebook(ws, id);
    }

    /// <summary>After every redraw: the area, the Tasks view, the notebook and page shown (only what changed is written).</summary>
    private void RememberPlace()
    {
        if (_restorePending) return;
        var area = _route switch { AppRoute.Tasks => "tasks", AppRoute.Calendar => "calendar", AppRoute.Notes => "notes", _ => null };   // Settings: the area it came from stays
        if (area is not null) AppSettings.LastArea = area;
        AppSettings.LastTaskView = _taskView.ToString();
        if (_route != AppRoute.Notes || _source.Notebooks.Count == 0) return;
        if (_pageId is { } p)
        {
            var nb = OpeningRules.NotebookOf(_source.Notebooks, p) ?? OpeningRules.NotebookOf(_source.NotebookGroups.SelectMany(g => g.Notebooks), p);
            if (nb is not null) AppSettings.SetNotebookPage(nb.Id, p);
            if (_host.Tree.SectionOfPage(p) is { } sec) AppSettings.SetSectionPage(sec, p);   // a click on the section reopens it
            AppSettings.LastNotebook = nb?.Id ?? _source.CurrentNotebookId;
        }
        else AppSettings.LastNotebook = _source.CurrentNotebookId;
        AppSettings.LastPage = _pageId;
        RememberWorkspacePlace();
    }

    /// <summary>A notebook picked in the sidebar's dropdown: it opens to its last page, its overview or its first page (Settings › Opening).</summary>
    private void OpenNotebook(string workspaceId, string notebookId)
    {
        _source.OpenNotebook(workspaceId, notebookId);
        var nb = _source.Notebooks.FirstOrDefault(n => n.Id == notebookId) ?? _source.NotebookGroups.SelectMany(g => g.Notebooks).FirstOrDefault(n => n.Id == notebookId);
        _pageId = nb is null ? null : OpeningRules.Target(OpeningRules.Parse(AppSettings.NotebookOpening), nb, AppSettings.NotebookPage(notebookId));
        _shownTrashed = null;
        _route = AppRoute.Notes;
        Refresh();
    }
}
