using Microsoft.UI;
using Microsoft.UI.Input;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Views;

namespace Notivelo.Windows;

/// <summary>The app shell (LOOK 3.1 / 3.3): ribbon, rail, resizable sidebar, main (page, Tasks views). Wide layout only.</summary>
public sealed partial class ShellView : UserControl
{
    /// <summary>The web's sidebarState.ts: SIDEBAR_DEFAULT / MIN / MAX and PAGES_DEFAULT / MIN / MAX.</summary>
    private const double SidebarDefault = 216, SidebarMin = 180, SidebarMax = 420;
    private const double PagesDefault = 200, PagesMin = 160, PagesMax = 380;

    private readonly INotesSource _source;
    private readonly RailView _rail;
    private readonly SidebarView _sidebar;
    /// <summary>The pages panel (a SidebarView listing the open section's pages) and whether it is showing: the tree then lists sections only.</summary>
    private readonly SidebarView _pagesPanel;
    private bool _split;
    /// <summary>The section clicked last (it may have no pages) and the page open at that moment: once another page opens, the open section is that page's.</summary>
    private string? _openSection, _openSectionAt;
    private readonly RibbonView _ribbon = new();
    private readonly InkBar _inkBar = new() { Visibility = Visibility.Collapsed };
    private readonly PageView _page;
    private readonly TasksView _tasks;
    private readonly SettingsView _settings;
    private AppRoute _before = AppRoute.Tasks;
    private readonly OverlayHost _overlay = new();
    private readonly ShellHost _host;
    private AppRoute _route = AppRoute.Notes;
    private string? _pageId;
    private TaskViewKind _taskView = TaskViewKind.Today;
    /// <summary>The panels' widths, dragged on their right edges and kept on this device (AppSettings).</summary>
    private double _sidebarWidth = Math.Clamp(AppSettings.SidebarWidth ?? SidebarDefault, SidebarMin, SidebarMax);
    private double _pagesWidth = Math.Clamp(AppSettings.PagesWidth ?? PagesDefault, PagesMin, PagesMax);
    private bool _sidebarOpen = true;
    private ThemeMode _theme = ShellRules.ParseTheme(AppSettings.Theme, ThemeMode.Hybrid);
    private readonly global::Windows.UI.ViewManagement.UISettings _ui = new();
    private readonly Border _offlinePill = new();
    private readonly global::Microsoft.UI.Xaml.DispatcherTimer _offlineTimer = new() { Interval = TimeSpan.FromSeconds(5) };
    private DateTime? _offlineSince;
    private bool _pillDismissed;
    private readonly global::Microsoft.UI.Xaml.DispatcherTimer _inboxTimer = new() { Interval = TimeSpan.FromSeconds(60) };
    private readonly global::Microsoft.UI.Xaml.DispatcherTimer _reminderTimer = new() { Interval = TimeSpan.FromMinutes(5) };
    private long _remindersFor = -1;
    // what the tray icon shows, readable by a UI test (the icon itself is not): one pixel, no hit testing
    private readonly TextBlock _trayProbe = new() { Text = "Tray", FontSize = 1, Width = 1, Height = 1, Opacity = 0.01, IsHitTestVisible = false, HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Bottom };
    private static bool _toldHotkey;
    private static readonly bool ForceOffline = Environment.GetEnvironmentVariable("NOTIVELO_FORCE_OFFLINE") == "1";

    private readonly string? _server;

