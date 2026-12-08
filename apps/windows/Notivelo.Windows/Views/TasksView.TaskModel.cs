using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Shapes;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Windows.System;
using N = Notivelo.Native;

namespace Notivelo.Windows.Views;

/// <summary>The task model on the task list (Apple's TaskListClipboard, BulkBar and TaskBlocksView folding): Ctrl+X / C / V on the picked rows (or the
/// keyboard's row), a cut row drawn faded and dashed, the bulk bar's Move…, Break free, Cut and Copy, and subtasks folded under their parents.</summary>
internal sealed partial class TasksView
{
    /// <summary>Every task id listed in the groups (a subtask whose parent is listed folds under it).</summary>
    private HashSet<string> _listed = new();
    /// <summary>Parents whose subtasks are shown under them (folded by default).</summary>
    private readonly HashSet<string> _openSubs = new();

    /// <summary>The ids the keys and the bar act on: the picked rows, or the keyboard's row.</summary>
    private List<string> ClipIds() => _sel.Count > 0 ? _sel.Ids.ToList() : _sel.Cursor is { } c ? new List<string> { c } : new List<string>();

    /// <summary>Ctrl+X / Ctrl+C / Ctrl+V on the list. True when handled.</summary>
    private bool TaskClipKey(VirtualKey key)
    {
        if (!NoteTasks.Supported || View == TaskViewKind.Team) return false;
        switch (key)
        {
            case VirtualKey.X or VirtualKey.C:
            {
                var ids = ClipIds();
                if (ids.Count == 0) return false;
                if (key == VirtualKey.X && ids.Any(i => _byId.TryGetValue(i, out var t) && !t.Editable)) { Host?.Toast("You can't move some of these tasks", true); return true; }
                if (!TaskClipboard.Clip(_source, key == VirtualKey.X ? N.TaskClipOp.Cut : N.TaskClipOp.Copy, ids, null)) return false;
                if (_sel.Active) { _sel.Clear(); RebuildKeepScroll(); }
                return true;
            }
            case VirtualKey.V:
                PasteHere();
                return true;
        }
        return false;
    }

    /// <summary>A paste here takes cut tasks off their pages and makes copies of their own.</summary>
    private async void PasteHere()
    {
        var clip = await TaskClipboard.ReadAsync();
        if (clip is null) return;
        TaskActions.Paste(Host, _source, clip, null);
        if (_sel.Active) { _sel.Clear(); RebuildKeepScroll(); }
    }

    /// <summary>A pending cut: faded with a dashed outline until pasted.</summary>
    private UIElement CutRow(Grid row)
    {
        row.Opacity = 0.45;
        var holder = new Grid();
        holder.Children.Add(row);
        holder.Children.Add(new Rectangle
        {
            Stroke = B("TextMuted"), StrokeThickness = 1.5, StrokeDashArray = new DoubleCollection { 4 / 1.5, 3 / 1.5 }, RadiusX = 6, RadiusY = 6, IsHitTestVisible = false,
        });
        return holder;
    }

    /// <summary>"↳ Parent task" under a subtask's own row: opens the parent.</summary>
    private UIElement ParentLink(string parentId, string title)
    {
        var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4, Padding = new Thickness(46, 0, 0, 6), Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent) };
        sp.Children.Add(new Icon("corner-down-right", 12, B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center });
        sp.Children.Add(Ui.Text(title.Length == 0 ? "Untitled task" : title, 12, B("TextMuted")));
        AutomationProperties.SetAutomationId(sp, "task-parent-link-" + parentId);
        AutomationProperties.SetName(sp, "Subtask of " + title);
        sp.Tapped += (_, e) => { e.Handled = true; Host?.OpenTask(parentId); };
        return sp;
    }

    /// <summary>A parent's open subtasks: "▸ 3 subtasks", and their rows when opened.</summary>
    private void Subtasks(StackPanel panel, TaskItem t)
    {
        var subs = _source.OpenSubtasks(t.Id);
        if (subs.Count == 0) return;
        var open = _openSubs.Contains(t.Id);
        var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4, Padding = new Thickness(46, 4, 0, 4), Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent) };
        sp.Children.Add(new Icon(open ? "chevron-down" : "chevron-right", 12, B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center });
        var label = subs.Count + " subtask" + (subs.Count == 1 ? "" : "s");
        sp.Children.Add(Ui.Text(label, 12, B("TextMuted"), 500));
        AutomationProperties.SetAutomationId(sp, "task-subtasks-" + t.Id);
        AutomationProperties.SetName(sp, (open ? "Hide " : "Show ") + label);
        sp.Tapped += (_, e) =>
        {
            e.Handled = true;
            if (!_openSubs.Remove(t.Id)) _openSubs.Add(t.Id);
            FillList();
        };
        panel.Children.Add(sp);
        if (!open) return;
        foreach (var s in subs)
        {
            var r = Row(s);
            if (r is FrameworkElement fe) fe.Margin = new Thickness(28, 0, 0, 0);
            panel.Children.Add(r);
        }
    }

    /// <summary>The bar's task-model buttons (Move…, Break free, Cut, Copy).</summary>
    private void AddTaskModelButtons(StackPanel row, List<TaskItem> picked, int n)
    {
        if (!NoteTasks.Supported) return;
        var ids = picked.Select(p => p.Id).ToList();
        void Finish() { _sel.Clear(); RebuildKeepScroll(); }
        row.Children.Add(BarButton("folder-input", "Move…", "bulk-move", _ => TaskActions.MoveTo(Host, _source, ids, Finish), n > 0));
        var onPage = picked.Where(p => p.PageId is not null).Select(p => p.Id).ToList();
        row.Children.Add(BarButton("link-2-off", "Break free", "bulk-break-free", _ => { TaskActions.Detach(Host, _source, onPage); Finish(); }, onPage.Count > 0));
        row.Children.Add(BarButton("scissors", "Cut", "bulk-cut", _ => { TaskClipboard.Clip(_source, N.TaskClipOp.Cut, ids, null); Finish(); }, n > 0));
        row.Children.Add(BarButton("copy", "Copy", "bulk-copy", _ => { TaskClipboard.Clip(_source, N.TaskClipOp.Copy, ids, null); Finish(); }, n > 0));
    }
}
