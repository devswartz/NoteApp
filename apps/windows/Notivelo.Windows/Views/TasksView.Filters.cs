using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

/// <summary>The view's setup and the filter bar (docs/design/tasks-page.md §3, the web's taskViewState.ts and FilterBar.tsx): each view opens clean (a built-in
/// view with its defaults, a saved view as stored); filters, search, group, sort and Completed live while you stay in it; Reset puts back how it opened.
/// The bar: workspace chips, search, the locked Me chip, one chip per filter, "+ Filter", and "9 of 21 · Reset" at the right once the view is narrowed.</summary>
internal sealed partial class TasksView
{
    private TaskViewState _opened = TaskPageRules.Defaults(TaskViewKind.Today);
    private TaskViewState _now = TaskPageRules.Defaults(TaskViewKind.Today);
    /// <summary>The saved view that is open (null: a built-in view), the chips it remembers, and the user's own chips from before it set them.</summary>
    private string? _savedId;
    private IReadOnlyList<string>? _savedWorkspaces;
    private IReadOnlyList<string>? _prevWorkspaces;
    private StackPanel? _list;
    private Border? _countHost, _headHost;
    private string? _teamsAskedFor;
    private TaskViewModel? _model;

    /// <summary>A filter, sort, group, toggle or the open view changed: the ribbon and the panel draw again.</summary>
    public event Action? StateChanged;
    /// <summary>The selection or the focused row changed: the ribbon's actions follow.</summary>
    public event Action? TargetsChanged;
    /// <summary>An empty state's "Plan ahead in Upcoming": the shell opens that view.</summary>
    public event Action<TaskViewKind>? ViewRequested;

    public TaskViewState State => _now;

    /// <summary>The setup on screen (the shell's TasksState: the panel's saved-view menus compare with it).</summary>
    public TaskViewState StateOf(TaskViewKind kind) => kind == View ? _now : TaskPageRules.Defaults(kind);

    /// <summary>The saved view that is open, if it still exists.</summary>
    public SavedView? OpenSaved => _savedId is null ? null : _source.SavedViews.FirstOrDefault(v => v.Id == _savedId);

    /// <summary>The open view differs from how it opened (the panel's dot).</summary>
    public bool Dirty => !TaskPageRules.SameSetup(_now, _opened);

    private void Changed() { StateChanged?.Invoke(); }

    private void Apply() { Changed(); Rebuild(); }

    /// <summary>Open a built-in view clean (its defaults); a saved view's workspace chips go back to the user's own.</summary>
    public void OpenBuiltIn(TaskViewKind kind)
    {
        RestoreChips();
        View = kind; _savedId = null; _savedWorkspaces = null;
        _opened = TaskPageRules.Defaults(kind); _now = _opened.Clone();
        _sel.Clear(); _fresh = true;
        EnsureTeams();
        Changed();
    }

    private void RestoreChips()
    {
        if (_prevWorkspaces is { } prev) _source.SetTaskWorkspaceFilter(prev);
        _prevWorkspaces = null;
    }

    /// <summary>Back to how the view opened: its filters, search, group, sort and Completed; a saved view's own chips too.</summary>
    public void ResetView()
    {
        FilterPopover.Close();
        if (_savedWorkspaces is { } ws) _source.SetTaskWorkspaceFilter(ws);
        _now = _opened.Clone();
        Apply();
    }

    /// <summary>The team of each task (and the teams and tags) come from the core's full task list: asked once per workspace, when a view needs them.</summary>
    private void EnsureTeams()
    {
        var s = _now;
        if (View != TaskViewKind.Team && s.Group != TaskGrouping.Team && s.Teams.Count == 0) return;
        if (_teamsAskedFor == _source.CurrentWorkspaceId) return;
        _teamsAskedFor = _source.CurrentWorkspaceId ?? "";
        _source.LoadTaskTeams();
    }

    private TaskContext Context() => new(_source.UserId, DateOnly.FromDateTime(DateTime.Now), _source.Members(), _source.Teams(), id => _source.PageTitleOf(id), new TreeIndex(_source.Notebooks));

    /// <summary>The words of the active filters ("Tags: Urgent"), the view's locked Me left out.</summary>
    private List<string> Words(TaskViewState s)
    {
        var ctx = Context(); var tags = _source.Tags();
        var e = TaskPageRules.Effective(View, s);
        return e.ActiveKinds.Select(k => e.Summary(k, ctx, tags)).ToList();
    }

