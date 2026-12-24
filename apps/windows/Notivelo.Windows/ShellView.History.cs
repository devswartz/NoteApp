using Microsoft.UI.Input;
using Microsoft.UI.Xaml.Input;
using Notivelo.Native;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Notivelo.Windows.Views;
using Notebook = Notivelo.Windows.Data.Notebook;
using Section = Notivelo.Windows.Data.Section;

namespace Notivelo.Windows;

/// <summary>Back and Forward through what this window has shown, as in a browser. What is pushed and skipped is the core's <c>NavHistory</c>, shared with the Apple apps;
/// this file says which place the shell shows, which places are gone, and how to show one again. One per window, in memory only.</summary>
public sealed partial class ShellView
{
    private readonly NavHistory _history = new();
    private bool _placeQueued;
    /// <summary>The section last opened by a click on it (not one only held open after a move).</summary>
    private string? _sectionPlace;

    private void WireHistory()
    {
        _ribbon.HistoryRequested += GoHistory;
        // the mouse's back and forward buttons, wherever the pointer is (a control may have handled the press)
        AddHandler(PointerPressedEvent, new PointerEventHandler(OnHistoryPointer), true);
    }

    private void OnHistoryPointer(object sender, PointerRoutedEventArgs e)
    {
        var kind = e.GetCurrentPoint(this).Properties.PointerUpdateKind;
        if (kind is not (PointerUpdateKind.XButton1Pressed or PointerUpdateKind.XButton2Pressed)) return;
        e.Handled = true;
        GoHistory(kind == PointerUpdateKind.XButton1Pressed);
    }

    /// <summary>After a redraw, once everything a click changes has changed (a section click redraws before its page opens).</summary>
    private void QueuePlace()
    {
        if (_placeQueued) return;
        _placeQueued = DispatcherQueue.TryEnqueue(() => { _placeQueued = false; RecordPlace(); });
    }

    private void RecordPlace()
    {
        if (_restorePending) return;
        // before the tree is here there is no notebook to name
        if (PlaceShown() is { } place && !(place.Kind == NavKind.Notebook && place.Id.Length == 0 && _source.Loading)) _history.Visit(place);
        var current = PlaceShown();
        var gone = GonePlaces();
        _ribbon.SetHistory(_history.CanGo(true, current, gone), _history.CanGo(false, current, gone));
    }

    private IEnumerable<Notebook> AllNotebooks() => _source.Notebooks.Concat(_source.NotebookGroups.SelectMany(g => g.Notebooks));

    private static IEnumerable<Section> Flatten(IEnumerable<Section> sections) => sections.SelectMany(s => Flatten(s.Children).Prepend(s));

    /// <summary>The place on screen; null for what is not returned to (a page in the Trash).</summary>
    private NavPlace? PlaceShown()
    {
        if (_route == AppRoute.Tasks) return new NavPlace(NavKind.Tasks, _taskView.ToString(), null);
        if (_route == AppRoute.Settings) return new NavPlace(NavKind.Settings, "", null);
        if (_route != AppRoute.Notes) return null;
        // a section opened on its own (an empty one leaves the page where it was)
        if (_sectionPlace is { } s && s == _openSection && _openSectionAt == _pageId && (_pageId is null || _host.Tree.SectionOfPage(_pageId) != s))
            return new NavPlace(NavKind.Section, s, AllNotebooks().FirstOrDefault(n => Flatten(n.Sections).Any(x => x.Id == s))?.Id);
        if (_pageId is { } p)
            return _source.IsTrashedPage(p) ? null : new NavPlace(NavKind.Page, p, OpeningRules.NotebookOf(AllNotebooks(), p)?.Id);
        return new NavPlace(NavKind.Notebook, _source.CurrentNotebookId ?? "", _source.CurrentNotebookId);
    }

    /// <summary>The recorded places that were deleted or are no longer shared with this person (none while the tree is loading).</summary>
    private NavPlace[] GonePlaces()
    {
        if (_source.Loading) return Array.Empty<NavPlace>();
        var notebooks = AllNotebooks().ToList();
        var notebookIds = notebooks.Select(n => n.Id).ToHashSet();
        var sections = notebooks.SelectMany(n => Flatten(n.Sections)).Select(s => s.Id).ToHashSet();
        return _history.Places().Where(p => p.Kind switch
        {
            NavKind.Page => _source.PageTitleOf(p.Id) is null || _source.IsTrashedPage(p.Id),
            NavKind.Section => !sections.Contains(p.Id),
            NavKind.Notebook => p.Id.Length > 0 && !notebookIds.Contains(p.Id),
            _ => false,
        }).ToArray();
    }

    private void ShowNotebook(string? id)
    {
        if (string.IsNullOrEmpty(id) || id == _source.CurrentNotebookId) return;
        if (_source.Notebooks.Any(n => n.Id == id)) _source.SelectNotebook(id);
        else if (_source.WorkspaceOfNotebook(id) is { } ws) _source.OpenNotebook(ws, id);
    }

    private void GoHistory(bool back)
    {
        if (_overlay.IsOpen) return;
        RecordPlace();   // a change still waiting to be recorded counts
        if (_history.Go(back, PlaceShown(), GonePlaces()) is not { } to) return;
        _restorePending = false;
        switch (to.Kind)
        {
            case NavKind.Page:
                _openSection = _sectionPlace = null;
                _source.FocusWorkspace(null);
                _source.FollowPage(to.Id);
                ShowNotebook(OpeningRules.NotebookOf(AllNotebooks(), to.Id)?.Id);
                _pageId = to.Id; _shownTrashed = null; _route = AppRoute.Notes;
                Refresh();
                break;
            case NavKind.Section:
            case NavKind.Notebook:
                _source.FocusWorkspace(null);
                ShowNotebook(to.Notebook);
                _pageId = null; _shownTrashed = null; _route = AppRoute.Notes;
                _openSection = _sectionPlace = to.Kind == NavKind.Section ? to.Id : null;
                _openSectionAt = null;
                Refresh();
                break;
            case NavKind.Tasks:
                if (!Enum.TryParse<TaskViewKind>(to.Id, out var view)) break;
                _tasks.LeaveSavedView();
                _taskView = view;
                GoTo(AppRoute.Tasks);
                break;
            case NavKind.Settings:
                GoTo(AppRoute.Settings);
                break;
        }
    }
}
