using Microsoft.UI;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Windows.System;

namespace Notivelo.Windows.Views;

/// <summary>Sidebar panel (LOOK 4.3): the notebook / sections / pages tree (pages folded into the tree) or the Tasks panel. From 1200 wide, with Settings ›
/// Appearance › "Show pages in a separate panel" on, the tree lists the sections only and a second instance (<see cref="PagesOnly"/>) lists the open section's
/// pages next to it (the web's NotesPanel, Apple's PagesPanel).</summary>
internal sealed class SidebarView : ThemedControl
{
    private readonly INotesSource _source;
    /// <summary>Sections folded in the tree: kept on this device per account and workspace (AppSettings.CollapsedSections), so switching to another
    /// workspace's notebook and back, or restarting, shows the tree as it was left.</summary>
    private string AccountKey => _source.UserId ?? "";
    private string WorkspaceKey => _source.CurrentWorkspaceId ?? "";
    private bool IsCollapsed(string sectionId) => AppSettings.CollapsedSections(AccountKey, WorkspaceKey).Contains(sectionId);
    private void SetCollapsed(string sectionId, bool collapsed)
    {
        var set = AppSettings.CollapsedSections(AccountKey, WorkspaceKey);
        if (collapsed ? set.Add(sectionId) : set.Remove(sectionId)) AppSettings.SetCollapsedSections(AccountKey, WorkspaceKey, set);
    }
    public AppRoute Route { get; private set; } = AppRoute.Notes;
    public string? SelectedPageId { get; private set; }
    public TaskViewKind TaskView { get; private set; } = TaskViewKind.Today;
    /// <summary>The pages panel: this instance lists the open section's pages only.</summary>
    public bool PagesOnly { get; }
    /// <summary>The pages are in their own panel: the tree lists sections only.</summary>
    public bool SplitPages { get; private set; }
    /// <summary>The section that is open (the open page's, or the one last clicked): the pages panel lists it and the split tree marks it.</summary>
    public string? OpenSectionId { get; private set; }
    public event Action<string>? PageSelected;
    public event Action<TaskViewKind>? TaskViewSelected;
    /// <summary>A section was clicked (the web's sectionTarget): the shell makes it the open section; its last page opens through <see cref="PageSelected"/>.</summary>
    public event Action<string>? SectionOpened;
    /// <summary>A notebook was picked in the dropdown (workspace id, notebook id): the shell opens it to the page Settings › Opening says.</summary>
    public event Action<string, string>? NotebookOpened;
    private ShellHost? _host;
    internal ShellHost? Host
    {
        get => _host;
        set
        {
            if (_host is not null) { _host.PageDragChanged -= ShowPinHint; _host.PageSelChanged -= Rebuild; }
            _host = value;
            if (_host is not null) { _host.PageDragChanged += ShowPinHint; _host.PageSelChanged += Rebuild; }
        }
    }
    /// <summary>The empty Favourites group ("Drop a page here to pin it"): built when nothing is pinned, shown only while a page is dragged.</summary>
    private FrameworkElement? _pinHint;
    private Notebook? _nb;
    /// <summary>The shown notebook can be changed by this person (not View only): the "+" buttons, New page rows, drags and edit menus are theirs only.</summary>
    private bool _canEdit;

    public SidebarView(INotesSource source, bool pagesOnly = false) { _source = source; PagesOnly = pagesOnly; SelectedPageId = source.InitialPageId; }

    public void Refresh() => Rebuild();

    public void Update(AppRoute route, string? pageId, TaskViewKind view, string? openSection = null, bool split = false)
    {
        Route = route; SelectedPageId = pageId; TaskView = view; OpenSectionId = openSection; SplitPages = split; Rebuild();
    }

    protected override UIElement Build()
    {
        // a row that had the keyboard keeps it through the redraw (a sync redraws the tree while someone arrows through it)
        var refocus = _rows.Any(r => r.FocusState != FocusState.Unfocused) ? _focusKey : null;
        _rows.Clear();
        _pinHint = null;
        UIElement built = PagesOnly ? BuildPagesPanel() : Route switch
        {
            // Calendar is inside Tasks now (design §5): its old route shows the Tasks panel
            AppRoute.Tasks or AppRoute.Calendar => BuildTasks(),
            _ => BuildNotes(),
        };
        if (refocus is not null) FocusRow(refocus);
        return built;
    }

    // ---- rename in place (the web's RenameInput): Rename in a row's menu turns its name into a box; Enter or leaving saves, Esc cancels ----

    private string? _renameKey;
    private string _renameText = "";
    private TextBox? _renameBox;   // the box of the current build: a LostFocus from an older one (a redraw replaced it) saves nothing

    private void StartRename(string key, string current)
    {
        _renameKey = key; _renameText = current;
        Rebuild();
    }

    private TextBox RenameBox(string key, TreeKind kind, string id, string current)
    {
        var tb = new TextBox
        {
            Text = _renameText, FontSize = 13, MaxLength = 200, Padding = new Thickness(8, 2, 8, 2), MinHeight = 24, Height = 24, BorderBrush = B("Accent"), Background = B("Bg"), Foreground = B("Text"),
            FontFamily = Ui.Font, VerticalAlignment = VerticalAlignment.Center,
        };
        _renameBox = tb;
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(tb, "rename-input");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(tb, L10n.SidebarNewName);
        tb.TextChanged += (_, _) => { if (_renameBox == tb && _renameKey == key) _renameText = tb.Text; };
        tb.Tapped += (_, e) => e.Handled = true;
        tb.DoubleTapped += (_, e) => e.Handled = true;
        tb.RightTapped += (_, e) => e.Handled = true;
        tb.KeyDown += (_, e) =>
        {
            if (e.Key == VirtualKey.Enter) { e.Handled = true; FinishRename(key, kind, id, current, save: true); }
            else if (e.Key == VirtualKey.Escape) { e.Handled = true; FinishRename(key, kind, id, current, save: false); }
        };
        tb.LostFocus += (_, _) => { if (_renameBox == tb && _renameKey == key) FinishRename(key, kind, id, current, save: true, refocus: false); };
        tb.Loaded += (_, _) =>
        {
            // the box takes the keyboard once it is in the tree; a focus call this early can miss, so try again on the next passes until it has it
            var tries = 0;
            void Take()
            {
                if (_renameBox != tb || _renameKey != key) return;
                if (tb.Focus(FocusState.Programmatic) && FocusManager.GetFocusedElement(tb.XamlRoot) == tb) { tb.SelectAll(); return; }
                if (++tries < 20) tb.DispatcherQueue.TryEnqueue(Take);
            }
            Take();
        };
        return tb;
    }

    private void FinishRename(string key, TreeKind kind, string id, string current, bool save, bool refocus = true)
    {
        if (_renameKey != key) return;
        var text = RenameRules.Result(current, _renameText, save);
        _renameKey = null; _renameText = ""; _renameBox = null;
        if (text is not null) Host?.Tree.Rename(kind, id, text);
        if (refocus) _focusKey = key;
        Rebuild();
        if (refocus) FocusRow(key);
    }

    // ---- row helper -------------------------------------------------------------------------------------------

    /// <summary><paramref name="picked"/>: one of several picked pages (the web's .sb-row.is-multi): the soft accent fill with an accent line on its left edge.</summary>
    private Border Row(double height, double radius, bool selected, Action? click, UIElement content, Thickness padding, bool picked = false)
    {
        var normal = new SolidColorBrush(Colors.Transparent);
        var hover = B("BgHover");
        var row = new Border
        {
            Height = height, CornerRadius = new CornerRadius(radius), Padding = padding,
            Background = picked ? B("AccentSoft") : selected ? B("BgActive") : normal, Child = content,
        };
        if (picked)
        {
            row.BorderBrush = B("Accent");
            row.BorderThickness = new Thickness(2, 0, 0, 0);
            row.Padding = new Thickness(Math.Max(0, padding.Left - 2), padding.Top, padding.Right, padding.Bottom);
        }
        else if (!selected)
        {
            row.PointerEntered += (_, _) => row.Background = hover;
            row.PointerExited += (_, _) => row.Background = normal;
        }
        if (click is not null) row.Tapped += (_, _) => click();
        return row;
    }

    // ---- keyboard (the web's treeKeys): every tree row takes the focus; ↑ ↓ Home End move, Enter opens, → unfolds a section, ← folds it or goes to its parent ----

