using Microsoft.UI.Input;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Shapes;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Point = Windows.Foundation.Point;

namespace Notivelo.Windows.Views;

/// <summary>Manual order on the Tasks lists (same design as the web): a grip at the left of each row (on hover; always on touch screens) drags it up or down
/// within its group (docs/design/drag-drop-rules.md: 6 px slop, the pointer's height alone picks the gap, one accent line with a ring at its start, a drop in
/// place does nothing, Esc cancels). Alt+Up / Alt+Down and the row menu's Move up / Move down move it one place. Any move switches the view's sort to Manual.
/// The order is kept per view: a saved view the person may change stores it in its query (<c>order</c>, PATCH on drop); other saved views and the built-in
/// views keep it on this device (workspace + base; the view's own state keeps Sort = Manual, so it reopens sorted Manual).</summary>
internal sealed partial class TasksView
{
    /// <summary>The rows of each group (by task id), for moves within a group.</summary>
    private readonly Dictionary<string, List<string>> _groupOf = new();
    /// <summary>The rows of the group each row is shown in (the web's .task-group).</summary>
    private readonly Dictionary<string, List<string>> _groupRows = new();
    /// <summary>The order sent to a saved view and not answered yet (the list shows it meanwhile).</summary>
    private readonly Dictionary<string, List<string>> _pendingViewOrder = new();
    private Canvas? _dragLayer;
    private RowDrag? _drag;

    private sealed class RowDrag
    {
        public required string Id;
        public required List<string> Group;
        public required FrameworkElement Grip;
        public Point Start;
        public bool Moving;
        public int Gap = -1;
    }

    /// <summary>A touch screen without a mouse (the web's `hover: none`): the grips are always shown.</summary>
    private static readonly bool TouchOnly = DetectTouchOnly();

    private static bool DetectTouchOnly()
    {
        try { return new global::Windows.Devices.Input.TouchCapabilities().TouchPresent != 0 && new global::Windows.Devices.Input.MouseCapabilities().MousePresent == 0; }
        catch (Exception) { return false; }
    }

    /// <summary>Rows can be moved here (not on Team, whose cards and groups are not a list of their own).</summary>
    private bool CanOrder => View != TaskViewKind.Team;

    private static string BaseKey(TaskViewKind v) => v switch
    {
        TaskViewKind.Today => "today", TaskViewKind.Upcoming => "upcoming", TaskViewKind.MyTasks => "my", TaskViewKind.All => "all", _ => "team",
    };

    /// <summary>The saved view the list's order belongs to: the one open on Today, Upcoming or My Tasks, or All tasks showing one (also after its sort became Manual on a view kept on this device).</summary>
    private SavedView? OrderView()
    {
        if (View != TaskViewKind.All) return OpenView;
        return ShownView ?? (State.Sort == TaskSort.Manual ? SavedViewRules.MatchingButSort(_source.SavedViews, State) : null);
    }

    private string OrderKey(SavedView? v) => v is not null ? "view:" + v.Id : "ws:" + (_source.CurrentWorkspaceId ?? "") + ":" + BaseKey(View);

    private bool MayChange(SavedView v) => SavedViewRules.CanChange(v, _source.UserId, _source.WorkspaceRole);

    /// <summary>The manual order of the list shown now (null: none yet).</summary>
    private IReadOnlyList<string>? CurrentOrder()
    {
        var v = OrderView();
        if (v is null) return AppSettings.TaskOrder(OrderKey(null));
        if (_pendingViewOrder.TryGetValue(v.Id, out var pending)) return pending;
        var server = SavedViewRules.OrderOf(v.QueryJson);
        var device = AppSettings.TaskOrder(OrderKey(v));
        // a view the person may change: the server's order (an older server drops it: then the copy on this device); otherwise the device's own
        return MayChange(v) ? server ?? device : device ?? server;
    }

    /// <summary>Called by GroupBlock: the rows of a group, before its rows are built.</summary>
    private void NoteGroup(IEnumerable<string> ids)
    {
        var list = ids.Distinct().ToList();
        foreach (var id in list) _groupRows.TryAdd(id, list);   // Shift+G picks the row's group, in any order of the list
        if (!CanOrder) return;
        foreach (var id in list) _groupOf.TryAdd(id, list);
    }

