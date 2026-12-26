using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

/// <summary>The task views' filters, sort and groups (Apple's TaskViewState / TaskViewUI): chosen from the Tasks ribbon's menus, kept per view on this device,
/// applied here over the tasks the source has loaded (<see cref="TaskViewLogic"/>). The default state shows the view's own lists untouched.</summary>
internal sealed partial class TasksView
{
    private readonly Dictionary<TaskViewKind, TaskViewState> _states = new();
    private StackPanel? _list;
    private TextBlock? _count;
    private TextBlock? _summary;
    private string? _teamsAskedFor;

    /// <summary>A filter, sort or group was chosen: the ribbon draws its pressed states again.</summary>
    public event Action? StateChanged;

    public TaskViewState State => StateOf(View);

    /// <summary>The conditions of a view (kept per view on this device).</summary>
    public TaskViewState StateOf(TaskViewKind kind)
    {
        if (!_states.TryGetValue(kind, out var s)) _states[kind] = s = TaskViewState.Stored(kind, AppSettings.TaskView(kind.ToString()));
        return s;
    }

    private void Save() { AppSettings.SetTaskView(View.ToString(), State.ToJson()); StateChanged?.Invoke(); }

    private void Apply() { Save(); Rebuild(); }

    /// <summary>The team of each task (and the teams and tags) come from the core's full task list: asked once per workspace, when a view needs them.</summary>
    private void EnsureTeams()
    {
        var s = State;
        if (View != TaskViewKind.Team && s.Group != TaskGrouping.Team && s.Teams.Count == 0) return;
        if (_teamsAskedFor == _source.CurrentWorkspaceId) return;
        _teamsAskedFor = _source.CurrentWorkspaceId ?? "";
        _source.LoadTaskTeams();
    }

    /// <summary>Tasks across workspaces: people, teams and tags of the selected workspaces (the facets; tags and teams match by name across them).</summary>
    private TaskContext Context() => new(_source.UserId, DateOnly.FromDateTime(DateTime.Now), _source.TaskMembers(), _source.TaskTeams(), id => _source.PageTitleOf(id), new TreeIndex(_source.Notebooks),
        _source.Workspaces.Select(w => (w.Id, w.Name)).ToList(), _source.TaskTags());

    // ---- the controls row: search, Mine/Everyone on Upcoming, the count and the conditions in words ----

