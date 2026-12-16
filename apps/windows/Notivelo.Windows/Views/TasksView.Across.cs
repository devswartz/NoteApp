using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

// Tasks across workspaces and Calendar inside Tasks (docs/rewrite/tasks-workspaces-calendar.md §4-5, the web's PresentationToggle.tsx and CalendarView.tsx):
// the header's List | Calendar toggle, the calendar as the view's body over the same filtered tasks, the workspace filter (and the facets it reads), and a saved
// view whose workspaces are all gone asking to pick again.
internal sealed partial class TasksView
{
    private CalendarMonthView? _calendar;
    private ContentControl? _calendarHost;

    /// <summary>The view shows as a calendar (Team never does: it is the people cards).</summary>
    public bool ShowsCalendar => View != TaskViewKind.Team && State.Calendar;

    /// <summary>The header's List | Calendar, and the ribbon's. Changing it on a saved view marks the view edited (Save / Save as), like a filter.</summary>
    public void SetPresentation(bool calendar)
    {
        if (View == TaskViewKind.Team) return;
        if (State.Calendar == calendar) return;
        State.Calendar = calendar;
        if (calendar && _sel.Active) _sel.Clear();
        Apply();
    }

    public void TogglePresentation() => SetPresentation(!State.Calendar);

    /// <summary>A view opens as a calendar (the old Calendar route, shortcut or last area land here); kept on this device like its other choices.</summary>
    public void StartAsCalendar(TaskViewKind kind)
    {
        if (kind == TaskViewKind.Team) return;
        var s = StateOf(kind);
        if (s.Calendar) return;
        s.Calendar = true;
        AppSettings.SetTaskView(kind.ToString(), s.ToJson());
    }

    /// <summary>The ribbon's calendar group (shown while the view is a calendar): Go to today, Previous, Next, Week | Month.</summary>
    public void CalendarToday() => _calendar?.GoToday();
    public void CalendarStep(int n) => _calendar?.Step(n);
    public void CalendarWeek(bool week) { if (_calendar is { } c) c.SetWeek(week); else { State.CalendarWeek = week; Save(); } }

