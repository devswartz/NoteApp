using FlaUI.Core.AutomationElements;
using Xunit;
using static FlaUI.Core.WindowsAPI.VirtualKeyShort;

namespace Notivelo.Windows.UiTests;

/// <summary>The left12 batch on the offline sample: the Tasks ribbon's Assignee filter grouped by team, the custom repeat's four-date preview and a notivelo:// link given at launch.
/// Written, not run, on the dev PC: they run on the CI runner only.</summary>
public class Left12Tests
{
    private static AutomationElement Find(AppHost h, string id, int ms = 20000) =>
        AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId(id)), "element " + id, ms);

    private static void Retry(Action a)
    {
        var sw = System.Diagnostics.Stopwatch.StartNew();
        while (true)
        {
            try { a(); return; }
            catch (Exception) when (sw.ElapsedMilliseconds < 15000) { Thread.Sleep(200); }
        }
    }

    private static void Press(AppHost h, string id) => Retry(() => { var e = Find(h, id); if (e.Patterns.Invoke.IsSupported) e.Patterns.Invoke.Pattern.Invoke(); else { e.Click(); Thread.Sleep(250); } });

    [Fact]
    public void The_assignee_filter_lists_people_under_their_teams() => AppHost.Run(nameof(The_assignee_filter_lists_people_under_their_teams), h =>
    {
        Retry(() => Find(h, "rail-tasks").Click());
        Press(h, "ribbon-all-tasks");
        Press(h, "ribbon-assignee");
        // the sample's teams: Staff (Demo User, Sam Rivera), Engineering (Demo User); Priya is in none
        Find(h, "menu-assignee-me");
        var staff = Find(h, "menu-assignee-team-staff");
        var eng = Find(h, "menu-assignee-team-engineering");
        Find(h, "menu-assignee-team-no-team");
        Assert.True(staff.BoundingRectangle.Top < eng.BoundingRectangle.Top, "teams in order");   // No team sits below the popover's 240 pt list and may be scrolled out of view
        Find(h, "menu-assignee-u1-2");                                  // Demo User is under both teams
        Press(h, "menu-assignee-team-staff");                           // ticks both of its people; the popover stays open, and reopening it replaces it
        AppHost.Wait(() => Find(h, "menu-assignee-count").Properties.Name.ValueOrDefault == "2 selected" ? "x" : null, "the count to say 2 selected");
        h.Press(ESCAPE);                                                // a person closes it with Esc, then opens it again
        AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId("menu-assignee-count")) is null ? "x" : null, "the popover to close");
        Press(h, "ribbon-assignee");
        Find(h, "menu-assignee-team-staff");
        Press(h, "ribbon-reset");
    });

    [Fact]
    public void Custom_repeat_previews_the_next_four_dates() => AppHost.Run(nameof(Custom_repeat_previews_the_next_four_dates), h =>
    {
        Press(h, "rail-search");
        Find(h, "search-input");
        h.Type("launch");
        Thread.Sleep(600);
        Press(h, "search-result-task-t-launch");
        Find(h, "task-sheet-title");
        Press(h, "task-sheet-repeat");
        Press(h, "pick-repeat-custom");
        AppHost.Wait(() => { var t = Find(h, "custom-preview").Properties.Name.ValueOrDefault ?? ""; return t.StartsWith("Next: ") && t.Split(',').Length == 4 ? "x" : null; }, "four dates in the preview");
    });

    [Fact]
    public void A_task_link_given_at_launch_opens_the_task() => AppHost.Run(nameof(A_task_link_given_at_launch_opens_the_task), h => Find(h, "task-sheet-title"), args: "notivelo://w/sample/tasks/today?task=t-launch");

    [Fact]
    public void The_calendar_tags_filter_hides_tasks_without_the_tag() => AppHost.Run(nameof(The_calendar_tags_filter_hides_tasks_without_the_tag), h =>
    {
        // Calendar inside Tasks: My Tasks shown as a calendar; its filters are the list's (the Tags popover)
        Retry(() => Find(h, "rail-tasks").Click());
        Press(h, "ribbon-my-tasks");
        Press(h, "tasks-show-calendar");
        Find(h, "cal-task-t-welcome");                                  // due today, no tags
        Press(h, "ribbon-tags");
        Press(h, "menu-tag-tag-launch");
        AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId("cal-task-t-welcome")) is null ? "x" : null, "the task without the tag to go");
        h.Press(ESCAPE);
        Press(h, "ribbon-reset");
        Find(h, "cal-task-t-welcome");
        Find(h, "calendar-grid");                                       // Reset keeps the calendar
    });
}