    /// <summary>A tree row that can have the keyboard: the row's Border inside a focusable control (a Border can't take focus).</summary>
    private sealed class TreeRow : ContentControl
    {
        public string Key = "";
        public Action? Activate;
        public string? SectionId;
        public bool? Expanded;
        public TreeRow? ParentRow;
    }

    private readonly List<TreeRow> _rows = new();
    private string? _focusKey;

    private TreeRow Focusable(Border row, string key, Action? activate, string name, TreeRow? parent = null, string? sectionId = null, bool? expanded = null)
    {
        var r = new TreeRow
        {
            Content = row, IsTabStop = true, UseSystemFocusVisuals = true, HorizontalContentAlignment = HorizontalAlignment.Stretch, VerticalContentAlignment = VerticalAlignment.Stretch,
            Key = key, Activate = activate, ParentRow = parent, SectionId = sectionId, Expanded = expanded,
        };
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(r, name);
        if (expanded is { } open) Microsoft.UI.Xaml.Automation.AutomationProperties.SetItemStatus(r, open ? "expanded" : "collapsed");
        r.GotFocus += (_, e) => { if (ReferenceEquals(e.OriginalSource, r)) _focusKey = key; };
        _rows.Add(r);
        return r;
    }

    private void FocusRow(string key) => DispatcherQueue.TryEnqueue(() => _rows.FirstOrDefault(r => r.Key == key)?.Focus(FocusState.Keyboard));

    private void TreeKeys(object sender, KeyRoutedEventArgs e)
    {
        if (e.OriginalSource is not TreeRow t) return;   // the row's own buttons (+, ⋯) keep their keys
        var rows = _rows.Where(r => r.XamlRoot is not null).ToList();
        var i = rows.IndexOf(t);
        if (i < 0) return;
        void Go(int j) { e.Handled = true; rows[Math.Clamp(j, 0, rows.Count - 1)].Focus(FocusState.Keyboard); }
        switch (e.Key)
        {
            case VirtualKey.Down: Go(i + 1); break;
            case VirtualKey.Up: Go(i - 1); break;
            case VirtualKey.Home: Go(0); break;
            case VirtualKey.End: Go(rows.Count - 1); break;
            case VirtualKey.Enter or VirtualKey.Space when t.Activate is { } act: e.Handled = true; act(); break;
            case VirtualKey.Right when t.SectionId is { } sid && t.Expanded == false: e.Handled = true; Fold(sid, false, t.Key); break;
            case VirtualKey.Left when t.SectionId is { } sid && t.Expanded == true: e.Handled = true; Fold(sid, true, t.Key); break;
            case VirtualKey.Left when t.ParentRow is { } p: e.Handled = true; p.Focus(FocusState.Keyboard); break;
            case VirtualKey.Escape when Host is { PageSel.Ids.Count: > 0 } h: e.Handled = true; _focusKey = t.Key; h.ClearPageSel(); FocusRow(t.Key); break;
        }
    }

    private void Fold(string sectionId, bool collapsed, string focusKey)
    {
        SetCollapsed(sectionId, collapsed);
        _focusKey = focusKey;
        Rebuild();
        FocusRow(focusKey);
    }

    // ---- drag to reorder / move (the web's treeDnd.ts): drag a page or a section; the row under the pointer shows where it lands ----------------------
    // The top 30% of a row drops before it, the bottom 30% after it, the middle into it (a section row only). Pages go into sections; sections go next to
    // sections or into one (the core refuses past three levels and says so). Move up / Move down in the menus do the same without a pointer. A page dropped on the
    // Favourites (their heading, or before / after a favourite) is pinned there; favourites themselves drag to reorder, viewers' too (they are kept on this device).
    // The drag is shared by the tree and the pages panel (two instances), so a page from the panel drops on a section of the tree.

    private static (TreeKind Kind, string Id, bool Favourite)? _drag;
    /// <summary>The drag is of several picked pages (PageSelectRules.Acting, in tree order): they all move. Null: just <see cref="_drag"/>'s.</summary>
    private static IReadOnlyList<string>? _dragPages;
    private Border? _hot;
    private Brush? _hotBg;
    private Brush? _hotEdge;
    private Thickness _hotEdgeWidth;

    private void ClearHot()
    {
        if (_hot is null) return;
        _hot.BorderThickness = _hotEdgeWidth;   // a picked page's row has an edge of its own
        _hot.BorderBrush = _hotEdge;
        if (_hotBg is not null) _hot.Background = _hotBg;
        _hot = null; _hotBg = null; _hotEdge = null;
    }

    private void ShowHot(Border row, ShellRules.Zone zone)
    {
        if (!ReferenceEquals(_hot, row)) { ClearHot(); _hot = row; _hotBg = row.Background; _hotEdge = row.BorderBrush; _hotEdgeWidth = row.BorderThickness; }
        row.BorderBrush = B("Accent");
        switch (zone)
        {
            case ShellRules.Zone.Before: row.BorderThickness = new Thickness(0, 2, 0, 0); row.Background = _hotBg; break;
            case ShellRules.Zone.After: row.BorderThickness = new Thickness(0, 0, 0, 2); row.Background = _hotBg; break;
            default: row.BorderThickness = new Thickness(1); row.Background = B("AccentSoft"); break;
        }
    }

    private void Draggable(Border row, TreeKind kind, string id, bool favourite = false)
    {
        if (Host is null || (!favourite && !_canEdit)) return;
        row.CanDrag = true;
        row.DragStarting += (_, e) =>
        {
            _drag = (kind, id, favourite);
            _dragPages = kind == TreeKind.Page && !favourite && Host?.Tree.ActingPages(id) is { Count: > 1 } several ? several : null;
            e.Data.SetText("notivelo:" + kind.ToString().ToLowerInvariant() + ":" + id);
            e.Data.RequestedOperation = global::Windows.ApplicationModel.DataTransfer.DataPackageOperation.Move;
            // one turn later (as the web): the hint pushes the tree down, which must not happen while the drag is still starting
            DispatcherQueue.TryEnqueue(() => Host?.RaisePageDragChanged());
        };
        row.DropCompleted += (_, _) => { _drag = null; _dragPages = null; ClearHot(); Host?.RaisePageDragChanged(); };
    }

    private static bool PinHintWanted() => _drag is { } d && Left9Rules.OffersPinHint(d.Kind == TreeKind.Page, d.Favourite);

    private void ShowPinHint()
    {
        // The drag is static (the tree and the pages panel share it) but the lit row is this view's own: a drag that began in
        // the other view and ended or was cancelled there (Esc, let go outside) would leave this view's row outlined.
        if (_drag is null) ClearHot();
        if (_pinHint is not null) _pinHint.Visibility = PinHintWanted() ? Visibility.Visible : Visibility.Collapsed;
    }

    /// <summary>Wire a row as a drop target. <paramref name="plan"/> answers where the drag would land for a pointer zone (null: not here) and <paramref name="drop"/> does it.</summary>
    private void DropOn(Border row, bool nest, Func<(TreeKind Kind, string Id, bool Favourite), ShellRules.Zone, bool> plan, Action<(TreeKind Kind, string Id, bool Favourite), ShellRules.Zone> drop)
    {
        if (Host is null) return;
        row.AllowDrop = true;
        ShellRules.Zone? Where(Microsoft.UI.Xaml.DragEventArgs e)
        {
            if (_drag is not { } d) return null;
            var zone = ShellRules.DropZone(e.GetPosition(row).Y, row.ActualHeight, nest);
            return plan(d, zone) ? zone : null;
        }
        row.DragOver += (_, e) =>
        {
            if (Where(e) is not { } zone) { e.AcceptedOperation = global::Windows.ApplicationModel.DataTransfer.DataPackageOperation.None; if (ReferenceEquals(_hot, row)) ClearHot(); return; }
            e.AcceptedOperation = global::Windows.ApplicationModel.DataTransfer.DataPackageOperation.Move;
            // several pages: "3 pages" by the pointer (the web's drag badge)
            e.DragUIOverride.IsCaptionVisible = _dragPages is not null;
            if (_dragPages is { } several) e.DragUIOverride.Caption = PageSelectRules.Badge(several.Count);
            ShowHot(row, zone);
            e.Handled = true;
        };
        row.DragLeave += (_, _) => { if (ReferenceEquals(_hot, row)) ClearHot(); };
        row.Drop += (_, e) =>
        {
            var zone = Where(e);
            var d = _drag;
            ClearHot(); _drag = null;
            e.Handled = true;
            if (zone is { } z && d is { } dd) drop(dd, z);
            _dragPages = null;
            Host?.RaisePageDragChanged();
        };
    }

