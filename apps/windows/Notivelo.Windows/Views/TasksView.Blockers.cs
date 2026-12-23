using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

/// <summary>The 2.0 blockers on the Tasks views (docs/rewrite/2.0-blockers.md, Windows 3 to 5), as the web's ListViews.tsx and TasksView.tsx: Upcoming's day strip,
/// My Tasks' workspace headings, the Completed section, and the title row of a saved view ("modified" with Save or Save as new, and Reset).</summary>
internal sealed partial class TasksView
{
    /// <summary>The group blocks by their key (Upcoming's days), for the strip's jumps.</summary>
    private readonly Dictionary<string, FrameworkElement> _groupEls = new();
    /// <summary>The Completed section is open (collapsed when the toggle turns it on, as the web's).</summary>
    private bool _completedOpen;
    /// <summary>The title row (drawn again with the list, so "modified" follows typing in the search box).</summary>
    private Border _head = new();

    private static string Title(TaskViewKind v) => v switch
    {
        TaskViewKind.Today => "Today",
        TaskViewKind.MyTasks => "My Tasks",
        TaskViewKind.Upcoming => "Upcoming",
        TaskViewKind.All => "All tasks",
        _ => "Team",
    };

    /// <summary>The title, a saved view's " · modified" with Save (or Save as new) and Reset.</summary>
    private void UpdateHead()
    {
        var view = OpenView;
        var title = view?.Name ?? Title(View);
        var modified = view is not null && Dirty;
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 12 };
        var words = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Bottom };
        var heading = Ui.Text(title, 26, B("Text"), 700, lineHeight: 34, tracking: -0.02);
        AutomationProperties.SetAutomationId(heading, "tasks-title");
        AutomationProperties.SetName(heading, title);
        AutomationProperties.SetItemStatus(heading, modified ? "modified=1" : "modified=0");
        words.Children.Add(heading);
        if (modified)
        {
            var m = Ui.Text(" · " + L10n.TasksModified, 18, B("TextMuted"), lineHeight: 30);
            m.VerticalAlignment = VerticalAlignment.Bottom;
            AutomationProperties.SetAutomationId(m, "tasks-modified");
            words.Children.Add(m);
        }
        row.Children.Add(words);
        if (modified && view is not null)
        {
            var actions = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4, VerticalAlignment = VerticalAlignment.Center };
            var canSave = CanSaveOver(view);
            var save = new Button
            {
                Style = Ui.Style("SolidButtonStyle"), Height = 28, Padding = new Thickness(10, 0, 10, 0), CornerRadius = new CornerRadius(6), Background = B("AccentSolid"),
                Content = Ui.Text(canSave ? L10n.TasksSave : L10n.TasksSaveAsNew, 13, B("TextOnAccent"), 600),
            };
            AutomationProperties.SetAutomationId(save, canSave ? "tasks-view-save" : "tasks-view-save-new");
            AutomationProperties.SetName(save, canSave ? L10n.TasksSave : L10n.TasksSaveAsNew);
            save.Click += (_, _) =>
            {
                if (canSave) SaveOpenView(view);
                else if (Host is not null) SavedViewsUi.Save(Host, State, SavedViewRules.BaseKeyOf(view.QueryJson), view.Name + " (copy)", id => SavedAs(id, SavedViewRules.BaseOf(view.QueryJson)));
            };
            actions.Children.Add(save);
            var reset = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 28, Padding = new Thickness(10, 0, 10, 0), CornerRadius = new CornerRadius(6), Content = Ui.Text(L10n.TasksReset, 13, B("Text2"), 500) };
            AutomationProperties.SetAutomationId(reset, "tasks-view-reset");
            AutomationProperties.SetName(reset, L10n.TasksReset);
            ToolTipService.SetToolTip(reset, L10n.TasksResetTitle);
            reset.Click += (_, _) => Reset();
            actions.Children.Add(reset);
            row.Children.Add(actions);
        }
        // Calendar inside Tasks: List | Calendar next to the title (design §5); Team is the people cards, so it has none
        if (View != TaskViewKind.Team) row.Children.Add(PresentationToggle());
        _head.Child = row;
    }

    /// <summary>Upcoming's strip: the next 14 days with a count under each; a click scrolls to that day (the web's WeekStrip).</summary>
    private UIElement WeekStrip(IReadOnlyList<TaskGroup> groups)
    {
        var today = DateOnly.FromDateTime(DateTime.Now);
        var counts = groups.Where(g => g.Key is not null).ToDictionary(g => g.Key!, g => g.Tasks.Count(t => !NoteTaskPicks.HiddenUnderParent(t.ParentId, t.Dated, _listed)));
        var days = TaskViewLogic.UpcomingDays(today);
        var grid = new Grid { ColumnSpacing = 4, Margin = new Thickness(0, 0, 0, 16) };
        AutomationProperties.SetAutomationId(grid, "tasks-week-strip");
        AutomationProperties.SetName(grid, L10n.TasksWeekStrip(days.Count));
        var ci = System.Globalization.CultureInfo.CurrentCulture;
        for (var i = 0; i < days.Count; i++)
        {
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            var d = days[i];
            var key = d.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);
            var n = counts.GetValueOrDefault(key);
            var weekend = d.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday;
            var col = new StackPanel { HorizontalAlignment = HorizontalAlignment.Center, Spacing = 1 };
            col.Children.Add(Ui.Text(d.ToString("ddd", ci)[..1].ToUpper(ci), 10.5, B("TextMuted")).With(t => t.HorizontalAlignment = HorizontalAlignment.Center));
            col.Children.Add(Ui.Text(d.Day.ToString(ci), 13, B("Text2"), 600).With(t => t.HorizontalAlignment = HorizontalAlignment.Center));
            col.Children.Add(Ui.Text(n > 0 ? n.ToString(ci) : "", 11, B("Accent"), 650, lineHeight: 14).With(t => { t.HorizontalAlignment = HorizontalAlignment.Center; t.MinHeight = 14; }));
            var b = new Button
            {
                Style = Ui.Style("GhostButtonStyle"), HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Center,
                MinWidth = 0, Padding = new Thickness(0, 6, 0, 5), CornerRadius = new CornerRadius(8), BorderBrush = B("Border"), BorderThickness = new Thickness(1),
                Background = weekend ? B("BgSubtle") : new SolidColorBrush(Colors.Transparent), Content = col, IsEnabled = n > 0, Opacity = n > 0 ? 1 : 0.55,
            };
            AutomationProperties.SetAutomationId(b, "tasks-week-day-" + key);
            AutomationProperties.SetName(b, $"{d.ToString("dddd d MMMM", ci)}, {n} task{(n == 1 ? "" : "s")}");
            ToolTipService.SetToolTip(b, $"{n} task{(n == 1 ? "" : "s")}");
            b.Click += (_, _) =>
            {
                if (_groupEls.TryGetValue(key, out var el))
                    el.StartBringIntoView(new BringIntoViewOptions { VerticalAlignmentRatio = 0, AnimationDesired = true });
            };
            Grid.SetColumn(b, i);
            grid.Children.Add(b);
        }
        return grid;
    }

    /// <summary>My Tasks: the workspace heading over its groups, with how many tasks are under it.</summary>
    private UIElement WorkspaceHead(TaskGroup first, IReadOnlyList<TaskGroup> groups)
    {
        var n = groups.Where(g => g.WorkspaceId == first.WorkspaceId).Sum(g => g.Count);
        var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, Margin = new Thickness(0, _list!.Children.Count == 0 ? 0 : 18, 0, 4) };
        sp.Children.Add(Ui.Text(first.Workspace ?? "", 15, B("Text"), 700));
        sp.Children.Add(Ui.Text(n > 0 ? n.ToString() : "", 12, B("TextMuted"), 500).With(t => t.VerticalAlignment = VerticalAlignment.Center));
        AutomationProperties.SetAutomationId(sp, "tasks-workspace-" + first.WorkspaceId);
        AutomationProperties.SetName(sp, "Workspace " + first.Workspace);
        return sp;
    }

    /// <summary>The view's finished tasks (the Completed toggle): "Completed · 23", folded until opened, then by completion day (the web's CompletedList).</summary>
    private UIElement CompletedSection(IReadOnlyList<TaskFact> done)
    {
        var panel = new StackPanel { Margin = new Thickness(0, 8, 0, 0) };
        var head = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
        head.Children.Add(new Icon(_completedOpen ? "chevron-down" : "chevron-right", 15, B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center });
        head.Children.Add(Ui.Text(L10n.TasksCompleted, 15, B("Text"), 700));
        head.Children.Add(Ui.Text("· " + done.Count, 12, B("TextMuted"), 500).With(t => t.VerticalAlignment = VerticalAlignment.Center));
        var toggle = new Button { Style = Ui.Style("GhostButtonStyle"), Padding = new Thickness(0, 2, 4, 2), CornerRadius = new CornerRadius(4), Content = head, Margin = new Thickness(0, 0, 0, 8) };
        AutomationProperties.SetAutomationId(toggle, "tasks-completed-toggle");
        AutomationProperties.SetName(toggle, $"{L10n.TasksCompleted}, {done.Count}");
        AutomationProperties.SetItemStatus(toggle, (_completedOpen ? "open=1" : "open=0") + ";count=" + done.Count);
        toggle.Click += (_, _) => { _completedOpen = !_completedOpen; FillList(); };
        panel.Children.Add(toggle);
        if (_completedOpen)
        {
            if (done.Count == 0) panel.Children.Add(Ui.Text(L10n.TasksNothingCompleted, 13, B("TextMuted")).With(t => t.Margin = new Thickness(0, 4, 0, 12)));
            foreach (var g in TaskViewLogic.CompletedGroups(done, DateOnly.FromDateTime(DateTime.Now))) panel.Children.Add(GroupBlock(g));
        }
        AutomationProperties.SetAutomationId(panel, "tasks-completed");
        return panel;
    }
}
