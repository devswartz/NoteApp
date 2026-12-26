using Microsoft.UI;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

/// <summary>Tasks views (LOOK 4.10): header, Today stats card, groups of TaskRows, "+ Add task".</summary>
internal sealed partial class TasksView : ThemedControl
{
    private readonly INotesSource _source;
    public TaskViewKind View { get; private set; } = TaskViewKind.Today;
    internal ShellHost? Host { get; set; }

    public TasksView(INotesSource source)
    {
        _source = source;
        // the list keeps the keyboard for bulk selecting (Down/Up, Space, Shift, Ctrl+A, Esc): the view itself is the focus stop, so a rebuild never loses it
        IsTabStop = true; UseSystemFocusVisuals = false;
        KeyDown += OnTasksKey;
        // a pending cut or the server's task model draws the rows again (task model)
        Loaded += (_, _) => NoteTasks.Changed += OnNoteTasks;
        Unloaded += (_, _) => NoteTasks.Changed -= OnNoteTasks;
        if (Kept.TwiceHook) Loaded += (_, _) => { Rebuild(); Rebuild(); };
    }

    private void OnNoteTasks() { if (_list is not null) FillList(); }

    public void SetView(TaskViewKind v) { View = v; EnsureTeams(); _source.LoadSavedViews(); _source.LoadTaskFacets(); _source.CheckTaskModel(); Rebuild(); }