    /// <summary>A tree row (page or section) as a drop target for pages and sections: the core's move with a place (ShellHost.TreeActions.DropPlan).</summary>
    private void DropTarget(Border row, TreeKind kind, string id)
    {
        if (!_canEdit || Host is null) return;
        (string, string?, int?)? Plan((TreeKind Kind, string Id, bool Favourite) d, ShellRules.Zone zone)
        {
            if (Host is null || !Left9Rules.MovesInTree(d.Favourite)) return null;
            if (d.Kind == TreeKind.Page && kind == TreeKind.Section) zone = ShellRules.Zone.Into;   // a page can only go into a section
            // several picked pages: not onto one of them; the index is among the pages that stay
            if (d.Kind == TreeKind.Page && _dragPages is { } several) return Host.Tree.DropPlanPages(several, kind, id, zone) is { } m ? ("", m.SectionId, m.Index) : null;
            return Host.Tree.DropPlan(d.Kind, d.Id, kind, id, zone) is { } p ? (p.NotebookId, p.ParentId, p.Index) : null;
        }
        DropOn(row, kind == TreeKind.Section, (d, z) => Plan(d, z) is not null, (d, z) =>
        {
            if (Plan(d, z) is not { } p) return;
            if (d.Kind == TreeKind.Page && _dragPages is { } several && p.Item2 is { } to)
            {
                Host!.Tree.DropPages(several, to, p.Item3);
                return;
            }
            Host!.Tree.Drop(d.Kind, d.Id, p.Item1, p.Item2, p.Item3);
        });
    }

    /// <summary>The Favourites as a drop target: a page dragged from the tree is pinned (before / after a favourite, or at the end on the heading); a favourite moves.</summary>
    private void FavouriteTarget(Border row, string? targetId)
    {
        DropOn(row, false, (d, _) => d.Kind == TreeKind.Page && d.Id != targetId, (d, z) =>
        {
            if (Host is not { } h) return;
            h.SetFavourites(Left9Rules.PlaceFavourite(h.Favourites(), d.Id, targetId, z == ShellRules.Zone.After));
            Rebuild();
        });
    }

    private static Grid Cols(params GridLength[] widths)
    {
        var g = new Grid();
        foreach (var w in widths) g.ColumnDefinitions.Add(new ColumnDefinition { Width = w });
        return g;
    }

    private static GridLength Px(double v) => new(v);
    private static readonly GridLength Auto = GridLength.Auto;
    private static readonly GridLength Star = new(1, GridUnitType.Star);

    // ---- Notes panel ------------------------------------------------------------------------------------------

    private Notebook? ShownNotebook() => _source.Notebooks.FirstOrDefault(n => n.Id == _source.CurrentNotebookId) ?? _source.Notebooks.FirstOrDefault();

    private UIElement BuildNotes()
    {
        var nb = ShownNotebook();
        if (nb is null) return NoNotebooks();
        _nb = nb;
        _canEdit = Host is not null && Host.Tree.CanEditNotebook(nb.Id);
        var root = new Grid();
        root.RowDefinitions.Add(new RowDefinition { Height = Auto });
        root.RowDefinitions.Add(new RowDefinition { Height = Star });

        // head: notebook picker + options
        var head = Cols(Star, Auto);
        head.Padding = new Thickness(8, 10, 8, 6);
        head.MinHeight = 52;
        var picker = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 36, Padding = new Thickness(8, 0, 8, 0), CornerRadius = new CornerRadius(8), HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch };
        ToolTipService.SetToolTip(picker, "Switch notebook");
        var pg = Cols(Auto, Star, Auto);
        pg.ColumnSpacing = 8;
        pg.Children.Add(new Border
        {
            Width = 22, Height = 22, CornerRadius = new CornerRadius(6), Background = Ui.Hex(nb.ColorHex), VerticalAlignment = VerticalAlignment.Center,
            Child = Ui.Text(nb.Initial, 12, new SolidColorBrush(Colors.White), 700).With(t => t.HorizontalAlignment = HorizontalAlignment.Center),
        });
        var name = Ui.Text(nb.Name, 14, B("Text"), 650, tracking: -0.005);
        name.HorizontalAlignment = HorizontalAlignment.Left;
        name.ClearValue(TextBlock.ForegroundProperty);
        name.Foreground = B("Text");
        Grid.SetColumn(name, 1);
        pg.Children.Add(name);
        var chev = new Icon("chevron-down", 14, B("TextMuted"));
        Grid.SetColumn(chev, 2);
        pg.Children.Add(chev);
        picker.Content = pg;
        // unified workspaces (docs/design/screens/unified-dropdown.png): every notebook you can open, under a header per workspace (a check on the open one, a lock on
        // the ones only you can open), owners/admins see the others greyed (names only), and "New notebook" at the bottom of each workspace's group
        picker.Click += (_, _) =>
        {
            if (Host is null) return;
            var items = new List<MenuEntry>();
            var groups = _source.NotebookGroups;
            foreach (var g in groups)
            {
                if (items.Count > 0) items.Add(MenuEntry.Sep());
                var wsId = g.Id;
                var folded = AppSettings.FoldedWorkspaces(AccountKey).Contains(wsId);
                items.Add(MenuEntry.Block((b, close) => WorkspaceHeader(b, WorkspaceIcons.Tile(_source, wsId, 20, b), g.Name, folded, DropTarget(wsId, close), () => { var f = AppSettings.FoldedWorkspaces(AccountKey); if (!f.Remove(wsId)) f.Add(wsId); AppSettings.SetFoldedWorkspaces(AccountKey, f); close(); picker.DispatcherQueue.TryEnqueue(() => OpenPicker(picker)); }), 30));
                if (folded) continue;
                foreach (var n in g.Notebooks)
                {
                    var id = n.Id;
                    var here = wsId == _source.CurrentWorkspaceId;
                    var manages = n.Role == GrantLevel.Manage && _source.Workspaces.Count > 1;
                    items.Add(new MenuEntry(n.Name, Click: () => { if (NotebookOpened is { } open) open(wsId, id); else { _source.OpenNotebook(wsId, id); Rebuild(); } }, TileColor: n.ColorHex, Check: id == nb.Id, Lock: n.OnlyMe, Id: "notebook-" + PopupMenu.Slug(n.Name),
                        DragId: (_source.CanEditTree && here) || manages ? id : null, DragWorkspace: wsId, DropOn: here ? (from, after) => Host?.Tree.DropNotebook(from, id, after) : null, Lead: WsRowLead));
                }
                foreach (var other in g.Others)
                {
                    var o = other;
                    items.Add(new MenuEntry(o.Name, Click: () => Host?.Tree.OtherNotebookInfo(o), TileColor: o.ColorHex, Lock: true, Hint: "not shared", Id: "other-notebook-" + PopupMenu.Slug(o.Name), Lead: WsRowLead));
                }
                if (_source.CanEditTree && g.Role != "viewer")
                    items.Add(new MenuEntry("New notebook", "book-plus", () => Host?.Tree.NewNotebook(wsId), Id: groups.Count > 1 ? "new-notebook-" + PopupMenu.Slug(g.Name) : "new-notebook", Lead: WsRowLead));
            }
            // the web's dropdown ends with "Manage workspaces…": Settings › Workspaces (the workspace list)
            if (items.Count > 0) items.Add(MenuEntry.Sep());
            items.Add(new MenuEntry("Manage workspaces…", "building-complex", () => Host?.OpenSettingsAt("workspaces"), Id: "menu-manage-workspaces"));
            PopupMenu.Show(Host.Overlay, items, picker, id: "menu-notebook-picker", width: 272);
        };
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(picker, "notebook-picker");
        // Rename in the notebook's menu: the box stands where the picker was (as the web)
        var nbKey = "nb:" + nb.Id;
        head.Children.Add(_renameKey == nbKey ? RenameBox(nbKey, TreeKind.Notebook, nb.Id, nb.Name) : picker);
        var more = Ui.IconButton("ellipsis", 15, 24, 24, "Notebook options");
        more.Margin = new Thickness(4, 0, 0, 0);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(more, "notebook-more");
        more.Click += (_, _) => Host?.Tree.NotebookMenu(more, nb, () => StartRename(nbKey, nb.Name));
        Grid.SetColumn(more, 1);
        head.Children.Add(more);
        root.Children.Add(head);

