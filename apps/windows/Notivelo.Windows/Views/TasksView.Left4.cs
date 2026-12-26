using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Windows.System;

namespace Notivelo.Windows.Views;

/// <summary>left4 on the Tasks view: saved views (open one, start a new one, save the filters) and bulk selection (a Select button, Ctrl and Shift clicks, the keyboard, and the bar
/// of Complete, Date, Priority, Assign, Delete). Apple's Bulk.swift and SavedViews.swift, the web's BulkBar.tsx and selection.ts.</summary>
internal sealed partial class TasksView
{
    private readonly TaskSelection _sel = new();
    private List<string> _order = new();
    private Dictionary<string, TaskItem> _byId = new();
    private Border? _bulkHost;
    private ScrollViewer? _scrollView;
    private bool _reveal;
    private readonly Dictionary<string, FrameworkElement> _rows = new();

    /// <summary>Tasks are being selected (the ribbon and the tests read it).</summary>
    public int Selected => _sel.Count;

    // ---- saved views ----

    /// <summary>Open a saved view on the view it was made from (<see cref="SavedViewRules.BaseOf"/>, which the shell then shows): its conditions replace that view's (kept on
    /// this device like the other view choices) until it is left.</summary>
    public void OpenSavedView(SavedView v)
    {
        LeaveSavedView();
        var kind = SavedViewRules.BaseOf(v.QueryJson);
        var s = StateOf(kind);
        SavedViewRules.Apply(SavedViewRules.FromQueryJson(v.QueryJson), s);
        // tasks across workspaces: the view's list | calendar and its workspaces (a shared view: its workspace; a view whose workspaces are gone keeps the filter
        // and asks to pick again)
        s.Calendar = v.Calendar; s.CalendarWeek = v.CalendarMode == "week";
        _openedViewId = v.Id; _openedOn = kind;
        if (TasksAcrossRules.FilterOf(v, _source.Workspaces) is { } ws) SetWorkspaces(ws);
        AppSettings.SetTaskView(kind.ToString(), StateOf(kind).ToJson());
        _sel.Clear();
        StateChanged?.Invoke();
    }

    /// <summary>"New view": All tasks from a clean slate.</summary>
    public void NewView()
    {
        LeaveSavedView();
        var all = StateOf(TaskViewKind.All);
        all.ClearAll();
        all.ResetTo(TaskViewState.Defaults(TaskViewKind.All));
        all.Calendar = false; all.CalendarWeek = false;
        AppSettings.SetTaskView(TaskViewKind.All.ToString(), all.ToJson());
        _sel.Clear();
        StateChanged?.Invoke();
    }

    /// <summary>The note's Task menu "Open in Tasks": All tasks keeps its conditions and gets a Page filter for this page (the summary line shows it; Clear filters
    /// takes it off).</summary>
    public void ShowPage(string pageId)
    {
        var all = StateOf(TaskViewKind.All);
        all.Pages = new() { pageId };
        AppSettings.SetTaskView(TaskViewKind.All.ToString(), all.ToJson());
        _sel.Clear();
        StateChanged?.Invoke();
    }

    /// <summary>"Save view": name the conditions of All tasks.</summary>
    public void SaveView()
    {
        if (Host is null) return;
        var key = View == TaskViewKind.All && OpenView is { } v ? SavedViewRules.BaseKeyOf(v.QueryJson) : "all";
        SavedViewsUi.Save(Host, StateOf(TaskViewKind.All), key, null, id => SavedAs(id, TaskViewKind.All));
    }

    /// <summary>A view was saved from what <paramref name="on"/> shows: it is now the one open there (one open on another view is left).</summary>
    private void SavedAs(string id, TaskViewKind on)
    {
        if (_openedViewId is not null && OpenedKind != on) LeaveSavedView();
        _openedViewId = id; _openedOn = on;
        Rebuild(); StateChanged?.Invoke();
    }

    public void ShowSavedViews(FrameworkElement anchor)
    {
        if (Host is null) return;
        SavedViewsUi.RibbonMenu(Host, anchor, StateOf(TaskViewKind.All), View == TaskViewKind.All, OpenView, SaveView);
    }

    /// <summary>The saved view the list is showing (its conditions are exactly the view's); null when none.</summary>
    public SavedView? ShownView => ShownOn(View);

