using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Shapes;
using Notivelo.Windows.Data;
using N = Notivelo.Native;
using VirtualKey = Windows.System.VirtualKey;

namespace Notivelo.Windows.Controls;

/// <summary>The task model in a box (Apple's MacBoxView task clipboard and BoxRender's cut/picked rows): Ctrl+X / Ctrl+C over task lines put them on the
/// task clipboard (a cut fades them until a paste moves them), Ctrl+V of a task clipboard moves, copies or links them at the caret, Esc cancels a cut;
/// task lines show the ⋯ menu, "Add subtask", the cut fade and the pick wash.</summary>
internal sealed partial class BoxTextView
{
    /// <summary>The task lines in this box, in order.</summary>
    public IReadOnlyList<string> TaskLineIds()
    {
        try { return _disposed ? Array.Empty<string>() : _session.BoxTaskIds(); }
        catch (Exception) { return Array.Empty<string>(); }
    }

    /// <summary>A task-model call on the session (add subtask, make checklist item, link chips), as an edit. False: not editable here or nothing changed.</summary>
    public bool TaskCall(Func<N.EditorSession, bool> work)
    {
        if (!Interactive) return false;
        try
        {
            var ok = work(_session);
            Render();
            return ok;
        }
        catch (Exception e) { Log("task call", e); return false; }
    }

    /// <summary>"Add subtask": a new empty subtask line at the end of the task's notes, the caret in it.</summary>
    public void AddSubtaskLine(string parentId)
    {
        if (!Interactive) return;
        Focus(FocusState.Programmatic);
        try { _session.AddSubtask(parentId); }
        catch (Exception e) { Log("add subtask", e); }
        Render();
    }

    /// <summary>Selection mode (the Task menu's "Select tasks"): a click anywhere on the line picks it or lets it go (Shift: every line from the last one
    /// picked); the title doesn't open, the tick doesn't complete, the chips don't open (they stop taking the pointer).</summary>
    private void TaskSelectRow(Grid row, string taskId)
    {
        if (!NoteTasks.SelectMode(PageId) || PageId is not { } page) return;
        row.Background ??= new SolidColorBrush(Microsoft.UI.Colors.Transparent);
        foreach (var c in row.Children.OfType<FrameworkElement>()) c.IsHitTestVisible = false;
        row.Tapped += (_, e) =>
        {
            e.Handled = true;
            if (Down(VirtualKey.Shift) && Notivelo.Windows.Views.PageView.Current is { } pv) NoteTasks.Extend(taskId, pv.PageTaskIds(), page);
            else NoteTasks.Toggle(taskId, page);
        };
    }

    /// <summary>Ctrl-click on a task line (or any click while lines are picked on this page) picks or unpicks it for the bulk bar. True when it did.</summary>
    private bool TaskPickClick(string taskId, bool always = true)
    {
        if (PageId is not { } page) return false;
        var ctrl = Down(VirtualKey.Control) || Down(VirtualKey.Shift);
        if (!ctrl && NoteTasks.PicksOn(page).Count == 0) return false;
        NoteTasks.Toggle(taskId, page);
        return true;
    }

    /// <summary>The cut fade (45 %, dashed outline: `.task-ref.is-cut`) and the pick wash (accent soft with a 3 pt accent bar: `.task-ref.is-picked`).</summary>
    private UIElement DecorateTaskRow(Grid row, string taskId, Func<string, Brush> b)
    {
        if (PageId is { } page && NoteTasks.IsPicked(page, taskId))
        {
            row.Background = b("AccentSoft");
            row.BorderBrush = b("Accent");
            row.BorderThickness = new Thickness(3, 0, 0, 0);
            row.CornerRadius = new CornerRadius(6);
        }
        if (!NoteTasks.IsCut(taskId)) return row;
        row.Opacity = 0.45;
        var holder = new Grid { Width = row.Width };
        holder.Children.Add(row);
        holder.Children.Add(new Rectangle
        {
            Stroke = b("TextMuted"), StrokeThickness = 1.5, StrokeDashArray = new DoubleCollection { 4 / 1.5, 3 / 1.5 }, RadiusX = 6, RadiusY = 6,
            IsHitTestVisible = false, Margin = new Thickness(0.75, 1.75, 0.75, 1.75),
        });
        return holder;
    }