        // scroll area: SECTIONS
        var list = new StackPanel { Padding = new Thickness(8, 3, 8, 16) };
        list.KeyDown += TreeKeys;
        if (FavouritesGroup() is { } favs) list.Children.Add(favs);
        list.Children.Add(RecentGroup());
        list.Children.Add(GroupHeading(L10n.SidebarSections, _canEdit, () => Host?.Tree.NewSection(nb.Id, null)));
        foreach (var s in nb.Sections) AddSection(list, s, 0, null);
        if (nb.Sections.Count == 0) list.Children.Add(Ui.Text(L10n.SidebarNoSectionsYet, 12.5, B("TextMuted")).With(t => t.Margin = new Thickness(10, 6, 0, 0)));
        if (_source.SharedWithMe.Count > 0) list.Children.Add(SharedGroup());
        var sv =new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollMode = ScrollMode.Disabled, Content = list };
        Grid.SetRow(sv, 1);
        root.Children.Add(sv);
        return root;
    }

    private bool _recentOpen;
    /// <summary>The notebook dropdown: the workspace header sits at the menu's left edge and its rows indent this much under it (web: .nb-ws-body).</summary>
    internal const double WsRowLead = 16;

    private static void OpenPicker(Button picker)
    {
        if (Microsoft.UI.Xaml.Automation.Peers.FrameworkElementAutomationPeer.FromElement(picker)?.GetPattern(Microsoft.UI.Xaml.Automation.Peers.PatternInterface.Invoke)
            is Microsoft.UI.Xaml.Automation.Provider.IInvokeProvider p) p.Invoke();
    }

    /// <summary>Drag a notebook onto a workspace group in the dropdown to move it there (the keyboard way is "Move to workspace…" in the notebook menu). The group lights up only
    /// when the drop is allowed (you Manage the notebook, another workspace, member or above there); a drop opens the same dry run and confirm step, never a move on its own.</summary>
    private Action<Button> DropTarget(string wsId, Action close) => btn =>
    {
        var move = global::Windows.ApplicationModel.DataTransfer.DataPackageOperation.Move;
        bool Allowed() => PopupMenu.DraggedNotebook is { } d && _source.NotebookGroups.SelectMany(g => g.Notebooks).FirstOrDefault(n => n.Id == d.Id) is { } nb
            && NotebookMoveRules.CanDrop(nb.Role == GrantLevel.Manage, d.Workspace, wsId, _source.Workspaces);
        void Clear() { btn.BorderThickness = new Thickness(0); btn.Background = null; }
        btn.AllowDrop = true;
        btn.DragOver += (_, e) =>
        {
            if (!Allowed()) { e.AcceptedOperation = global::Windows.ApplicationModel.DataTransfer.DataPackageOperation.None; PopupMenu.Lit.Clear(); return; }
            e.AcceptedOperation = move; e.DragUIOverride.IsCaptionVisible = false;
            // remembered, so a drag that ends over the header (Esc, a refused drop) puts it out too: only the dragged row hears of that
            PopupMenu.Lit.Show(btn, Clear);
            btn.BorderBrush = ThemeBrushes.Get("Accent", btn); btn.BorderThickness = new Thickness(2);
            e.Handled = true;
        };
        btn.DragLeave += (_, _) => { PopupMenu.Lit.Leave(btn); Clear(); };
        btn.Drop += (_, e) =>
        {
            var d = PopupMenu.DraggedNotebook; var ok = Allowed(); PopupMenu.EndDrag(); Clear(); e.Handled = true;
            if (!ok || d is null || Host is null) return;
            var nb = _source.NotebookGroups.SelectMany(g => g.Notebooks).First(n => n.Id == d.Value.Id);
            close();
            MoveNotebookDialog.Show(Host, nb.Id, nb.Name, wsId);
        };
    };

    /// <summary>A workspace's header in the notebook dropdown: its initial on a tile, the name in small caps and a fold chevron.</summary>
    private static UIElement WorkspaceHeader(Func<string, Brush> b, UIElement tile, string name, bool folded, Action<Button>? dropTarget, Action toggle)
    {
        var g = new Grid { ColumnSpacing = 8, Padding = new Thickness(10, 0, 10, 0) };
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        g.Children.Add(tile);
        var t = Ui.Text(name.ToUpperInvariant(), 11.5, b("TextMuted"), 600, tracking: 0.04);
        t.VerticalAlignment = VerticalAlignment.Center;
        Grid.SetColumn(t, 1); g.Children.Add(t);
        var chev = new Icon(folded ? "chevron-right" : "chevron-down", 12, b("TextMuted")) { VerticalAlignment = VerticalAlignment.Center };
        Grid.SetColumn(chev, 2); g.Children.Add(chev);
        var btn = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 28, Padding = new Thickness(0), HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch, Content = g, Margin = new Thickness(0, 1, 0, 1), CornerRadius = new CornerRadius(6) };
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(btn, "ws-header-" + PopupMenu.Slug(name));
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(btn, name + (folded ? " (folded)" : ""));
        btn.Click += (_, _) => toggle();
        dropTarget?.Invoke(btn);
        return btn;
    }

    /// <summary>FAVOURITES (LOOK 4.3): the pinned pages, first: one list on this device, with the pages of every workspace (one of another workspace opens there). With none, the group is there only while a page is dragged, as a place to drop it
    /// (the web's NotesPanel). Pinning is also in the page menu ("Add to favourites").</summary>
    private UIElement? FavouritesGroup()
    {
        if (Host is null) return null;
        var all = new Dictionary<string, PageSummary>();
        void Walk(Section s) { foreach (var p in s.Pages) all[p.Id] = p; foreach (var c in s.Children) Walk(c); }
        foreach (var n in _source.Notebooks) foreach (var s in n.Sections) Walk(s);
        var pinned = Host.Favourites();
        foreach (var id in pinned) if (!all.ContainsKey(id) && _source.PageElsewhere(id) is { } other) all[id] = other;
        var ids = Left9Rules.LiveFavourites(pinned, new HashSet<string>(all.Keys));
        var box = new StackPanel { Margin = new Thickness(0, 0, 0, 12) };
        var head = GroupHeading(L10n.SidebarFavourites, false);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(head, "sidebar-favourites");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(head, L10n.SidebarFavourites);
        // the heading is a drop target (a Border round it: pinned at the end)
        var headRow = new Border { Background = new SolidColorBrush(Colors.Transparent), CornerRadius = new CornerRadius(6), Child = head };
        FavouriteTarget(headRow, null);
        box.Children.Add(headRow);
        foreach (var id in ids) box.Children.Add(PageRow(all[id], -1, "fav-row-"));
        if (ids.Count > 0) return box;

        // nothing pinned: the heading and the hint are one drop target, hidden until a page is dragged
        var hint = Ui.Text(L10n.SidebarDropToPin, 12.5, B("TextMuted"));
        hint.Margin = new Thickness(10, 4, 10, 4);
        hint.TextWrapping = TextWrapping.Wrap;
        hint.TextTrimming = TextTrimming.None;
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(hint, "sidebar-favourites-hint");
        box.Children.Add(hint);
        var target = new Border { Background = new SolidColorBrush(Colors.Transparent), CornerRadius = new CornerRadius(6), Child = box };
        FavouriteTarget(target, null);
        _pinHint = target;
        ShowPinHint();   // a redraw in the middle of a drag keeps it
        return target;
    }

    /// <summary>RECENT (LOOK 4.3): a folded group with a clock, up to 5 of the pages last opened on this device when opened (of any workspace, like the favourites).</summary>
    private UIElement RecentGroup()
    {
        var box = new StackPanel { Margin = new Thickness(0, 0, 0, 12) };
        var g = Cols(Px(12), Star, Px(12));
        g.ColumnSpacing = 6;
        g.Children.Add(new Icon("clock", 12, B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center });
        var t = Ui.Text("RECENT", 11.5, B("TextMuted"), 600, tracking: 0.04);
        Grid.SetColumn(t, 1);
        g.Children.Add(t);
        var chev = new Icon(_recentOpen ? "chevron-down" : "chevron-right", 12, B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center };
        Grid.SetColumn(chev, 2);
        g.Children.Add(chev);
        var btn = new Button
        {
            Style = Ui.Style("GhostButtonStyle"), Height = 22, Padding = new Thickness(6, 0, 6, 0), CornerRadius = new CornerRadius(4), HorizontalAlignment = HorizontalAlignment.Left, Content = g,
        };
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(btn, "sidebar-recent");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(btn, "Recent");
        btn.Click += (_, _) => { _recentOpen = !_recentOpen; Rebuild(); };
        box.Children.Add(new Grid { MinHeight = 26, Children = { btn } });
        if (_recentOpen)
        {
            // as the web's NotesPanel: not the open page, not a favourite (that group lists it already), at most 5
            var favs = new HashSet<string>(Host?.Favourites() ?? new List<string>());
            var all = new Dictionary<string, PageSummary>();
            void Walk(Section s) { foreach (var p in s.Pages) all[p.Id] = p; foreach (var c in s.Children) Walk(c); }
            foreach (var n in _source.Notebooks) foreach (var s in n.Sections) Walk(s);
            PageSummary? Find(string pageId) => all.TryGetValue(pageId, out var found) ? found : _source.PageElsewhere(pageId);
            foreach (var recent in Left9Rules.RecentRows(AppSettings.RecentPages(), favs, SelectedPageId, x => Find(x) is not null))
                box.Children.Add(PageRow(Find(recent)!, -1, "recent-row-"));
        }
        return box;
    }

    /// <summary>No notebook to show: still loading, a load error, or an empty workspace (LOOK 4.14).</summary>
    private UIElement NoNotebooks()
    {
        var root = new StackPanel { Padding = new Thickness(18, 20, 18, 16), Spacing = 6 };
        if (_source.LoadError is { } err)
        {
            root.Children.Add(Ui.Text("Couldn't load", 14, B("Text"), 650));
            root.Children.Add(Ui.Text(err, 12.5, B("Danger")).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; }));
        }
        else if (_source.Loading) root.Children.Add(Ui.Text("Loading…", 12.5, B("TextMuted")));
        else
        {
            root.Children.Add(Ui.Text("Notebooks", 14, B("Text"), 650));
            root.Children.Add(Ui.Text("No notebooks yet. Create one in the web app.", 12.5, B("TextMuted")).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; }));
        }
        return root;
    }

    private UIElement GroupHeading(string text, bool plus, Action? onPlus = null)
    {
        var g = Cols(Star, Auto);
        g.MinHeight = 26;
        g.Margin = new Thickness(0, 0, 0, 2);
        var label = Ui.Text(text.ToUpperInvariant(), 11.5, B("TextMuted"), 600, tracking: 0.04);
        label.Margin = new Thickness(10, 0, 0, 0);
        g.Children.Add(label);
        if (plus)
        {
            var b = Ui.IconButton("plus", 15, 24, 24, "New section");
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(b, "new-section");
            b.Click += (_, _) => onPlus?.Invoke();
            Grid.SetColumn(b, 1);
            b.Margin = new Thickness(0, 0, 0, 0);
            g.Children.Add(b);
        }
        return g;
    }

    /// <summary>The page a click on the section opens (the web's sectionTarget): the page last open in it, else its first page; null when it has none.</summary>
    private static string? SectionTarget(Section s) =>
        AppSettings.SectionPage(s.Id) is { } last && s.Pages.Any(p => p.Id == last) ? last : s.Pages.FirstOrDefault()?.Id;

    /// <summary>A click on a section row (not its chevron): it becomes the open section and its last page opens; an empty one unfolds to show its "New page" row
    /// (in the split layout the pages panel shows it empty).</summary>
    private void OpenSection(Section s)
    {
        SectionOpened?.Invoke(s.Id);
        if (SectionTarget(s) is { } page) { PageSelected?.Invoke(page); return; }
        if (!SplitPages && IsCollapsed(s.Id)) { SetCollapsed(s.Id, false); Rebuild(); }
    }

    /// <summary>The open section in the split layout: the one the shell says, else the open page's.</summary>
    private string? OpenSection() => OpenSectionId ?? (SelectedPageId is { } p ? Left9Rules.SectionOfPage(_source.Notebooks, p) : null);

    private void AddSection(Panel parent, Section s, int depth, TreeRow? parentRow)
    {
        var split = SplitPages;
        var selectedHere = split ? s.Id == OpenSection() : s.Pages.Any(p => p.Id == SelectedPageId);
        var hasChildren = s.Children.Count > 0 || (!split && (s.Pages.Count > 0 || _canEdit));
        var open = hasChildren && !IsCollapsed(s.Id);
        var g = Cols(Px(14), Px(4), Star, Auto);
        g.ColumnSpacing = 6;
        var canEdit = _canEdit && Host is not null;
        // the chevron alone folds (the row opens the section); a section with nothing under it has none
        var chevron = new Border { Background = new SolidColorBrush(Colors.Transparent), Width = 18, Margin = new Thickness(-2, 0, -2, 0), VerticalAlignment = VerticalAlignment.Stretch };
        if (hasChildren)
        {
            chevron.Child = new Icon(open ? "chevron-down" : "chevron-right", 13, B("TextMuted")) { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
            ToolTipService.SetToolTip(chevron, open ? "Fold" : "Unfold");
            chevron.Tapped += (_, e) => { e.Handled = true; SetCollapsed(s.Id, open); Rebuild(); };
        }
        g.Children.Add(chevron);
        var tab = new Border { Width = 4, Height = 14, CornerRadius = new CornerRadius(2), Background = Ui.Hex(s.ColorHex), VerticalAlignment = VerticalAlignment.Center };
        Grid.SetColumn(tab, 1);
        g.Children.Add(tab);
        var secKey = "sec:" + s.Id;
        var renaming = canEdit && _renameKey == secKey;
        FrameworkElement nameTb = renaming ? RenameBox(secKey, TreeKind.Section, s.Id, s.Name) : Ui.Text(s.Name, 14, selectedHere ? B("Accent") : B("Text2"), selectedHere ? 600 : 400);
        Grid.SetColumn(nameTb, 2);
        g.Children.Add(nameTb);
        var row = Row(30, 6, selectedHere, () => OpenSection(s), g, new Thickness(6 + 14 * depth, 0, 4, 0));
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(row, "section-row-" + s.Id);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(row, s.Name);
        if (canEdit)
        {
            if (!renaming) Draggable(row, TreeKind.Section, s.Id);
            DropTarget(row, TreeKind.Section, s.Id);
            // hover actions: "+" New page, "..." Section options (always there for the UI tests, drawn on hover)
            var actions = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 0, Opacity = 0 };
            var add = Ui.IconButton("plus", 15, 24, 24, L10n.SidebarNewPage);
            var more = Ui.IconButton("ellipsis", 15, 24, 24, L10n.SidebarSectionOptions);
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(add, "section-add-" + s.Id);
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(more, "section-more-" + s.Id);
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(more, L10n.SidebarSectionOptions + ": " + s.Name);
            add.Tapped += (_, e) => e.Handled = true; more.Tapped += (_, e) => e.Handled = true;
            add.Click += (_, _) => Host!.Tree.NewPage(s.Id);
            void RenameHere() => StartRename(secKey, s.Name);
            more.Click += (_, _) => Host!.Tree.SectionMenu(more, _nb, s, rename: RenameHere);
            actions.Children.Add(add); actions.Children.Add(more);
            Grid.SetColumn(actions, 3);
            g.Children.Add(actions);
            row.PointerEntered += (_, _) => actions.Opacity = 1;
            row.PointerExited += (_, _) => actions.Opacity = 0;
            row.RightTapped += (_, e) => { e.Handled = true; Host!.Tree.SectionMenu(null, _nb, s, e.GetPosition(null), RenameHere); };
        }
        var focus = Focusable(row, "sec:" + s.Id, () => OpenSection(s), s.Name, parentRow, s.Id, hasChildren ? open : null);
        parent.Children.Add(focus);

        if (!open) return;
        var kids = new StackPanel
        {
            Margin = new Thickness(18, 0, 0, 0), Padding = new Thickness(4, 0, 0, 0),
            BorderBrush = B("Border"), BorderThickness = new Thickness(1, 0, 0, 0),
        };
        foreach (var c in s.Children) AddSection(kids, c, depth + 1, focus);
        if (!split)
        {
            foreach (var p in s.Pages) kids.Children.Add(PageRow(p, depth, parent: focus));
            if (s.Pages.Count == 0 && s.Children.Count == 0 && canEdit)
            {
                var g2 = Cols(Px(14), Star);
                g2.ColumnSpacing = 6;
                g2.Children.Add(new Icon("plus", 14, B("TextMuted")));
                var t = Ui.Text(L10n.SidebarNewPage, 14, B("Text2"));
                Grid.SetColumn(t, 1);
                g2.Children.Add(t);
                var emptyRow = Row(28, 6, false, () => Host!.Tree.NewPage(s.Id), g2, new Thickness(6 + 14 * (depth + 1) + 20, 0, 6, 0));
                Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(emptyRow, "new-page-" + s.Id);
                kids.Children.Add(Focusable(emptyRow, "new:" + s.Id, () => Host!.Tree.NewPage(s.Id), L10n.SidebarNewPage, focus));
            }
        }
        if (kids.Children.Count > 0) parent.Children.Add(kids);
    }

    /// <summary>A page's icon in the tree: its emoji, or the plain page glyph.</summary>
    private UIElement PageGlyph(string? emoji, bool selected)
    {
        if (string.IsNullOrEmpty(emoji)) return new Icon("file-text", 14, selected ? B("Text2") : B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center };
        return new TextBlock { Text = emoji, FontSize = 13, FontFamily = new FontFamily("Segoe UI Emoji"), VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Center };
    }

    private bool _sharedClosed;

    /// <summary>SHARED WITH ME (the web's SharedWithMe, Apple's SharedWithMeGroup): pages other people shared one by one, from any workspace, each with an x
    /// that removes it from the list.</summary>
    private UIElement SharedGroup()
    {
        var box = new StackPanel { Margin = new Thickness(0, 10, 0, 0) };
        var g = Cols(Px(12), Star, Px(12));
        g.ColumnSpacing = 6;
        g.Children.Add(new Icon("users", 12, B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center });
        var t = Ui.Text("SHARED WITH ME", 11.5, B("TextMuted"), 600, tracking: 0.04);
        Grid.SetColumn(t, 1);
        g.Children.Add(t);
        var chev = new Icon(_sharedClosed ? "chevron-right" : "chevron-down", 12, B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center };
        Grid.SetColumn(chev, 2);
        g.Children.Add(chev);
        var btn = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 22, Padding = new Thickness(6, 0, 6, 0), CornerRadius = new CornerRadius(4), HorizontalAlignment = HorizontalAlignment.Left, Content = g };
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(btn, "sidebar-shared");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(btn, "Shared with me");
        btn.Click += (_, _) => { _sharedClosed = !_sharedClosed; Rebuild(); };
        box.Children.Add(new Grid { MinHeight = 26, Children = { btn } });
        if (_sharedClosed) return box;
        foreach (var e in _source.SharedWithMe)
        {
            var entry = e;
            var selected = entry.Id == SelectedPageId;
            var row = Cols(Px(14), Star, Auto, Auto);
            row.ColumnSpacing = 6;
            row.Children.Add(PageGlyph(entry.Icon, selected));
            var title = Ui.Text(entry.Title.Length == 0 ? "Untitled" : entry.Title, 14, selected ? B("Accent") : B("Text2"), selected ? 500 : 400);
            Grid.SetColumn(title, 1);
            row.Children.Add(title);
            var ws = Ui.Text(entry.WorkspaceName, 11.5, B("TextMuted"));
            Grid.SetColumn(ws, 2);
            row.Children.Add(ws);
            var x = Ui.IconButton("x", 13, 22, 22, "Remove from Shared with me");
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(x, "shared-remove-" + entry.Id);
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(x, "Remove from Shared with me: " + entry.Title);
            x.Tapped += (_, ev) => ev.Handled = true;
            x.Click += async (_, _) =>
            {
                var err = await _source.LeaveShare(entry.Id);
                if (err is not null) Host?.Toast(err, true);
            };
            Grid.SetColumn(x, 3);
            row.Children.Add(x);
            var r = Row(28, 6, selected, () => PageSelected?.Invoke(entry.Id), row, new Thickness(6 + 14 + 20, 0, 4, 0));
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(r, "shared-row-" + entry.Id);
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(r, entry.Title);
            box.Children.Add(Focusable(r, "shared:" + entry.Id, () => PageSelected?.Invoke(entry.Id), entry.Title.Length == 0 ? "Untitled" : entry.Title));
        }
        return box;
    }

    /// <summary>A page row: in a section of the tree (by <paramref name="depth"/>), in Favourites / Recent (-1), or in the pages panel (<paramref name="lead"/>: its
    /// left padding). Everyone gets the "⋯" (a viewer's menu has only what they may do); drags and drops are for editors, favourites' for everyone.</summary>
    private TreeRow PageRow(PageSummary p, int depth, string idPrefix = "page-row-", TreeRow? parent = null, double? lead = null, bool draggable = true)
    {
        var selected = p.Id == SelectedPageId;
        var fav = idPrefix == "fav-row-";
        // Ctrl-click and Shift-click pick several pages (editors, in the page list: not the Favourites or Recent rows)
        var picks = _canEdit && Host is not null && idPrefix == "page-row-";
        var picked = picks && Host!.PageSel.Has(p.Id);
        var g = Cols(Px(14), Star, Auto, Auto);
        g.ColumnSpacing = 6;
        g.Children.Add(PageGlyph(p.Emoji, selected));
        var rowKey = idPrefix + p.Id;
        var title = p.Title == "Untitled" ? "" : p.Title;   // an untitled page starts with an empty box
        var renaming = Host is not null && _renameKey == rowKey;
        FrameworkElement t = renaming ? RenameBox(rowKey, TreeKind.Page, p.Id, title) : Ui.Text(p.Title, 14, selected ? B("Accent") : B("Text2"), selected ? 500 : 400);
        Grid.SetColumn(t, 1);
        g.Children.Add(t);
        if (p.Locked)
        {
            var lk = new Icon("lock", 12, B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center };
            Grid.SetColumn(lk, 2);
            g.Children.Add(lk);
        }
        else if (p.OpenTasks > 0)
        {
            var c = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 3, Opacity = 0.8, VerticalAlignment = VerticalAlignment.Center };
            c.Children.Add(new Icon("circle-check", 11, B("TextMuted")));
            c.Children.Add(Ui.Text(p.OpenTasks.ToString(), 11, B("TextMuted")));
            Grid.SetColumn(c, 2);
            g.Children.Add(c);
        }
        var row = Row(28, 6, selected, () => { if (!picks || !PickPage(p.Id, idPrefix + p.Id)) PageSelected?.Invoke(p.Id); }, g, new Thickness(lead ?? 6 + 14 * (depth + 1) + 20, 0, 4, 0), picked);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(row, idPrefix + p.Id);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(row, p.Title);
        if (picked) Microsoft.UI.Xaml.Automation.AutomationProperties.SetItemStatus(row, "selected");
        if (Host is not null)
        {
            if (fav) { if (!renaming) Draggable(row, TreeKind.Page, p.Id, favourite: true); FavouriteTarget(row, p.Id); }
            else if (_canEdit && draggable && idPrefix != "recent-row-") { if (!renaming) Draggable(row, TreeKind.Page, p.Id); DropTarget(row, TreeKind.Page, p.Id); }
            var more = Ui.IconButton("ellipsis", 15, 24, 24, L10n.SidebarPageOptions);
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(more, (fav ? "fav-more-" : idPrefix == "recent-row-" ? "recent-more-" : "page-more-") + p.Id);
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(more, L10n.SidebarPageOptions + ": " + p.Title);
            more.Opacity = selected ? 1 : 0;
            more.Tapped += (_, e) => e.Handled = true;
            void RenameHere() => StartRename(rowKey, title);
            more.Click += (_, _) => Host!.Tree.PageMenu(more, p, rename: RenameHere);
            Grid.SetColumn(more, 3);
            g.Children.Add(more);
            row.PointerEntered += (_, _) => more.Opacity = 1;
            row.PointerExited += (_, _) => more.Opacity = selected ? 1 : 0;
            row.RightTapped += (_, e) => { e.Handled = true; Host!.Tree.PageMenu(null, p, e.GetPosition(null), rename: RenameHere); };
        }
        return Focusable(row, idPrefix + p.Id, () => { Host?.ClearPageSel(); PageSelected?.Invoke(p.Id); }, p.Title.Length == 0 ? "Untitled" : p.Title, parent);
    }

    /// <summary>A click on a page row of the page list (the web's selectPageClick): with Ctrl it adds or removes the page, with Shift it picks the range from the
    /// anchor (the rows of this list, top to bottom); the row takes the keyboard, so Escape ends it. A plain click ends the picking and is not handled here.</summary>
    private bool PickPage(string id, string rowKey)
    {
        if (Host is not { } h) return false;
        static bool Down(VirtualKey k) => Microsoft.UI.Input.InputKeyboardSource.GetKeyStateForCurrentThread(k).HasFlag(global::Windows.UI.Core.CoreVirtualKeyStates.Down);
        bool ctrl = Down(VirtualKey.Control), shift = Down(VirtualKey.Shift);
        if (!ctrl && !shift) { h.ClearPageSel(); return false; }
        var visible = _rows.Where(r => r.Key.StartsWith("page-row-", StringComparison.Ordinal)).Select(r => r.Key["page-row-".Length..]).ToList();
        _focusKey = rowKey;
        h.SetPageSel(shift ? PageSelectRules.Range(h.PageSel, id, SelectedPageId, visible) : PageSelectRules.Toggle(h.PageSel, id, SelectedPageId));
        FocusRow(rowKey);
        return true;
    }

    // ---- the pages panel (the web's NotesPanel PagesPanel, Apple's PagesPanel) ----------------------------------------------------------------------

    /// <summary>The second panel: the open section's name with its sort menu and New page, its pages, then each subsection that has pages under a header of its own
    /// (fold it with the chevron, open it with its name).</summary>
    private UIElement BuildPagesPanel()
    {
        var nb = ShownNotebook();
        _nb = nb;
        _canEdit = nb is not null && Host is not null && Host.Tree.CanEditNotebook(nb.Id);
        Section? Find(IEnumerable<Section> list, string id) { foreach (var s in list) { if (s.Id == id) return s; if (Find(s.Children, id) is { } c) return c; } return null; }
        var sec = nb is null ? null : (OpenSection() is { } open ? Find(nb.Sections, open) : null) ?? nb.Sections.FirstOrDefault();
        var root = new Grid();
        root.RowDefinitions.Add(new RowDefinition { Height = Auto });
        root.RowDefinitions.Add(new RowDefinition { Height = Star });
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(root, "pages-panel");

        var head = Cols(Auto, Star, Auto, Auto);
        head.ColumnSpacing = 8;
        head.Padding = new Thickness(12, 10, 8, 6);
        head.MinHeight = 52;
        if (sec is not null) head.Children.Add(new Border { Width = 4, Height = 14, CornerRadius = new CornerRadius(2), Background = Ui.Hex(sec.ColorHex), VerticalAlignment = VerticalAlignment.Center });
        var title = Ui.Text(sec?.Name ?? "Pages", 14, B("Text"), 650);
        title.VerticalAlignment = VerticalAlignment.Center;
        Grid.SetColumn(title, 1);
        head.Children.Add(title);
        var sort = AppSettings.PageSort;
        if (sec is not null && Host is not null)
        {
            var sortBtn = Ui.IconButton("arrow-down-up", 15, 24, 24, L10n.SidebarSortPages);
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(sortBtn, "pages-sort");
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(sortBtn, L10n.SidebarSortPages);
            sortBtn.Click += (_, _) =>
            {
                MenuEntry Pick(string key, string label) => new(label, Click: () => { AppSettings.PageSort = key; Rebuild(); }, Check: AppSettings.PageSort == key, Id: "pages-sort-" + key);
                PopupMenu.Show(Host.Overlay, new[] { Pick("manual", L10n.SidebarSortManual), Pick("title", L10n.SidebarSortTitle), Pick("updated", L10n.SidebarSortEdited) }, sortBtn, endAlign: true, id: "menu-pages-sort", width: 200);
            };
            Grid.SetColumn(sortBtn, 2);
            head.Children.Add(sortBtn);
            if (_canEdit)
            {
                var add = Ui.IconButton("file-plus", 15, 24, 24, L10n.SidebarNewPage);
                Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(add, "pages-new-page");
                var sid = sec.Id;
                add.Click += (_, _) => Host!.Tree.NewPage(sid);
                Grid.SetColumn(add, 3);
                head.Children.Add(add);
            }
        }
        root.Children.Add(head);

        var list = new StackPanel { Padding = new Thickness(8, 0, 8, 16) };
        list.KeyDown += TreeKeys;
        if (sec is not null)
        {
            var recent = sort == "updated" ? _source.RecentPages(1000).Select(r => r.Page.Id).ToList() : new List<string>();
            foreach (var p in Left9Rules.SortPages(sec.Pages, sort, recent)) list.Children.Add(PageRow(p, -1, lead: 10, draggable: sort == "manual"));
            // Only the section's own pages: its subsections are in the section tree, not repeated here (as in OneNote).
            if (sec.Pages.Count == 0)
            {
                var empty = new StackPanel { Spacing = 10, Padding = new Thickness(6, 8, 6, 0) };
                empty.Children.Add(Ui.Text(L10n.SidebarNoPagesYet, 12.5, B("TextMuted")).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; }));
                if (_canEdit && Host is not null)
                {
                    var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
                    sp.Children.Add(new Icon("plus", 14, B("Text")) { VerticalAlignment = VerticalAlignment.Center });
                    sp.Children.Add(Ui.Text(L10n.SidebarNewPage, 13, B("Text"), 500));
                    var nbtn = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 28, Padding = new Thickness(10, 0, 10, 0), CornerRadius = new CornerRadius(7), BorderBrush = B("Border"), BorderThickness = new Thickness(1), Content = sp };
                    Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(nbtn, "pages-empty-new-page");
                    Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(nbtn, L10n.SidebarNewPage);
                    var sid = sec.Id;
                    nbtn.Click += (_, _) => Host!.Tree.NewPage(sid);
                    empty.Children.Add(nbtn);
                }
                list.Children.Add(empty);
            }
        }
        var sv = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollMode = ScrollMode.Disabled, Content = list };
        Grid.SetRow(sv, 1);
        root.Children.Add(sv);
        return root;
    }

    // ---- Tasks panel ------------------------------------------------------------------------------------------

    private UIElement BuildTasks()
    {
        var counts = _source.GetTaskCounts();
        var root = new StackPanel { Padding = new Thickness(8, 0, 8, 16) };
        var title = Ui.Text("Tasks", 15, B("Text"), 650);
        title.Margin = new Thickness(8, 18, 0, 12);
        title.Height = 24;
        root.Children.Add(title);

        // + Add task   [Q]
        var add = Cols(Px(16), Star, Auto);
        add.ColumnSpacing = 10;
        add.Children.Add(new Icon("plus", 16, B("Accent")));
        var at = Ui.Text("Add task", 14, B("Accent"), 500);
        Grid.SetColumn(at, 1);
        add.Children.Add(at);
        var kbd = new Border
        {
            MinWidth = 18, Height = 18, Padding = new Thickness(4, 0, 4, 0), CornerRadius = new CornerRadius(4), Background = B("Bg"),
            BorderBrush = B("Border"), BorderThickness = new Thickness(1, 1, 1, 2), VerticalAlignment = VerticalAlignment.Center,
            Child = Ui.Text("Q", 11, B("TextMuted"), 500).With(t => { t.HorizontalAlignment = HorizontalAlignment.Center; t.FontFamily = Ui.Font; }),
        };
        Grid.SetColumn(kbd, 2);
        add.Children.Add(kbd);
        var addRow = Row(32, 7, false, () => Host?.OpenQuickAdd(null), add, new Thickness(10, 0, 10, 0));
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(addRow, "sidebar-add-task");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(addRow, "Add task");
        root.Children.Add(addRow);
        root.Children.Add(new Border { Height = 14 });

        root.Children.Add(TaskItemRow("sun", "Today", TaskViewKind.Today, counts.Today, counts.TodayOverdue));
        root.Children.Add(TaskItemRow("inbox", "My Tasks", TaskViewKind.MyTasks, counts.MyTasks, false));
        root.Children.Add(TaskItemRow("calendar-range", "Upcoming", TaskViewKind.Upcoming, counts.Upcoming, false));
        root.Children.Add(TaskItemRow("list-checks", "All tasks", TaskViewKind.All, 0, false));
        root.Children.Add(TaskItemRow("users", "Team", TaskViewKind.Team, 0, false));

        var views = Ui.Text(Notivelo.Windows.Text.L10n.TasksViewsMine.ToUpperInvariant(), 11.5, B("TextMuted"), 600, tracking: 0.04);
        views.Margin = new Thickness(10, 22, 0, 6);
        root.Children.Add(views);
        _source.LoadSavedViews();
        // tasks across workspaces: "My views" (always), then "Shared in X" for each workspace in the Tasks filter that has shared views
        var sections = TasksAcrossRules.Sections(_source.SavedViews, _source.TaskWorkspaceFilter, _source.Workspaces, _source.UserId);
        var list = sections.SelectMany(x => x.Views).ToList();
        var shown = TaskView != TaskViewKind.All ? Host?.TasksShownView() : Host?.TasksState() is { } st ? SavedViewRules.Matching(list, st) : null;
        foreach (var sec in sections)
        {
            if (sec.WorkspaceId is not null)
            {
                var head = Ui.Text(Notivelo.Windows.Text.L10n.TasksViewsSharedIn(sec.WorkspaceName), 12, B("TextMuted"), 600);
                head.Margin = new Thickness(10, 12, 0, 4);
                Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(head, "sidebar-views-shared-" + sec.WorkspaceId);
                Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(head, Notivelo.Windows.Text.L10n.TasksViewsSharedIn(sec.WorkspaceName));
                root.Children.Add(head);
            }
            foreach (var v in sec.Views) root.Children.Add(SavedViewRow(v, shown?.Id == v.Id));
        }
        var nv = Cols(Px(16), Star);
        nv.ColumnSpacing = 10;
        nv.Children.Add(new Icon("plus", 15, B("TextMuted")));
        var nt = Ui.Text("New view", 14, B("Text2"), 500);
        Grid.SetColumn(nt, 1);
        nv.Children.Add(nt);
        // a Button over the row carries the id (a Border has no UI Automation peer)
        var newBtn = new Button { Style = Ui.Style("GhostButtonStyle"), HorizontalAlignment = HorizontalAlignment.Stretch, VerticalAlignment = VerticalAlignment.Stretch, Opacity = 0, Content = new Border() };
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(newBtn, "sidebar-new-view");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(newBtn, "New view");
        newBtn.Click += (_, _) => Host?.NewTasksView();
        Grid.SetColumnSpan(newBtn, 2);
        nv.Children.Add(newBtn);
        root.Children.Add(Row(32, 7, false, null, nv, new Thickness(10, 0, 10, 0)));
        return new ScrollViewer { Content = root, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
    }

    /// <summary>A saved view of the Tasks panel (the web's SavedViews list, Apple's sidebar rows): its name opens it on the view it was made from, "…" has rename, update, share and delete.</summary>
    private UIElement SavedViewRow(SavedView v, bool selected)
    {
        var g = Cols(Px(16), Star, Auto);
        g.ColumnSpacing = 10;
        g.Children.Add(new Icon(v.Shared ? "users-round" : v.Calendar ? "calendar-days" : "bookmark", 15, selected ? B("Accent") : B("Text2")) { VerticalAlignment = VerticalAlignment.Center });
        var name = Ui.Text(v.Name, 14, selected ? B("Accent") : B("Text2"), 500);
        Grid.SetColumn(name, 1);
        g.Children.Add(name);
        // the row's own button (under the "…"): a click on the name opens the view, and it carries the id for the UI tests
        var open = new Button { Style = Ui.Style("GhostButtonStyle"), HorizontalAlignment = HorizontalAlignment.Stretch, VerticalAlignment = VerticalAlignment.Stretch, Opacity = 0, Content = new Border() };
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(open, "sidebar-view-" + v.Id);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(open, v.Name);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetItemStatus(open, selected ? "selected=1" : "selected=0");
        open.Click += (_, _) => Host?.OpenSavedView(v);
        Grid.SetColumnSpan(open, 3);
        g.Children.Add(open);
        var more = Ui.IconButton("ellipsis", 15, 24, 24, "View options");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(more, "sidebar-view-more-" + v.Id);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(more, "View options: " + v.Name);
        more.Click += (_, _) => { if (Host is not null) SavedViewsUi.RowMenu(Host, more, v, TaskView == TaskViewKind.All || TaskView == SavedViewRules.BaseOf(v.QueryJson) ? Host.TasksState() : null, TaskView); };
        Grid.SetColumn(more, 2);
        g.Children.Add(more);
        var row = Row(32, 7, selected, null, g, new Thickness(10, 0, 4, 0));
        row.Margin = new Thickness(0, 0, 0, 1);
        return row;
    }

    private UIElement TaskItemRow(string icon, string label, TaskViewKind kind, int count, bool danger)
    {
        var selected = TaskView == kind;
        var g = Cols(Px(16), Star, Auto);
        g.ColumnSpacing = 10;
        g.Children.Add(new Icon(icon, 16, selected ? B("Accent") : B("Text2")));
        var t = Ui.Text(label, 14, selected ? B("Accent") : B("Text2"), 500);
        Grid.SetColumn(t, 1);
        g.Children.Add(t);
        if (count > 0)
        {
            var badge = new Border
            {
                Height = 18, MinWidth = 18, Padding = new Thickness(6, 0, 6, 0), CornerRadius = new CornerRadius(9),
                Background = danger ? B("DangerSoft") : B("BgHover"), VerticalAlignment = VerticalAlignment.Center,
                Child = Ui.Text(count.ToString(), 10.5, danger ? B("Danger") : B("Text2"), 600).With(x => x.HorizontalAlignment = HorizontalAlignment.Center),
            };
            Grid.SetColumn(badge, 2);
            g.Children.Add(badge);
        }
        var row = Row(32, 7, selected, () => TaskViewSelected?.Invoke(kind), g, new Thickness(10, 0, 10, 0));
        row.Margin = new Thickness(0, 0, 0, 1);
        return row;
    }

    private DateOnly _mini = new(DateTime.Now.Year, DateTime.Now.Month, 1);

    /// <summary>Calendar panel (LOOK 4.3): "Calendar" title and a mini month: Monday-first, today accent-solid, a dot under days that have open tasks.</summary>
    private UIElement BuildCalendar()
    {
        var root = new StackPanel { Padding = new Thickness(8, 0, 8, 16) };
        var title = Ui.Text("Calendar", 15, B("Text"), 650);
        title.Margin = new Thickness(8, 18, 0, 12);
        title.Height = 24;
        root.Children.Add(title);

        var today = DateOnly.FromDateTime(DateTime.Now);
        var due = new HashSet<string>(_source.CalendarTasks().Where(t => t.Due is not null).Select(t => t.Due!));
        var head = Cols(Star, Auto, Auto);
        head.Margin = new Thickness(10, 0, 6, 6);
        head.Children.Add(Ui.Text(_mini.ToString("MMMM yyyy", System.Globalization.CultureInfo.CurrentCulture), 12.5, B("Text"), 600));
        var prev = Ui.IconButton("chevron-left", 14, 24, 24, "Previous month", 6);
        var next = Ui.IconButton("chevron-right", 14, 24, 24, "Next month", 6);
        prev.Click += (_, _) => { _mini = _mini.AddMonths(-1); Rebuild(); };
        next.Click += (_, _) => { _mini = _mini.AddMonths(1); Rebuild(); };
        Grid.SetColumn(prev, 1); Grid.SetColumn(next, 2);
        head.Children.Add(prev); head.Children.Add(next);
        root.Children.Add(head);

        var grid = new Grid { Margin = new Thickness(5, 0, 4, 0) };
        for (var c = 0; c < 7; c++) grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        var lead = ((int)_mini.DayOfWeek + 6) % 7;
        var start = _mini.AddDays(-lead);
        var weeks = (_mini.AddMonths(1).AddDays(-1).DayNumber - start.DayNumber) / 7 + 1;
        grid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(24) });
        for (var r = 0; r < weeks; r++) grid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(27) });
        for (var c = 0; c < 7; c++)
            grid.Children.Add(Ui.Text("MTWTFSS"[c].ToString(), 11, B("TextMuted"), 600).With(t => { t.HorizontalAlignment = HorizontalAlignment.Center; Grid.SetColumn(t, c); }));
        for (var i = 0; i < weeks * 7; i++)
        {
            var d = start.AddDays(i);
            var isToday = d == today;
            var cell = new Grid { Width = 24, Height = 24, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
            if (isToday) cell.Children.Add(new Border { CornerRadius = new CornerRadius(12), Background = B("AccentSolid") });
            var fg = isToday ? new SolidColorBrush(Colors.White) : d.Month == _mini.Month ? B("Text2") : B("TextMuted");
            cell.Children.Add(Ui.Text(d.Day.ToString(), 11.5, fg, isToday ? 700 : 400).With(t => { t.HorizontalAlignment = HorizontalAlignment.Center; t.VerticalAlignment = VerticalAlignment.Center; }));
            if (due.Contains(d.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture)) && !isToday)
                cell.Children.Add(new Border { Width = 3, Height = 3, CornerRadius = new CornerRadius(1.5), Background = B("TextMuted"), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Bottom, Margin = new Thickness(0, 0, 0, -1) });
            Grid.SetRow(cell, 1 + i / 7); Grid.SetColumn(cell, i % 7);
            grid.Children.Add(cell);
        }
        root.Children.Add(grid);
        return root;
    }
}