    // ---- moving ----

    /// <summary>Put the row in front of the group's row at <paramref name="gap"/> (the group's count: after its last row). In place: nothing.</summary>
    private void MoveTo(string id, int gap)
    {
        if (!_groupOf.TryGetValue(id, out var group) || TaskOrderRules.InPlace(group, id, gap)) return;
        var v = OrderView();
        var order = TaskOrderRules.Move(_order, group, id, gap, CurrentOrder());
        AppSettings.SetTaskOrder(OrderKey(v), order);
        if (v is not null && MayChange(v)) SaveViewOrder(v, order);
        State.Sort = TaskSort.Manual;
        Save();
        FillList();
        if (_rows.TryGetValue(id, out var row)) row.StartBringIntoView();
        Focus(FocusState.Programmatic);
    }

    /// <summary>One place up (-1) or down (+1) in its group (Alt+Up / Alt+Down, the row menu). False: it can't go further.</summary>
    private bool MoveStep(string id, int step)
    {
        if (!_groupOf.TryGetValue(id, out var group) || TaskOrderRules.StepGap(group, id, step) is not { } gap) return false;
        MoveTo(id, gap);
        return true;
    }

    /// <summary>A saved view the person may change: its stored query with sort "manual" and the new order (other fields as they are), at once.</summary>
    private async void SaveViewOrder(SavedView v, List<string> order)
    {
        _pendingViewOrder[v.Id] = order;
        string? err;
        try { err = await _source.UpdateSavedView(v.Id, queryJson: SavedViewRules.WithManualOrder(v.QueryJson, order)); }
        catch (Exception e) { err = e.Message; }
        _pendingViewOrder.Remove(v.Id);
        if (err is not null) Host?.Toast("The order is kept on this device: " + err, true);
    }

    /// <summary>The row menu (right-click, or a click on the grip): Move up, Move down.</summary>
    /// <summary>"Tags…" in the row menu (task-tag-picker.md): not for viewers, rows in select mode, or rows of another workspace than the open one.</summary>
    private bool CanTag(TaskItem t) => t.Editable && !_sel.Active
        && (t.WorkspaceName is null || _source.Workspaces.FirstOrDefault(w => w.Id == _source.CurrentWorkspaceId)?.Name == t.WorkspaceName);

    private void RowMenu(string id, FrameworkElement anchor, Point? at)
    {
        if (Host is null) return;
        var items = new List<MenuEntry> { new("Open", "maximize-2", () => Host?.OpenTask(id), Id: "task-row-open") };
        if (_source.FindTask(id) is { } row && CanTag(row))
            items.Add(new("Tags…", "tag", () =>
            {
                var d = _source.GetTaskDetail(id);
                TaskPickers.TagsMenu(Host!.Overlay, _source, anchor, d?.TagIds ?? Array.Empty<string>(), ids => _source.UpdateTask(id, new TaskPatch(TagIds: ids)));
            }, Id: "task-row-tags"));
        if (CanOrder && _groupOf.TryGetValue(id, out var group))
        {
            var up = TaskOrderRules.StepGap(group, id, -1) is null ? "Already first in its group" : null;
            var down = TaskOrderRules.StepGap(group, id, 1) is null ? "Already last in its group" : null;
            items.Add(MenuEntry.Sep());
            items.Add(new("Move up", "arrow-up", () => MoveStep(id, -1), Hint: "Alt+↑", Id: "task-row-move-up", DisabledWhy: up));
            items.Add(new("Move down", "arrow-down", () => MoveStep(id, 1), Hint: "Alt+↓", Id: "task-row-move-down", DisabledWhy: down));
        }
        if (at is { } p)
        {
            var w = anchor.TransformToVisual(null).TransformPoint(p);
            PopupMenu.Show(Host.Overlay, items, null, at: w, id: "task-row-menu", width: 220);
        }
        else PopupMenu.Show(Host.Overlay, items, anchor, id: "task-row-menu", width: 220);
    }

