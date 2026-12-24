using Microsoft.UI;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Controls.Primitives;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;

namespace Notivelo.Windows.Views;

public enum RibbonMode { Smallest, Compact, Full }

/// <summary>Ribbon (LOOK 4.1): one per route, no tabs, buttons are placeholders. Smallest (&lt;= 1023), compact (&lt;= 1279) and full (&gt;= 1280, with group names and words).</summary>
internal sealed class RibbonView : ThemedControl
{
    public RibbonView() { BoxTextView.FocusedStateChanged += RefreshStates; PageView.UndoStateChanged += RefreshStates; PageView.MissingChanged += () => { if (Route == AppRoute.Notes) Rebuild(); }; Loaded += (_, _) => InkTool.Shared.Changed += OnInkChanged; Unloaded += (_, _) => InkTool.Shared.Changed -= OnInkChanged; }

    private bool _drawShown;
    /// <summary>The Draw button shows pressed while the pen row is open.</summary>
    private void OnInkChanged() { if (_drawShown != InkTool.Shared.BarOpen) { _drawShown = InkTool.Shared.BarOpen; Rebuild(); } }

    /// <summary>What an editing button does: the engine command and arguments, how its pressed state is read from the active marks, and whether it needs a focused box.</summary>
    private sealed record Spec(string Command, string Args = "{}", Func<Notivelo.Native.ViewActive, bool>? Active = null);

    private static bool Mark(Notivelo.Native.ViewActive a, Notivelo.Native.ViewMarkKind k) => a.Marks.Any(m => m.Kind == k);

    private static readonly Dictionary<string, Spec> Specs = new()
    {
        ["Bold"] = new("toggleMark", "{\"mark\":\"bold\"}", a => Mark(a, Notivelo.Native.ViewMarkKind.Bold)),
        ["Italic"] = new("toggleMark", "{\"mark\":\"italic\"}", a => Mark(a, Notivelo.Native.ViewMarkKind.Italic)),
        ["Underline"] = new("toggleMark", "{\"mark\":\"underline\"}", a => Mark(a, Notivelo.Native.ViewMarkKind.Underline)),
        ["Strikethrough"] = new("toggleMark", "{\"mark\":\"strike\"}", a => Mark(a, Notivelo.Native.ViewMarkKind.Strike)),
        ["Bulleted list"] = new("toggleBulletList", "{}", a => a.List == "bulletList"),
        ["Numbered list"] = new("toggleOrderedList", "{}", a => a.List == "orderedList"),
        ["Decrease indent"] = new("outdent"),
        ["Increase indent"] = new("indent"),
        ["Task"] = new("convertToTask"),
        ["Table"] = new("insertTable", "{\"rows\":3,\"cols\":3,\"header\":true}"),
        ["Insert row above"] = new("addRowBefore"),
        ["Insert row below"] = new("addRowAfter"),
        ["Insert column left"] = new("addColumnBefore"),
        ["Insert column right"] = new("addColumnAfter"),
        ["Header row"] = new("toggleHeaderRow"),
        ["Split cell"] = new("splitCell"),
        ["Delete row"] = new("deleteRow"),
        ["Delete column"] = new("deleteColumn"),
        ["Delete table"] = new("deleteTable"),
    };

    private readonly List<(ButtonBase Button, string Tip, Spec? Spec)> _bound = new();
    private Button? _blockButton;
    private TextBlock? _blockLabel;

    /// <summary>Enabled and pressed states from the focused box's active marks and undo state (no box focused: the editing buttons are off).</summary>
    private void RefreshStates()
    {
        if (Route != AppRoute.Notes) return;
        var box = BoxTextView.Focused;
        var act = box?.Active;
        // the Table group is contextual: it shows while the caret is in a table (the last box edited counts while a ribbon menu has the focus)
        var ts = (box ?? BoxTextView.Target)?.TableStateNow();
        var inTable = ts is not null; var header = ts?.HeaderRow ?? false; var split = ts?.CanSplit ?? false;
        var tableChanged = inTable != _inTable || header != _tableHeader || split != _tableSplit;
        _inTable = inTable; _tableHeader = header; _tableSplit = split;
        if (tableChanged) DispatcherQueue.TryEnqueue(Rebuild);
        foreach (var (b, tip, spec) in _bound)
        {
            // a live page undoes through the core's page undo (boxes, ink, text); an offline page through the focused box
            if (tip == "Undo") { b.IsEnabled = PageView.Current?.CanUndo(true) ?? box?.CanUndo ?? false; continue; }
            if (tip == "Redo") { b.IsEnabled = PageView.Current?.CanUndo(false) ?? box?.CanRedo ?? false; continue; }
            // Picture and File also work with no box being edited: what is picked goes into a new box (PageView.PickMediaIntoNewBoxAsync)
            if (tip is "Picture" or "File" && box is null) { b.IsEnabled = PageView.Current?.CanAddBox ?? false; continue; }
            b.IsEnabled = box is not null && (tip != "Split cell" || _tableSplit);
            if (b is ToggleButton t && spec?.Active is { } f) t.IsChecked = act is not null && f(act);
        }
        if (_blockButton is not null) _blockButton.IsEnabled = box is not null;
        if (_blockLabel is not null)
            _blockLabel.Text = act is null ? "Normal" : act.Block switch
            {
                "heading" => "Heading " + act.HeadingLevel, "codeBlock" => "Code", "blockquote" => "Quote", _ => act.InQuote ? "Quote" : "Normal",
            };
    }