    public ShellView(INotesSource source, Action? signOut = null, string? server = null)
    {
        _server = server;
        _source = source;
        ThemeBrushes.ApplyAccent(AppSettings.Accent);
        InitializeComponent();
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(_trayProbe, "tray-state");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(_trayProbe, "Tray");
        _pageId = source.InitialPageId;
        AppSettings.Account = source.UserId ?? "";   // where this account left off (AppSettings.Place)
        RestoreStart();   // the last area, Tasks view and page on this device (ShellView.Opening)
        _rail = new RailView(source, signOut);
        _sidebar = new SidebarView(source);
        _pagesPanel = new SidebarView(source, pagesOnly: true);
        _page = new PageView(source);
        TaskActions.ShownPage = () => _route == AppRoute.Notes ? _pageId : null;
        _tasks = new TasksView(source);
        if (_startCalendar) { _tasks.StartAsCalendar(_taskView); _startCalendar = false; }   // a last area of "calendar" (before Calendar moved into Tasks)
        _settings = new SettingsView(source, () => _theme, m => SetTheme(m), signOut, server);
        Root.Children.Add(BuildOfflinePill());
        Root.Children.Add(_overlay);
        Root.Children.Add(_trayProbe);
        Grid.SetRowSpan(_trayProbe, 2);
        Grid.SetRowSpan(_overlay, 2);
        _host = new ShellHost(source, _overlay)
        {
            Server = server,
            OpenPage = id => { _overlay.CloseAll(); _source.FollowPage(id); _pageId = id; _shownTrashed = _source.IsTrashedPage(id) ? id : null; _route = AppRoute.Notes; Refresh(); },
            OpenTask = id => TaskSheet.Show(_host!, id),
            OpenSearch = () => { if (!_overlay.IsOpen) SearchPalette.Show(_host!); },
            OpenTrash = () => TrashDialog.Show(_host!),
            OpenQuickAdd = s => QuickAddDialog.Show(_host!, s),
            OpenSettings = () => { _overlay.CloseAll(); GoTo(AppRoute.Settings); },
            OpenSettingsAt = section => { _overlay.CloseAll(); _settings.Show(section); GoTo(AppRoute.Settings); },
            OpenShortcuts = () => ShortcutSheet.Show(_host!),
            OpenFeedback = () => FeedbackDialog.Show(_host!, FeedbackPagePath),
            OpenSavedView = v => { _overlay.CloseAll(); _tasks.OpenSavedView(v); _taskView = SavedViewRules.BaseOf(v.QueryJson); _route = AppRoute.Tasks; Refresh(); },
            NewTasksView = () => { _overlay.CloseAll(); _tasks.NewView(); _taskView = TaskViewKind.All; _route = AppRoute.Tasks; Refresh(); },
            SaveTasksView = () => _tasks.SaveView(),
            OpenTasksForPage = id => { _overlay.CloseAll(); _tasks.ShowPage(id); _taskView = TaskViewKind.All; _route = AppRoute.Tasks; Refresh(); },
            TasksState = () => _tasks.StateOf(_taskView),
            TasksShownView = () => _tasks.ShownOn(_taskView),
        };
        WireLeft9();
        WireHistory();
        _rail.Host = _host; _sidebar.Host = _host; _pagesPanel.Host = _host; _tasks.Host = _host; _page.Host = _host; _settings.Host = _host;
        KeyDown += OnShellKey;
        PreviewKeyDown += OnShellPreviewKey;
        // pictures and files added in a box (upload errors, saved files) report through the shell's toasts
        Action<string, bool> notice = (t, err) => _host.Toast(t, err);
        Action<string> sourceNotice = t => DispatcherQueue.TryEnqueue(() => _host.Toast(t));
        Loaded += (_, _) => _source.Notice += sourceNotice;
        Unloaded += (_, _) => _source.Notice -= sourceNotice;
        // M7: a page made offline got the server's id; the shown page follows (before the tree redraw drops the old id)
        Action<string, string> remapped = (from, to) => { if (_pageId == from) _pageId = to; if (_shownTrashed == from) _shownTrashed = to; _history.Rename(from, to); };
        Loaded += (_, _) => _source.PageIdRemapped += remapped;
        Unloaded += (_, _) => _source.PageIdRemapped -= remapped;
        Loaded += (_, _) => BoxTextView.Notice += notice;
        Unloaded += (_, _) => BoxTextView.Notice -= notice;

        var ribbonStack = new StackPanel();
        ribbonStack.Children.Add(_ribbon);
        ribbonStack.Children.Add(_inkBar);
        RibbonHost.Child = ribbonStack;
        InkTool.Shared.Changed += UpdateInkBar;
        RailHost.Child = _rail;
        SidebarHost.Child = _sidebar;
        PagesHost.Child = _pagesPanel;
        PageCard.Child = _page;
        TasksHost.Child = _tasks;
        SettingsHost.Child = _settings;
        SidebarCell.Children.Add(new PanelResizer(Notivelo.Windows.Text.L10n.PanelResizeSidebar, "sidebar-resizer", SidebarMin, SidebarMax, SidebarDefault,
            () => _sidebarWidth, (w, keep) => { _sidebarWidth = w; ApplySidebar(); if (keep) AppSettings.SidebarWidth = w; }));
        PagesCell.Children.Add(new PanelResizer(Notivelo.Windows.Text.L10n.PanelResizePages, "pages-resizer", PagesMin, PagesMax, PagesDefault,
            () => _pagesWidth, (w, keep) => { _pagesWidth = w; ApplySidebar(); if (keep) AppSettings.PagesWidth = w; }));

        // a view button on the rail also brings a hidden sidebar back (the web's Rail.tsx)
        _rail.RouteChanged += r => { if (!_sidebarOpen) { _sidebarOpen = true; ApplySidebar(); _rail.SetSidebarOpen(true); } GoTo(r); };
        _ribbon.Invoked += OnRibbon;
        _ribbon.TaskState = () => _tasks.State;
        _ribbon.TasksSelecting = () => _tasks.Selecting;
        _ribbon.TasksDirty = () => _tasks.Dirty;
        _sidebar.NotebookOpened += OpenNotebook;
        _ribbon.MenuRequested += (tip, anchor) =>
        {
            if (tip == "Saved views") _tasks.ShowSavedViews(anchor);
            else _tasks.ShowMenu(tip, anchor);
        };
        _tasks.StateChanged += () => { _ribbon.Refresh(); if (_route == AppRoute.Tasks) _sidebar.Refresh(); };
        _ribbon.PageSettingChosen += OnPageSetting;
        _ribbon.OutlineRequested += anchor => _page.ShowOutline(anchor);
        // the bell: the unread count on sign-in, when the window comes to the front and every minute
        Action activated = () => DispatcherQueue.TryEnqueue(() => { _host.Inbox.Refresh(false); _ = _source.SyncNow(false); });   // M7: pull the change feed on activation
        Loaded += (_, _) => { MainWindow.WindowActivated += activated; _inboxTimer.Start(); _host.Inbox.Refresh(false); };
        Unloaded += (_, _) => { MainWindow.WindowActivated -= activated; _inboxTimer.Stop(); TaskbarBadge.Set(0); MainWindow.SetTodayCount(0); };
        _inboxTimer.Tick += (_, _) => _host.Inbox.Refresh(false);
        // missed @mentions: a notice on sign-in or restore and when the window comes to the front
        WireMentionCatchUp();
        // reminder toasts: planned from the core's reminders on sign-in, every 5 minutes and when the task list changed
        _reminderTimer.Tick += (_, _) => _ = ReminderToasts.SyncAsync(_source);
        Action<Dictionary<string, string>, IDictionary<string, string>> toastTapped = (a, input) => DispatcherQueue.TryEnqueue(() => OnReminderToast(a, input));
        Loaded += (_, _) => { _reminderTimer.Start(); ReminderToasts.RegisterActivation(); ReminderToasts.Activated += toastTapped; _ = ReminderToasts.SyncAsync(_source); };
        Unloaded += (_, _) => { _reminderTimer.Stop(); ReminderToasts.Activated -= toastTapped; ReminderToasts.Clear(); };
        _rail.ToggleSidebar += () => { _sidebarOpen = !_sidebarOpen; ApplySidebar(); _rail.SetSidebarOpen(_sidebarOpen); };
        _rail.CurrentTheme = () => _theme;
        _rail.ThemeSelected += m => SetTheme(m);
        // a favourite of another workspace opens there (FollowPage does nothing for a page of the workspace in hand)
        _sidebar.PageSelected += id => { _source.FollowPage(id); _pageId = id; _route = AppRoute.Notes; Refresh(); };
        _pagesPanel.PageSelected += id => { _source.FollowPage(id); _pageId = id; _route = AppRoute.Notes; Refresh(); };
        // a click on a section (the web's sectionTarget): it is the open section; its last page opens through PageSelected
        Action<string> sectionOpened = id => { _openSection = id; _sectionPlace = id; _openSectionAt = _pageId; _route = AppRoute.Notes; Refresh(); };
        _sidebar.SectionOpened += sectionOpened;
        _pagesPanel.SectionOpened += sectionOpened;
        // The same hold as a clicked section, without leaving the page: it lasts until another page is opened. The move's tree change redraws.
        Action<string> sectionKept = id => { _openSection = id; _sectionPlace = null; _openSectionAt = _pageId; };
        _host.OpenPageId = () => _pageId;
        _host.SectionKept += sectionKept;
        Action pagesPanel = () => DispatcherQueue.TryEnqueue(ApplySidebar);
        Loaded += (_, _) => AppSettings.PagesPanelChanged += pagesPanel;
        Unloaded += (_, _) => AppSettings.PagesPanelChanged -= pagesPanel;
        _page.TaskOpened += id => _host.OpenTask(id);
        _page.PageOpened += id => { _pageId = id; _shownTrashed = _source.IsTrashedPage(id) ? id : null; _route = AppRoute.Notes; Refresh(); };
        // The source loads and syncs in the background and says so here (always on the UI thread).
        _source.Changed += (_, _) => Refresh();
        Unloaded += (_, _) => _source.OpenPage(null);
        _sidebar.TaskViewSelected += v => { _tasks.LeaveSavedView(); _taskView = v; Refresh(); };

        // System follows Windows' light / dark setting live
        _ui.ColorValuesChanged += (_, _) => DispatcherQueue.TryEnqueue(() => { if (_theme == ThemeMode.System) ApplyTheme(); });
        _offlineTimer.Tick += (_, _) => UpdateOffline();
        Loaded += (_, _) => AppSettings.FullWidthChanged += OnFullWidthChanged;
        Unloaded += (_, _) => AppSettings.FullWidthChanged -= OnFullWidthChanged;
        Loaded += (_, _) => { _offlineTimer.Start(); UpdateOffline(); };
        // a fresh launch has no focused element, so the shell's shortcuts (Ctrl+P, Ctrl+K ...) would go nowhere: give the first control the keyboard
        Loaded += (_, _) => DispatcherQueue.TryEnqueue(() =>
        {
            try
            {
                if (XamlRoot is not null && FocusManager.GetFocusedElement(XamlRoot) is null
                    && FocusManager.FindFirstFocusableElement(this) is Control first) first.Focus(FocusState.Programmatic);
            }
            catch { /* focus is a convenience */ }
        });
        Loaded += (_, _) => { if (!_toldHotkey && MainWindow.HotkeyProblem is { } problem) { _toldHotkey = true; _host.Toast(problem, true); } };
        Loaded += (_, _) => StartUpdateCheck();
        // after the sign-in import from the old Tauri app (SignInImport): its one-time hint
        Loaded += (_, _) => { if (_source is CoreNotesSource && AppSettings.ImportHintPending) { AppSettings.ImportHintPending = false; _host.Toast(SignInImport.Hint); } };
        // after "Create account": which account is signed in, with Sign out (the web's SignedInAsNotice)
        Loaded += (_, _) =>
        {
            if (AppSession.SignedUpAs is not { Length: > 0 } email || signOut is null) return;
            AppSession.SignedUpAs = null;
            _host!.Toast(Notivelo.Windows.Text.L10n.LoginSignedInAs(email), Notivelo.Windows.Text.L10n.LoginSignedInAsSignOut, () => SignOutDialog.Start(_host!.Overlay, _source.PrepareSignOut, signOut!), stay: TimeSpan.FromSeconds(20));
        };
        // the one-time "Welcome to the new Notivelo" sheet (2.0), after the first layout so it sits over the loaded shell
        Loaded += (_, _) => DispatcherQueue.TryEnqueue(Microsoft.UI.Dispatching.DispatcherQueuePriority.Low, () => WelcomeDialog.Offer(_host!));
        Unloaded += (_, _) => _offlineTimer.Stop();
        SizeChanged += (_, e) => ApplyBreakpoints(e.NewSize.Width);
        ApplyTheme();
        ApplySidebar();
        Refresh();
        DevShow();
    }

