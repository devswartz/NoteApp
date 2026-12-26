using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Shapes;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using N = Notivelo.Native;
using VirtualKey = Windows.System.VirtualKey;

namespace Notivelo.Windows.Controls;

/// <summary>The task model in a box (Apple's MacBoxView task clipboard and BoxRender's cut/picked rows): Ctrl+X / Ctrl+C over task lines put them on the
/// task clipboard (a cut fades them until a paste moves them), Ctrl+V of a task clipboard moves, copies or links them at the caret, Esc cancels a cut;
/// task lines show the ⋯ menu, "Add subtask", the cut fade and the pick wash.</summary>
internal sealed partial class BoxTextView
{
    /// <summary>The drawn task rows by task id (laid out again with the box), for going to a line from the Tasks view (<see cref="TaskFlash"/>).</summary>
    private readonly Dictionary<string, Grid> _taskRowEls = new();

    /// <summary>A task line's row once it is drawn and arranged, else null.</summary>
    public FrameworkElement? TaskRowElement(string taskId) =>
        _taskRowEls.TryGetValue(taskId, out var g) && g.ActualHeight > 0 && g.XamlRoot is not null ? g : null;

    /// <summary>The flash starts on a row already drawn.</summary>
    public void FlashTaskRow(string taskId) { if (_taskRowEls.TryGetValue(taskId, out var g)) TaskFlash.Decorate(g, taskId); }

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

    /// <summary>Selection mode (the Task menu's "Select tasks"): a press anywhere on the line picks it or lets it go (Shift: every line from the last one
    /// toggled, in page order); the title doesn't open, the tick doesn't complete, the chips don't open (they stop taking the pointer). The press never reaches
    /// the box, so no caret goes into the line and nothing of it is selected; the pointer is the hand (UpdateCursor).</summary>
    private void TaskSelectRow(Grid row, string taskId)
    {
        if (!NoteTasks.SelectMode(PageId) || PageId is not { } page) return;
        row.Background ??= new SolidColorBrush(Microsoft.UI.Colors.Transparent);
        foreach (var c in row.Children.OfType<FrameworkElement>()) c.IsHitTestVisible = false;
        row.PointerPressed += (_, e) =>
        {
            var pt = e.GetCurrentPoint(row);
            if (!pt.Properties.IsLeftButtonPressed) return;   // a right press goes on to the line menu (RightTapped)
            e.Handled = true;
            if (Down(VirtualKey.Shift) && Notivelo.Windows.Views.PageView.Current is { } pv) NoteTasks.Extend(taskId, pv.PageTaskIds(), page);
            else NoteTasks.Toggle(taskId, page);
        };
        row.Tapped += (_, e) => e.Handled = true;
        row.DoubleTapped += (_, e) => e.Handled = true;
    }

    /// <summary>Selection mode is on and the selection (or the caret) is on a task line: editing is suspended there (no typing, no delete, no paste).</summary>
    private bool TaskLinesLocked()
    {
        if (_disposed || _r is null || !NoteTasks.SelectMode(PageId)) return false;
        try
        {
            if (_session.SelectedTaskIds().Length > 0) return true;
            var lines = _r.View.Lines;
            if (lines.Length == 0) return false;
            var at = RunMap.LineAt(lines, (int)_r.View.Selection.Head);
            return at >= 0 && at < lines.Length && lines[at].Kind == "taskRef";
        }
        catch (Exception) { return false; }
    }

    /// <summary>A view offset on a task line (the select-mode press guard).</summary>
    private bool TaskLineAtOffset(int off)
    {
        if (_r is null || _r.View.Lines.Length == 0) return false;
        var at = RunMap.LineAt(_r.View.Lines, off);
        return at >= 0 && at < _r.View.Lines.Length && _r.View.Lines[at].Kind == "taskRef";
    }

    /// <summary>A task line under a point (the select-mode pointer).</summary>
    private bool TaskLineAtPoint(global::Windows.Foundation.Point p) =>
        _boxes.Any(b => !b.Hidden && b.Line.Kind == "taskRef" && p.Y >= b.Y && p.Y < b.Y + b.H && p.X >= b.X - 8);

    /// <summary>Selection mode starts (or the page redraws in it): a selection over task lines is let go and the caret leaves them, so no task title shows
    /// selected and nothing can be typed into them. Leaving the mode needs nothing: the lines edit again.</summary>
    public void SuspendTaskLines()
    {
        if (!TaskLinesLocked()) return;
        try
        {
            var sel = _r!.View.Selection;
            var a = Math.Min(sel.Anchor, sel.Head);
            _session.SetViewSelection(a, a);
        }
        catch (Exception e) { Log("select mode", e); }
        Render();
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

    /// <summary>The cut fade (45 %, dashed outline: `.task-ref.is-cut`) and the pick wash (accent soft with a 3 pt accent bar: `.task-ref.is-picked`). In selection
    /// mode every line is a card to pick (Devon's task-row spec, 2026-12-10): a rounded 2 px accent outline round the whole line, a picked one tinted inside it.</summary>
    private UIElement DecorateTaskRow(Grid row, string taskId, Func<string, Brush> b)
    {
        if (NoteTasks.SelectMode(PageId))
        {
            row.BorderBrush = b("Accent");
            row.BorderThickness = new Thickness(2);
            row.CornerRadius = new CornerRadius(8);
            row.Margin = new Thickness(0, 1, 0, 1);
            if (PageId is { } pg && NoteTasks.IsPicked(pg, taskId)) row.Background = b("AccentSoft");
        }
        else if (PageId is { } page && NoteTasks.IsPicked(page, taskId))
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

    /// <summary>Ctrl+X / Ctrl+C over task lines on a task-model server: the task clipboard (the text around them goes in the payload too, and a cut takes it off the page). False: the plain clipboard.</summary>
    private bool ClipTaskLines(bool cut)
    {
        if (!NoteTasks.Supported || (cut && ReadOnly)) return false;
        string[] ids;
        try { ids = _session.SelectedTaskIds(); } catch (Exception) { return false; }
        if (ids.Length == 0) return false;
        string? fragment = null;
        try { fragment = _session.SelectionJson(); } catch (Exception) { }
        if (!TaskClipboard.Clip(_source, cut ? N.TaskClipOp.Cut : N.TaskClipOp.Copy, ids, PageId, fragment)) return false;
        // The task lines stay (faded) until pasted; the selected text around them is cut now, or the paste would double it.
        if (cut) TaskCall(s => s.CutAroundTasks());
        return true;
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