    private UIElement PresentationToggle()
    {
        var seg = new StackPanel
        {
            Orientation = Orientation.Horizontal, Spacing = 2, Padding = new Thickness(2), Background = B("BgSubtle"), BorderBrush = B("Border"), BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8), VerticalAlignment = VerticalAlignment.Center,
        };
        AutomationProperties.SetAutomationId(seg, "tasks-presentation");
        AutomationProperties.SetName(seg, L10n.TasksPresentationToggle);
        AutomationProperties.SetItemStatus(seg, "show=" + (ShowsCalendar ? "calendar" : "list"));
        ToolTipService.SetToolTip(seg, L10n.TasksPresentationToggle);
        foreach (var (cal, icon, words) in new[] { (false, "list-checks", L10n.TasksPresentationList), (true, "calendar-days", L10n.TasksPresentationCalendar) })
        {
            var on = ShowsCalendar == cal;
            var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
            sp.Children.Add(new Icon(icon, 14, on ? B("Text") : B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center });
            sp.Children.Add(Ui.Text(words, 13, on ? B("Text") : B("TextMuted"), 500));
            var b = new Button
            {
                Style = Ui.Style("GhostButtonStyle"), Height = 28, Padding = new Thickness(10, 0, 10, 0), CornerRadius = new CornerRadius(6), Background = on ? B("Bg") : null, Content = sp,
                IsEnabled = View != TaskViewKind.Team,
            };
            AutomationProperties.SetAutomationId(b, cal ? "tasks-show-calendar" : "tasks-show-list");
            AutomationProperties.SetName(b, words + (on ? " (selected)" : ""));
            AutomationProperties.SetItemStatus(b, on ? "selected=1" : "selected=0");
            var want = cal;
            b.Click += (_, _) => SetPresentation(want);
            seg.Children.Add(b);
        }
        return seg;
    }

    /// <summary>The calendar shows the list's tasks (design §4): the view's base and filters over the selected workspaces; done ones too with Completed on or a
    /// Status other than Open. Dated tasks go on the grid, the undated open ones in the tray.</summary>
    private IReadOnlyList<CalendarTask> CalendarFeed()
    {
        var s = State; var ctx = Context();
        var facts = _source.TaskFacts();
        var locked = TaskViewLogic.LockedFilters(View, s);
        var allView = View == TaskViewKind.All;
        var open = allView && s.Status == TaskStatusFilter.Done ? Array.Empty<TaskFact>() : TaskViewLogic.Filter(TaskViewLogic.Base(View, facts, ctx), locked, ctx);
        var withDone = s.ShowCompleted || allView && s.Status != TaskStatusFilter.Open;
        var done = withDone ? TaskViewLogic.Filter(facts.Where(t => t.Done && TaskViewLogic.InBase(View, t, ctx)), locked, ctx) : Array.Empty<TaskFact>();
        return open.Concat(done).Select(f => new CalendarTask(f.Due, f.Item, f.DueTime)).ToList();
    }

    private UIElement CalendarBody()
    {
        _calendar ??= new CalendarMonthView(_source);
        _calendar.Host = Host;
        _calendar.Feed = CalendarFeed;
        _calendar.WeekState = () => State.CalendarWeek;
        _calendar.SetWeekState = week => { State.CalendarWeek = week; Save(); };
        _calendar.Refresh();
        if (_calendarHost is { } old) old.Content = null;   // the calendar keeps its month across rebuilds: it leaves the old tree before joining the new one
        var host = _calendarHost = new ContentControl
        {
            Content = _calendar, HorizontalContentAlignment = HorizontalAlignment.Stretch, VerticalContentAlignment = VerticalAlignment.Stretch,
            HorizontalAlignment = HorizontalAlignment.Stretch, IsTabStop = false,
        };
        AutomationProperties.SetAutomationId(host, "tasks-calendar");
        return host;
    }

    // ---- the workspace filter ----

    private void SetWorkspaces(IReadOnlyList<string> ids)
    {
        _source.SetTaskWorkspaceFilter(ids);
        _source.LoadTaskFacets();
        StateChanged?.Invoke();
    }

    // ---- a saved view whose workspaces were all deleted ----

    private UIElement? ScopeGoneBanner()
    {
        if (OpenView is not { ScopeGone: true } v) return null;
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 10 };
        row.Children.Add(new Icon("info", 15, B("Danger")) { VerticalAlignment = VerticalAlignment.Center });
        row.Children.Add(Ui.Text(L10n.WindowsTasksScopeGone, 13.5, B("Text")).With(t => t.VerticalAlignment = VerticalAlignment.Center));
        var pick = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 28, Padding = new Thickness(10, 0, 10, 0), CornerRadius = new CornerRadius(6), Content = Ui.Text(L10n.WindowsTasksPickWorkspaces, 13, B("Accent"), 600) };
        AutomationProperties.SetAutomationId(pick, "tasks-scope-pick");
        AutomationProperties.SetName(pick, L10n.WindowsTasksPickWorkspaces);
        pick.Click += (_, _) => PickViewWorkspaces(v, pick);
        row.Children.Add(pick);
        var card = new StackPanel { Children = { new Border { Background = B("BgSubtle"), BorderBrush = B("Border"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(10), Padding = new Thickness(14, 10, 14, 10), Child = row } } };
        card.Margin = new Thickness(0, 0, 0, 16);
        AutomationProperties.SetAutomationId(card, "tasks-scope-gone");
        AutomationProperties.SetName(card, L10n.WindowsTasksScopeGone);
        return card;
    }

    /// <summary>Pick the workspaces of a view again: All workspaces or one; saved at once (the view keeps its filters).</summary>
    private void PickViewWorkspaces(SavedView v, FrameworkElement anchor)
    {
        if (Host is null) return;
        var items = new List<MenuEntry> { new(L10n.TasksWorkspacesAll, "layers", () => Rescope(v, Array.Empty<string>()), Id: "menu-scope-all") };
        foreach (var w in _source.Workspaces) { var id = w.Id; items.Add(new MenuEntry(w.Name, "building-complex", () => Rescope(v, new[] { id }), Id: "menu-scope-" + PopupMenu.Slug(w.Name))); }
        PopupMenu.Show(Host.Overlay, items, anchor, id: "menu-scope", width: 240);
    }

    private async void Rescope(SavedView v, IReadOnlyList<string> ids)
    {
        var err = await _source.ChangeSavedView(v.Id, new SavedViewChange(WorkspaceIds: ids));
        if (err is not null) { Host?.Toast(err, true); return; }
        SetWorkspaces(ids);
        Rebuild(); StateChanged?.Invoke();
    }
}