    private UIElement ControlsRow()
    {
        var s = State;
        var col = new StackPanel { Margin = new Thickness(0, 0, 0, 10), Spacing = 8 };
        var row = new Grid { ColumnSpacing = 10 };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var q = new TextBox { Text = s.Q, PlaceholderText = "Filter tasks…", Height = 34, FontSize = 14, Padding = new Thickness(10, 6, 10, 6), CornerRadius = new CornerRadius(8), MaxWidth = 360, HorizontalAlignment = HorizontalAlignment.Left };
        AutomationProperties.SetAutomationId(q, "tasks-search");
        AutomationProperties.SetName(q, "Filter tasks");
        q.TextChanged += (_, _) => { if (State.Q == q.Text) return; State.Q = q.Text; AppSettings.SetTaskView(View.ToString(), State.ToJson()); FillList(); StateChanged?.Invoke(); };
        row.Children.Add(q);
        if (TaskViewState.LockedMe(View))
        {
            var me = LockedMeChip();
            Grid.SetColumn(me, 1);
            row.Children.Add(me);
        }
        if (View != TaskViewKind.Team && !ShowsCalendar)
        {
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            var sel = SelectButton();
            Grid.SetColumn(sel, 2);
            row.Children.Add(sel);
        }
        col.Children.Add(row);

        var line = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        if (ViewChip() is { } chip) line.Children.Add(chip);
        _count = Ui.Text("", 13, B("TextMuted"));
        AutomationProperties.SetAutomationId(_count, "tasks-count");
        _summary = Ui.Text("", 13, B("TextMuted"));
        _summary.TextTrimming = TextTrimming.CharacterEllipsis;
        AutomationProperties.SetAutomationId(_summary, "tasks-filter-summary");
        line.Children.Add(_count);
        line.Children.Add(_summary);
        // the web's "9 of 21 · Reset": Reset once anything differs from how the view opens
        _reset = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 24, Padding = new Thickness(4, 0, 4, 0), CornerRadius = new CornerRadius(4), Content = Ui.Text(L10n.TasksReset, 13, B("Accent"), 600) };
        AutomationProperties.SetAutomationId(_reset, "tasks-reset");
        AutomationProperties.SetName(_reset, L10n.TasksReset);
        ToolTipService.SetToolTip(_reset, L10n.TasksResetTitle);
        _reset.Click += (_, _) => Reset();
        line.Children.Add(_reset);
        col.Children.Add(line);
        return col;
    }

    private Button? _reset;

    /// <summary>The locked "Assignee me" of Today, Upcoming and My Tasks (the web's LockedMe): part of the view, so no ✕.</summary>
    private FrameworkElement LockedMeChip()
    {
        var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4, VerticalAlignment = VerticalAlignment.Center };
        sp.Children.Add(Ui.Text(L10n.TasksAssignee, 12.5, B("TextMuted")));
        sp.Children.Add(Ui.Text(L10n.TasksMe, 12.5, B("Text"), 600));
        sp.Children.Add(new Icon("lock", 12, B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(2, 0, 0, 0) });
        var chip = new Border
        {
            Height = 26, Padding = new Thickness(10, 0, 9, 0), CornerRadius = new CornerRadius(13), BorderBrush = B("Border"), BorderThickness = new Thickness(1),
            Background = B("BgSubtle"), VerticalAlignment = VerticalAlignment.Center, Child = sp,
        };
        var host = new StackPanel { VerticalAlignment = VerticalAlignment.Center, Children = { chip } };   // a StackPanel carries the id (a Border has no UI Automation peer)
        AutomationProperties.SetAutomationId(host, "tasks-locked-me");
        AutomationProperties.SetName(host, L10n.TasksLockedMe);
        ToolTipService.SetToolTip(host, L10n.TasksLockedMe);
        return host;
    }

    // ---- how the view opens, Reset, the open saved view ----

    /// <summary>The saved view that is open, kept per account on this device (AppSettings.LastSavedView) so it reopens after a restart, not only while the app runs.</summary>
    private string? _openedViewId
    {
        get { if (!_openedViewRead) { _openedViewRead = true; _openedViewIdValue = AppSettings.LastSavedView; } return _openedViewIdValue; }
        set { _openedViewRead = true; _openedViewIdValue = value; AppSettings.LastSavedView = value; }
    }
    private string? _openedViewIdValue;
    private bool _openedViewRead;

    /// <summary>The view the open saved view was put on (this run; null: read from the saved view).</summary>
    private TaskViewKind? _openedOn;

    private TaskViewKind OpenedKind => _openedOn
        ?? (_openedViewId is { } id && _source.SavedViews.FirstOrDefault(v => v.Id == id) is { } v ? SavedViewRules.BaseOf(v.QueryJson) : TaskViewKind.All);

    /// <summary>The saved view opened (or saved) last, when it belongs on <paramref name="kind"/>.</summary>
    private SavedView? OpenedOn(TaskViewKind kind) =>
        _openedViewId is { } id && _source.SavedViews.FirstOrDefault(v => v.Id == id) is { } v && SavedViewRules.BaseOf(v.QueryJson) == kind ? v : null;

    /// <summary>The saved view open on this view: the one opened (or saved) last, or on All tasks one whose conditions are exactly these; null when none.</summary>
    public SavedView? OpenView => OpenedOn(View) ?? (View == TaskViewKind.All ? SavedViewRules.Matching(_source.SavedViews, State) : null);

    /// <summary>How the view opens: a saved view as stored, a built-in view clean (<see cref="TaskViewState.Defaults"/>).</summary>
    public TaskViewState Opened => OpenView is { } v ? SavedViewRules.FromQueryJson(v.QueryJson) : TaskViewState.Defaults(View);

    /// <summary>Anything differs from how the view opens (filters, search, group, sort, Completed): Reset is offered; on a saved view it reads "modified".
    /// Tasks across workspaces: a saved view is also edited when list | calendar (or week | month) or the workspace filter differs from what it opens with.</summary>
    public bool Dirty => View != TaskViewKind.Team && (!TaskViewState.SameSetup(State, Opened)
        || OpenView is { } v && (TasksAcrossRules.PresentationDiffers(v, State.Calendar, State.CalendarWeek) || TasksAcrossRules.ScopeDiffers(v, _source.TaskWorkspaceFilter, _source.Workspaces)));

    /// <summary>Back to how the view opens (the ribbon's Reset, the list's Reset, a saved view's Reset): a saved view's filters, list | calendar and workspaces.</summary>
    public void Reset()
    {
        FilterPopover.Close();
        var view = OpenView;
        State.ResetTo(Opened);
        if (view is not null)
        {
            State.Calendar = view.Calendar; State.CalendarWeek = view.CalendarMode == "week";
            if (TasksAcrossRules.FilterOf(view, _source.Workspaces) is { } ws && TasksAcrossRules.ScopeDiffers(view, _source.TaskWorkspaceFilter, _source.Workspaces)) SetWorkspaces(ws);
        }
        Apply();
    }

    /// <summary>Leaving a saved view for a built-in one: the view it was open on is clean again (the web drops what wasn't saved).</summary>
    public void LeaveSavedView()
    {
        if (_openedViewId is null) return;
        var kind = OpenedKind;
        _openedViewId = null; _openedOn = null;
        var s = StateOf(kind);
        s.ResetTo(TaskViewState.Defaults(kind));
        s.Calendar = false; s.CalendarWeek = false;
        AppSettings.SetTaskView(kind.ToString(), s.ToJson());
    }

    /// <summary>May the signed-in user save over this view? Their own; a shared one only as owner or admin (the web's useCanSaveOver).</summary>
    private bool CanSaveOver(SavedView v) => TasksAcrossRules.CanChange(v, _source.UserId, _source.RoleIn);

    /// <summary>Save the changes to the open saved view.</summary>
    private async void SaveOpenView(SavedView v)
    {
        // the query with its base and manual order, the workspaces on screen (a personal view's; a shared one stays in its workspace), list | calendar
        var json = SavedViewRules.ToSaveJson(State, State.Sort == TaskSort.Manual ? CurrentOrder() : null, SavedViewRules.BaseKeyOf(v.QueryJson));
        var scope = v.SharedWorkspaceId is null ? TasksAcrossRules.ScopeOf(_source.TaskWorkspaceFilter, _source.Workspaces) : null;
        var err = await _source.ChangeSavedView(v.Id, new SavedViewChange(QueryJson: json, WorkspaceIds: scope, Calendar: State.Calendar, CalendarMode: State.CalendarWeek ? "week" : "month"));
        if (err is not null) { Host?.Toast(err, true); return; }
        _openedViewId = v.Id; _openedOn = SavedViewRules.BaseOf(v.QueryJson);
        Host?.Toast(L10n.TasksViewSaved);
        Rebuild(); StateChanged?.Invoke();
    }

    // ---- the list ----

    /// <summary>Fill the list under the controls (also while typing in the search box: only this part is drawn again).</summary>
    private void FillList()
    {
        if (_list is null) { if (ShowsCalendar) _calendar?.Refresh(); return; }   // the calendar shows the same tasks: it is drawn again instead
        _renameBox = null;
        FillListCore();
        if (_renameBox is null) { _renameId = null; _renameText = ""; }   // the row being renamed is not shown any more
    }

    private void FillListCore()
    {
        _list!.Children.Clear();
        var s = State;
        IReadOnlyList<TaskGroup> groups;
        UIElement? team = null;
        var facts = View == TaskViewKind.Team ? Array.Empty<TaskFact>() : OpenFacts();
        if (View == TaskViewKind.Team) { groups = Array.Empty<TaskGroup>(); team = TeamBody(); }
        // the lists are worked out here, as the web does; a source without facts (the sample's empty lists) shows its own
        else if (facts.Count == 0) groups = _source.GetTaskGroups(View);
        else groups = Computed();
        var total = groups.Sum(g => g.Count);
        _listed = groups.SelectMany(g => g.Tasks).Select(t => t.Id).ToHashSet();
        _order = groups.SelectMany(g => g.Tasks).Where(t => t.Done || !NoteTaskPicks.HiddenUnderParent(t.ParentId, t.Dated, _listed)).Select(t => t.Id).Distinct().ToList();
        _byId = new Dictionary<string, TaskItem>();
        foreach (var t in groups.SelectMany(g => g.Tasks)) _byId.TryAdd(t.Id, t);
        _rows.Clear();
        _groupOf.Clear();
        _groupRows.Clear();
        _sel.Prune(_order);
        if (team is not null && _sel.Active) _sel.Clear();
        UpdateBulkBar();
        var opened = Opened;
        var narrowed = View != TaskViewKind.Team && facts.Count > 0 && TaskViewState.Narrows(s, opened);
        if (_reset is not null) _reset.Visibility = Dirty ? Visibility.Visible : Visibility.Collapsed;
        UpdateHead();
        if (_count is not null)
        {
            var of = narrowed ? TaskViewLogic.OwnRows(TaskViewLogic.Filter(TaskViewLogic.Base(View, facts, Context()), TaskViewLogic.LockedFilters(View, opened), Context())).Count : 0;
            var text = View == TaskViewKind.Team ? "" : narrowed && total <= of ? L10n.TasksCountOf(total, of) : $"{total} task{(total == 1 ? "" : "s")}";
            _count.Text = text;
            AutomationProperties.SetName(_count, text);
            AutomationProperties.SetItemStatus(_count, "count=" + total);
        }
        if (_summary is not null)
        {
            var ctx = Context(); var tags = _source.TaskTags();
            var text = string.Join(" · ", s.ActiveKinds.Where(k => k != "status" || View == TaskViewKind.All).Select(k => s.Summary(k, ctx, tags)));
            _summary.Text = text;
            AutomationProperties.SetName(_summary, text);
        }
        if (team is not null) { _list.Children.Add(team); return; }
        _groupEls.Clear();
        if (View == TaskViewKind.Upcoming && s.Group == TaskGrouping.Due && groups.Count > 0) _list.Children.Add(WeekStrip(groups));
        string? lastWs = null;
        foreach (var g in groups)
        {
            if (g.Workspace is { } ws && g.WorkspaceId != lastWs) _list.Children.Add(WorkspaceHead(g, groups));
            lastWs = g.WorkspaceId;
            var block = GroupBlock(g);
            if (g.Key is { } k && block is FrameworkElement fe) _groupEls[k] = fe;
            _list.Children.Add(block);
        }
        var completed = View != TaskViewKind.Team && s.ShowCompleted && !(View == TaskViewKind.All && s.Status != TaskStatusFilter.Open) && facts.Count > 0;
        if (completed) _list.Children.Add(CompletedSection(TaskViewLogic.Completed(View, facts, s, Context())));
        if (completed && groups.Count == 0) return;
        if (_source.LoadError is { } err && groups.Count == 0)
            _list.Children.Add(Ui.Text(err, 13.5, B("Danger")).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; t.Margin = new Thickness(0, 24, 0, 24); }));
        else if (groups.Count == 0 && _source.Loading)
            _list.Children.Add(Ui.Text("Loading…", 13.5, B("TextMuted")).With(t => t.Margin = new Thickness(0, 24, 0, 24)));
        else if (groups.Count == 0)
            _list.Children.Add(s.AnyFilter ? Ui.Text("No tasks match these filters.", 14, B("TextMuted")).With(t => { t.HorizontalAlignment = HorizontalAlignment.Center; t.Margin = new Thickness(0, 40, 0, 40); }) : EmptyState());
    }

    private IReadOnlyList<TaskGroup> Computed()
    {
        var s = State; var ctx = Context();
        var facts = OpenFacts();   // a task ticked a moment ago is still among the open ones (LingerRules)
        var open = TaskViewLogic.Base(View, facts, ctx);
        var shown = View == TaskViewKind.All && s.Status == TaskStatusFilter.Done ? Array.Empty<TaskFact>() : TaskViewLogic.Filter(open, TaskViewLogic.LockedFilters(View, s), ctx);
        var groups = TaskViewLogic.Grouped(TaskViewLogic.OwnRows(shown), s.Group, s.Sort, ctx, perDay: View == TaskViewKind.Upcoming, manualOrder: s.Sort == TaskSort.Manual ? CurrentOrder() : null).ToList();
        if (View == TaskViewKind.All && s.Status != TaskStatusFilter.Open)
        {
            var done = TaskViewLogic.Filter(facts.Where(t => t.Done), s, ctx).OrderByDescending(t => t.CompletedAt, StringComparer.Ordinal).Select(t => t.Item).ToList();
            if (done.Count > 0) groups.Add(new TaskGroup(s.Status == TaskStatusFilter.Any ? "Completed" : "", done.Count, false, done));
        }
        return groups;
    }

    // ---- Team: who is working on what (a card per person), or the open tasks by team ----

    private UIElement TeamBody()
    {
        var s = State; var ctx = Context();
        var all = _source.TaskFacts();
        var hasTeams = ctx.Teams.Count > 0;
        var byTeam = s.TeamByTeam && hasTeams;
        var root = new StackPanel { Spacing = 14 };
        if (hasTeams)
        {
            var seg = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 2, Padding = new Thickness(2), Background = B("BgSubtle"), BorderBrush = B("Border"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(8), HorizontalAlignment = HorizontalAlignment.Left };
            foreach (var (label, t) in new[] { ("By person", false), ("By team", true) })
            {
                var on = byTeam == t;
                var b = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 28, Padding = new Thickness(10, 0, 10, 0), CornerRadius = new CornerRadius(6), Background = on ? B("Bg") : null, Content = Ui.Text(label, 13, on ? B("Text") : B("TextMuted"), 500) };
                AutomationProperties.SetAutomationId(b, "team-" + (t ? "by-team" : "by-person"));
                AutomationProperties.SetName(b, label + (on ? " (selected)" : ""));
                b.Click += (_, _) => { State.TeamByTeam = t; Apply(); };
                seg.Children.Add(b);
            }
            root.Children.Add(seg);
        }
        var open = all.Where(t => !t.Done).ToList();
        if (byTeam)
        {
            var groups = TaskViewLogic.Grouped(TaskViewLogic.OwnRows(TaskViewLogic.Filter(open, s, ctx)), TaskGrouping.Team, TaskSort.Due, ctx);
            if (groups.Count == 0) root.Children.Add(Ui.Text("No open tasks.", 14, B("TextMuted")).With(t => { t.HorizontalAlignment = HorizontalAlignment.Center; t.Margin = new Thickness(0, 30, 0, 30); }));
            foreach (var g in groups) root.Children.Add(GroupBlock(g));
            return root;
        }
        var people = ctx.Members.Where(m => m.Role != "viewer" || all.Any(t => t.AssigneeId == m.Id)).Select(m => (Id: m.Id, Name: m.Name.Length > 0 ? m.Name : m.Email, Color: (string?)m.Color)).ToList();
        people.Add(("none", "Unassigned", null));
        List<TaskFact> Theirs((string Id, string Name, string? Color) p) => all.Where(t => p.Id == "none" ? t.AssigneeId is null : t.AssigneeId == p.Id).ToList();
        const int cols = 3;
        var grid = new Grid { ColumnSpacing = 10, RowSpacing = 10 };
        for (var c = 0; c < cols; c++) grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        for (var i = 0; i < people.Count; i++)
        {
            var p = people[i];
            var (nOpen, nOver, nDone) = TaskViewLogic.PersonStats(Theirs(p), ctx);
            var active = s.TeamFocus == p.Id;
            var card = new StackPanel { Spacing = 8 };
            var head = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
            head.Children.Add(p.Color is null ? Ui.Avatar("?", 28, "#94a3b8") : Ui.Avatar(AccountRules.Initials(p.Name, ""), 28, p.Color));
            head.Children.Add(Ui.Text(p.Name, 14, B("Text"), 650));
            card.Children.Add(head);
            var nums = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 10 };
            nums.Children.Add(Ui.Text(nOpen + " open", 12.5, B("Text2")));
            if (nOver > 0) nums.Children.Add(Ui.Text(nOver + " overdue", 12.5, B("Danger")));
            nums.Children.Add(Ui.Text(nDone + " done this week", 12.5, B("Text2")));
            card.Children.Add(nums);
            var total = nOpen + nDone;
            var bar = new Grid { Height = 4 };
            bar.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(Math.Max(0.0001, total == 0 ? 0 : (double)nDone / total), GridUnitType.Star) });
            bar.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(Math.Max(0.0001, total == 0 ? 1 : (double)nOpen / total), GridUnitType.Star) });
            bar.Children.Add(new Border { Background = B("Success"), CornerRadius = new CornerRadius(2) });
            var rest = new Border { Background = B("BgHover"), CornerRadius = new CornerRadius(2) };
            Grid.SetColumn(rest, 1); bar.Children.Add(rest);
            card.Children.Add(bar);
            var btn = new Button
            {
                Style = Ui.Style("GhostButtonStyle"), HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch, Padding = new Thickness(12),
                CornerRadius = new CornerRadius(12), Background = B("BgElevated"), BorderBrush = active ? B("Accent") : B("Border"), BorderThickness = new Thickness(1), Content = card,
            };
            AutomationProperties.SetAutomationId(btn, "team-card-" + p.Id);
            AutomationProperties.SetName(btn, $"{p.Name}, {nOpen} open" + (active ? " (selected)" : ""));
            var id = p.Id;
            btn.Click += (_, _) => { State.TeamFocus = State.TeamFocus == id ? null : id; Apply(); };
            Grid.SetColumn(btn, i % cols); Grid.SetRow(btn, i / cols);
            if (i % cols == 0) grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            grid.Children.Add(btn);
        }
        root.Children.Add(grid);
        var own = TaskViewLogic.OwnRows(TaskViewLogic.Filter(open, s, ctx));
        foreach (var p in people.Where(p => s.TeamFocus is null || s.TeamFocus == p.Id))
        {
            var rows = TaskViewLogic.Sorted(own.Where(t => p.Id == "none" ? t.AssigneeId is null : t.AssigneeId == p.Id), TaskSort.Due);
            if (s.TeamFocus is null && rows.Count == 0) continue;
            var g = new TaskGroup(p.Name, rows.Count, false, rows.Select(t => t.Item).ToList());
            var block = GroupBlock(g);
            if (rows.Count == 0 && block is StackPanel sp) sp.Children.Add(Ui.Text("No open tasks.", 13, B("TextMuted")).With(t => t.Margin = new Thickness(6, 10, 0, 10)));
            root.Children.Add(block);
        }
        return root;
    }

    /// <summary>A tag or team name ticked on or off: every id with that name in the selected workspaces goes in or out (design §4).</summary>
    private static void ToggleNamed(HashSet<string> set, IReadOnlyList<string> ids)
    {
        if (ids.Any(set.Contains)) set.ExceptWith(ids); else set.UnionWith(ids);
    }

    // ---- the ribbon's menus ----

    public void ClearFilters() => Reset();

    /// <summary>The ribbon's Completed: the view's finished tasks in a section at the bottom, or not.</summary>
    public void ToggleCompleted() { State.ShowCompleted = !State.ShowCompleted; _completedOpen = false; Apply(); }

    /// <summary>Open the menu of a Tasks ribbon button under it.</summary>
    public void ShowMenu(string tip, FrameworkElement anchor)
    {
        if (Host is null) return;
        FilterPopover.Close();
        if (ShowPopover(tip, anchor)) return;
        var s = State;
        var items = new List<MenuEntry>();
        MenuEntry Pick(string text, bool on, Action act, string id, string? icon = null) => new(text, icon, () => { act(); Apply(); }, Check: on, Id: id);
        switch (tip)
        {
            case "Group":
                foreach (var g in TaskViewState.GroupMenu) items.Add(Pick(TaskViewState.GroupLabel(g), s.Group == g, () => { s.Group = g; EnsureTeams(); }, "menu-group-" + g.ToString().ToLowerInvariant()));
                break;
            case "Sort":
                foreach (var o in Enum.GetValues<TaskSort>()) items.Add(Pick(TaskViewState.SortLabel(o), s.Sort == o, () => s.Sort = o, "menu-sort-" + o.ToString().ToLowerInvariant()));
                break;
            case "Status":
                foreach (var o in Enum.GetValues<TaskStatusFilter>()) items.Add(Pick(TaskViewState.StatusLabel(o), s.Status == o, () => s.Status = o, "menu-status-" + o.ToString().ToLowerInvariant()));
                break;
            case "Tags":
                var tags = TasksAcrossRules.MergeByName(_source.TaskTags().Select(x => (x.Id, x.Name, x.Color)));
                if (tags.Count == 0) items.Add(new MenuEntry("No tags yet", Id: "menu-tags-none"));
                foreach (var t in tags) items.Add(Pick(t.Name, t.Ids.Any(s.Tags.Contains), () => ToggleNamed(s.Tags, t.Ids), "menu-tag-" + t.Ids[0], "tag"));
                break;
            case "Team":
                EnsureTeams();
                items.Add(Pick("No team", s.Teams.Contains("none"), () => TaskViewState.Toggle(s.Teams, "none"), "menu-team-none"));
                foreach (var t in TasksAcrossRules.MergeByName(_source.TaskTeams().Select(x => (x.Id, x.Label, x.Color))))
                    items.Add(Pick(t.Name, t.Ids.Any(s.Teams.Contains), () => ToggleNamed(s.Teams, t.Ids), "menu-team-" + t.Ids[0]));
                items.Add(MenuEntry.Sep());
                items.Add(Pick("Include subteams", s.IncludeSubteams, () => s.IncludeSubteams = !s.IncludeSubteams, "menu-team-subteams"));
                break;
            case "Priority":
                for (var p = 1; p <= 4; p++)
                {
                    var n = p;
                    items.Add(Pick(TaskViewState.PriorityLabel(n), s.Priority.Contains(n), () => TaskViewState.Toggle(s.Priority, n), "menu-priority-" + n, "flag"));
                }
                break;
            case "More filters":
                items.Add(MenuEntry.Label("Due"));
                foreach (var d in Enum.GetValues<TaskDueFilter>()) items.Add(Pick(TaskViewState.DueLabel(d), s.Due == d, () => s.Due = d, "menu-due-" + d.ToString().ToLowerInvariant()));
                items.Add(MenuEntry.Sep());
                items.Add(new MenuEntry("Source", "chevron-right", () => ShowPopover("Source", anchor), Id: "menu-more-source"));
                items.Add(new MenuEntry("Assigned by", "chevron-right", () => ShowPopover("Assigned by", anchor), Id: "menu-more-assignedby"));
                items.Add(new MenuEntry("Notebook", "chevron-right", () => ShowPopover("Notebook", anchor), Id: "menu-more-notebook"));
                items.Add(new MenuEntry("Section", "chevron-right", () => ShowPopover("Section", anchor), Id: "menu-more-section"));
                items.Add(new MenuEntry("Without tags", "chevron-right", () => { if (!ShowPopover("Without tags", anchor)) Host?.Toast("There are no tags yet.", false); }, Id: "menu-more-notags"));
                break;
            case "Clear filters" or "Reset":
                Reset();
                return;
            default: return;
        }
        PopupMenu.Show(Host.Overlay, items, anchor, id: "menu-" + PopupMenu.Slug(tip), width: 240);
    }

}
