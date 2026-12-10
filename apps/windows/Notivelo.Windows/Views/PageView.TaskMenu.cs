using Microsoft.UI.Xaml;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using N = Notivelo.Native;

namespace Notivelo.Windows.Views;

/// <summary>The note's Task menu: the arrow beside the ribbon's Task button (docs/design/notes-task-dropdown.md; the web's src/editor/TaskMenu.tsx, v1.5.37;
/// Apple's TaskMenu.swift). The web's list, order and groups:
///   1 Make task (Ctrl+Enter) · New task · Plain checkbox
///   2 Select tasks / Done selecting · Select all tasks on page (Ctrl+Shift+A)
///   3 Add subtask · Add checklist (a subtask: Make checklist item), for the current task
///   4 Cut (Ctrl+X) · Copy (Ctrl+C) · Paste task (Ctrl+V) · Copy link: the picked lines, else the current task
///   5 Break free from page · Move to page…
///   6 Show completed tasks (per page, on this device)
///   7 Open in Tasks (All tasks filtered to this page)
/// Every item runs a command that already exists (PageView.TaskModel.cs, TaskActions, TaskClipboard). Items that don't apply stay, greyed, and say why.</summary>
internal sealed partial class PageView
{
    internal void ShowTaskMenu(FrameworkElement anchor)
    {
        if (Host is null) return;
        var page = PageId;
        var box = BoxTextView.Target;
        var current = box?.CurrentTaskId();
        var task = current is null ? null : _source.FindTask(current);
        var canEdit = !(box?.ReadOnly ?? _views.Values.Any(v => v.ReadOnly));
        var taskEditable = task is null ? canEdit : task.Editable && canEdit;
        var picked = NoteTasks.PicksOn(page);
        var selectMode = NoteTasks.SelectMode(page);
        var lines = page is null ? Array.Empty<string>() : PageTaskIds();
        IReadOnlyList<string> targets = picked.Count > 0 ? picked : current is not null ? new[] { current } : Array.Empty<string>();
        var none = targets.Count == 0 ? "Click in a task, or select tasks first" : null;
        var readOnly = canEdit && taskEditable ? null : "You can’t edit this page";
        var model = NoteTasks.Supported ? null : "This server doesn’t have the task model yet";
        var noLine = current is null ? "Click in a task first" : null;
        var sub = task?.ParentId is not null;
        var noTasks = page is null || lines.Count == 0 ? "No tasks on this page" : null;
        var noPage = page is null ? "Open a page first" : null;
        var canPaste = TaskClipboard.HasClip() || NoteTasks.Cut.Count > 0;
        var focused = box is not null && !box.ReadOnly;
        void After() { if (picked.Count > 0) NoteTasks.AfterAction(); }
        void Run(string cmd, string args = "{}") { box?.RunCommand(cmd, args); box?.Focus(FocusState.Programmatic); }

        var items = new List<MenuEntry>
        {
            new("Make task", "circle-check", () => Run("convertToTask"), Hint: "Ctrl+Enter", Id: "task-menu-make",
                DisabledWhy: !focused || box!.Active?.InCode == true ? "Click in a line of text first" : null),
            new("New task", "plus", () => Run("insertTask", "{\"title\":\"\"}"), Id: "task-menu-new", DisabledWhy: focused ? null : "Click in the page where the task should go"),
            new("Plain checkbox", "square-check", () => Run("toggleChecklist"), Id: "task-menu-checkbox", DisabledWhy: focused ? null : "Click in the page first"),
            MenuEntry.Sep(),
            new(selectMode ? "Done selecting" : "Select tasks", "square-check-big", () =>
            {
                if (page is null) return;
                if (selectMode) NoteTasks.ClearPicks(); else NoteTasks.StartSelectMode(page);
            }, Hint: selectMode ? "Esc" : null, Id: "task-menu-select", DisabledWhy: selectMode ? null : noTasks),
            new("Select all tasks on page", "check-check", () => { if (page is not null) NoteTasks.SelectAll(PageTaskIds(), page); }, Hint: "Ctrl+Shift+A",
                Id: "task-menu-select-all", DisabledWhy: noTasks),
            MenuEntry.Sep(),
            new("Add subtask", "list-tree", () => { if (current is not null) (ViewOfTask(current) ?? box)?.AddSubtaskLine(current); }, Id: "task-menu-add-subtask",
                DisabledWhy: readOnly ?? noLine ?? (sub ? "A subtask can’t have subtasks" : null)),
            new(sub ? "Make checklist item" : "Add checklist", sub ? "list-checks" : "list-plus", () =>
            {
                if (current is null || (ViewOfTask(current) ?? box) is not { } v) return;
                if (sub) { var done = task?.Done ?? false; v.TaskCall(s => s.TaskToChecklistItem(current, done)); }
                else { v.Focus(FocusState.Programmatic); v.RunCommand("addChecklist", "{\"id\":" + System.Text.Json.JsonSerializer.Serialize(current) + "}"); }
            }, Id: "task-menu-checklist", DisabledWhy: readOnly ?? noLine),
            MenuEntry.Sep(),
            new("Cut", "scissors", () => { TaskClipboard.Clip(_source, N.TaskClipOp.Cut, targets, page); After(); }, Hint: "Ctrl+X", Id: "task-menu-cut", DisabledWhy: model ?? readOnly ?? none),
            new("Copy", "copy", () => { TaskClipboard.Clip(_source, N.TaskClipOp.Copy, targets, page); After(); }, Hint: "Ctrl+C", Id: "task-menu-copy", DisabledWhy: model ?? none),
            new("Paste task", "clipboard-paste", () => PasteFromMenu(task, box), Hint: "Ctrl+V", Id: "task-menu-paste",
                DisabledWhy: model ?? readOnly ?? (!canPaste ? "Cut or copy a task first" : task is null && !focused ? "Click in the page where it should go" : null)),
            new(picked.Count > 1 ? "Copy links" : "Copy link", "link-2", () =>
            {
                if (TaskClipboard.Clip(_source, N.TaskClipOp.Link, targets, page))
                    Host?.Toast(targets.Count > 1 ? "Links copied: paste them into a note" : "Link copied: paste it into a note");
                After();
            }, Id: "task-menu-copy-link", DisabledWhy: model ?? none),
            MenuEntry.Sep(),
            new("Break free from page", "link-2-off", () => { TaskActions.Detach(Host, _source, targets); After(); }, Id: "task-menu-break-free", DisabledWhy: model ?? readOnly ?? none),
            new("Move to page…", "folder-input", () => TaskActions.MoveTo(Host, _source, targets, After), Id: "task-menu-move", DisabledWhy: model ?? readOnly ?? none),
            MenuEntry.Sep(),
        };
        var hidden = HideDoneTasks.IsOn(page);
        items.Add(new("Show completed tasks", "eye", () => { if (page is not null) HideDoneTasks.Set(page, !hidden); }, Check: !hidden, Id: "task-menu-show-completed", DisabledWhy: noPage));
        items.Add(MenuEntry.Sep());
        items.Add(new("Open in Tasks", "list-todo", () => { if (page is not null) Host?.OpenTasksForPage(page); }, Id: "task-menu-open-in-tasks", DisabledWhy: noPage));
        PopupMenu.Show(Host.Overlay, items, anchor, id: "task-menu", width: 288);
    }

    /// <summary>"Paste task": after the current task's line (a subtask's under the same parent), else at the caret (the box's own Ctrl+V path).</summary>
    private async void PasteFromMenu(TaskItem? task, BoxTextView? box)
    {
        if (task is not null)
        {
            var clip = await TaskClipboard.ReadAsync();
            if (clip is not null && clip.Op != N.TaskClipOp.Link)
            {
                var sub = task.ParentId is not null;
                var to = new N.TaskPlace(PageId: sub ? null : task.PageId ?? PageId, BoxId: sub ? null : task.BoxId, AfterTaskId: task.Id, ParentTaskId: task.ParentId);
                TaskActions.Paste(Host, _source, clip, to);
                return;
            }
        }
        if (box is not null) box.PasteTaskClipHere();
        else Host?.Toast("Click in the page where it should go");
    }
}