    /// <summary>Ctrl+X / Ctrl+C over task lines on a task-model server: the task clipboard (the text around them goes in the payload too). False: the plain clipboard.</summary>
    private bool ClipTaskLines(bool cut)
    {
        if (!NoteTasks.Supported || (cut && ReadOnly)) return false;
        string[] ids;
        try { ids = _session.SelectedTaskIds(); } catch (Exception) { return false; }
        if (ids.Length == 0) return false;
        string? fragment = null;
        try { fragment = _session.SelectionJson(); } catch (Exception) { }
        return TaskClipboard.Clip(_source, cut ? N.TaskClipOp.Cut : N.TaskClipOp.Copy, ids, PageId, fragment);
    }

    /// <summary>Ctrl+V of a task clipboard: the text around the tasks goes in at the caret, then the server moves (a cut) or copies the tasks there and the live
    /// page brings their lines; "Copy link" pastes chips. False: not a task clipboard.</summary>
    private async Task<bool> PasteTaskClipAsync()
    {
        if (!NoteTasks.Supported || !Interactive) return false;
        var clip = await TaskClipboard.ReadAsync();
        if (clip is null || !Interactive) return false;
        if (clip.Op == N.TaskClipOp.Link)
        {
            TaskCall(s => s.InsertTaskLinks(clip.TaskIds));
            return true;
        }
        if (clip.FragmentWithoutTasks.Length > 0) TaskCall(s => s.PasteFragmentJson(clip.FragmentWithoutTasks));
        N.TaskPlace to;
        try { to = _session.TaskPlace(); } catch (Exception) { to = new N.TaskPlace(); }
        if (to.ParentTaskId is null)
        {
            if (to.PageId is null) to = to with { PageId = PageId };
            if (to.BoxId is null && BoxId is { } box && box != "default") to = to with { BoxId = box };
        }
        Notivelo.Windows.Views.PageView.Current?.PasteTaskClip(clip, to, ids => TaskCall(s => s.InsertTaskLinks(ids.ToArray())));
        return true;
    }

    /// <summary>Esc: a pending cut is off; picked lines are let go and the Task menu's selection mode ends.</summary>
    private void TaskEscape()
    {
        if (NoteTasks.Cut.Count > 0) TaskClipboard.CancelCut(_source);
        if (PageId is { } page && (NoteTasks.PicksOn(page).Count > 0 || NoteTasks.SelectMode(page))) NoteTasks.ClearPicks();
    }

    /// <summary>Ctrl+Shift+A: every task line on the page is picked. False: no task lines here.</summary>
    private bool SelectAllTaskLines()
    {
        if (PageId is not { } page || Notivelo.Windows.Views.PageView.Current is not { } pv) return false;
        var all = pv.PageTaskIds();
        if (all.Count == 0) return false;
        NoteTasks.SelectAll(all, page);
        return true;
    }

    /// <summary>The Task menu's "current task": a selected task line, else the task whose notes the caret is in (the web's currentTaskLine).</summary>
    public string? CurrentTaskId()
    {
        if (_disposed) return null;
        try
        {
            if (_session.State().FocusTaskId is { } f) return f;
            var ids = _session.SelectedTaskIds();
            if (ids.Length > 0) return ids[0];
            var p = _session.TaskPlace();
            return p.ParentTaskId ?? p.AfterTaskId;
        }
        catch (Exception) { return null; }
    }

    /// <summary>The Task menu's "Paste task" at the caret (the box's Ctrl+V of a task clipboard).</summary>
    public async void PasteTaskClipHere()
    {
        if (!await PasteTaskClipAsync()) Notivelo.Windows.Views.PageView.Current?.Host?.Toast("Nothing to paste: cut or copy a task first");
    }
}
