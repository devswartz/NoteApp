using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Windows.Foundation;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using N = Notivelo.Native;

namespace Notivelo.Windows.Views;

/// <summary>The task model on the page (Apple's TaskLineMenu and NoteBulkBar; the web's TaskRef ⋯ menu and NoteBulkBar.tsx): the task line's menu (right-click or ⋯),
/// the bar over the note while task lines are picked (Ctrl-click a circle, or Select in the menu), and the paste of a task clipboard.</summary>
internal sealed partial class PageView
{
    private Border? _noteBulkHost;
    private bool _noteTasksHooked;

    /// <summary>Hooked once the page is on screen: picks, cuts and the server check draw the task lines and the bar again.</summary>
    private void HookNoteTasks(bool on)
    {
        if (on == _noteTasksHooked) return;
        _noteTasksHooked = on;
        if (on) NoteTasks.Changed += OnNoteTasksChanged; else NoteTasks.Changed -= OnNoteTasksChanged;
    }

    private void OnNoteTasksChanged()
    {
        var selecting = NoteTasks.SelectMode(PageId);
        foreach (var v in _views.Values)
        {
            v.OnPageChanged(true);
            if (selecting) v.SuspendTaskLines();   // selection mode: no selection or caret stays on a task line
        }
        UpdateNoteBulkBar();
    }

    /// <summary>Every task line on the page, in reading order.</summary>
    internal IReadOnlyList<string> PageTaskIds() => OrderedViews().SelectMany(v => v.TaskLineIds()).Distinct().ToList();

    /// <summary>The box holding a task's line (null: none on screen).</summary>
    private BoxTextView? ViewOfTask(string taskId) => _views.Values.FirstOrDefault(v => v.TaskLineIds().Contains(taskId));

    /// <summary>Paste a task clipboard at a spot of this page (Ctrl+V in a box).</summary>
    internal void PasteTaskClip(N.TaskClip clip, N.TaskPlace to, Action<IReadOnlyList<string>> linked) => TaskActions.Paste(Host, _source, clip, to, linked);

    /// <summary>The menu of a task line: Cut, Copy, Copy link, Select, Break free, Promote, Make checklist item, Add subtask, Delete.</summary>
    internal void ShowTaskLineMenu(BoxTextView view, string taskId, FrameworkElement anchor, Point? local)
    {
        if (Host is null || PageId is not { } page) return;
        var t = _source.FindTask(taskId);
        var editable = t is not null && t.Editable && !view.ReadOnly;
        var on = NoteTasks.Supported;
        var sub = t?.ParentId is not null;
        var ids = new[] { taskId };
        var items = new List<MenuEntry>();
        if (on)
        {
            if (editable) items.Add(new("Cut", "scissors", () => TaskClipboard.Clip(_source, N.TaskClipOp.Cut, ids, page), Hint: "Ctrl+X", Id: "task-menu-cut"));
            items.Add(new("Copy", "copy", () => TaskClipboard.Clip(_source, N.TaskClipOp.Copy, ids, page), Hint: "Ctrl+C", Id: "task-menu-copy"));
            items.Add(new("Copy link", "link-2", () =>
            {
                if (TaskClipboard.Clip(_source, N.TaskClipOp.Link, ids, page)) Host?.Toast("Link copied: paste it into a note");
            }, Id: "task-menu-copy-link"));
        }
        items.Add(new("Select", "square-check-big", () => NoteTasks.Toggle(taskId, page), Hint: "Ctrl+click", Id: "task-menu-select"));
        if (on && editable && t?.PageId is not null) items.Add(new("Break free from page", "link-2-off", () => TaskActions.Detach(Host, _source, ids), Id: "task-menu-break-free"));
        if (on && editable && sub) items.Add(new("Promote to a task", "arrow-up-left", () => TaskActions.Promote(Host, _source, taskId), Id: "task-menu-promote"));
        if (editable && sub)
            items.Add(new("Make checklist item", "list-checks", () =>
            {
                var done = t?.Done ?? false;
                (ViewOfTask(taskId) ?? view).TaskCall(s => s.TaskToChecklistItem(taskId, done));
            }, Id: "task-menu-make-checklist"));
        if (editable && !sub) items.Add(new("Add subtask", "list-tree", () => (ViewOfTask(taskId) ?? view).AddSubtaskLine(taskId), Id: "task-menu-add-subtask"));
        if (editable)
        {
            items.Add(MenuEntry.Sep());
            items.Add(new("Delete", "trash", () => TaskActions.Delete(Host, _source, ids), Danger: true, Id: "task-menu-delete"));
        }
        if (local is { } p)
        {
            Point at;
            try { at = anchor.TransformToVisual(null).TransformPoint(p); } catch { at = new Point(200, 200); }
            PopupMenu.Show(Host.Overlay, items, null, at: at, id: "task-line-menu", width: 230);
        }
        else PopupMenu.Show(Host.Overlay, items, anchor, endAlign: true, id: "task-line-menu", width: 230);
    }

    /// <summary>Esc on the page (no box editing): a pending cut is off, the picks are let go. True when it did something.</summary>
    private bool NoteTasksEscape()
    {
        var did = false;
        if (NoteTasks.Cut.Count > 0) { TaskClipboard.CancelCut(_source); did = true; }
        if (NoteTasks.PicksOn(PageId).Count > 0 || NoteTasks.SelectMode(PageId)) { NoteTasks.ClearPicks(); did = true; }
        return did;
    }

    private Border NoteBulkHost()
    {
        _noteBulkHost = new Border { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Bottom, Margin = new Thickness(16, 0, 16, 18), Visibility = Visibility.Collapsed };
        Grid.SetRow(_noteBulkHost, 1);
        UpdateNoteBulkBar();
        return _noteBulkHost;
    }