    // ---- the filter bar ----

    private UIElement FilterBar()
    {
        var bar = new Grid { ColumnSpacing = 12, Margin = new Thickness(0, 0, 0, 14) };
        bar.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        bar.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        AutomationProperties.SetAutomationId(bar, "tasks-filter-bar");
        var wrap = new WrapPanel { HorizontalSpacing = 6, VerticalSpacing = 6 };
        if (WorkspaceChips.Row(_source.Workspaces, _source.TaskWorkspaceFilter, ids => _source.SetTaskWorkspaceFilter(ids), B, "tasks-ws") is { } chips)
        {
            wrap.Children.Add(chips);
            wrap.Children.Add(new Border { Width = 1, Height = 18, Background = B("Border"), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(2, 0, 2, 0) });
        }
        wrap.Children.Add(SearchBox());
        if (TaskPageRules.LockedMe(View)) wrap.Children.Add(LockedMeChip());
        var e = TaskPageRules.Effective(View, _now);
        var ctx = Context(); var tags = _source.Tags();
        foreach (var k in e.ActiveKinds) wrap.Children.Add(FilterChip(k, e.Summary(k, ctx, tags)));
        var add = new Button
        {
            Style = Ui.Style("GhostButtonStyle"), Height = 26, Padding = new Thickness(8, 0, 10, 0), CornerRadius = new CornerRadius(6),
            BorderBrush = B("Border"), BorderThickness = new Thickness(1), Content = IconWord("plus", "Filter", B("Text2")),
        };
        AutomationProperties.SetAutomationId(add, "tasks-add-filter");
        AutomationProperties.SetName(add, "Add filter");
        ToolTipService.SetToolTip(add, "Add a filter");
        add.Click += (_, _) => FilterMenu(add);
        wrap.Children.Add(add);
        bar.Children.Add(wrap);
        _countHost = new Border { VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(0, 4, 0, 0) };
        Grid.SetColumn(_countHost, 1);
        bar.Children.Add(_countHost);
        return bar;
    }

