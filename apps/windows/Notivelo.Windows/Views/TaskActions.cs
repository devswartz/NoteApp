using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using N = Notivelo.Native;

namespace Notivelo.Windows.Views;

/// <summary>The task model's actions with their toasts (Apple's SessionModel task-model extension): paste, move, break free, promote, complete, delete to Trash;
/// each change is on Undo/Redo, and its toast's Undo takes it back. Used by the page (line menu, note bulk bar, Ctrl+V) and the task list (bulk bar, Ctrl+X/C/V).</summary>
internal static class TaskActions
{
    /// <summary>Paste a task clipboard at <paramref name="to"/> (a spot in a note, or a task's notes), or where there is no page (null: the Tasks view).
    /// A cut moves, a copy duplicates, a link hands its ids to <paramref name="linked"/> (the editor's chips).</summary>
    public static async void Paste(ShellHost? host, INotesSource src, N.TaskClip clip, N.TaskPlace? to, Action<IReadOnlyList<string>>? linked = null)
    {
        if (clip.Op == N.TaskClipOp.Link)
        {
            if (linked is not null) linked(clip.TaskIds);
            else host?.Toast("Paste a task link into a note");
            return;
        }
        // the view the paste was made on, not the one on screen when the server has answered
        var page = ShownPage?.Invoke();
        var r = await src.PasteTasks(clip, to);
        if (!r.Ok) { host?.Toast(r.Error!, true); return; }
        if (r.Kind is "moved" or "detached") TaskClipboard.CutDone();
        if (r.Kind == "linked") { linked?.Invoke(r.Ids ?? Array.Empty<string>()); return; }
        Say(host, src, NoteTaskPicks.PasteSaid(r.Kind ?? "", r.Ids?.Count ?? 0, r.Queued, r.Notes), r.Undo, () => src.PasteTasks(clip, to), page);
    }

    /// <summary>The page on screen (null on the Tasks and Calendar views): whose Undo a change goes on. Set by the shell.</summary>
    public static Func<string?>? ShownPage;

    /// <summary>A toast with Undo when there is something to take back; the change is then on Undo/Redo too, and <paramref name="again"/> makes it once more.</summary>
    public static void Say(ShellHost? host, INotesSource src, string text, N.TaskUndo? undo, Func<Task<TaskOutcome>> again) =>
        Say(host, src, text, undo, again, ShownPage?.Invoke());

    private static void Say(ShellHost? host, INotesSource src, string text, N.TaskUndo? undo, Func<Task<TaskOutcome>> again, string? page)
    {
        if (text.Length == 0) return;
        Action? back = null;
        if (undo is not (null or N.TaskUndo.Nothing))
        {
            var token = undo;
            back = Keep(host, src, page, async () => token is null ? null : await src.UndoTasks(token), async () =>
            {
                var r = await again();
                if (!r.Ok) return r.Error;
                token = r.Undo;
                return null;
            });
        }
        host?.Toast(text, false, back);
    }

    /// <summary>Put a batch change on the Undo of the view in hand; the result is its toast's Undo.</summary>
    public static Action Keep(ShellHost? host, INotesSource src, Func<Task<string?>> back, Func<Task<string?>> again) =>
        Keep(host, src, ShownPage?.Invoke(), back, again);

    /// <summary>The same on the Undo of <paramref name="page"/> (null: the Tasks views): for a change whose answer comes later, when another view may be on screen.</summary>
    internal static Action Keep(ShellHost? host, INotesSource src, string? page, Func<Task<string?>> back, Func<Task<string?>> again) =>
        src.KeepTaskStep(page, back, again, err => host?.Toast(err, true));

    /// <summary>Run a task change and say so with Undo.</summary>
    public static async void Run(ShellHost? host, INotesSource src, Func<Task<TaskOutcome>> work, string text)
    {
        // the view the change was made on, not the one on screen when the server has answered
        var page = ShownPage?.Invoke();
        var r = await work();
        if (!r.Ok) { host?.Toast(r.Error!, true); return; }
        Say(host, src, NoteTaskPicks.WithNotes(text, r.Queued, r.Notes), r.Undo, work, page);
    }