    /// <summary>The bar over a note while task lines are picked: n selected · All · Complete · Move… · Break free · Cut · Copy · Delete · Done.</summary>
    private void UpdateNoteBulkBar()
    {
        if (_noteBulkHost is not { } host) return;
        var ids = NoteTasks.PicksOn(PageId);
        var sticky = NoteTasks.SelectMode(PageId);
        if ((ids.Count == 0 && !sticky) || PageId is not { } page) { host.Child = null; host.Visibility = Visibility.Collapsed; return; }
        host.Visibility = Visibility.Visible;
        if (ids.Count == 0)
        {
            // the Task menu's "Select tasks" with nothing picked yet: a hint, Select all, Done
            var empty = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 2, Padding = new Thickness(8, 6, 8, 6) };
            var hint = Ui.Text("Click tasks to select them", 13.5, B("TextMuted"), 500);
            hint.Margin = new Thickness(6, 0, 10, 0); hint.VerticalAlignment = VerticalAlignment.Center;
            AutomationProperties.SetAutomationId(hint, "note-bulk-count");
            empty.Children.Add(hint);
            empty.Children.Add(BarButton("check-check", "Select all", "note-bulk-all", () => NoteTasks.SelectAll(PageTaskIds(), page)));
            empty.Children.Add(DoneButton());
            host.Child = BarCard(empty);
            return;
        }
        var list = ids.Select(i => _source.FindTask(i)).Where(x => x is not null).Select(x => x!).ToList();
        var allDone = list.Count > 0 && list.All(x => x.Done);
        var on = NoteTasks.Supported;
        var n = ids.Count;
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 2, Padding = new Thickness(8, 6, 8, 6) };
        var count = Ui.Text(n + " selected", 13.5, B("Text"), 600);
        count.Margin = new Thickness(6, 0, 10, 0); count.VerticalAlignment = VerticalAlignment.Center;
        AutomationProperties.SetAutomationId(count, "note-bulk-count");
        row.Children.Add(count);
        // after an action the lines are let go; the Task menu's selection mode stays on until Done or Esc
        void Done() => NoteTasks.AfterAction();
        var all = PageTaskIds();
        if (all.Count > n) row.Children.Add(BarButton("square-check-big", "All", "note-bulk-all", () => NoteTasks.SelectAll(all, page)));
        row.Children.Add(BarButton(allDone ? "rotate-ccw" : "circle-check", allDone ? "Reopen" : "Complete", "note-bulk-complete", () =>
        {
            if (on) TaskActions.Complete(Host, _source, ids, !allDone);
            else foreach (var x in list) _source.UpdateTask(x.Id, new TaskPatch(Done: !allDone));
            Done();
        }));
        if (on)
        {
            row.Children.Add(BarButton("folder-input", "Move…", "note-bulk-move", () => TaskActions.MoveTo(Host, _source, ids, Done)));
            row.Children.Add(BarButton("link-2-off", "Break free", "note-bulk-break-free", () => { TaskActions.Detach(Host, _source, ids); Done(); }));
            row.Children.Add(BarButton("scissors", "Cut", "note-bulk-cut", () => { TaskClipboard.Clip(_source, N.TaskClipOp.Cut, ids, page); Done(); }));
            row.Children.Add(BarButton("copy", "Copy", "note-bulk-copy", () => { TaskClipboard.Clip(_source, N.TaskClipOp.Copy, ids, page); Done(); }));
        }
        row.Children.Add(BarButton("trash", "Delete", "note-bulk-delete", () => { TaskActions.Delete(Host, _source, ids); Done(); }, danger: true));
        row.Children.Add(sticky ? DoneButton() : BarButton("x", "Done", "note-bulk-done", NoteTasks.ClearPicks));
        host.Child = BarCard(row);
    }

    private StackPanel BarCard(StackPanel row)
    {
        var bar = new Border { Background = B("BgElevated"), BorderBrush = B("Border"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(14), Child = row };
        var tagged = new StackPanel { Children = { bar } };
        AutomationProperties.SetAutomationId(tagged, "note-bulk-bar");
        AutomationProperties.SetName(tagged, "Selected task lines");
        return tagged;
    }

    /// <summary>The web's primary "Done" (End selecting, Esc) while the Task menu's selection mode is on.</summary>
    private Button DoneButton()
    {
        var b = new Button
        {
            Style = Ui.Style("SolidButtonStyle"), Height = 30, Padding = new Thickness(12, 0, 12, 0), CornerRadius = new CornerRadius(8), Margin = new Thickness(4, 0, 0, 0),
            Background = B("AccentSolid"), Content = Ui.Text("Done", 13, B("TextOnAccent"), 600), VerticalAlignment = VerticalAlignment.Center,
        };
        AutomationProperties.SetAutomationId(b, "note-bulk-done");
        AutomationProperties.SetName(b, "Done selecting");
        ToolTipService.SetToolTip(b, "End selecting (Esc)");
        b.Click += (_, _) => NoteTasks.ClearPicks();
        return b;
    }

    private Button BarButton(string icon, string label, string id, Action click, bool danger = false)
    {
        var fg = danger ? B("Danger") : B("Text2");
        var content = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
        content.Children.Add(new Icon(icon, 15, fg));
        content.Children.Add(Ui.Text(label, 13, fg, 500));
        var b = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 34, Padding = new Thickness(10, 0, 10, 0), CornerRadius = new CornerRadius(8), Content = content };
        AutomationProperties.SetAutomationId(b, id);
        AutomationProperties.SetName(b, label);
        b.Click += (_, _) => click();
        return b;
    }
}