    /// <summary>The text colours (the engine's setColor with a colour name; "Default" takes the colour off).</summary>
    private MenuFlyout TextColourMenu(bool highlight = false)
    {
        var f = new MenuFlyout();
        var dark = ActualTheme == ElementTheme.Dark;
        var kind = highlight ? "highlight" : "text";
        void Add(string label, string? name)
        {
            var it = new MenuFlyoutItem { Text = label };
            if (highlight)
            {
                // a swatch square in the highlight colour; Default has none
                if (name is not null)
                    it.Icon = new FontIcon { Glyph = "■", FontSize = 14, Foreground = Ui.Hex(Notivelo.Windows.Text.TextColors.Highlight(name, dark)) };
            }
            else if (Notivelo.Windows.Text.TextColors.Text(name, dark) is { } hex)
                it.Icon = new FontIcon { Glyph = "A", FontWeight = new FontWeight(700), FontSize = 14, Foreground = Ui.Hex(hex) };
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(it, "colour-" + kind + "-" + (name ?? "default"));
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(it, label);
            it.Click += (_, _) =>
            {
                var box = BoxTextView.Target;
                var (cmd, args) = Notivelo.Windows.Text.TextColors.Command(highlight, name);
                box?.RunCommand(cmd, args);
                box?.Focus(FocusState.Programmatic);
            };
            f.Items.Add(it);
        }
        Add("Default", null);
        foreach (var n in Notivelo.Windows.Text.TextColors.Names) Add(char.ToUpperInvariant(n[0]) + n[1..], n);
        return f;
    }

    /// <summary>The section ribbon's Import menu (the web's): From OneNote (the workspace settings hold the import) and Markdown files, into a new page in the current section.</summary>
    private MenuFlyout ImportMenu()
    {
        var f = new MenuFlyout();
        var one = new MenuFlyoutItem { Text = "From OneNote…" };
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(one, "import-onenote");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(one, "From OneNote…");
        one.Click += (_, _) => Invoked?.Invoke("Import OneNote");
        f.Items.Add(one);
        var it = new MenuFlyoutItem { Text = "Markdown files…" };
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(it, "import-markdown-files");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(it, "Markdown files…");
        it.Click += (_, _) => Invoked?.Invoke("Import Markdown");
        f.Items.Add(it);
        return f;
    }

    /// <summary>The table commands of the engine (nv-editor command.rs) that act on the table around the caret.</summary>
    private MenuFlyout TableToolsMenu()
    {
        var f = new MenuFlyout();
        foreach (var (text, cmd, args) in Notivelo.Windows.Text.TableTools.Menu)
        {
            if (cmd.Length == 0) { f.Items.Add(new MenuFlyoutSeparator()); continue; }
            var it = new MenuFlyoutItem { Text = text };
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(it, "table-" + PopupMenu.Slug(text));
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(it, text);
            it.Click += (_, _) =>
            {
                var box = BoxTextView.Target;
                if (cmd == "pickSlash") box?.RibbonInsert(System.Text.Json.JsonDocument.Parse(args).RootElement.GetProperty("title").GetString() ?? "");
                else if (cmd == "mergeRight") box?.MergeCells();
                else if (cmd == "mergeDown") box?.MergeCells(down: true);
                else box?.RunCommand(cmd, args);
                box?.Focus(FocusState.Programmatic);
            };
            f.Items.Add(it);
        }
        // Split is offered only on a merged cell, as the engine says (TableState)
        f.Opening += (_, _) =>
        {
            var st = BoxTextView.Target?.TableStateNow();
            foreach (var i in f.Items.OfType<MenuFlyoutItem>()) if (i.Text == "Split cell") i.IsEnabled = st?.CanSplit ?? false;
        };
        return f;
    }

    private MenuFlyout PageMenu(string tip)
    {
        var f = new MenuFlyout();
        var colour = tip == "Page colour";
        foreach (var v in colour ? new[] { "none", "yellow", "green", "blue", "purple", "pink", "grey" } : new[] { "none", "lines", "grid" })
        {
            var value = v;
            var it = new MenuFlyoutItem { Text = char.ToUpperInvariant(v[0]) + v[1..] };
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(it, (colour ? "page-colour-" : "rule-lines-") + v);
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(it, it.Text);
            it.Click += (_, _) => PageSettingChosen?.Invoke(colour ? "colour" : "rules", value);
            f.Items.Add(it);
        }
        return f;
    }