    /// <summary>The same for the view the shell is about to show: All tasks shows any view its conditions match, the others the one opened on them.</summary>
    public SavedView? ShownOn(TaskViewKind kind) => kind == TaskViewKind.All ? SavedViewRules.Matching(_source.SavedViews, StateOf(kind))
        : OpenedOn(kind) is { } v && SavedViewRules.Same(StateOf(kind), v.QueryJson) ? v : null;

    private UIElement? ViewChip()
    {
        if (OpenView is not { } v) return null;
        var t = Ui.Text("Saved view: " + v.Name, 13, B("Accent"), 600);
        AutomationProperties.SetAutomationId(t, "tasks-view-name");
        AutomationProperties.SetName(t, "Saved view: " + v.Name);
        return t;
    }

    // ---- selecting ----

    private Button SelectButton()
    {
        var on = _sel.Sticky;
        var content = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
        content.Children.Add(new Icon("square-check-big", 15, on ? B("Accent") : B("Text2")));
        content.Children.Add(Ui.Text(on ? "Done" : "Select", 13, on ? B("Accent") : B("Text2"), 500));
        var b = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 34, Padding = new Thickness(10, 0, 10, 0), CornerRadius = new CornerRadius(8), Content = content };
        AutomationProperties.SetAutomationId(b, "tasks-select");
        AutomationProperties.SetName(b, on ? "Done selecting" : "Select tasks");
        AutomationProperties.SetItemStatus(b, on ? "selecting=1" : "selecting=0");
        b.Click += (_, _) => ToggleSelectMode();
        return b;
    }

    /// <summary>"Select tasks" is on (the ribbon's Select tasks / Done selecting shows it).</summary>
    public bool Selecting => _sel.Sticky;

    /// <summary>The ribbon's Select tasks / Done selecting and the list's Select: sticky selecting (select boxes on every row, a click anywhere on a row picks it,
    /// the bar shows "Click tasks to select them" until something is picked; actions keep the mode; Done or Esc ends it).</summary>
    public void ToggleSelectMode()
    {
        if (_sel.Sticky) _sel.Clear();
        else
        {
            if (_renameId is { } r) FinishRename(r, save: true, refocus: false);   // selecting suspends title editing
            _sel.Clear();
            _sel.BeginSticky();
        }
        RebuildKeepScroll();
        Focus(FocusState.Programmatic);   // the keys (Down, Space ...) then go to the list
    }

    private void RebuildKeepScroll()
    {
        var offset = _scrollView?.VerticalOffset ?? 0;
        Rebuild();
        if (offset > 0 && _scrollView is { } sv) { sv.Loaded += (_, _) => sv.ChangeView(null, offset, null, true); }
    }

    /// <summary>A pick changed: the rows and the bar are drawn again (the controls row is left alone, so the scroll position stays).</summary>
    private void RefreshSelection()
    {
        FillList();
        if (_reveal && _sel.Cursor is { } c && _rows.TryGetValue(c, out var el)) el.StartBringIntoView();
        _reveal = false;
        Focus(FocusState.Programmatic);
    }

    private static bool KeyDownNow(VirtualKey k) => Microsoft.UI.Input.InputKeyboardSource.GetKeyStateForCurrentThread(k).HasFlag(global::Windows.UI.Core.CoreVirtualKeyStates.Down);

    /// <summary>A click on a task row: with Shift it picks the range from the last pick, with Ctrl (or while selecting) it picks or unpicks the row, else the row takes the
    /// keyboard (it doesn't open the task: only the open button does, Devon's task-row spec, 2026-12-10).</summary>
    private void RowTapped(string id)
    {
        var shift = KeyDownNow(VirtualKey.Shift); var ctrl = KeyDownNow(VirtualKey.Control);
        if (shift) { var was = _sel.Active; _sel.ExtendTo(id, _order); if (!was) RebuildKeepScroll(); else RefreshSelection(); Focus(FocusState.Programmatic); return; }
        if (ctrl || _sel.Active)
        {
            var was = _sel.Active;
            _sel.Toggle(id);
            if (!was) RebuildKeepScroll(); else RefreshSelection();
            Focus(FocusState.Programmatic);
            return;
        }
        Focus(FocusState.Programmatic);
        Host?.OpenTask(id);   // empty row space (padding, beside the title, the meta line's background) opens the detail panel; items and the title handle their own taps
    }

    /// <summary>The list's keys (the web's task keyboard): J / K or Down / Up move the row (Shift extends the pick), X or Space picks it, 1-4 set the priority and D opens the date
    /// menu for the picked rows (or the row the keyboard is on), M moves them to a page, Tab / Shift+Tab make a subtask of the top-level task above / promote, Ctrl+Shift+C copies links, Enter opens the task, Ctrl+A picks all, Delete asks to delete, Esc leaves selecting. They work once the list has the
    /// keyboard (Tab, or the Select button); the first move or pick starts selecting.</summary>
    private void OnTasksKey(object sender, KeyRoutedEventArgs e)
    {
        if (e.Handled) return;
        if (_renameId is not null) return;   // a title is being typed: its letters are not keys (a late-focused box must not turn them into A/D/X...)
        if (FocusManager.GetFocusedElement(XamlRoot) is TextBox or PasswordBox or RichEditBox) return;
        if (e.Key == VirtualKey.Escape && CancelDrag()) { e.Handled = true; return; }   // Esc during a row drag: nothing moves
        if (OrderKeyDown(e)) { e.Handled = true; return; }   // Alt+Up / Alt+Down: the row one place (manual order)
        var ctrl = KeyDownNow(VirtualKey.Control); var shift = KeyDownNow(VirtualKey.Shift);
        // Ctrl+X / C / V: the task clipboard on the picked rows or the keyboard's row (task model)
        if (ctrl && !shift && e.Key is VirtualKey.X or VirtualKey.C or VirtualKey.V && TaskClipKey(e.Key)) { e.Handled = true; return; }
        if (e.Key == VirtualKey.Escape && !_sel.Active && NoteTasks.Cut.Count > 0) { TaskClipboard.CancelCut(_source); e.Handled = true; return; }
        // Ctrl+Shift+C: copy the links of the picked rows, or of the row the keyboard is on (Mac audit 67)
        if (ctrl && shift && e.Key == VirtualKey.C && _sel.Active && PickCursorIfNone())
        {
            var ids = _order.Where(_sel.Contains).ToList();
            if (TaskClipboard.Clip(_source, Notivelo.Native.TaskClipOp.Link, ids, null))
                Host?.Toast(ids.Count > 1 ? "Links copied: paste them into a note" : "Link copied: paste it into a note");
            e.Handled = true;
            return;
        }
        // Shift+Tab: a subtask is promoted (Mac audit 67); editors only
        if (e.Key == VirtualKey.Tab && shift && !ctrl && _sel.Active && _sel.Cursor is { } tabRow && _byId.TryGetValue(tabRow, out var tabTask) && tabTask.Editable)
        {
            if (tabTask.ParentId is not null) TaskActions.Promote(Host, _source, tabRow);
            e.Handled = true;
            return;
        }
        // Tab: the picked rows (or the keyboard's row) become subtasks of the top-level task above the first of them; none above: a hint (the web's indentUnderAbove)
        if (e.Key == VirtualKey.Tab && !shift && !ctrl && _sel.Active && (_sel.Count > 0 || _sel.Cursor is not null))
        {
            var picked = _sel.Count > 0;
            var targets = (picked ? _order.Where(_sel.Contains) : new[] { _sel.Cursor! }).Where(i => _byId.TryGetValue(i, out var t) && t.Editable).ToList();
            if (targets.Count > 0)
            {
                var under = Notivelo.Windows.Text.TaskTabRules.ParentAbove(_order, targets, i => _byId.TryGetValue(i, out var t) ? t.ParentId : null);
                if (under is null || !_byId.TryGetValue(under, out var underTask)) Host?.Toast(Notivelo.Windows.Text.TaskTabRules.NothingAbove);
                else
                {
                    _openSubs.Add(under);   // its subtasks unfold, so the tasks stay in sight (never into a closed "1 subtask")
                    TaskActions.Run(Host, _source, () => _source.MoveTasks(targets, new Notivelo.Native.TaskPlace(ParentTaskId: under)), Notivelo.Windows.Text.TaskTabRules.Said(targets.Count, underTask.Title));
                    if (picked) { _sel.AfterAction(); RebuildKeepScroll(); }
                }
            }
            e.Handled = true;
            return;
        }
        var key = e.Key switch { VirtualKey.J => VirtualKey.Down, VirtualKey.K => VirtualKey.Up, VirtualKey.S => VirtualKey.Space, VirtualKey.X => VirtualKey.Space, VirtualKey.F2 => VirtualKey.R, _ => e.Key };
        if (ctrl && key != VirtualKey.A) return;
        var starts = key is VirtualKey.Down or VirtualKey.Up or VirtualKey.Space && !ctrl;
        if (!_sel.Active && !starts) return;
        if (View == TaskViewKind.Team) return;
        var was = _sel.Active;
        _sel.Begin();
        void Redraw() { if (!was) RebuildKeepScroll(); else RefreshSelection(); Focus(FocusState.Programmatic); }
        switch (key)
        {
            case VirtualKey.Down or VirtualKey.Up:
                _sel.Step(_order, key == VirtualKey.Down ? 1 : -1, shift);
                _reveal = true; Redraw(); e.Handled = true; break;
            case VirtualKey.Space:
                // the web's keys: X and Space complete the keyboard's row, S picks it
                if (_sel.Cursor is null) _sel.Step(_order, 1, false);
                else if (e.Key != VirtualKey.S)
                {
                    if (_byId.TryGetValue(_sel.Cursor, out var ticking) && ticking.Editable) ToggleDone(ticking);
                    e.Handled = true; break;
                }
                if (e.Key == VirtualKey.S && _sel.Cursor is { } c) _sel.Toggle(c);
                _reveal = true; Redraw(); e.Handled = true; break;
            case VirtualKey.Enter:
                if (_sel.Cursor is { } open) { Host?.OpenTask(open); e.Handled = true; }
                break;
            case VirtualKey.A when ctrl:
                _sel.SelectAll(_order); Redraw(); e.Handled = true; break;
            case VirtualKey.Delete or VirtualKey.Back:   // the web's Delete and Backspace: to the Trash
                if (PickCursorIfNone()) { BulkDelete(); e.Handled = true; }
                break;
            case VirtualKey.G when shift:   // the web's Shift+G: the rows of the keyboard's row's group
                if (_sel.Cursor is { } inGroup && _groupRows.TryGetValue(inGroup, out var groupRows))
                {
                    _sel.ToggleMany(groupRows.Where(_order.Contains).ToList());
                    Redraw(); e.Handled = true;
                }
                break;
            case VirtualKey.Number1 or VirtualKey.Number2 or VirtualKey.Number3 or VirtualKey.Number4 or VirtualKey.NumberPad1 or VirtualKey.NumberPad2 or VirtualKey.NumberPad3 or VirtualKey.NumberPad4:
            {
                var p = key is >= VirtualKey.NumberPad1 and <= VirtualKey.NumberPad4 ? key - VirtualKey.NumberPad1 + 1 : key - VirtualKey.Number1 + 1;
                if (PickCursorIfNone()) { BulkPatch(new TaskPatch(Priority: p), "Priority set"); e.Handled = true; }
                break;
            }
            case VirtualKey.R:
                if (_sel.Cursor is { } renaming && _byId.ContainsKey(renaming)) { StartRename(renaming); e.Handled = true; }
                break;
            case VirtualKey.A:
                if (PickCursorIfNone()) { RefreshSelection(); InvokeBarButton("assign"); e.Handled = true; }
                break;
            case VirtualKey.D:
                if (PickCursorIfNone()) { RefreshSelection(); InvokeBarButton("due"); e.Handled = true; }
                break;
            case VirtualKey.M:   // move the picked rows (or the keyboard's row) to a page (Mac audit 67)
                if (PickCursorIfNone())
                {
                    var ids = _order.Where(_sel.Contains).Where(i => !_byId.TryGetValue(i, out var t) || t.Editable).ToList();
                    if (ids.Count > 0) TaskActions.MoveTo(Host, _source, ids, () => { _sel.AfterAction(); RebuildKeepScroll(); });
                    e.Handled = true;
                }
                break;
            case VirtualKey.Escape:
                _sel.Clear(); RebuildKeepScroll(); Focus(FocusState.Programmatic); e.Handled = true; break;
            default:
                if (!was) { _sel.Clear(); }   // a key that is not ours must not leave the list selecting
                break;
        }
    }

    /// <summary>Something to act on: the picked rows, or else the row the keyboard is on (it gets picked).</summary>
    private bool PickCursorIfNone()
    {
        if (_sel.Count > 0) return true;
        if (_sel.Cursor is not { } c) return false;
        _sel.Toggle(c);
        return true;
    }

    /// <summary>The bar's Due and Assign buttons of the current build (the D and A keys open their menus).</summary>
    private readonly Dictionary<string, Button> _barButtons = new();

    private void InvokeBarButton(string key)
    {
        if (!_barButtons.TryGetValue(key, out var b)) return;
        // after the redraw the button is new and not laid out yet: open its menu once it is
        void Open()
        {
            if (Microsoft.UI.Xaml.Automation.Peers.FrameworkElementAutomationPeer.CreatePeerForElement(b) is Microsoft.UI.Xaml.Automation.Peers.ButtonAutomationPeer peer) peer.Invoke();
        }
        if (b.IsLoaded) Open(); else b.Loaded += (_, _) => Open();
    }

    // ---- the bar (TaskBulkBar, the same bar as a page's "Select tasks") ----

    private bool _barSticky;

    private void UpdateBulkBar()
    {
        if (_bulkHost is null) return;
        if (_barSticky != _sel.Sticky) { _barSticky = _sel.Sticky; DispatcherQueue.TryEnqueue(() => StateChanged?.Invoke()); }   // the ribbon's Select tasks / Done selecting
        _barButtons.Clear();
        if (!_sel.Active) { _bulkHost.Child = null; _bulkHost.Visibility = Visibility.Collapsed; return; }
        _bulkHost.Visibility = Visibility.Visible;
        var ids = _order.Where(_sel.Contains).ToList();
        // tasks across workspaces: the bar acts when any picked task can be changed; the others are skipped and counted (design §4)
        var editable = ids.Count == 0 ? _order.Any(i => !_byId.TryGetValue(i, out var t0) || t0.Editable) : ids.Any(i => !_byId.TryGetValue(i, out var t) || t.Editable);
        _bulkHost.Child = TaskBulkBar.Build(Host, _source, B, new TaskBulkSpec("bulk", ids, _sel.Sticky, _order.Count,
            () => { _sel.SelectAll(_order); RefreshSelection(); },
            () => { _sel.AfterAction(); RebuildKeepScroll(); Focus(FocusState.Programmatic); },
            () => { _sel.Clear(); RebuildKeepScroll(); Focus(FocusState.Programmatic); },
            null, editable), (k, b) => _barButtons[k] = b);
    }

    // ---- completing, renaming ----

    /// <summary>The row's check circle: ticks or reopens the task; completing a task that does not repeat says so with an Undo (the web's toggleTask).</summary>
    private void ToggleDone(TaskItem t)
    {
        if (!t.Done) Linger(t.Id);
        var was = _source.BulkUpdateTasks(new[] { t.Id }, new TaskPatch(Done: !t.Done));
        if (!t.Done && !t.Recurring)
            Host?.Toast("Task completed", false, was.Count == 0 ? null : () => { foreach (var (id, undo) in was) _source.UpdateTask(id, undo); });
    }

    /// <summary>The tasks ticked on a row a moment ago: each keeps its row, dimmed, for <see cref="Notivelo.Windows.Text.LingerRules.Milliseconds"/> (the web's <c>lingering</c>).</summary>
    private readonly HashSet<string> _lingering = new();

    /// <summary>The source's tasks as the open lists read them: one that lingers still counts as open.</summary>
    private IReadOnlyList<TaskFact> OpenFacts() => Notivelo.Windows.Text.LingerRules.AsOpen(_source.TaskFacts(), _lingering);

    private void Linger(string id)
    {
        if (!_lingering.Add(id)) return;
        var timer = DispatcherQueue.CreateTimer();
        timer.Interval = TimeSpan.FromMilliseconds(Notivelo.Windows.Text.LingerRules.Milliseconds);
        timer.IsRepeating = false;
        timer.Tick += (_, _) => { _lingering.Remove(id); if (_list is not null) FillList(); };
        timer.Start();
    }

    private string? _renameId;
    private string _renameText = "";
    private TextBox? _renameBox;   // the box of the current build: a LostFocus from an older one (a rebuild replaced it) saves nothing

    /// <summary>R or F2 on the keyboard's row: its title becomes a box (the web's TitleEditor): Enter or leaving saves, Esc cancels.</summary>
    private void StartRename(string id)
    {
        if (!_byId.TryGetValue(id, out var t)) return;
        _renameId = id; _renameText = t.Title;
        RefreshSelection();
    }

    private UIElement RenameBox(TaskItem t)
    {
        var tb = new TextBox
        {
            Text = _renameText, FontSize = 14, MaxLength = 1000, Padding = new Thickness(6, 3, 6, 3), MinHeight = 28, BorderBrush = B("Accent"), Background = B("Bg"), Foreground = B("Text"),
            FontFamily = Ui.Font,
        };
        _renameBox = tb;
        AutomationProperties.SetAutomationId(tb, "task-rename-input");
        AutomationProperties.SetName(tb, "Task title");
        var id = t.Id;
        tb.TextChanged += (_, _) => { if (_renameId == id) _renameText = tb.Text; };
        tb.Tapped += (_, e) => e.Handled = true;
        tb.DoubleTapped += (_, e) => e.Handled = true;
        tb.KeyDown += (_, e) =>
        {
            if (e.Key == VirtualKey.Enter) { e.Handled = true; FinishRename(id, save: true); }
            else if (e.Key == VirtualKey.Escape) { e.Handled = true; FinishRename(id, save: false); }
        };
        tb.LostFocus += (_, _) => { if (_renameBox == tb && _renameId == id) FinishRename(id, save: true, refocus: false); };
        tb.Loaded += (_, _) =>
        {
            // the box takes the keyboard once it is in the tree; a focus call this early can miss, so try again on the next passes until it has it
            var tries = 0;
            void Take()
            {
                if (_renameBox != tb || _renameId != id) return;
                if (tb.Focus(FocusState.Programmatic) && FocusManager.GetFocusedElement(tb.XamlRoot) == tb) { tb.SelectAll(); return; }
                if (++tries < 20) tb.DispatcherQueue.TryEnqueue(Take);
            }
            Take();
        };
        return tb;
    }

    private void FinishRename(string id, bool save, bool refocus = true)
    {
        if (_renameId != id) return;
        var text = RenameRules.Result(_byId.TryGetValue(id, out var t) ? t.Title : "", _renameText, save);
        _renameId = null; _renameText = "";
        if (text is not null) _source.UpdateTask(id, new TaskPatch(Title: text));
        FillList();
        if (refocus) Focus(FocusState.Programmatic);
    }

    // ---- the actions ----

    /// <summary>The same change on every picked task, a toast with Undo; the picks are let go ("Select tasks" mode stays).</summary>
    private void BulkPatch(TaskPatch patch, string said)
    {
        var ids = _sel.Ids.ToList();
        if (ids.Count == 0) return;
        BulkPatchAcross(ids, patch, said);
    }

    private void BulkPatchAcross(List<string> ids, TaskPatch patch, string said) =>
        TaskBulkBar.Report(Host, _source, _source.BulkPatchAcross(ids, patch), said, () => { _sel.AfterAction(); RebuildKeepScroll(); });

    private void BulkDelete()
    {
        var ids = _sel.Ids.ToList();
        if (ids.Count == 0 || Host is null) return;
        // task-model servers: to Trash with Undo, no question
        if (NoteTasks.Supported) { TaskActions.Delete(Host, _source, ids); _sel.AfterAction(); RebuildKeepScroll(); return; }
        Dialogs.Confirm(Host.Overlay, $"Delete {ids.Count} task{(ids.Count == 1 ? "" : "s")}?", "Their subtasks go too. This can't be undone.", "Delete", true, () =>
        {
            _source.BulkDeleteTasks(ids);
            Host?.Toast("Deleted " + ids.Count + " task" + (ids.Count == 1 ? "" : "s"));
            _sel.AfterAction();
            RebuildKeepScroll();
            return System.Threading.Tasks.Task.FromResult<string?>(null);
        });
    }
}