    /// <summary>Dev hook for passive screenshots (NOTIVELO_SHOW=search:text | trash | task:id | menu-section:id | menu-page:id | menu-notebook; loopback NOTIVELO_SERVER only):
    /// opens that overlay once the window has settled. No input is synthesised.</summary>
    private async void DevShow()
    {
        var spec = Environment.GetEnvironmentVariable("NOTIVELO_SHOW");
        if (string.IsNullOrEmpty(spec) || !(Environment.GetEnvironmentVariable("NOTIVELO_SERVER") ?? "").Contains("127.0.0.1")) return;
        await Task.Delay(2500);
        var i = spec.IndexOf(':');
        var kind = i < 0 ? spec : spec[..i]; var arg = i < 0 ? "" : spec[(i + 1)..];
        var at = new global::Windows.Foundation.Point(150, 190);
        switch (kind)
        {
            case "search": SearchPalette.Show(_host, arg); break;
            case "trash": await _source.Delete(TreeKind.Page, "geometry"); await _source.Delete(TreeKind.Page, "converted"); TrashDialog.Show(_host); break;
            case "task": TaskSheet.Show(_host, arg); break;
            case "menu-notebook": if (_source.Notebooks.FirstOrDefault() is { } nb) _host.Tree.NotebookMenu(_sidebar, nb); break;
            case "menu-section":
                foreach (var n in _source.Notebooks) foreach (var s in n.Sections) if (s.Id == arg) _host.Tree.SectionMenu(null, n, s, at);
                break;
            case "menu-page":
                foreach (var n in _source.Notebooks) foreach (var s in n.Sections) foreach (var p in s.Pages) if (p.Id == arg) _host.Tree.PageMenu(null, p, at);
                break;
        }
    }