    /// <summary>Alt+Up / Alt+Down on the keyboard's row. True when handled.</summary>
    private bool OrderKeyDown(KeyRoutedEventArgs e)
    {
        if (!CanOrder || e.Key is not (global::Windows.System.VirtualKey.Up or global::Windows.System.VirtualKey.Down)) return false;
        if (!KeyDownNow(global::Windows.System.VirtualKey.Menu) || KeyDownNow(global::Windows.System.VirtualKey.Control)) return false;
        var id = _sel.Cursor ?? _hoverRow;
        if (id is null) return false;
        _sel.Cursor = id;
        MoveStep(id, e.Key == global::Windows.System.VirtualKey.Up ? -1 : 1);
        return true;
    }

    /// <summary>The row under the mouse (Alt+arrows act on it when the keyboard is on no row).</summary>
    private string? _hoverRow;

    // ---- the grip and the drag ----

    /// <summary>The drag grip at the row's left edge (in its padding), over every column.</summary>
    private void AddGrip(Grid row, TaskItem t)
    {
        if (!CanOrder || _sel.Active || !_groupOf.ContainsKey(t.Id)) return;   // selecting: a press only picks the row
        var id = t.Id;
        var grip = new CursorGrid
        {
            Width = 16, HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Stretch, Margin = new Thickness(-15, -11, 0, -11),
            Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent), Opacity = TouchOnly ? 1 : 0, Cursor = GrabCursors.Open(),
        };
        grip.Children.Add(new Icon("grip-vertical", 13, B("TextMuted")) { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center });
        Grid.SetColumnSpan(grip, Math.Max(1, row.ColumnDefinitions.Count));
        AutomationProperties.SetAutomationId(grip, "task-grip-" + id);
        AutomationProperties.SetName(grip, "Move: " + t.Title);
        ToolTipService.SetToolTip(grip, Notivelo.Windows.Text.L10n.TasksReorderGrip);
        row.PointerEntered += (_, _) => { grip.Opacity = 1; _hoverRow = id; };
        row.PointerExited += (_, _) => { if (_drag?.Id != id) grip.Opacity = TouchOnly ? 1 : 0; if (_hoverRow == id) _hoverRow = null; };
        grip.Tapped += (_, e) => e.Handled = true;
        grip.DoubleTapped += (_, e) => e.Handled = true;
        grip.PointerPressed += (_, e) =>
        {
            var pt = e.GetCurrentPoint(_dragLayer);
            if (_dragLayer is null || (!pt.Properties.IsLeftButtonPressed && e.Pointer.PointerDeviceType == PointerDeviceType.Mouse)) return;
            if (!_groupOf.TryGetValue(id, out var group)) return;
            _drag = new RowDrag { Id = id, Group = group, Grip = grip, Start = pt.Position };
            grip.Cursor = GrabCursors.Closed(grip.Scale);   // held: the closed hand (the web's grabbing) until EndDrag
            grip.CapturePointer(e.Pointer);
            e.Handled = true;
        };
        grip.PointerMoved += (_, e) =>
        {
            if (_drag is not { } d || d.Grip != grip || _dragLayer is null) return;
            var p = e.GetCurrentPoint(_dragLayer).Position;
            if (!d.Moving)
            {
                if (Math.Abs(p.X - d.Start.X) < TaskOrderRules.Slop && Math.Abs(p.Y - d.Start.Y) < TaskOrderRules.Slop) return;
                d.Moving = true;
                if (_rows.TryGetValue(id, out var r)) r.Opacity = 0.5;
                Focus(FocusState.Programmatic);   // Esc comes here
            }
            e.Handled = true;
            ShowGap(d, p.Y);
            DragScroll(e.GetCurrentPoint(null).Position.Y);
        };
        grip.PointerReleased += (_, e) =>
        {
            if (_drag is not { } d || d.Grip != grip) return;
            e.Handled = true;
            var moved = d.Moving;
            var gap = d.Gap;
            EndDrag();
            try { grip.ReleasePointerCapture(e.Pointer); } catch (Exception) { }
            if (!moved) { RowMenu(id, grip, null); return; }   // a click on the grip: the row menu
            if (gap >= 0) MoveTo(id, gap);
        };
        grip.PointerCanceled += (_, _) => { if (_drag?.Grip == grip) EndDrag(); };   // a cancelled touch drops nothing
        grip.PointerCaptureLost += (_, _) => { if (_drag?.Grip == grip) EndDrag(); };
        row.Children.Add(grip);
    }

    /// <summary>The gap at the pointer's height among the group's rows, and its line (accent, 2 px, a ring at its start); none when the drop would change nothing.</summary>
    private void ShowGap(RowDrag d, double y)
    {
        if (_dragLayer is null) return;
        var rects = new List<(double Top, double Height)>();
        var lefts = new List<(double Left, double Width)>();
        foreach (var gid in d.Group)
        {
            if (!_rows.TryGetValue(gid, out var r) || r.ActualHeight <= 0) { rects.Add((double.NaN, 0)); lefts.Add((0, 0)); continue; }
            var tl = r.TransformToVisual(_dragLayer).TransformPoint(new Point(0, 0));
            rects.Add((tl.Y, r.ActualHeight)); lefts.Add((tl.X, r.ActualWidth));
        }
        if (rects.Any(r => double.IsNaN(r.Top))) { d.Gap = -1; _dragLayer.Children.Clear(); return; }
        var gap = TaskOrderRules.GapAt(rects, y);
        _dragLayer.Children.Clear();
        if (TaskOrderRules.InPlace(d.Group, d.Id, gap)) { d.Gap = -1; return; }
        d.Gap = gap;
        var lineY = gap < rects.Count ? rects[gap].Top : rects[^1].Top + rects[^1].Height;
        var (left, width) = lefts[Math.Min(gap, lefts.Count - 1)];
        var accent = B("Accent");
        var line = new Rectangle { Width = Math.Max(0, width - 8), Height = 2, Fill = accent, RadiusX = 1, RadiusY = 1 };
        Canvas.SetLeft(line, left + 8); Canvas.SetTop(line, lineY - 1);
        var ring = new Ellipse { Width = 8, Height = 8, Stroke = accent, StrokeThickness = 2, Fill = B("Bg") };
        Canvas.SetLeft(ring, left + 2); Canvas.SetTop(ring, lineY - 4);
        _dragLayer.Children.Add(line);
        _dragLayer.Children.Add(ring);
    }

    /// <summary>Near the top or bottom of the list's scroller while dragging: scroll it.</summary>
    private void DragScroll(double windowY)
    {
        if (_scrollView is not { } sv) return;
        var top = sv.TransformToVisual(null).TransformPoint(new Point(0, 0)).Y;
        var bottom = top + sv.ActualHeight;
        if (windowY < top + 32) sv.ChangeView(null, Math.Max(0, sv.VerticalOffset - 18), null, true);
        else if (windowY > bottom - 32) sv.ChangeView(null, sv.VerticalOffset + 18, null, true);
    }

    /// <summary>The drag is over (dropped, cancelled, or the pointer lost): the line goes, the row is drawn whole again.</summary>
    private void EndDrag()
    {
        if (_drag is not { } d) return;
        _drag = null;
        _dragLayer?.Children.Clear();
        if (_rows.TryGetValue(d.Id, out var r)) r.Opacity = NoteTasks.IsCut(d.Id) ? 0.45 : 1;
        if (!TouchOnly && _hoverRow != d.Id) d.Grip.Opacity = 0;
        if (d.Grip is CursorGrid g) g.Cursor = GrabCursors.Open(g.Scale);   // let go: the open hand again
    }

    /// <summary>Esc while dragging: nothing moves. True when a drag was going.</summary>
    private bool CancelDrag()
    {
        if (_drag is not { Moving: true } d) return false;
        try { d.Grip.ReleasePointerCaptures(); } catch (Exception) { }
        EndDrag();
        return true;
    }
}