    private void BlockTypeMenu(Button b)
    {
        var f = new MenuFlyout();
        void Add(string text, string cmd, string args = "{}")
        {
            var it = new MenuFlyoutItem { Text = text };
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(it, "block-" + PopupMenu.Slug(text));
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(it, text);
            it.Click += (_, _) => { var box = BoxTextView.Target; if (cmd == "pickSlash") box?.RibbonInsert(System.Text.Json.JsonDocument.Parse(args).RootElement.GetProperty("title").GetString() ?? ""); else box?.RunCommand(cmd, args); box?.Focus(FocusState.Programmatic); };
            f.Items.Add(it);
        }
        Add("Normal", "setParagraph");
        Add("Heading 1", "setHeading", "{\"level\":1}");
        Add("Heading 2", "setHeading", "{\"level\":2}");
        Add("Heading 3", "setHeading", "{\"level\":3}");
        Add("Quote", "toggleQuote");
        Add("Code block", "toggleCodeBlock");
        Add("Callout", "pickSlash", "{\"title\":\"Callout\"}");
        Add("Toggle", "pickSlash", "{\"title\":\"Toggle\"}");
        b.Flyout = f;
    }

    /// <summary>A button outside the page editor was pressed (its tooltip text): New task, the Calendar's Today / Previous / Next, Back.</summary>
    public event Action<string>? Invoked;

    /// <summary>Back (true) or Forward (false) was pressed.</summary>
    public event Action<bool>? HistoryRequested;

    private bool _canBack, _canForward;
    private Button? _back, _forward;

    /// <summary>Whether Back and Forward have somewhere to go (they are greyed when not).</summary>
    public void SetHistory(bool back, bool forward)
    {
        _canBack = back; _canForward = forward;
        if (_back is not null) Enable(_back, back);
        if (_forward is not null) Enable(_forward, forward);
    }

    private static void Enable(Button b, bool on) { b.IsEnabled = on; b.Opacity = on ? 1 : 0.4; }