    /// <summary>Dev/test hook (NOTIVELO_ROUTE=tasks|calendar|notes): start on another route.</summary>
    public void Navigate(AppRoute route, TaskViewKind? view = null) { if (view is { } v) _taskView = v; GoTo(route); }

    /// <summary>Show a route. Settings keeps the sidebar of the route it was opened from and the ribbon's back arrow returns to it.</summary>
    private void GoTo(AppRoute route)
    {
        // Calendar is the Tasks view shown as a calendar now (design §5): the old route lands there
        if (route == AppRoute.Calendar) { route = AppRoute.Tasks; if (_taskView == TaskViewKind.Team) _taskView = TaskViewKind.MyTasks; _tasks.StartAsCalendar(_taskView); }
        if (route == AppRoute.Settings && _route != AppRoute.Settings) { _before = _route; _settings.CheckServerAdmin(); }
        if (route != AppRoute.Settings) _source.FocusWorkspace(null);   // Settings › Workspaces' workspace only while Settings is open
        _route = route;
        Refresh();
    }

    /// <summary>The ribbon buttons that do something outside the page: New task (Tasks, Calendar), the Calendar's navigation, Settings' back arrow.</summary>
    /// <summary>A reminder toast was tapped: Open task shows the task; Snooze moves the reminder (the core's snooze with a push's token, else this PC's toast).</summary>
    private async void OnReminderToast(Dictionary<string, string> args, IDictionary<string, string> input)
    {
        // a server (WNS) toast: snooze needs no session, open goes to the path or the task
        if (PushRules.Parse(args) is { } push)
        {
            if (push.Kind == PushToastKind.Snooze)
            {
                var err = await Task.Run(() => PushRegistration.Snooze(PushRegistration.ServerUrl, push.SnoozeToken!, push.Option!));
                _host.Toast(err ?? "Snoozed", err is not null);
                return;
            }
            MainWindow.Instance?.Activate();
            if (PushRules.LinkOf(push.Url) is { } l && Notivelo.Windows.Text.Left12Rules.ParseLink(l) is { } parsed) FollowLink(parsed);
            else if (push.TaskId is { Length: > 0 } id) _host.OpenTask(id);
            return;
        }
        var action = args.GetValueOrDefault("action", "open");
        if (action == "snooze")
        {
            var option = input.TryGetValue("snooze", out var o) ? o : "10m";
            _host.Toast(await ReminderToasts.SnoozeAsync(_source, args, option));
            return;
        }
        MainWindow.Instance?.Activate();
        if (args.GetValueOrDefault("task", "") is { Length: > 0 } task) _host.OpenTask(task);
    }

    private void OnRibbon(string tip)
    {
        switch (tip)
        {
            case "New task": QuickAddDialog.Show(_host, null); break;
            case "Print" when _route == AppRoute.Notes: _page.Print(); break;
            case "Print" when _route == AppRoute.Tasks: PrintTasks(); break;
            case "Templates" when _route == AppRoute.Notes: _page.OpenTemplates(); break;
            case "Import Markdown" when _route == AppRoute.Notes: ImportMarkdownIntoNewPage(); break;
            case "Import OneNote" when _route == AppRoute.Notes: ImportFromOneNote(); break;
            case "New page" when _route == AppRoute.Notes && _pageId is null: SectionRibbonNewPage(false); break;
            case "New page from template" when _route == AppRoute.Notes && _pageId is null: SectionRibbonNewPage(true); break;
            case "New section" when _route == AppRoute.Notes && _pageId is null: SectionRibbonNewSection(); break;
            case "New notebook" when _route == AppRoute.Notes && _pageId is null: _host.Tree.NewNotebook(); break;
            case "Full width" when _route == AppRoute.Notes: SetFullWidth(!AppSettings.FullWidth); break;
            case "Today" or "Upcoming" or "My Tasks" or "All tasks" when _route == AppRoute.Tasks:
                _tasks.LeaveSavedView();
                _taskView = tip switch { "Today" => TaskViewKind.Today, "Upcoming" => TaskViewKind.Upcoming, "My Tasks" => TaskViewKind.MyTasks, _ => TaskViewKind.All };
                Refresh(); break;
            // Calendar inside Tasks: List | Calendar, and the calendar's own group
            case "List" or "Calendar" when _route == AppRoute.Tasks: _tasks.SetPresentation(tip == "Calendar"); _ribbon.Refresh(); break;
            case "Previous" when _route == AppRoute.Tasks: _tasks.CalendarStep(-1); break;
            case "Next" when _route == AppRoute.Tasks: _tasks.CalendarStep(1); break;
            case "Week" or "Month" when _route == AppRoute.Tasks: _tasks.CalendarWeek(tip == "Week"); _ribbon.Refresh(); break;
            case "Clear filters" or "Reset" when _route == AppRoute.Tasks: _tasks.Reset(); break;
            case "Completed" when _route == AppRoute.Tasks: _tasks.ToggleCompleted(); break;
            case "Select tasks" or "Done selecting" when _route == AppRoute.Tasks: _tasks.ToggleSelectMode(); break;
            case "Save view" when _route == AppRoute.Tasks: _tasks.SaveView(); break;
            case "Back" when _route == AppRoute.Settings: GoTo(_before == AppRoute.Settings ? AppRoute.Notes : _before); break;
            default: if (tip == Notivelo.Windows.Text.L10n.WindowsTasksGoToToday && _route == AppRoute.Tasks) _tasks.CalendarToday(); break;
        }
    }

