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

    /// <summary>The menu of a task line: the Tasks tab's actions for its task (TaskBulkBar.Actions: Complete/Reopen, Due, Assign, Priority, Tags, Move…, Cut,
    /// Copy, Copy link, Break free), then the line's own (Select, Promote, Make checklist item, Add subtask), then Delete. Devon: the line menu had only the
    /// clipboard rows, not what the Tasks tab offers.</summary>
    internal void ShowTaskLineMenu(BoxTextView view, string taskId, FrameworkElement anchor, Point? local)
    {
        if (Host is null || PageId is not { } page) return;
        var t = _source.FindTask(taskId);
        var editable = t is not null && t.Editable && !view.ReadOnly;
        var on = NoteTasks.Supported;
        var sub = t?.ParentId is not null;
        var items = new List<MenuEntry>();
        // the shared rows, each opening its picker at the line's ⋯ (or the row, on a right-click), under it
        var shared = TaskBulkBar.Actions(Host, _source, new TaskBulkSpec("task-menu", new[] { taskId }, false, 1, () => { }, () => { }, () => { }, page, editable), above: false);
        foreach (var a in shared.Where(x => x.Key != "delete"))
        {
            // Tags…: the one-task picker (find, tick, create), not the bulk list (task-tag-picker.md)
            if (a.Key == "tags")
                items.Add(new("Tags…", a.Icon, () => TaskPickers.TagsMenu(Host.Overlay, _source, anchor, _source.GetTaskDetail(taskId)?.TagIds ?? Array.Empty<string>(),
                    ids => _source.UpdateTask(taskId, new TaskPatch(TagIds: ids))), Id: "task-menu-tags"));
            else items.Add(new(a.Label, a.Icon, () => a.Run(anchor), Hint: a.Hint, Id: "task-menu-" + a.Key));
        }
        if (items.Count > 0) items.Add(MenuEntry.Sep());
        items.Add(new("Select", "square-check-big", () => NoteTasks.Toggle(taskId, page), Hint: "Ctrl+click", Id: "task-menu-select"));
        if (on && editable && sub) items.Add(new("Promote to a task", "arrow-up-left", () => TaskActions.Promote(Host, _source, taskId), Id: "task-menu-promote"));
        if (editable && sub)
            items.Add(new("Make checklist item", "list-checks", () =>
            {
                var done = t?.Done ?? false;
                (ViewOfTask(taskId) ?? view).TaskCall(s => s.TaskToChecklistItem(taskId, done));
            }, Id: "task-menu-make-checklist"));
        if (editable && !sub) items.Add(new("Add subtask", "list-tree", () => (ViewOfTask(taskId) ?? view).AddSubtaskLine(taskId), Id: "task-menu-add-subtask"));
        if (shared.FirstOrDefault(x => x.Key == "delete") is { } del)
        {
            items.Add(MenuEntry.Sep());
            items.Add(new(del.Label, del.Icon, () => del.Run(anchor), Danger: true, Id: "task-menu-delete"));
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

    /// <summary>The bar over a note while task lines are picked, or in "Select tasks" mode (TaskBulkBar, the same bar as the Tasks lists'):
    /// N tasks · All · Complete · Due · Assign · Priority · Tags · Move… · Cut · Copy · ⋯ · Delete · Done.</summary>
    private void UpdateNoteBulkBar()
    {
        if (_noteBulkHost is not { } host) return;
        var ids = NoteTasks.PicksOn(PageId);
        var sticky = NoteTasks.SelectMode(PageId);
        if ((ids.Count == 0 && !sticky) || PageId is not { } page) { host.Child = null; host.Visibility = Visibility.Collapsed; return; }
        host.Visibility = Visibility.Visible;
        var all = PageTaskIds();
        // the Tasks tab's rule (TasksView.UpdateBulkBar): the bar acts when any picked task can be changed, the others are skipped and counted; with "All"
        // the note's bar hid Complete … Delete as soon as one view-only task was picked (Devon: the note's bar lacked the Tasks tab's items)
        var editable = ids.Count == 0 ? all.Any(i => _source.FindTask(i) is not { } t0 || t0.Editable) : ids.Any(i => _source.FindTask(i) is not { } t || t.Editable);
        // after an action the lines are let go; the Task menu's selection mode stays on until Done or Esc
        host.Child = TaskBulkBar.Build(Host, _source, B, new TaskBulkSpec("note-bulk", ids, sticky, all.Count, () => NoteTasks.SelectAll(PageTaskIds(), page),
            NoteTasks.AfterAction, NoteTasks.ClearPicks, page, editable));
    }
}
