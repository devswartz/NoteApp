using FlaUI.Core.AutomationElements;
using Xunit;

namespace Notivelo.Windows.UiTests;

/// <summary>The left11 batch on the offline sample: the assignee menu grouped by team, "From the note" in the task sheet, the custom repeat editor and the New notebook dialog with its templates.
/// Menu and button paths only (the calendar drag and double-click are pointer paths: unit-tested rules, nothing driven). Written, not run, on the dev PC: they run on the CI runner only.</summary>
public class Left11Tests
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

    private static string Status(AppHost h, string id) => Find(h, id).Properties.ItemStatus.ValueOrDefault ?? "";

    private static string Log(AppHost h) => File.Exists(h.TaskLog) ? File.ReadAllText(h.TaskLog) : "";

    private static void OpenSheet(AppHost h, string word, string taskId)
    {
        Press(h, "rail-search");
        Find(h, "search-input");
        h.Type(word);
        Thread.Sleep(600);
        Press(h, "search-result-task-" + taskId);
        Find(h, "task-sheet-title");
    }

    [Fact]
    public void The_assignee_menu_groups_people_under_their_teams_and_a_pick_assigns() => AppHost.Run(nameof(The_assignee_menu_groups_people_under_their_teams_and_a_pick_assigns), h =>
    {
        OpenSheet(h, "launch", "t-launch");
        Press(h, "task-sheet-assignee");
        // the sample's teams: Staff (Demo User, Sam Rivera), Engineering (Demo User); Priya is in none; Lee is a viewer
        var staff = Find(h, "pick-assignee-group-staff");
        var eng = Find(h, "pick-assignee-group-engineering");
        var none = Find(h, "pick-assignee-group-no-team");
        Assert.True(staff.BoundingRectangle.Top < eng.BoundingRectangle.Top && eng.BoundingRectangle.Top < none.BoundingRectangle.Top, "teams in order, No team last");
        Find(h, "pick-assignee-u1-2");                                  // Demo User: pinned first, and again under the second team
        Assert.Null(h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId("pick-assignee-u4")));   // a viewer is not offered
        Press(h, "pick-assignee-u3");
        AppHost.Wait(() => Status(h, "task-sheet-assignee") == "assignee=u3" ? "x" : null, "the task assigned to Priya");
        Press(h, "task-sheet-assignee");
        Press(h, "pick-assignee-none");
        AppHost.Wait(() => Status(h, "task-sheet-assignee") == "assignee=" ? "x" : null, "the task unassigned");
    });

    [Fact]
    public void The_task_sheet_shows_what_is_written_under_the_task_on_its_page() => AppHost.Run(nameof(The_task_sheet_shows_what_is_written_under_the_task_on_its_page), h =>
    {
        OpenSheet(h, "checking off", "t-welcome");
        AppHost.Wait(() => Status(h, "task-sheet-from-note") == "lines=4" ? "x" : null, "the four lines of the sample note");
    });

    [Fact]
    public void Custom_repeat_builds_a_monthly_rule_on_the_last_day() => AppHost.Run(nameof(Custom_repeat_builds_a_monthly_rule_on_the_last_day), h =>
    {
        OpenSheet(h, "launch", "t-launch");
        Press(h, "task-sheet-repeat");
        Press(h, "pick-repeat-custom");
        Find(h, "custom-summary");
        Press(h, "custom-unit-month");
        Press(h, "custom-month-last");
        AppHost.Wait(() => (Find(h, "custom-summary").Properties.Name.ValueOrDefault ?? "").Contains("last", StringComparison.OrdinalIgnoreCase) ? "x" : null, "the summary to say the last day");
        Press(h, "custom-save");
        AppHost.Wait(() => Status(h, "task-sheet-repeat") is var s && s.Length > "repeat=".Length && s.Contains("last", StringComparison.OrdinalIgnoreCase) ? "x" : null, "the rule on the task, in words");
    });

    [Fact]
    public void A_new_notebook_starts_from_a_template_with_its_name_sections_and_pages() => AppHost.Run(nameof(A_new_notebook_starts_from_a_template_with_its_name_sections_and_pages), h =>
    {
        Press(h, "notebook-picker");
        Press(h, "new-notebook");
        Press(h, "nb-template-meetings");
        AppHost.Wait(() => Find(h, "prompt-input").AsTextBox().Text == "Meetings" ? "x" : null, "the name to follow the template");
        Press(h, "prompt-ok");
        AppHost.Wait(() => Log(h) is var l && l.Contains("page create") && l.Contains("Weekly sync") && l.Contains("1:1 notes") ? "x" : null, "the template's pages made; the log says: " + Log(h));
        Find(h, "notebook-more");
    });
}