    /// <summary>The two small arrows at the left of the ribbon (and of its collapsed strip).</summary>
    private StackPanel HistoryButtons(double height)
    {
        Button Arrow(bool back)
        {
            var b = Ui.IconButton(back ? "arrow-left" : "arrow-right", 16, 28, height,
                back ? Notivelo.Windows.Text.L10n.HistoryBack + " (Alt+Left)" : Notivelo.Windows.Text.L10n.HistoryForward + " (Alt+Right)");
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(b, back ? "nav-back" : "nav-forward");
            b.Click += (_, _) => HistoryRequested?.Invoke(back);
            Enable(b, back ? _canBack : _canForward);
            return b;
        }
        var row = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Top };
        row.Children.Add(_back = Arrow(true));
        row.Children.Add(_forward = Arrow(false));
        return row;
    }

    /// <summary>What the two arrows and the line after them take from the ribbon's width.</summary>
    private const double HistoryWidth = 68;

    public AppRoute Route { get; private set; } = AppRoute.Notes;
    public RibbonMode Mode { get; private set; } = RibbonMode.Compact;
    public TaskViewKind TaskView { get; private set; } = TaskViewKind.Today;
    public bool Collapsed { get; private set; }

    /// <summary>Ctrl+F1: collapse the ribbon to its strip, or bring it back (the web's Toolbar.tsx, as in Office).</summary>
    public void ToggleCollapsed()
    {
        Collapsed = !Collapsed;
        Rebuild();
    }

    /// <summary>Draw the buttons again (the Calendar's Week / Month and Mine / Everyone changed).</summary>
    public void Refresh() => Rebuild();

    /// <summary>False on the Notes route while no page is open: the section ribbon (New, Import) shows instead of the page ribbon.</summary>
    public bool HasPage { get; private set; } = true;

    /// <summary>The open page shows "Page not found": the page ribbon's buttons are all off (Mac audit #72).</summary>
    private bool PageMissing => Route == AppRoute.Notes && HasPage && PageView.Current?.ShowsMissing == true;

    /// <summary>The open notebook can be changed by this person: a viewer's section ribbon has its New and Import buttons greyed (Mac audit 53).</summary>
    public bool NotesEditable { get; private set; } = true;

    public void Update(AppRoute route, RibbonMode mode, TaskViewKind view, bool hasPage = true, double width = 0, bool notesEditable = true)
    {
        var same = route == Route && mode == Mode && view == TaskView && hasPage == HasPage && notesEditable == NotesEditable;
        Route = route; Mode = mode; TaskView = view; HasPage = hasPage; NotesEditable = notesEditable;
        if (width > 0) _width = width;
        if (same && FitNow() == _tight) return;   // a resize builds again only when the buttons' tightness changes
        Rebuild();
    }

    /// <summary>The ribbon's width (the shell's) and the tightness the buttons were built at (<see cref="Notivelo.Windows.Text.RibbonRules"/>).</summary>
    private double _width;
    private Notivelo.Windows.Text.RibbonTight _tight;
    /// <summary>Whether the group being built shows its buttons' words.</summary>
    private bool _groupWords = true;

    private static Notivelo.Windows.Text.RibbonShape Shape(Item it) => new(it.BlockType, it.Bar is not null, it.Menu, it.Word);

    private Notivelo.Windows.Text.RibbonTight FitNow()
    {
        if (Collapsed) return _tight;
        var left = Left().Select(g => new Notivelo.Windows.Text.RibbonGroupShape(g.Items.Select(Shape).ToList(), IsContext(g))).ToList();
        return Notivelo.Windows.Text.RibbonRules.Fit(left, Right().Select(Shape).ToList(), Mode == RibbonMode.Full, Mode == RibbonMode.Smallest, _width - HistoryWidth);
    }

    private bool IsContext(Group g) => _inTable && Route == AppRoute.Notes && HasPage && g.Name == "Table";

    private sealed record Item(string Icon, string Tip, bool Disabled = false, string? Word = null, bool Menu = false, bool Pressed = false, string? Bar = null, bool BlockType = false, string? Id = null);
    private sealed record Group(string Name, IReadOnlyList<Item> Items);

    private IReadOnlyList<Group> Left() => Route switch
    {
        AppRoute.Tasks => TasksGroups(),
        AppRoute.Calendar => new Group[]
        {
            new("New", new Item[] { new("plus", "New task", Word: "New task") }),
            new("Navigate", new Item[] { new("calendar-days", "Today"), new("chevron-left", "Previous"), new("chevron-right", "Next") }),
            new("View", new Item[] { new("calendar-range", "Week", Pressed: CalendarMonthView.Week), new("calendar-days", "Month", Pressed: !CalendarMonthView.Week) }),
            new("Filter", new Item[] { new("user", "Mine", Pressed: !CalendarMonthView.Everyone), new("users", "Everyone", Pressed: CalendarMonthView.Everyone), new("tag", "Tags", Menu: true, Pressed: CalendarMonthView.Tags.Count > 0), new("users-round", "Team", Menu: true, Pressed: CalendarMonthView.Team is not null) }),
        },
        AppRoute.Settings => new Group[] { new("Settings", new Item[] { new("arrow-left", "Back", Word: "Back") }) },
        _ when !HasPage => SectionGroups(),
        _ => NotesGroups(),
    };

    /// <summary>The web's section ribbon (SectionRibbons.tsx NotesRibbon, shown on the Notes route while no page is open): New (page, page from template, section, notebook) and Import (OneNote, Markdown files).
    /// The web's page ribbon has no Import; there it is in the page menu.</summary>
    private IReadOnlyList<Group> SectionGroups() => new Group[]
    {
        new("New", new Item[] { new("file-plus", "New page", !NotesEditable, Word: "New page"), new("layout-template", "New page from template", !NotesEditable, Word: "From template"), new("folder-plus", "New section", !NotesEditable, Word: "New section"), new("book-plus", "New notebook", !NotesEditable, Word: "New notebook") }),
        new("Import", new Item[] { new("upload", "Import", !NotesEditable, Word: "Import", Menu: true) }),
    };

    /// <summary>The caret is in a table: the contextual Table group shows and the Insert group's Table button goes (the web's Toolbar.tsx). The header row's pressed state
    /// and whether the cell can split come from the engine's table state; <see cref="RefreshStates"/> builds the ribbon again when any of the three changes.</summary>
    private bool _inTable, _tableHeader, _tableSplit;

    private IReadOnlyList<Group> NotesGroups() => new Group[]
    {
        new("Text", new Item[]
        {
            new("pilcrow", "Normal", true, Menu: true, BlockType: true), new("letter-b", "Bold", true), new("italic", "Italic", true), new("underline", "Underline", true),
            new("strikethrough", "Strikethrough", true), new("baseline", "Text colour", true, Bar: "text"), new("highlighter", "Highlight", true, Bar: "hl"),
            new("remove-formatting", "Clear formatting", true),
        }),
        new("Lists", new Item[]
        {
            new("list", "Bulleted list", true), new("list-ordered", "Numbered list", true), new("list-indent-decrease", "Decrease indent", true),
            new("list-indent-increase", "Increase indent", true), new("circle-check", "Task", true, Word: "Task", Menu: true),
        }),
        new("Insert", (_inTable ? Array.Empty<Item>() : new Item[] { new("table", "Table", true, Word: "Table") }).Concat(new Item[]
        {
            new("image-plus", "Picture", true, Word: "Picture"), new("paperclip", "File", true, Word: "File"), new("link-2", "Link", true),
            new("file-symlink", "Link to page", true), new("minus", "Divider", true),
        }).ToList()),
    }.Concat(_inTable ? new[] { TableGroup() } : Array.Empty<Group>()).Concat(new Group[]
    {
        new("Page", new Item[] { new("paint-bucket", "Page colour", Menu: false), new("rows-3", "Rule lines"), new("layout-template", "Templates"), new("printer", "Print") }),
        new("View", new Item[] { new("list-tree", "Outline", Word: "Outline"), new("move-horizontal", "Full width", Pressed: AppSettings.FullWidth) }),
    }).ToList();

    /// <summary>The web's contextual Table group: rows and columns before and after, the header row, merge and split, deletes. The Table tools menu keeps the commands a cell
    /// selection would give (merge with the cell below).</summary>
    private Group TableGroup() => new("Table", new Item[]
    {
        new("between-horizontal-start", "Insert row above", true), new("between-horizontal-end", "Insert row below", true, Id: "ribbon-add-row"),
        new("between-vertical-start", "Insert column left", true), new("between-vertical-end", "Insert column right", true, Id: "ribbon-add-column"),
        new("panel-top", "Header row", true, Pressed: _tableHeader), new("table-cells-merge", "Merge cells", true), new("table-cells-split", "Split cell", !_tableSplit),
        new("rows-3", "Delete row", true), new("columns-3", "Delete column", true), new("trash", "Delete table", true),
        new("table", "Table tools", true, Menu: true),
    });

    /// <summary>The Tasks view's filters and groups as pressed buttons (the choices live in the Tasks view, per view on the device).</summary>
    public Func<TaskViewState?>? TaskState { get; set; }

    /// <summary>A Tasks ribbon button with a menu was pressed (its tooltip text and the button to open the menu under).</summary>
    public event Action<string, FrameworkElement>? MenuRequested;

    /// <summary>Page colour or Rule lines was picked (the setting and its value: none/yellow/..., none/lines/grid).</summary>
    public event Action<string, string>? PageSettingChosen;

    /// <summary>The Outline button was pressed (the button, to open the heading list under).</summary>
    public event Action<FrameworkElement>? OutlineRequested;

    /// <summary>The Tasks view differs from how it opens (Reset is then offered).</summary>
    public Func<bool>? TasksDirty { get; set; }

    /// <summary>The Tasks view's "Select tasks" mode is on (the New group's Select tasks then reads Done selecting, pressed).</summary>
    public Func<bool>? TasksSelecting { get; set; }

    private Group[] TasksGroups()
    {
        var st = TaskState?.Invoke();
        bool On(string k) => st is not null && st.IsOn(k);
        var selecting = TasksSelecting?.Invoke() == true;
        var select = selecting ? "Done selecting" : "Select tasks";
        return new Group[]
        {
            new("New", new Item[] { new("plus", "New task", Word: "New task"), new("square-check-big", select, TaskView == TaskViewKind.Team, Word: select, Pressed: selecting) }),
            new("Show", new Item[]
            {
                new("sun", "Today", Pressed: TaskView == TaskViewKind.Today), new("calendar-range", "Upcoming", Pressed: TaskView == TaskViewKind.Upcoming),
                new("inbox", "My Tasks", Pressed: TaskView == TaskViewKind.MyTasks), new("list-checks", "All tasks", Pressed: TaskView == TaskViewKind.All),
            }),
            // Calendar inside Tasks (design §5): List | Calendar, and while it is a calendar its group (Go to today, Previous, Next, Week | Month)
            new(Notivelo.Windows.Text.L10n.TasksPresentationToggle, new Item[]
            {
                new("list-checks", "List", TaskView == TaskViewKind.Team, Pressed: st is not { Calendar: true } || TaskView == TaskViewKind.Team, Id: "ribbon-show-list"),
                new("calendar-days", "Calendar", TaskView == TaskViewKind.Team, Pressed: st is { Calendar: true } && TaskView != TaskViewKind.Team, Id: "ribbon-show-calendar"),
            }),
        }.Concat(st is { Calendar: true } && TaskView != TaskViewKind.Team ? new Group[]
        {
            new(Notivelo.Windows.Text.L10n.TasksPresentationCalendar, new Item[]
            {
                new("calendar-clock", Notivelo.Windows.Text.L10n.WindowsTasksGoToToday, Id: "ribbon-go-to-today"), new("chevron-left", "Previous"), new("chevron-right", "Next"),
                new("calendar-range", "Week", Pressed: st.CalendarWeek), new("calendar-days", "Month", Pressed: !st.CalendarWeek),
            }),
        } : Array.Empty<Group>()).Concat(new Group[]
        {
            new("Organise", new Item[]
            {
                new("layers", "Group", Menu: true, Pressed: st is not null && st.Group != TaskViewState.Defaults(TaskView).Group),
                new("arrow-up-down", "Sort", Menu: true, Pressed: st is not null && st.Sort != TaskSort.Due),
                new("eye", "Completed", TaskView == TaskViewKind.Team, Pressed: st is { ShowCompleted: true }),
            }),
            new("Filter", new Item[]
            {
                new("eye", "Status", TaskView != TaskViewKind.All, Menu: true, Pressed: On("status")), new("user", "Assignee", TaskViewState.LockedMe(TaskView), Menu: true, Pressed: On("assignee") || TaskViewState.LockedMe(TaskView)),
                new("tag", "Tags", Menu: true, Pressed: On("tags")), new("users-round", "Team", Menu: true, Pressed: On("team")),
                new("flag", "Priority", Menu: true, Pressed: On("priority")), new("sliders-horizontal", "More filters", Menu: true, Pressed: On("due") || On("source") || On("notags") || On("notebook") || On("section") || On("assignedby")),
                new("funnel-x", "Reset", TasksDirty?.Invoke() != true),
            }),
            new("Views", new Item[] { new("bookmark", "Saved views", Menu: true), new("bookmark-plus", "Save view", !(TaskView == TaskViewKind.All && st is not null && !st.IsDefaultFor(TaskViewKind.All)), Word: "Save view") }),
            new("Print", new Item[] { new("printer", "Print") }),
        }).ToArray();
    }

    private IReadOnlyList<Item> Right() => Route == AppRoute.Notes && HasPage
        ? new Item[] { new("pen", "Draw", Pressed: InkTool.Shared.BarOpen), new("undo-2", "Undo", true), new("redo-2", "Redo", true) }
        : Array.Empty<Item>();

    protected override UIElement Build()
    {
        _bound.Clear(); _blockButton = null; _blockLabel = null; _drawShown = InkTool.Shared.BarOpen;
        var host = BuildCore();
        RefreshStates();
        return host;
    }

    private UIElement BuildCore()
    {
        var full = Mode == RibbonMode.Full;
        var small = Mode == RibbonMode.Smallest;
        _tight = FitNow();
        var anyContext = _inTable && Route == AppRoute.Notes && HasPage;
        var host = new Grid { Padding = Collapsed ? new Thickness(16, 0, 10, 0) : full ? new Thickness(12, 6, 10, 3) : small ? new Thickness(6, 5, 4, 5) : new Thickness(12, 5, 10, 5) };
        if (Collapsed) return BuildCollapsed(host);

        // the right side (History, the chevron) keeps its place; a ribbon too wide even at its tightest is cut at the end of the left groups (the web clips the row)
        host.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        host.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var left = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Stretch };
        left.Children.Add(HistoryButtons(28));
        var groups = Left();
        if (groups.Count > 0) left.Children.Add(Separator(full));
        for (var i = 0; i < groups.Count; i++)
        {
            if (i > 0) left.Children.Add(Separator(full));
            _groupWords = Notivelo.Windows.Text.RibbonRules.Words(full, _width - HistoryWidth, anyContext, IsContext(groups[i]));
            left.Children.Add(IsContext(groups[i]) ? ContextFrame(BuildGroup(groups[i], full), full) : BuildGroup(groups[i], full));
        }
        host.Children.Add(new Border { Child = left, Margin = new Thickness(0, 0, 8, 0), HorizontalAlignment = HorizontalAlignment.Stretch });

        var right = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Top };
        Grid.SetColumn(right, 1);
        var rItems = Right();
        _groupWords = Notivelo.Windows.Text.RibbonRules.Words(full, _width, anyContext, false);
        if (rItems.Count > 0) right.Children.Add(BuildGroup(new Group("History", rItems), full));
        var chev = Ui.IconButton("chevron-up", 16, 28, 28, "Hide ribbon");
        chev.Margin = new Thickness(small ? 2 : 8, full ? 4 : 4, 0, 0);
        chev.Click += (_, _) => { Collapsed = true; Rebuild(); };
        right.Children.Add(chev);
        host.Children.Add(right);
        return host;
    }

    private UIElement BuildCollapsed(Grid host)
    {
        host.Height = 30;
        var names = string.Join(" · ", Left().Select(g => g.Name));
        var start = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, HorizontalAlignment = HorizontalAlignment.Left };
        start.Children.Add(HistoryButtons(26));
        start.Children.Add(Ui.Text(names, 11.5, B("TextMuted")).With(t => t.VerticalAlignment = VerticalAlignment.Center));
        host.Children.Add(start);
        var show = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 26, Padding = new Thickness(8, 0, 6, 0), HorizontalAlignment = HorizontalAlignment.Right, FontSize = 12.5 };
        var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4 };
        sp.Children.Add(new TextBlock { Text = "Show ribbon", FontSize = 12.5, FontWeight = new FontWeight(500), VerticalAlignment = VerticalAlignment.Center });
        sp.Children.Add(new Icon("chevron-down", 14));
        show.Content = sp;
        show.Click += (_, _) => { Collapsed = false; Rebuild(); };
        host.Children.Add(show);
        return host;
    }

    private UIElement Separator(bool full)
    {
        var s = new Border
        {
            Width = 1, Background = B("Border"), Margin = new Thickness(full ? 6 : 5, 0, full ? 6 : 5, 0),
            Height = full ? 50 : 22, VerticalAlignment = full ? VerticalAlignment.Top : VerticalAlignment.Center,
        };
        if (full) s.Margin = new Thickness(6, 2, 6, 0);
        return s;
    }

    /// <summary>The contextual group's frame (toolbar.css <c>.rb-context</c>): accent-soft tint, a 2 pt accent top border, radius 0 0 6 6 (square below 1280),
    /// reaching the ribbon's top and bottom edges.</summary>
    private UIElement ContextFrame(UIElement group, bool full)
    {
        var side = _tight == Notivelo.Windows.Text.RibbonTight.Tightest ? 2 : full ? 6 : 4;
        var frame = new Border
        {
            Background = B("AccentSoft"), BorderBrush = B("Accent"), BorderThickness = new Thickness(0, 2, 0, 0),
            CornerRadius = full ? new CornerRadius(0, 0, 6, 6) : new CornerRadius(0), Child = group,
            Margin = full ? new Thickness(0, -6, 0, -3) : new Thickness(0, -5, 0, -5),
            Padding = full ? new Thickness(side, 4, side, 3) : new Thickness(side, 3, side, 5),
        };
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(frame, "ribbon-context-table");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(frame, "Table");
        return frame;
    }

    private UIElement BuildGroup(Group g, bool full)
    {
        var col = new StackPanel { Spacing = 2, VerticalAlignment = VerticalAlignment.Top };
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = Mode == RibbonMode.Smallest ? 0 : 2 };
        foreach (var it in g.Items) row.Children.Add(MakeButton(it));
        col.Children.Add(row);
        if (full)
        {
            var name = Ui.Text(g.Name, 10.5, IsContext(g) ? B("Accent") : B("TextMuted"), IsContext(g) ? 600 : 400, lineHeight: 14);
            name.HorizontalAlignment = HorizontalAlignment.Center;
            col.Children.Add(name);
        }
        return col;
    }

    private UIElement MakeButton(Item it)
    {
        var small = Mode == RibbonMode.Smallest;
        var full = Mode == RibbonMode.Full;
        var size = Notivelo.Windows.Text.RibbonRules.Sizing(small, _tight);
        var iconSize = size.Icon;
        var h = size.Height;
        var minW = size.MinWidth;
        var pad = new Thickness(size.Pad, 0, size.Pad, 0);

        if (it.BlockType)
        {
            var sp0 = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, HorizontalAlignment = HorizontalAlignment.Center };
            _blockLabel = new TextBlock { Text = "Normal", FontSize = 13, FontWeight = new FontWeight(500), VerticalAlignment = VerticalAlignment.Center, FontFamily = Ui.Font };
            sp0.Children.Add(_blockLabel);
            sp0.Children.Add(new Icon("chevron-down", 14));
            var bt = new Button
            {
                Style = Ui.Style("GhostButtonStyle"), Height = h, MinWidth = size.Block, Padding = size.Block < 124 ? new Thickness(6, 0, 4, 0) : new Thickness(10, 0, 10, 0), CornerRadius = new CornerRadius(6),
                Background = B("Bg"), BorderBrush = B("Border"), BorderThickness = new Thickness(1), Foreground = B("Text"), Content = sp0,
                IsEnabled = !it.Disabled, Margin = new Thickness(0, 0, small ? 2 : 4, 0),
            };
            ToolTipService.SetToolTip(bt, HoverTip(it.Tip));
            if (Route == AppRoute.Notes) { bt.AllowFocusOnInteraction = false; bt.IsTabStop = false; _blockButton = bt; BlockTypeMenu(bt); Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(bt, "ribbon-block-type"); Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(bt, "Text style"); }
            return bt;
        }

        var content = new StackPanel { Orientation = Orientation.Horizontal, Spacing = full ? 6 : 0, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
        UIElement icon = new Icon(it.Icon, iconSize);
        if (it.Bar is not null)
        {
            var g = new Grid { Width = 16, Height = 22 };
            g.Children.Add(new Icon(it.Icon, 16) { VerticalAlignment = VerticalAlignment.Top, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 1, 0, 0) });
            g.Children.Add(new Border
            {
                Height = 3, VerticalAlignment = VerticalAlignment.Bottom, CornerRadius = new CornerRadius(1),
                Background = it.Bar == "hl" ? Ui.Hex("#facc15") : B("Text"),
            });
            icon = g;
        }
        content.Children.Add(icon);
        if (full && _groupWords && it.Word is not null)
            content.Children.Add(new TextBlock { Text = it.Word, FontSize = 13, FontWeight = new FontWeight(500), VerticalAlignment = VerticalAlignment.Center, FontFamily = Ui.Font });
        var split = it.Tip == "Task" && Route == AppRoute.Notes;   // the Task split button: the arrow is a button of its own (the Task menu)
        if (it.Menu && !split)
            content.Children.Add(new Icon("chevron-down", it.Word is not null && !full ? 14 : 12) { Opacity = 0.7, Margin = new Thickness(it.Word is not null ? 0 : -2, 0, 0, 0) });

        ButtonBase b;
        Specs.TryGetValue(it.Tip, out var spec);
        var custom = it.Tip is "Clear formatting" or "Link to page" or "Divider" or "Text colour" or "Highlight" or "Table tools" or "Merge cells";
        var editing = Route == AppRoute.Notes && (spec is not null || custom || it.Tip is "Undo" or "Redo" or "Picture" or "File");
        if (it.Pressed || spec?.Active is not null)
            b = new ToggleButton { Style = Ui.Style("RibbonToggleStyle"), IsChecked = it.Pressed };
        else
            b = new Button { Style = Ui.Style("GhostButtonStyle") };
        b.Height = h; b.MinWidth = minW; b.Padding = pad; b.CornerRadius = new CornerRadius(6);
        b.Content = content;
        b.IsEnabled = !it.Disabled && !PageMissing;
        ToolTipService.SetToolTip(b, HoverTip(it.Tip));
        if (editing)
        {
            // the box keeps the keyboard (and the IME): these buttons never take the focus
            b.AllowFocusOnInteraction = false; b.IsTabStop = false;
            _bound.Add((b, it.Tip, spec));
            if (it.Tip == "Undo") b.Click += (_, _) => { if (PageView.Current?.Undo(true) is null) BoxTextView.Focused?.DoUndo(); };
            else if (it.Tip == "Redo") b.Click += (_, _) => { if (PageView.Current?.Undo(false) is null) BoxTextView.Focused?.DoRedo(); };
            else if (it.Tip is "Picture" or "File")
            {
                // the dialog opens at the focused box's caret; the box is held now because the dialog takes the window's focus
                Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(b, it.Id ?? "ribbon-" + PopupMenu.Slug(it.Tip));
                var picture = it.Tip == "Picture";
                b.Click += (_, _) =>
                {
                    if (BoxTextView.Focused is { } box) _ = box.PickMediaAsync(picture);
                    else if (PageView.Current is { CanAddBox: true } page) _ = page.PickMediaIntoNewBoxAsync(picture);
                };
            }
            else if (spec is not null)
            {
                Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(b, it.Id ?? "ribbon-" + PopupMenu.Slug(it.Tip));
                b.Click += (_, _) => { BoxTextView.Focused?.RunCommand(spec.Command, spec.Args); BoxTextView.Focused?.Focus(FocusState.Programmatic); };
            }
            else if (custom)
            {
                Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(b, it.Id ?? "ribbon-" + PopupMenu.Slug(it.Tip));
                var tip = it.Tip;
                if (tip == "Text colour") ((Button)b).Flyout = TextColourMenu();
                else if (tip == "Highlight") ((Button)b).Flyout = TextColourMenu(highlight: true);
                else if (tip == "Table tools") ((Button)b).Flyout = TableToolsMenu();
                else b.Click += (_, _) =>
                {
                    var box = BoxTextView.Focused;
                    if (tip == "Clear formatting") box?.ClearFormatting(); else if (tip == "Merge cells") box?.MergeCells(); else box?.RibbonInsert(tip == "Divider" ? "divider" : "page-link");
                    box?.Focus(FocusState.Programmatic);
                };
            }
        }
        else if (!it.Disabled)
        {
            var tip = it.Tip;
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(b, it.Id ?? "ribbon-" + PopupMenu.Slug(tip));
            if (tip == "Draw") { b.AllowFocusOnInteraction = false; b.IsTabStop = false; b.Click += (_, _) => InkTool.Shared.ToggleBar(); }
            else if (tip == "Outline" && Route == AppRoute.Notes) { b.AllowFocusOnInteraction = false; b.IsTabStop = false; b.Click += (_, _) => OutlineRequested?.Invoke(b); }
            else if (Route == AppRoute.Notes && tip is "Page colour" or "Rule lines") ((Button)b).Flyout = PageMenu(tip);
            else if (Route == AppRoute.Notes && tip == "Import") ((Button)b).Flyout = ImportMenu();
            else if (it.Menu && Route is AppRoute.Tasks or AppRoute.Calendar) b.Click += (_, _) => MenuRequested?.Invoke(tip, b);
            else b.Click += (_, _) => Invoked?.Invoke(tip);
        }
        if (split) return TaskSplit(b, h);
        return b;
    }

    /// <summary>The shortcuts shown in a ribbon button's tooltip, as the web's titles have them ("Bold (Ctrl+B)"). The tip text itself stays the button's
    /// identity (commands, automation ids), so only the tooltip carries the keys.</summary>
    private static readonly Dictionary<string, string> TipKeys = new()
    {
        ["Bold"] = "Ctrl+B", ["Italic"] = "Ctrl+I", ["Underline"] = "Ctrl+U", ["Strikethrough"] = "Ctrl+Shift+X", ["Link"] = "Ctrl+K",
        ["Bulleted list"] = "Ctrl+.", ["Numbered list"] = "Ctrl+Shift+7", ["Decrease indent"] = "Shift+Tab", ["Increase indent"] = "Tab",
        ["Task"] = "Ctrl+Enter", ["Undo"] = "Ctrl+Z", ["Redo"] = "Ctrl+Y", ["Print"] = "Ctrl+P",
    };

    private string HoverTip(string tip) =>
        tip == "Task" && Route == AppRoute.Notes ? "Task: make this line a tracked task, or start a new one (Ctrl+Enter)"
        : tip == "New task" ? "New task (Q)"
        : tip == "New page" && Route == AppRoute.Notes ? "New page (Ctrl+N)"
        : TipKeys.TryGetValue(tip, out var k) && (Route == AppRoute.Notes || tip == "Print") ? $"{tip} ({k})" : tip;

    /// <summary>The Task split button (the web's Lists group): Task makes the line a task; the arrow beside it ("Task menu") opens the note's Task menu
    /// (PageView.TaskMenu.cs). The arrow works without a box being edited (Select tasks, Show completed tasks, Open in Tasks need none).</summary>
    private UIElement TaskSplit(ButtonBase task, double h)
    {
        var arrow = new Button
        {
            Style = Ui.Style("GhostButtonStyle"), Height = h, MinWidth = 18, Padding = new Thickness(2, 0, 2, 0), CornerRadius = new CornerRadius(6),
            Content = new Icon("chevron-down", 14) { Opacity = 0.7 }, AllowFocusOnInteraction = false, IsTabStop = false,
        };
        ToolTipService.SetToolTip(arrow, "Task menu");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(arrow, "ribbon-task-menu");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(arrow, "Task menu");
        arrow.IsEnabled = !PageMissing;
        arrow.Click += (_, _) => PageView.Current?.ShowTaskMenu(arrow);
        return new StackPanel { Orientation = Orientation.Horizontal, Children = { task, arrow } };
    }
}
