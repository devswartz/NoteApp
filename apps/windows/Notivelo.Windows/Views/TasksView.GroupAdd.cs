using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Windows.System;
using N = Notivelo.Native;

namespace Notivelo.Windows.Views;

// A group's "Add task" (the web's InlineAdd, Mac audit 68): a line under the group's rows that opens a field in place. What is typed is read as quick add ("tomorrow
// p2 @name"); the task takes the group's day, assignee or team unless the line says otherwise. Every group has one except Overdue (and Completed), in the views
// the web adds from (not All tasks, Team, or My Tasks by place), and never for a workspace viewer. The field stays open for the next task until Esc, or it is left empty.
internal sealed partial class TasksView
{
    /// <summary>The group whose field is open (its key, else its title), so a redraw after the task lands keeps it open.</summary>
    private string? _addingIn;

    private bool GroupAddable(TaskGroup g) =>
        g.Adds is not null && !g.IsOverdue && g.WorkspaceId is null && View is not (TaskViewKind.All or TaskViewKind.Team)
        && g.Key?.StartsWith("done:", StringComparison.Ordinal) != true && _source.QuickAddTargets().Workspaces.Count > 0;

    private UIElement GroupAdd(TaskGroup g)
    {
        var adds = g.Adds!;
        var key = g.Key ?? g.Title;
        var host = new StackPanel { Margin = new Thickness(0, 2, 0, 0) };
        AutomationProperties.SetAutomationId(host, "group-add-" + PopupMenu.Slug(key));
        void Closed()
        {
            host.Children.Clear();
            var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
            sp.Children.Add(new Icon("plus", 15, B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center });
            sp.Children.Add(Ui.Text(L10n.TasksAddTask, 13.5, B("TextMuted")));
            var b = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 32, Padding = new Thickness(6, 0, 8, 0), CornerRadius = new CornerRadius(6), Content = sp };
            AutomationProperties.SetAutomationId(b, "group-add-button-" + PopupMenu.Slug(key));
            AutomationProperties.SetName(b, L10n.TasksAddTask + ": " + (g.Title.Length == 0 ? L10n.TasksAddTask : g.Title));
            b.Click += (_, _) => { _addingIn = key; Opened(true); };
            host.Children.Add(b);
        }
        void Opened(bool focus)
        {
            host.Children.Clear();
            var box = new TextBox { PlaceholderText = L10n.TasksInlineAddPlaceholder, FontSize = 14, Height = 34, Margin = new Thickness(0, 2, 0, 4), CornerRadius = new CornerRadius(8) };
            AutomationProperties.SetAutomationId(box, "group-add-input-" + PopupMenu.Slug(key));
            AutomationProperties.SetName(box, L10n.TasksAddTask);
            box.KeyDown += (_, e) =>
            {
                if (e.Key == VirtualKey.Escape) { e.Handled = true; _addingIn = null; Closed(); }
                else if (e.Key == VirtualKey.Enter)
                {
                    e.Handled = true;
                    var raw = box.Text.Trim();
                    if (raw.Length == 0) { _addingIn = null; Closed(); return; }
                    box.Text = "";
                    AddInGroup(adds, raw);
                }
            };
            box.LostFocus += (_, _) => { if (box.Text.Trim().Length == 0 && _addingIn == key) { _addingIn = null; Closed(); } };
            host.Children.Add(box);
            if (focus) box.Loaded += (_, _) => box.Focus(FocusState.Programmatic);
        }
        if (_addingIn == key) Opened(true); else Closed();
        return host;
    }

    /// <summary>Make the task: the line's words first (the core's quick-add parse), then the group's day, assignee and team. A standalone task goes to the workspace
    /// new tasks go to; there only you (or nobody) carries over from another workspace's group, and no team.</summary>
    private async void AddInGroup(GroupAdds adds, string raw)
    {
        var today = DateOnly.FromDateTime(DateTime.Now).ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);
        N.QuickAddResult q;
        try { q = N.NvCore.ParseQuickAdd(raw, today); }
        catch (Exception) { q = new N.QuickAddResult(raw, null, null, null, null, null, Array.Empty<string>(), null, Array.Empty<N.QuickAddToken>()); }
        var title = q.Title.Trim().Length > 0 ? q.Title.Trim() : raw;
        var due = q.DueDate ?? (adds.SetsDue ? adds.DueDate : null);
        if (due is null && q.DueTime is not null) due = today;   // a time with no day is today (as Quick Add)
        // the quick-add target (design §4): the single selected workspace, else the last used / default one the user may add to
        var ws = _source.QuickAddTargets().DefaultWorkspaceId ?? UnifiedRules.TaskWorkspace(_source.TaskWorkspaceFilter, _source.DefaultWorkspaceId, _source.Workspaces);
        var here = ws is null || ws == _source.CurrentWorkspaceId;
        // an @name in the line wins; else the group's person ("" = unassigned); null = you
        string? assignee = q.Assignee is not null || !adds.SetsAssignee ? null : adds.AssigneeId ?? "";
        if (!here && assignee is { Length: > 0 } a && a != _source.UserId) assignee = null;
        var task = new NewTask(title, "", q.Priority ?? 4, due, q.DueTime, q.Recurrence, q.Assignee, q.Team, q.Tags, null, assignee, here && q.Team is null ? adds.TeamId : null,
            TaskAudienceKind.Private, ws);
        var err = await _source.AddTask(task);
        if (err is not null) Host?.Toast(err, true);
    }
}