    /// <summary>View > Full width (native only, per device; the ribbon's View group and Settings > Appearance).</summary>
    internal void SetFullWidth(bool on)
    {
        AppSettings.FullWidth = on;   // the change notification below re-lays the page and refreshes the ribbon
    }

    private void OnFullWidthChanged() { _page.ApplyFullWidth(); _ribbon.Refresh(); }

    /// <summary>Print task view (the ribbon's Print, Ctrl+P): the list as it is laid out, through Windows' print dialog.</summary>
    private void PrintTasks()
    {
        var (content, title) = _tasks.PrintTarget();
        if (content is null) { _host.Toast("There is nothing to print yet", true); return; }
        _ = PagePrint.ShowViewAsync(_host, content, title, ThemeBrushes.Get("Bg", this));
    }

    /// <summary>Page colour or Rule lines from the ribbon: written by the source, an error as a toast.</summary>
    private async void OnPageSetting(string kind, string value)
    {
        if (_pageId is not { } id) return;
        var err = await _source.SetPageSetting(id, kind, value);
        if (err is not null) _host.Toast(err, true);
    }

    /// <summary>The in-app path the person is on, as the web sends it with feedback (no query, no hash).</summary>
    private string? FeedbackPagePath() => Notivelo.Windows.Text.FeedbackRules.PagePath(_source.CurrentWorkspaceId,
        _route switch { AppRoute.Tasks => "tasks", AppRoute.Calendar => "calendar", AppRoute.Settings => "settings", _ => _pageId is null ? "notes" : "page" }, _pageId);

    public void SetTheme(ThemeMode m, bool persist = true)
    {
        _theme = m; ApplyTheme();
        if (persist) AppSettings.Theme = ShellRules.ThemeKey(m);
    }

    /// <summary>Windows is set to dark apps (NOTIVELO_SYSTEM_THEME=dark|light overrides it for the tests).</summary>
    private bool SystemIsDark()
    {
        switch (Environment.GetEnvironmentVariable("NOTIVELO_SYSTEM_THEME")?.ToLowerInvariant())
        {
            case "dark": return true;
            case "light": return false;
        }
        try { var c = _ui.GetColorValue(global::Windows.UI.ViewManagement.UIColorType.Background); return c.R < 128; } catch (Exception) { return false; }
    }

    // ---- offline pill (Apple's OfflineBanner): after 30 s without a connection, a small pill at the bottom centre; its x keeps it away until the next reconnect ----