    protected override UIElement Build()
    {
        var root = new StackPanel { Padding = new Thickness(40, 36, 40, 120) };
        _head = new Border();   // a fresh one each build: an element can't be moved into the new tree while the old one still holds it
        UpdateHead();
        root.Children.Add(_head);
        var sub = Ui.Text(_source.TasksSubtitle(View), 14, B("TextMuted"), lineHeight: 21);
        sub.Margin = new Thickness(0, 4, 0, 20);
        root.Children.Add(sub);
        // the workspace filter (design §5): All, or pick several; shown with two workspaces or more
        if (WorkspaceChips.Row(_source.Workspaces, _source.TaskWorkspaceFilter, SetWorkspaces, B, "tasks-ws", _source.WorkspaceLooks) is { } chips)
        {
            chips.Margin = new Thickness(0, -6, 0, 18);
            root.Children.Add(chips);
        }
        if (ScopeGoneBanner() is { } gone) root.Children.Add(gone);
        var calendar = ShowsCalendar;
        if (View == TaskViewKind.Today && !calendar) root.Children.Add(StatsCard());

        _bulkHost = new Border { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Bottom, Margin = new Thickness(16, 0, 16, 18), Visibility = Visibility.Collapsed };
        root.Children.Add(ControlsRow());
        if (calendar)
        {
            // Calendar inside Tasks: the same filtered tasks on a month or a week (the ribbon has Go to today, Previous, Next, Week | Month)
            _list = null;
            root.Children.Add(CalendarBody());
            var shown = CalendarFeed();
            if (_count is not null) { _count.Text = $"{shown.Count} task{(shown.Count == 1 ? "" : "s")}"; AutomationPropertiesCount(shown.Count); }
            if (_reset is not null) _reset.Visibility = Dirty ? Visibility.Visible : Visibility.Collapsed;
            UpdateHead();
            var csv = new ScrollViewer { Content = root, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
            _scrollView = csv;
            var cframe = new Grid();
            cframe.Children.Add(csv);
            cframe.Children.Add(_bulkHost);
            UpdateBulkBar();
            return cframe;
        }
        _list = new StackPanel();
        // the manual-order drag draws its drop line over the list (TasksView.Order)
        _dragLayer = new Canvas { IsHitTestVisible = false };
        var listHost = new Grid();
        listHost.Children.Add(_list);
        listHost.Children.Add(_dragLayer);
        root.Children.Add(listHost);
        FillList();

        // no list-level "Add task": the web has only each group's inline row (TasksView.GroupAdd); the panel/Q/FAB open quick add
        var sv = new ScrollViewer { Content = root, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
        _scrollView = sv;
        var frame = new Grid();
        frame.Children.Add(sv);
        frame.Children.Add(_bulkHost);
        UpdateBulkBar();
        return frame;
    }

    private void AutomationPropertiesCount(int n)
    {
        if (_count is null) return;
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(_count, _count.Text);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetItemStatus(_count, "count=" + n);
    }

    /// <summary>LOOK 4.14: Today has the sun and "You're all caught up"; the others a muted line.</summary>
    private UIElement EmptyState()
    {
        var sp = new StackPanel { HorizontalAlignment = HorizontalAlignment.Center, Spacing = 6, Padding = new Thickness(0, 40, 0, 40) };
        if (View == TaskViewKind.Today)
        {
            sp.Children.Add(Ui.Text("☀️", 34, B("Text")).With(t => { t.HorizontalAlignment = HorizontalAlignment.Center; t.FontFamily = new FontFamily("Segoe UI Emoji"); }));
            sp.Children.Add(Ui.Text("You’re all caught up", 15, B("Text"), 700).With(t => t.HorizontalAlignment = HorizontalAlignment.Center));
            sp.Children.Add(Ui.Text("Nothing due today. Enjoy it — or plan ahead in Upcoming.", 14, B("TextMuted")).With(t => t.HorizontalAlignment = HorizontalAlignment.Center));
        }
        else
        {
            var text = View switch { TaskViewKind.MyTasks => "No tasks assigned to you.", TaskViewKind.Upcoming => L10n.TasksUpcomingEmpty, TaskViewKind.Team => "No tasks for your teams.", _ => "No tasks match these filters." };
            if (View == TaskViewKind.Upcoming) sp.Children.Add(Ui.Text(L10n.TasksNothingScheduled, 15, B("Text"), 700).With(t => t.HorizontalAlignment = HorizontalAlignment.Center));
            sp.Children.Add(Ui.Text(text, 14, B("TextMuted")).With(t => { t.HorizontalAlignment = HorizontalAlignment.Center; t.TextWrapping = TextWrapping.Wrap; t.TextAlignment = TextAlignment.Center; }));
        }
        return sp;
    }

    private UIElement StatsCard()
    {
        var st = _source.GetTodayStats();
        var card = new Grid { Padding = new Thickness(16, 14, 16, 14) };
        var left = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 24 };
        void Stat(int n, string label)
        {
            var sp = new StackPanel();
            sp.Children.Add(Ui.Text(n.ToString(), 22, B("Text"), 700, lineHeight: 28));
            sp.Children.Add(Ui.Text(label, 12, B("TextMuted"), lineHeight: 16));
            left.Children.Add(sp);
        }
        Stat(st.DoneToday, "done today"); Stat(st.Left, "left"); Stat(st.DayStreak, "day streak");
        card.Children.Add(left);

        var bars = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6, HorizontalAlignment = HorizontalAlignment.Right };
        var letters = "SMTWTFS";
        for (var i = 0; i < 7; i++)
        {
            var col = new StackPanel { Spacing = 4, Width = 10 };
            col.Children.Add(new Border { Width = 10, Height = 32, CornerRadius = new CornerRadius(3), Background = st.WeekDone[i] ? B("AccentSolid") : B("BgHover") });
            col.Children.Add(Ui.Text(letters[i].ToString(), 10.5, B("TextMuted"), lineHeight: 12).With(t => t.HorizontalAlignment = HorizontalAlignment.Center));
            bars.Children.Add(col);
        }
        card.Children.Add(bars);

        // 3 pt progress line along the bottom edge.
        var progress = new Grid { Height = 3, VerticalAlignment = VerticalAlignment.Bottom, Margin = new Thickness(1, 0, 1, 0) };
        progress.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(st.Progress, GridUnitType.Star) });
        progress.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1 - st.Progress, GridUnitType.Star) });
        progress.Children.Add(new Border { Background = B("Success"), CornerRadius = new CornerRadius(0, 0, 0, 11) });
        var outer = new Grid();
        outer.Children.Add(card);
        outer.Children.Add(progress);
        return new Border
        {
            BorderBrush = B("Border"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(12), Background = B("BgElevated"),
            Margin = new Thickness(0, 0, 0, 22), Child = outer,
        };
    }

    private UIElement GroupBlock(TaskGroup g)
    {
        var panel = new StackPanel { Margin = new Thickness(0, 0, 0, 22) };
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(panel, "Group " + g.Title);
        var head = new Grid { Padding = new Thickness(0, 8, 0, 6), BorderBrush = B("Border"), BorderThickness = new Thickness(0, 0, 0, 1) };
        var hs = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        hs.Children.Add(Ui.Text(g.Title, 13.5, g.IsOverdue ? B("Danger") : B("Text"), 650));
        // task model: an undated subtask whose parent is listed shows only under its parent; a dated one keeps its row, with "↳ Parent"
        // (a finished one is in Completed whoever its parent is)
        var rows = g.Tasks.Where(t => t.Done || !NoteTaskPicks.HiddenUnderParent(t.ParentId, t.Dated, _listed)).ToList();
        hs.Children.Add(Ui.Text((rows.Count == g.Tasks.Count ? g.Count : rows.Count).ToString(), 12, B("TextMuted"), 500));
        head.Children.Add(hs);
        if (g.Title.Length > 0) panel.Children.Add(head);
        NoteGroup(rows.Select(t => t.Id));
        foreach (var t in rows)
        {
            panel.Children.Add(Row(t));
            if (t.ParentId is { } pid && t.ParentTitle is { } ptitle) panel.Children.Add(ParentLink(pid, ptitle));
            if (NoteTasks.Supported && t.ParentId is null) Subtasks(panel, t);
        }
        if (GroupAddable(g)) panel.Children.Add(GroupAdd(g));   // the group's own Add task (TasksView.GroupAdd)
        return panel;
    }

    private UIElement Row(TaskItem t)
    {
        // ticked a moment ago: the row stays where it was, finished and dimmed, until it leaves the list (the web's .task-row.is-lingering)
        var lingers = !t.Done && _lingering.Contains(t.Id);
        t = LingerRules.Drawn(t, _lingering);
        var normal = new SolidColorBrush(Colors.Transparent);
        var picked = _sel.Contains(t.Id);
        var selecting = _sel.Active;
        var cursor = selecting && _sel.Cursor == t.Id;
        // the row's items act in place, except while selecting: then a click anywhere on the row picks it (TasksView.Inline)
        var live = !selecting;
        // the row's padding, border thickness and margin are the same in every state (Devon, Mac 1.99.615: rows must not move when selecting starts or ends or
        // a row is picked); selecting only hides the divider (its 1 px stays) and draws the card behind the content
        var row = new CursorGrid
        {
            Padding = new Thickness(12, 11, 12, 11), ColumnSpacing = 10, Background = normal,
            BorderBrush = selecting ? normal : B("Border"), BorderThickness = new Thickness(0, 0, 0, 1),
        };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        // selecting (Devon's task-row spec, 2026-12-10): every row is a card to pick, a rounded 2 px accent outline round the whole row (the keyboard's row a
        // thicker left edge), a picked one tinted inside it, the hover wash on an unpicked one. The card is an overlay reaching out over the row's padding (2 in
        // from its top and bottom, so cards stand 4 apart): it moves nothing. The hand pointer: a click anywhere on the row picks it.
        Border? card = null;
        var cardRest = picked ? B("AccentSoft") : normal;
        if (selecting)
        {
            card = new Border
            {
                BorderBrush = B("Accent"), BorderThickness = cursor ? new Thickness(4, 2, 2, 2) : new Thickness(2), CornerRadius = new CornerRadius(8),
                Background = cardRest, Margin = new Thickness(-12, -9, -12, -10), IsHitTestVisible = false,
            };
            Grid.SetColumnSpan(card, 4);
            row.Children.Add(card);
            row.Shape = Microsoft.UI.Input.InputSystemCursorShape.Hand;
        }
        else row.Shape = Microsoft.UI.Input.InputSystemCursorShape.Hand;   // the whole row opens the task
        // while selecting there is no select box: the round tick stays where it is, the whole row is the target and a picked row shows the accent wash
        const int o = 0;
        var hover = new HoverParts();
        var sub = B("BgSubtle");
        var hoverWash = B("BgHover");
        var over = false; var focused = false;
        row.PointerEntered += (_, _) =>
        {
            over = true;
            if (card is not null) { if (!picked) card.Background = hoverWash; return; }
            row.Background = sub; hover.Set(true);
        };
        row.PointerExited += (_, _) =>
        {
            over = false;
            if (card is not null) { card.Background = cardRest; return; }
            row.Background = normal; hover.Unpin(); hover.Set(focused);
        };
        row.GotFocus += (_, _) => { focused = true; if (live) hover.Set(true); };
        row.LostFocus += (_, _) => { focused = false; if (live) hover.Set(over); };

        // the check circle ticks the task (written through the core's update_task); while selecting it is inert and the click picks the row
        var circle = new Button
        {
            Style = Ui.Style("GhostButtonStyle"), Width = 26, Height = 26, Padding = new Thickness(0), CornerRadius = new CornerRadius(13), VerticalAlignment = VerticalAlignment.Top,
            Margin = new Thickness(-4, -3, 0, 0), Content = TaskParts.Circle(B, t.Priority, t.Done), IsHitTestVisible = live && t.Editable,
        };
        Grid.SetColumn(circle, o);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(circle, "task-circle-" + t.Id);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(circle, (t.Done ? "Mark not done: " : "Mark done: ") + t.Title);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetItemStatus(circle, t.Done ? "done=1" : "done=0");
        circle.Tapped += (_, e) => e.Handled = true;
        circle.Click += (_, _) => { if (t.Editable) ToggleDone(t); };
        row.Children.Add(circle);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(row, "task-row-" + t.Id);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(row, t.Title);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetItemStatus(row, picked ? "selected=1" : "selected=0");
        // one handler: the row's empty space opens the task; while selecting a click picks the row (it must not also open the task)
        row.Tapped += (_, _) => RowTapped(t.Id);
        row.RightTapped += (_, e) => { if (!CanOrder && !CanTag(t)) return; e.Handled = true; RowMenu(t.Id, row, e.GetPosition(row)); };
        _rows[t.Id] = row;

        var body = new StackPanel { IsHitTestVisible = live };
        if (_renameId == t.Id) body.Children.Add(RenameBox(t));
        else body.Children.Add(TitlePart(t, live));
        body.Children.Add(MetaLine(t, live, hover));
        Grid.SetColumn(body, o + 1);
        row.Children.Add(body);

        if (AssigneeChip(t, live, hover) is { } av)
        {
            av.IsHitTestVisible = live;
            Grid.SetColumn(av, o + 2);
            row.Children.Add(av);
        }
        // "Open details" (shown on hover) keeps its room while selecting too, so the avatar and the title's wrap don't move
        FrameworkElement open = live ? OpenButton(t, hover) : new Border { Width = 24, Height = 24, Margin = new Thickness(-4, -1, -6, 0), VerticalAlignment = VerticalAlignment.Top, IsHitTestVisible = false };
        Grid.SetColumn(open, o + 3);
        row.Children.Add(open);
        AddGrip(row, t);
        if (lingers) row.Opacity = LingerRules.Opacity;
        return NoteTasks.IsCut(t.Id) ? CutRow(row) : row;
    }
}