    /// <summary>Break free from their pages (the notes go onto the tasks).</summary>
    public static void Detach(ShellHost? host, INotesSource src, IReadOnlyList<string> ids) =>
        Run(host, src, () => src.DetachTasks(ids), ids.Count == 1 ? "Task taken off the page" : ids.Count + " tasks taken off their pages");

    /// <summary>Complete or Reopen: one request, one Undo (subtasks ticked with a parent come back too).</summary>
    public static void Complete(ShellHost? host, INotesSource src, IReadOnlyList<string> ids, bool done) =>
        Run(host, src, () => src.BulkTasks(ids, done ? N.TaskBulkAction.Complete : N.TaskBulkAction.Reopen), BulkRules.Said(done ? "Completed" : "Reopened", ids.Count));

    /// <summary>The one delete: to Trash with Undo (task-model servers); older servers delete as before, without Undo.</summary>
    public static void Delete(ShellHost? host, INotesSource src, IReadOnlyList<string> ids)
    {
        if (ids.Count == 0) return;
        if (!NoteTasks.Supported)
        {
            src.BulkDeleteTasks(ids);
            host?.Toast("Deleted " + ids.Count + " task" + (ids.Count == 1 ? "" : "s"));
            return;
        }
        Run(host, src, () => src.TrashTasks(ids), NoteTaskPicks.What(ids.Count) + " moved to Trash");
    }

    /// <summary>Promote subtasks to tasks of their own, right after their parent's line (or off the page when the parent has none).</summary>
    public static void Promote(ShellHost? host, INotesSource src, string id) => Promote(host, src, new[] { id });

    /// <summary>The bulk bar's Promote: the picked subtasks (of one parent, as on the other native apps) in one step with one Undo.</summary>
    public static void Promote(ShellHost? host, INotesSource src, IReadOnlyList<string> ids)
    {
        var (parent, subs) = BulkRules.Promoted(ids, src.FindTask);
        if (parent is null)
        {
            host?.Toast("Only subtasks can be promoted");
            return;
        }
        Func<Task<TaskOutcome>> work = parent.PageId is { } page
            ? () => src.MoveTasks(subs, new N.TaskPlace(PageId: page, BoxId: parent.BoxId, AfterTaskId: parent.Id))
            : () => src.DetachTasks(subs);
        Run(host, src, work, BulkRules.PromoteSaid(subs.Count));
    }

    /// <summary>The bulk bar's "Make subtask of…": the open top-level tasks (not the picked ones) to pick the parent from; the tasks go under it in one step (with Undo).</summary>
    public static void PickParent(ShellHost? host, INotesSource src, IReadOnlyList<string> ids, Action? done = null)
    {
        if (host is null || ids.Count == 0) return;
        var tasks = BulkRules.Parents(src.GetTaskGroups(TaskViewKind.All).SelectMany(g => g.Tasks), ids.ToHashSet());
        if (tasks.Count == 0) { host.Toast(ids.Count == 1 ? "There is no other open task to put it under" : "There is no other open task to put them under"); return; }
        var dests = tasks.Select(t => new Dialogs.Dest(t.Title.Length == 0 ? "Untitled" : t.Title, 0, true, t.Id, t.Id)).ToList();
        Dialogs.Pick(host.Overlay, L10n.TaskBulkMakeSubtaskOf, dests, dest =>
        {
            var own = BulkRules.ForParent(ids, dest.NotebookId, src.FindTask);
            if (own.Count > 0)
                Run(host, src, () => src.MoveTasks(own, new N.TaskPlace(ParentTaskId: dest.NotebookId)), BulkRules.SubtaskSaid(own.Count, src.FindTask(dest.NotebookId)?.Title ?? ""));
            done?.Invoke();
            return Task.FromResult<string?>(null);
        });
    }