    private UIElement BuildOfflinePill()
    {
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, VerticalAlignment = VerticalAlignment.Center };
        row.Children.Add(new Border { Width = 7, Height = 7, CornerRadius = new CornerRadius(3.5), Background = ThemeBrushes.Get("Warn", ElementTheme.Dark), VerticalAlignment = VerticalAlignment.Center });
        _offlineText = Ui.Text(ShellRules.OfflineText, 11.5, ThemeBrushes.Get("TextMuted", ElementTheme.Dark), 500).With(t => t.VerticalAlignment = VerticalAlignment.Center);
        row.Children.Add(_offlineText);
        var x = Ui.IconButton("x", 12, 22, 22, "Dismiss");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(x, "offline-pill-x");
        x.Click += (_, _) => { _pillDismissed = true; UpdateOffline(); };
        row.Children.Add(x);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(row, "offline-pill");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(row, ShellRules.OfflineText);
        _offlineRow = row;
        _offlinePill.Child = row;
        _offlinePill.Padding = new Thickness(12, 4, 4, 4);
        _offlinePill.CornerRadius = new CornerRadius(16);
        _offlinePill.BorderThickness = new Thickness(1);
        _offlinePill.HorizontalAlignment = HorizontalAlignment.Center;
        _offlinePill.VerticalAlignment = VerticalAlignment.Bottom;
        _offlinePill.Margin = new Thickness(0, 0, 0, 16);
        _offlinePill.RequestedTheme = ElementTheme.Dark;
        _offlinePill.Background = ThemeBrushes.Get("BgElevated", ElementTheme.Dark);
        _offlinePill.BorderBrush = ThemeBrushes.Get("Border", ElementTheme.Dark);
        _offlinePill.Visibility = Visibility.Collapsed;
        Grid.SetRowSpan(_offlinePill, 2);
        return _offlinePill;
    }

    private void UpdateOffline()
    {
        var off = _source.IsOffline;
        if (off && _offlineSince is null) _offlineSince = DateTime.UtcNow;
        if (!off) { _offlineSince = null; _pillDismissed = false; }
        _offlinePill.Visibility = ShellRules.ShowOfflinePill(_offlineSince, DateTime.UtcNow, _pillDismissed, ForceOffline) ? Visibility.Visible : Visibility.Collapsed;
        // M7: how many changes wait for the connection
        var text = OfflineRules.PillText(_source.PendingChanges);
        if (_offlineText is { } tb && tb.Text != text)
        {
            tb.Text = text;
            if (_offlineRow is { } r) Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(r, text);
        }
    }

    private TextBlock? _offlineText;
    private StackPanel? _offlineRow;

    // Dev hook (NOTIVELO_PAGE=<part of a title>): open that page as soon as the tree has loaded.
    /// <summary>The page the person opened from the Trash (or from a task): it stays shown, read-only, though it is no longer in the tree.</summary>
    private string? _shownTrashed;

    private string? _devPage = Environment.GetEnvironmentVariable("NOTIVELO_PAGE");

    /// <summary>The page last put in the Recent list (so a redraw of the same page does not read the settings again).</summary>
    private string? _visited;

    private void Refresh()
    {
        if (_restorePending) RestoreNotes();
        OpenWorkspacePlace();
        if (_devPage is not null && _pageId is null)
        {
            var hit = _source.RecentPages(500).FirstOrDefault(r => r.Page.Title.Contains(_devPage, StringComparison.OrdinalIgnoreCase));
            if (hit.Page is not null) { _pageId = hit.Page.Id; _route = AppRoute.Notes; _devPage = null; }
        }
        // a page that was deleted (or moved to the Trash) is no longer the one shown
        if (_pageId is not null && _source.CanEditTree && !_source.Loading && _source.PageTitleOf(_pageId) is null
            && !(_shownTrashed == _pageId && _source.IsTrashedPage(_pageId))) _pageId = null;
        // an opened page leads the sidebar's Recent group (the web's sidebar.visit)
        if (_route == AppRoute.Notes && _pageId is { } seen && seen != _visited)
        {
            _visited = seen;
            var was = AppSettings.RecentPages();
            if (was.Count == 0 || was[0] != seen) AppSettings.SetRecentPages(Notivelo.Windows.Text.Left9Rules.Visit(was, seen));
        }
        // The page is open (a live page) only while it is shown; leaving the Notes view closes it.
        _source.OpenPage(_route == AppRoute.Notes ? _pageId : null);
        _rail.SetRoute(_route);
        UpdateSidebars();
        UpdateOffline();
        var due = _source.GetTaskCounts().Today;
        TaskbarBadge.Set(due);
        MainWindow.SetTodayCount(due);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetItemStatus(_trayProbe, TrayRules.Readout(due, TrayRules.AppName, HotkeyService.QuickCapture, MainWindow.HotkeyProblem));
        if (_source.TasksVersion != _remindersFor) { _remindersFor = _source.TasksVersion; if (IsLoaded) _ = ReminderToasts.SyncAsync(_source, true); }
        if (_page.PageId == _pageId) _page.Refresh(); else _page.SetPage(_pageId);
        _tasks.SetView(_taskView);
        PageCard.Visibility = _route == AppRoute.Notes ? Visibility.Visible : Visibility.Collapsed;
        TasksHost.Visibility = _route == AppRoute.Tasks ? Visibility.Visible : Visibility.Collapsed;
        CalendarHost.Visibility = Visibility.Collapsed;   // the Calendar is inside Tasks (TasksView hosts it)
        SettingsHost.Visibility = _route == AppRoute.Settings ? Visibility.Visible : Visibility.Collapsed;
        ApplyBreakpoints(ActualWidth);
        RememberPlace();
        QueuePlace();
    }

    /// <summary>Ctrl+K (and Ctrl+Shift+F, Apple's Search shortcut) open the search palette. A focused box handles Ctrl+K itself (the link editor) and never lets it get here.</summary>
    private void OnShellKey(object sender, KeyRoutedEventArgs e)
    {
        if (e.Handled) return;
        if (e.Key == global::Windows.System.VirtualKey.F6 && !_overlay.IsOpen && CycleRegion(InputKeyboardSource.GetKeyStateForCurrentThread(global::Windows.System.VirtualKey.Shift).HasFlag(global::Windows.UI.Core.CoreVirtualKeyStates.Down)))
        {
            e.Handled = true;
            return;
        }
        var ctrl = InputKeyboardSource.GetKeyStateForCurrentThread(global::Windows.System.VirtualKey.Control).HasFlag(global::Windows.UI.Core.CoreVirtualKeyStates.Down);
        var shift = InputKeyboardSource.GetKeyStateForCurrentThread(global::Windows.System.VirtualKey.Shift).HasFlag(global::Windows.UI.Core.CoreVirtualKeyStates.Down);
        var alt = InputKeyboardSource.GetKeyStateForCurrentThread(global::Windows.System.VirtualKey.Menu).HasFlag(global::Windows.UI.Core.CoreVirtualKeyStates.Down);
        var typing = Typing(e);
        // the web's plain keys (commands.tsx), only while nothing is being typed and no dialog is open: Q new task, N new page, G starts "G then letter"
        if (!typing && !_overlay.IsOpen)
        {
            if (ShellKeys.StartsGoTo(ctrl, shift, alt, (int)e.Key)) { _goToAt = Environment.TickCount64; e.Handled = true; return; }
            if (ShellKeys.Plain(ctrl, shift, alt, (int)e.Key) is var plain and not ShellKey.None)
            {
                e.Handled = true;
                RunShellKey(plain);
                return;
            }
        }
        // Ctrl+/ opens the keyboard-shortcut sheet anywhere; a bare ? (Shift+/) does when no text field has the keyboard
        if ((int)e.Key == 191)
        {
            if (ShellRules.OpensShortcuts(ctrl, shift, typing, ctrl ? "/" : shift ? "?" : "/"))
            {
                e.Handled = true;
                ShortcutSheet.Show(_host);
                return;
            }
        }
        if (ShellKeys.Of(ctrl, shift, alt, (int)e.Key) is var act and not ShellKey.None)
        {
            // Ctrl+1 in a box being edited is the editor's (the line becomes a task), never Today, even when the engine had nothing to do
            if (act == ShellKey.Today && BoxTextView.Focused is not null) { e.Handled = true; return; }
            // Ctrl+F1 (the ribbon) and F11 (full screen) work over a dialog too, as on the web; the rest wait for it to close
            if (act is ShellKey.ToggleRibbon or ShellKey.FullScreen || !_overlay.IsOpen)
            {
                e.Handled = true;
                RunShellKey(act);
                return;
            }
        }
        // F3 / Shift+F3: the next or previous match of find in page (it opens the bar when it is shut)
        if (e.Key == global::Windows.System.VirtualKey.F3 && !ctrl && !alt && _route == AppRoute.Notes && _pageId is not null && !_overlay.IsOpen)
        {
            e.Handled = true;
            _page.FindStep(shift ? -1 : 1);
            return;
        }
        if (!ctrl) return;
        // Ctrl+F: find in the open page (the Mac's Edit > Find); Ctrl+K and Ctrl+Shift+F stay the search over every page
        if (e.Key == global::Windows.System.VirtualKey.F && !shift && !alt && _route == AppRoute.Notes && _pageId is not null && !_overlay.IsOpen)
        {
            e.Handled = true;
            _page.ShowFind();
            return;
        }
        // no box has the keyboard: undo/redo still reach the live page (a box's own key handling marks the key handled first)
        if (_route == AppRoute.Notes && (e.Key == global::Windows.System.VirtualKey.Z || e.Key == global::Windows.System.VirtualKey.Y)
            && !_overlay.IsOpen && e.OriginalSource is not TextBox)
        {
            var undo = e.Key == global::Windows.System.VirtualKey.Z && !shift;
            if (_page.Undo(undo) is not null) e.Handled = true;
            return;
        }
        // the Tasks and Calendar views (not Settings): undo/redo of the batch task changes made there
        if (_route is (AppRoute.Tasks or AppRoute.Calendar) && !alt && (e.Key == global::Windows.System.VirtualKey.Z || e.Key == global::Windows.System.VirtualKey.Y)
            && !_overlay.IsOpen && e.OriginalSource is not TextBox)
        {
            if (_source.StepTasks(e.Key == global::Windows.System.VirtualKey.Z && !shift)) e.Handled = true;
            return;
        }
        if (e.Key == global::Windows.System.VirtualKey.P && !shift && _route == AppRoute.Tasks && !_overlay.IsOpen)
        {
            e.Handled = true;
            PrintTasks();
            return;
        }
        if (e.Key == global::Windows.System.VirtualKey.P && !shift && _route == AppRoute.Notes && !_overlay.IsOpen)
        {
            e.Handled = true;
            _page.Print();
            return;
        }
        if ((e.Key == global::Windows.System.VirtualKey.K && !shift) || (e.Key == global::Windows.System.VirtualKey.F && shift))
        {
            e.Handled = true;
            // Ctrl+K toggles the palette (the web's app.palette): a second press closes it
            if (e.Key == global::Windows.System.VirtualKey.K && SearchPalette.CloseIfOpen()) return;
            _host.OpenSearch();
        }
    }

    /// <summary>When a plain G was pressed (Environment.TickCount64), while the "G then letter" sequence waits for its letter; 0 when none waits.</summary>
    private long _goToAt;

    /// <summary>Whether a text field or a box being edited has the keyboard (the web's isTyping: plain keys are text there).</summary>
    private static bool Typing(KeyRoutedEventArgs e) =>
        e.OriginalSource is TextBox or RichEditBox or PasswordBox || BoxTextView.Focused is not null;

    /// <summary>The letter of a "G then letter" sequence (the web's nav.* commands). Read on the way down, before a focused task row takes A, R, S... as its own keys.</summary>
    private void OnShellPreviewKey(object sender, KeyRoutedEventArgs e)
    {
        bool Down(global::Windows.System.VirtualKey k) => InputKeyboardSource.GetKeyStateForCurrentThread(k).HasFlag(global::Windows.UI.Core.CoreVirtualKeyStates.Down);
        // Alt+Left / Alt+Right: taken before a focused box or list sees the arrow
        if (!_overlay.IsOpen && ShellKeys.History(Down(global::Windows.System.VirtualKey.Control), Down(global::Windows.System.VirtualKey.Shift), Down(global::Windows.System.VirtualKey.Menu), (int)e.Key) is var history and not ShellKey.None)
        {
            e.Handled = true;
            _goToAt = 0;
            RunShellKey(history);
            return;
        }
        if (_goToAt == 0) return;
        if (e.Key is global::Windows.System.VirtualKey.Shift or global::Windows.System.VirtualKey.Control or global::Windows.System.VirtualKey.Menu
            or global::Windows.System.VirtualKey.LeftShift or global::Windows.System.VirtualKey.RightShift or global::Windows.System.VirtualKey.LeftControl
            or global::Windows.System.VirtualKey.RightControl or global::Windows.System.VirtualKey.LeftMenu or global::Windows.System.VirtualKey.RightMenu) return;
        var waited = Environment.TickCount64 - _goToAt;
        _goToAt = 0;
        if (waited >= ShellKeys.SequenceTimeoutMs || Typing(e) || _overlay.IsOpen) return;
        var to = ShellKeys.GoTo(Down(global::Windows.System.VirtualKey.Control), Down(global::Windows.System.VirtualKey.Shift), Down(global::Windows.System.VirtualKey.Menu), (int)e.Key);
        if (to == ShellKey.None) return;
        e.Handled = true;
        RunShellKey(to);
    }

    /// <summary>A page the quick-capture window just made: open it (the main window is already shown).</summary>
    public void OpenPageById(string id) => _host.OpenPage(id);

    /// <summary>The tray menu's Today, Upcoming and New Page.</summary>
    internal void RunShellKeyPublic(ShellKey k) => RunShellKey(k);

    /// <summary>The app-menu shortcuts (the Mac menu's New Page, New Task, the Go menu and Settings).</summary>
    private void RunShellKey(ShellKey k)
    {
        switch (k)
        {
            case ShellKey.Back: GoHistory(true); break;
            case ShellKey.Forward: GoHistory(false); break;
            case ShellKey.NewPage:
                if (!_source.CanEditTree) break;
                if (ShellKeys.SectionForNewPage(_source.Notebooks, _source.CurrentNotebookId, _route == AppRoute.Notes ? _pageId : null) is { } sec) _host.Tree.NewPage(sec);
                else _host.Toast("Create a notebook first");
                break;
            // on an open page the new task goes on that page (the web's tasks.new)
            case ShellKey.NewTask: _host.OpenQuickAdd(_route == AppRoute.Notes && _pageId is { } onPage && _shownTrashed is null ? new QuickAddDialog.Seed(PageId: onPage) : null); break;
            case ShellKey.QuickCapture: MainWindow.Instance?.ToggleQuickCapture(); break;
            case ShellKey.Settings: if (_route != AppRoute.Settings) _host.OpenSettings(); break;
            case ShellKey.Activity: _host.OpenSettingsAt("ws-activity"); break;
            case ShellKey.Trash: _host.OpenTrash(); break;
            case ShellKey.ToggleSidebar: RunCommand("app.sidebar"); break;
            case ShellKey.ToggleRibbon: _ribbon.ToggleCollapsed(); break;
            case ShellKey.FullScreen: MainWindow.Instance?.ToggleFullScreen(); break;
            // Ctrl+6 / G C: List | Calendar of the Tasks view (design §5: the shortcut toggles the presentation)
            case ShellKey.Calendar:
                if (_route == AppRoute.Tasks && _taskView != TaskViewKind.Team) _tasks.TogglePresentation();
                else GoTo(AppRoute.Calendar);
                break;
            case ShellKey.Notes: GoTo(AppRoute.Notes); break;
            default:
                _tasks.LeaveSavedView();   // as a click on the view's name
                _taskView = k switch { ShellKey.Today => TaskViewKind.Today, ShellKey.Upcoming => TaskViewKind.Upcoming, ShellKey.MyTasks => TaskViewKind.MyTasks, ShellKey.Team => TaskViewKind.Team, _ => TaskViewKind.All };
                GoTo(AppRoute.Tasks);
                break;
        }
    }

    /// <summary>The pen row shows under the ribbon of a page while Draw is on.</summary>
    private void UpdateInkBar() => _inkBar.Visibility = _route == AppRoute.Notes && InkTool.Shared.BarOpen ? Visibility.Visible : Visibility.Collapsed;

    private void ApplyBreakpoints(double width)
    {
        var mode = width >= 1280 ? RibbonMode.Full : width > 1023 ? RibbonMode.Compact : RibbonMode.Smallest;
        _ribbon.Update(_route, mode, _taskView, _route != AppRoute.Notes || _pageId is not null, width, _host.Tree.CanEditNotebook(_source.CurrentNotebookId));
        UpdateInkBar();
        ApplySidebar();
    }

    private void ApplyTheme()
    {
        var mode = ShellRules.Resolve(_theme, SystemIsDark());   // System is Light or Dark by what Windows is set to
        var chrome = mode == ThemeMode.Light ? ElementTheme.Light : ElementTheme.Dark;
        var page = mode == ThemeMode.Dark ? ElementTheme.Dark : ElementTheme.Light;
        Root.RequestedTheme = chrome;
        RibbonHost.RequestedTheme = chrome;
        RailHost.RequestedTheme = chrome;
        SidebarHost.RequestedTheme = chrome;
        PagesHost.RequestedTheme = chrome;
        // The main area: Hybrid shows the note page in the Light palette inset in dark chrome; other routes follow the chrome.
        MainHost.RequestedTheme = chrome;
        TasksHost.RequestedTheme = chrome;
        CalendarHost.RequestedTheme = chrome;
        SettingsHost.RequestedTheme = chrome;
        PageCard.RequestedTheme = page;
        MainWindow.Instance?.ApplyTitleBar(mode == ThemeMode.Light);
        MainHost.Background = (Brush)ThemeBrushes.Get(mode == ThemeMode.Light ? "Bg" : "BgSidebar", chrome);
        PageCard.Background = mode == ThemeMode.Hybrid ? Ui.Hex("#fcfcfa") : ThemeBrushes.Get("Bg", page);
        // Hybrid: the page is inset 6 pt with 12 pt top corners and a 1 pt dark ring; other themes run it edge to edge.
        var inset = mode == ThemeMode.Hybrid;
        PageCard.Margin = inset ? new Thickness(6, 6, 6, 0) : new Thickness(0);
        PageCard.CornerRadius = inset ? new CornerRadius(12, 12, 0, 0) : new CornerRadius(0);
        PageCard.BorderBrush = inset ? new SolidColorBrush(global::Windows.UI.Color.FromArgb(0x8C, 0, 0, 0)) : new SolidColorBrush(Colors.Transparent);
    }

    // ---- sidebar open/close and resize (6 pt grabber on its right edge, accent 2 pt line on hover/drag) ------------

    /// <summary>Below this width Settings hides the notes sidebar so its sections keep their room (the web's settings page shows no tree; Mac audit 87).</summary>
    private const double SettingsTreeMin = 1100;

    /// <summary>The window width from which the pages panel shows (the web's FOLD_QUERY, max-width 1199px).</summary>
    private const double PagesMinWindow = 1200;

    private void ApplySidebar()
    {
        var shown = _sidebarOpen && !(_route == AppRoute.Settings && ActualWidth > 0 && ActualWidth < SettingsTreeMin);
        SidebarColumn.Width = shown ? new GridLength(_sidebarWidth + 1) : new GridLength(0);
        SidebarCell.Visibility = shown ? Visibility.Visible : Visibility.Collapsed;
        var split = shown && _route == AppRoute.Notes && AppSettings.PagesPanel && ActualWidth >= PagesMinWindow;
        PagesColumn.Width = split ? new GridLength(_pagesWidth + 1) : new GridLength(0);
        PagesCell.Visibility = split ? Visibility.Visible : Visibility.Collapsed;
        if (split != _split) { _split = split; UpdateSidebars(); }
    }

    /// <summary>The open section: the one clicked last while its page (or none) stays open, else the open page's.</summary>
    private string? OpenSectionNow()
    {
        if (_openSection is not null && _pageId != _openSectionAt) _openSection = null;
        return _openSection ?? (_pageId is { } p ? _host.Tree.SectionOfPage(p) : null);
    }

    private void UpdateSidebars()
    {
        var open = OpenSectionNow();
        _sidebar.Update(_route == AppRoute.Settings ? _before : _route, _pageId, _taskView, open, _split);
        if (_split) _pagesPanel.Update(AppRoute.Notes, _pageId, _taskView, open, true);
    }
}
