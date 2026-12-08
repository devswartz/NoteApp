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

    /// <summary>Esc: a pending cut is off; picked lines are let go.</summary>
    private void TaskEscape()
    {
        if (NoteTasks.Cut.Count > 0) TaskClipboard.CancelCut(_source);
        if (PageId is { } page && NoteTasks.PicksOn(page).Count > 0) NoteTasks.ClearPicks();
    }
}