    /// <summary>The bulk bar's "Move to workspace": the tasks go to another workspace, off any page, with Undo. Nothing to move (all there already): nothing is said.</summary>
    public static async void MoveToWorkspace(ShellHost? host, INotesSource src, IReadOnlyList<string> ids, WorkspaceInfo to, Action? done = null)
    {
        if (ids.Count == 0) return;
        var page = ShownPage?.Invoke();
        Func<Task<TaskOutcome>> work = () => src.MoveTasksToWorkspace(ids, to.Id);
        var r = await work();
        done?.Invoke();
        if (!r.Ok) { host?.Toast(r.Error!, true); return; }
        if (r.Ids is not { Count: > 0 } moved) return;
        Say(host, src, NoteTaskPicks.WithNotes(BulkRules.WorkspaceSaid(moved.Count, to.Name), r.Queued, r.Notes), r.Undo, work, page);
    }

    /// <summary>"Move…": pick a page, then the tasks go with their lines to the end of its first box.</summary>
    public static void MoveTo(ShellHost? host, INotesSource src, IReadOnlyList<string> ids, Action? done = null)
    {
        if (host is null || ids.Count == 0) return;
        PickPage(host, src, (page, title) =>
        {
            Run(host, src, () => src.MoveTasks(ids, new N.TaskPlace(PageId: page)), NoteTaskPicks.What(ids.Count) + " moved to " + title);
            done?.Invoke();
        });
    }

    /// <summary>The "Move to page" picker: the pages of the tree, newest first, with a search (Apple's TaskMovePicker).</summary>
    public static void PickPage(ShellHost host, INotesSource src, Action<string, string> picked)
    {
        Brush B(string k) => ThemeBrushes.Get(k, host.Overlay);
        var panel = new StackPanel { Spacing = 8 };
        panel.Children.Add(Ui.Text("Move to page", 16, B("Text"), 650));
        var search = new TextBox { PlaceholderText = "Search pages", FontSize = 14, FontFamily = Ui.Font, MinHeight = 34 };
        AutomationProperties.SetAutomationId(search, "task-move-search");
        panel.Children.Add(search);
        var list = new StackPanel();
        panel.Children.Add(new ScrollViewer { MaxHeight = 360, Content = list, VerticalScrollBarVisibility = ScrollBarVisibility.Auto });
        var row = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 4, 0, 0) };
        var cancel = Dialogs.Btn(host.Overlay, "Cancel", false, id: "task-move-cancel");
        row.Children.Add(cancel);
        panel.Children.Add(row);
        var layer = host.Overlay.Show(Dialogs.Card(host.Overlay, 420, panel), HorizontalAlignment.Center, VerticalAlignment.Top, new Thickness(0, 100, 0, 0));
        cancel.Click += (_, _) => layer.Close();
        void Fill()
        {
            list.Children.Clear();
            var pages = src.SearchPages(search.Text, 60);
            if (pages.Count == 0) { list.Children.Add(Ui.Text("No pages", 13.5, B("TextMuted")).With(t => t.Margin = new Thickness(10, 6, 0, 6))); return; }
            foreach (var (id, title, crumb) in pages)
            {
                var sp = new StackPanel { Spacing = 2 };
                sp.Children.Add(Ui.Text(title, 14, B("Text")));
                if (crumb.Length > 0) sp.Children.Add(Ui.Text(crumb, 12, B("TextMuted")));
                var b = new Button
                {
                    Style = Ui.Style("GhostButtonStyle"), Padding = new Thickness(10, 6, 10, 6), CornerRadius = new CornerRadius(6),
                    HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Left, Content = sp,
                };
                AutomationProperties.SetAutomationId(b, "task-move-page-" + id);
                AutomationProperties.SetName(b, title);
                var (pid, pt) = (id, title);
                b.Click += (_, _) => { layer.Close(); picked(pid, pt); };
                list.Children.Add(b);
            }
        }
        search.TextChanged += (_, _) => Fill();
        search.Loaded += (_, _) => search.Focus(FocusState.Programmatic);
        Fill();
    }
}