    private StackPanel IconWord(string icon, string word, Brush fg)
    {
        var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 5 };
        sp.Children.Add(new Icon(icon, 13, fg) { VerticalAlignment = VerticalAlignment.Center });
        sp.Children.Add(Ui.Text(word, 12.5, fg, 500));
        return sp;
    }

    private UIElement SearchBox()
    {
        var q = new TextBox
        {
            Text = _now.Q, PlaceholderText = "Search tasks", Height = 28, MinHeight = 28, Width = 220, FontSize = 13, Padding = new Thickness(10, 4, 10, 4),
            CornerRadius = new CornerRadius(6), VerticalAlignment = VerticalAlignment.Center,
        };
        AutomationProperties.SetAutomationId(q, "tasks-search");
        AutomationProperties.SetName(q, "Search tasks");
        q.TextChanged += (_, _) => { if (_now.Q == q.Text) return; _now.Q = q.Text; FillList(); Changed(); };
        q.KeyDown += (_, e) => { if (e.Key == global::Windows.System.VirtualKey.Escape && q.Text.Length > 0) { e.Handled = true; q.Text = ""; } };
        return q;
    }

    /// <summary>The locked "Assignee: me" of Today, Upcoming and My Tasks: part of the view, so no ✕.</summary>
    private UIElement LockedMeChip()
    {
        var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 5, Padding = new Thickness(8, 0, 8, 0), Height = 26 };
        sp.Children.Add(Ui.Text("Assignee", 12.5, B("TextMuted"), 500).With(t => t.VerticalAlignment = VerticalAlignment.Center));
        sp.Children.Add(Ui.Text("me", 12.5, B("Text"), 600).With(t => t.VerticalAlignment = VerticalAlignment.Center));
        sp.Children.Add(new Icon("lock", 12, B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center });
        var b = new Border { Background = B("BgHover"), CornerRadius = new CornerRadius(6), Child = sp };
        var tagged = new StackPanel { Children = { b } };
        AutomationProperties.SetAutomationId(tagged, "tasks-chip-me-locked");
        AutomationProperties.SetName(tagged, "Assignee me (always on in this view)");
        ToolTipService.SetToolTip(tagged, "This view always shows your tasks");
        return tagged;
    }

    /// <summary>One active filter: its words (click to edit it) and ✕ (take it off).</summary>
    private UIElement FilterChip(string kind, string words)
    {
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 0 };
        var edit = new Button
        {
            Style = Ui.Style("GhostButtonStyle"), Height = 26, Padding = new Thickness(8, 0, 4, 0), CornerRadius = new CornerRadius(6, 0, 0, 6),
            Background = B("AccentSoft"), Content = Ui.Text(words, 12.5, B("Accent"), 500).With(t => { t.MaxWidth = 260; t.TextTrimming = TextTrimming.CharacterEllipsis; }),
        };
        AutomationProperties.SetAutomationId(edit, "tasks-chip-" + kind);
        AutomationProperties.SetName(edit, words);
        ToolTipService.SetToolTip(edit, words);
        edit.Click += (_, _) => EditKind(kind, edit);
        var x = new Button
        {
            Style = Ui.Style("GhostButtonStyle"), Width = 24, Height = 26, Padding = new Thickness(0), CornerRadius = new CornerRadius(0, 6, 6, 0),
            Background = B("AccentSoft"), Content = new Icon("x", 12, B("Accent")),
        };
        AutomationProperties.SetAutomationId(x, "tasks-chip-x-" + kind);
        AutomationProperties.SetName(x, "Remove filter: " + words);
        x.Click += (_, _) => { FilterPopover.Close(); _now.Clear(kind); Apply(); };
        row.Children.Add(edit); row.Children.Add(x);
        return row;
    }

    /// <summary>"9 of 21 · Reset" (or just Reset when only the layout changed); nothing while the view is as it opened.</summary>
    private void FillCount()
    {
        if (_countHost is null || _model is not { } m) return;
        if (!m.Dirty) { _countHost.Child = null; return; }
        var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
        if (TaskPageRules.CountText(m) is { } text)
        {
            var t = Ui.Text(text, 13, B("TextMuted"), 500).With(x => x.VerticalAlignment = VerticalAlignment.Center);
            AutomationProperties.SetAutomationId(t, "tasks-count");
            AutomationProperties.SetName(t, text);
            AutomationProperties.SetItemStatus(t, "count=" + m.List.Count);
            sp.Children.Add(t);
            sp.Children.Add(Ui.Text("·", 13, B("TextMuted")).With(x => x.VerticalAlignment = VerticalAlignment.Center));
        }
        var reset = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 24, Padding = new Thickness(6, 0, 6, 0), CornerRadius = new CornerRadius(6), Content = Ui.Text("Reset", 13, B("Accent"), 600) };
        AutomationProperties.SetAutomationId(reset, "tasks-reset");
        AutomationProperties.SetName(reset, "Reset");
        ToolTipService.SetToolTip(reset, "Back to how this view opens");
        reset.Click += (_, _) => ResetView();
        sp.Children.Add(reset);
        _countHost.Child = sp;
    }

    // ---- the filter menu: one entry per condition kind, each opening its editor ----

    private static readonly (string Kind, string Label, string Icon)[] FilterKinds =
    {
        ("assignee", "Assignee", "user"), ("tags", "Tags", "tag"), ("notags", "Without tags", "tag"), ("team", "Team", "users-round"), ("priority", "Priority", "flag"),
        ("due", "Due", "calendar-days"), ("status", "Status", "eye"), ("source", "Source", "file-text"), ("assignedby", "Assigned by", "user-round"),
        ("notebook", "Notebook", "book-open"), ("section", "Section", "folder"),
    };

    /// <summary>The Filter menu (ribbon and "+ Filter"): each condition kind; a ticked one is on.</summary>
    public void FilterMenu(FrameworkElement anchor)
    {
        if (Host is null) return;
        FilterPopover.Close();
        var e = TaskPageRules.Effective(View, _now);
        var items = new List<MenuEntry>();
        foreach (var (kind, label, icon) in FilterKinds)
        {
            if (kind == "assignee" && TaskPageRules.LockedMe(View)) continue;
            if (kind is "tags" or "notags" && _source.Tags().Count == 0) continue;
            var k = kind;
            items.Add(new MenuEntry(label, icon, () => EditKind(k, anchor), Check: e.IsOn(kind), Id: "menu-filter-" + kind));
        }
        PopupMenu.Show(Host.Overlay, items, anchor, id: "menu-filter", width: 240);
    }

    /// <summary>Edit one condition: the multi-pick ones open the popover that stays open while you tick; Due and Status are plain menus; Page only comes off.</summary>
    private void EditKind(string kind, FrameworkElement anchor)
    {
        if (Host is null) return;
        FilterPopover.Close();
        var s = _now;
        MenuEntry Pick(string text, bool on, Action act, string id) => new(text, null, () => { act(); Apply(); }, Check: on, Id: id);
        switch (kind)
        {
            case "due":
            {
                var items = Enum.GetValues<TaskDueFilter>().Select(d => Pick(TaskViewState.DueLabel(d), s.Due == d, () => s.Due = d, "menu-due-" + d.ToString().ToLowerInvariant())).ToList();
                PopupMenu.Show(Host.Overlay, items, anchor, id: "menu-due", width: 220);
                return;
            }
            case "status":
            {
                var items = new List<MenuEntry>
                {
                    Pick("Open", s.Status != TaskStatusFilter.Done, () => s.Status = TaskStatusFilter.Open, "menu-status-open"),
                    Pick("Completed (only finished tasks)", s.Status == TaskStatusFilter.Done, () => s.Status = TaskStatusFilter.Done, "menu-status-done"),
                };
                PopupMenu.Show(Host.Overlay, items, anchor, id: "menu-status", width: 260);
                return;
            }
            case "page":
                return;
        }
        var tip = kind switch
        {
            "assignee" => "Assignee", "tags" => "Tags", "notags" => "Without tags", "team" => "Team", "priority" => "Priority", "source" => "Source",
            "assignedby" => "Assigned by", "notebook" => "Notebook", _ => "Section",
        };
        if (!ShowPopover(tip, anchor)) Host.Toast("There are no tags yet.", false);
    }

    // ---- the list ----

    /// <summary>Fill the list under the filter bar (also while typing in the search box: only this part, the count and the header are drawn again).</summary>
    private void FillList()
    {
        if (_list is null) return;
        _renameBox = null;
        FillListCore();
        if (_renameBox is null) { _renameId = null; _renameText = ""; }   // the row being renamed is not shown any more
        FillCount();
        FillHead();
    }

    private void FillListCore()
    {
        _list!.Children.Clear();
        _groupEls.Clear();
        var s = _now; var ctx = Context();
        var facts = _source.TaskFacts();
        _facts = facts.GroupBy(f => f.Item.Id).ToDictionary(g => g.Key, g => g.First());
        var m = _model = TaskPageRules.Model(View, facts, ctx, s, _opened);
        IReadOnlyList<TaskGroup> groups;
        var onlyDone = s.Status == TaskStatusFilter.Done;
        IReadOnlyList<TaskFact> done = s.ShowCompleted || onlyDone ? TaskPageRules.Completed(View, facts, s, ctx) : Array.Empty<TaskFact>();
        if (onlyDone) groups = TaskPageRules.CompletedGroups(done, ctx.Today);
        else groups = TaskPageRules.Groups(View, m.List, s, ctx, _source.Workspaces, PlaceOf, facts);
        _listed = groups.SelectMany(g => g.Tasks).Select(t => t.Id).ToHashSet();
        _order = groups.SelectMany(g => g.Tasks).Where(t => !NoteTaskPicks.HiddenUnderParent(t.ParentId, t.Dated, _listed)).Select(t => t.Id).Distinct().ToList();
        _groupIds = groups.Select(g => (IReadOnlyList<string>)g.Tasks.Select(t => t.Id).ToList()).ToList();
        _byId = new Dictionary<string, TaskItem>();
        foreach (var t in groups.SelectMany(g => g.Tasks)) _byId.TryAdd(t.Id, t);
        if (!onlyDone) foreach (var t in done) _byId.TryAdd(t.Item.Id, t.Item);
        _rows.Clear();
        _sel.Prune(_order.Concat(s.ShowCompleted && _doneOpen ? done.Select(d => d.Item.Id) : Array.Empty<string>()));
        UpdateBulkBar();
        TargetsChanged?.Invoke();

        if (_source.LoadError is { } err && m.List.Count == 0)
        {
            _list.Children.Add(Ui.Text(err, 13.5, B("Danger")).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; t.Margin = new Thickness(0, 24, 0, 24); }));
            return;
        }
        if (groups.Count == 0 && _source.Loading)
        {
            _list.Children.Add(Ui.Text("Loading…", 13.5, B("TextMuted")).With(t => t.Margin = new Thickness(0, 24, 0, 24)));
            return;
        }
        if (onlyDone)
        {
            if (groups.Count == 0) _list.Children.Add(Empty(new EmptyLook(null, m.Narrowed ? "No tasks match" : "Nothing completed yet", null, m.Narrowed ? EmptyAction.Reset : EmptyAction.None)));
            foreach (var g in groups) _list.Children.Add(GroupBlock(g));
            return;
        }
        if (View == TaskViewKind.Upcoming && s.Group == TaskGrouping.Due && m.List.Count > 0) _list.Children.Add(WeekStrip(m.List, ctx.Today));
        if (m.List.Count == 0)
        {
            var chipsHideAll = _source.TaskWorkspaceFilter.Count > 0 && _source.Workspaces.Count > 1 && facts.All(f => f.Done);
            var names = _source.Workspaces.Where(w => _source.TaskWorkspaceFilter.Contains(w.Id)).Select(w => w.Name).ToList();
            _list.Children.Add(Empty(TaskPageRules.Empty(m, Words(s), s.Q, names, chipsHideAll, CanEdit)));
        }
        else
        {
            var wsShown = groups.Select(g => g.Workspace).Distinct().Count() > 1;
            string? lastWs = null;
            foreach (var g in groups)
            {
                if (wsShown && g.Workspace is { } w && w != lastWs)
                {
                    _list.Children.Add(Ui.Text(w.ToUpperInvariant(), 11.5, B("TextMuted"), 600, tracking: 0.04).With(t => t.Margin = new Thickness(0, 6, 0, 8)));
                    lastWs = w;
                }
                _list.Children.Add(GroupBlock(g));
            }
        }
        if (s.ShowCompleted) _list.Children.Add(CompletedSection(done));
    }

    /// <summary>My Tasks' places: the notebook and title of a page this device knows.</summary>
    private PlaceInfo PlaceOf(string pageId)
    {
        var tree = new TreeIndex(_source.Notebooks);
        var title = _source.PageTitleOf(pageId);
        var nb = tree.NotebookOfPage(pageId) is { } n ? tree.NotebookName(n) : null;
        return new PlaceInfo(nb, title);
    }

    private bool CanEdit => _source.Workspaces.Count == 0 || _source.Workspaces.Any(w => w.Role != "viewer");

    // ---- the menus of the ribbon ----

    public void ClearFilters() => ResetView();

    /// <summary>Open the menu of a Tasks ribbon button under it.</summary>
    public void ShowMenu(string tip, FrameworkElement anchor)
    {
        if (Host is null) return;
        FilterPopover.Close();
        var s = _now;
        MenuEntry Pick(string text, bool on, Action act, string id) => new(text, null, () => { act(); Apply(); }, Check: on, Id: id);
        switch (tip)
        {
            case "Group":
            {
                var order = new[] { TaskGrouping.None, TaskGrouping.Due, TaskGrouping.Assignee, TaskGrouping.Team, TaskGrouping.Page, TaskGrouping.Place, TaskGrouping.Priority };
                var items = order.Select(g => Pick(TaskViewState.GroupLabel(g), s.Group == g, () => { s.Group = g; EnsureTeams(); }, "menu-group-" + g.ToString().ToLowerInvariant())).ToList();
                PopupMenu.Show(Host.Overlay, items, anchor, id: "menu-group", width: 220);
                return;
            }
            case "Sort":
            {
                var items = Enum.GetValues<TaskSort>().Select(o => Pick(TaskViewState.SortLabel(o), s.Sort == o, () => s.Sort = o, "menu-sort-" + o.ToString().ToLowerInvariant())).ToList();
                PopupMenu.Show(Host.Overlay, items, anchor, id: "menu-sort", width: 220);
                return;
            }
            case "Filter": FilterMenu(anchor); return;
            case "Saved views": ShowSavedViews(anchor); return;
            case "Save view": SaveMenu(anchor); return;
            default: TaskMenu(tip, anchor); return;
        }
    }
}
