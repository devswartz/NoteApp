using FlaUI.Core.AutomationElements;
using Xunit;

namespace Notivelo.Windows.UiTests;

/// <summary>The 2.0 blockers on the offline sample (docs/rewrite/2.0-blockers.md, Windows 2 to 6): the PDF printout drawn on its page, Upcoming's day strip and locked
/// Me, My Tasks by workspace and page, the Completed toggle and Reset, a changed saved view ("modified", Reset), and a deleted task in the Trash with Restore.
/// Each test leaves a screenshot (blockers-*.png) in UITEST_SHOTS.</summary>
public class BlockersTests
{
    private static AutomationElement Find(AppHost h, string id, int ms = 20000) =>
        AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId(id)), "element " + id, ms);

    private static bool Gone(AppHost h, string id, int ms = 4000)
    {
        var sw = System.Diagnostics.Stopwatch.StartNew();
        while (sw.ElapsedMilliseconds < ms) { if (h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId(id)) is null) return true; Thread.Sleep(150); }
        return false;
    }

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
    private static string NameOf(AppHost h, string id) => Find(h, id).Properties.Name.ValueOrDefault ?? "";
    private static int Count(AppHost h) => int.Parse(Status(h, "tasks-count").Replace("count=", ""));
    private static AutomationElement? ByIdPrefix(AppHost h, string prefix) =>
        h.Window.FindAllDescendants().FirstOrDefault(e => (e.Properties.AutomationId.ValueOrDefault ?? "").StartsWith(prefix, StringComparison.Ordinal));

    /// <summary>A fresh app in a 1180 x 820 window (the look shots' size), so the pictures show the whole window; a failure leaves a desktop screenshot.</summary>
    private static void Sized(string name, Action<AppHost> body)
    {
        using var host = AppHost.Launch(width: 1180, height: 820);
        try { body(host); }
        catch { host.Shot(name); throw; }
    }

    /// <summary>A picture of the app window alone (not the whole desktop) in UITEST_SHOTS.</summary>
    private static void Snap(AppHost h, string name)
    {
        try
        {
            Thread.Sleep(500);
            Directory.CreateDirectory(AppHost.ScreenshotDir);
            FlaUI.Core.Capturing.Capture.Element(h.Window).ToFile(Path.Combine(AppHost.ScreenshotDir, name + ".png"));
        }
        catch (Exception) { h.Shot(name); }
    }

    private static void OpenTasks(AppHost h, string ribbon)
    {
        Retry(() => Find(h, "rail-tasks").Click());
        Press(h, ribbon);
        Find(h, "tasks-count");
        Thread.Sleep(400);
    }

    [Fact]
    public void A_pdf_printout_is_drawn_on_its_page_under_the_ink() => Sized(nameof(A_pdf_printout_is_drawn_on_its_page_under_the_ink), h =>
    {
        Press(h, "page-row-settings-ink");
        var chip = Find(h, "printout-chip-po-set");
        Assert.Contains("Lease.pdf", chip.Properties.Name.ValueOrDefault ?? "");
        Assert.Contains("2 pages", chip.Properties.Name.ValueOrDefault ?? "");
        Thread.Sleep(1500);                                                      // the sheets' pictures load
        Snap(h, "blockers-printout");
    });

    [Fact]
    public void Upcoming_shows_fourteen_days_and_a_locked_Me() => Sized(nameof(Upcoming_shows_fourteen_days_and_a_locked_Me), h =>
    {
        OpenTasks(h, "ribbon-upcoming");
        Find(h, "tasks-week-strip");
        Find(h, "tasks-locked-me");
        Assert.True(Gone(h, "tasks-upcoming-everyone", 500));                    // no Mine / Everyone: Upcoming is always mine
        var tomorrow = DateTime.Now.AddDays(1).ToString("yyyy-MM-dd");
        Assert.True(Find(h, "tasks-week-day-" + tomorrow).IsEnabled);             // the sample's "Plan the week" is due tomorrow
        Assert.NotNull(ByIdPrefix(h, "tasks-week-day-" + DateTime.Now.AddDays(14).ToString("yyyy-MM-dd")));
        Assert.Null(ByIdPrefix(h, "tasks-week-day-" + DateTime.Now.AddDays(15).ToString("yyyy-MM-dd")));
        Find(h, "task-row-t-plan");                                              // due in 9 days: inside the 14
        Press(h, "tasks-week-day-" + tomorrow);
        Snap(h, "blockers-upcoming");
    });

    [Fact]
    public void My_Tasks_is_grouped_by_workspace_and_page() => Sized(nameof(My_Tasks_is_grouped_by_workspace_and_page), h =>
    {
        OpenTasks(h, "ribbon-my-tasks");
        AppHost.Wait(() => ByIdPrefix(h, "tasks-workspace-"), "a workspace heading");
        Find(h, "tasks-locked-me");
        Assert.True(Gone(h, "tasks-reset", 500));                                // as it opens: nothing to reset
        Snap(h, "blockers-my-tasks");
    });

    [Fact]
    public void Completed_shows_the_finished_tasks_and_Reset_takes_it_off() => Sized(nameof(Completed_shows_the_finished_tasks_and_Reset_takes_it_off), h =>
    {
        OpenTasks(h, "ribbon-my-tasks");
        Press(h, "ribbon-completed");
        AppHost.Wait(() => Status(h, "tasks-completed-toggle").StartsWith("open=0") ? "x" : null, "the Completed section, folded");
        Press(h, "tasks-completed-toggle");
        AppHost.Wait(() => Status(h, "tasks-completed-toggle").StartsWith("open=1") ? "x" : null, "the Completed section open");
        Find(h, "task-row-t-slow");                                              // the sample's finished task
        Find(h, "tasks-reset");
        Snap(h, "blockers-completed");
        Press(h, "ribbon-reset");
        Assert.True(Gone(h, "tasks-completed-toggle"));
        Assert.True(Gone(h, "tasks-reset"));
    });

    [Fact]
    public void A_changed_saved_view_reads_modified_and_Reset_puts_it_back() => Sized(nameof(A_changed_saved_view_reads_modified_and_Reset_puts_it_back), h =>
    {
        OpenTasks(h, "ribbon-all-tasks");
        Press(h, "ribbon-saved-views");
        Press(h, "menu-view-view-urgent");
        AppHost.Wait(() => NameOf(h, "tasks-title") == "Urgent this week" ? "x" : null, "the view's name as the title");
        var before = Count(h);
        Assert.Equal("modified=0", Status(h, "tasks-title"));
        Press(h, "ribbon-sort");
        Press(h, "menu-sort-title");
        AppHost.Wait(() => Status(h, "tasks-title") == "modified=1" ? "x" : null, "the view reads modified");
        Find(h, "tasks-modified");
        AppHost.Wait(() => ByIdPrefix(h, "tasks-view-save"), "Save (or Save as new)");
        Snap(h, "blockers-saved-view-modified");
        Press(h, "tasks-view-reset");
        AppHost.Wait(() => Status(h, "tasks-title") == "modified=0" ? "x" : null, "back to the saved view");
        Assert.True(Gone(h, "tasks-modified"));
        Assert.Equal(before, Count(h));
    });

    [Fact]
    public void A_deleted_task_is_in_the_Trash_and_Restore_brings_it_back() => Sized(nameof(A_deleted_task_is_in_the_Trash_and_Restore_brings_it_back), h =>
    {
        OpenTasks(h, "ribbon-all-tasks");
        Press(h, "task-open-t-nodate");
        Find(h, "task-sheet-title");
        Press(h, "task-sheet-delete");
        Assert.True(Gone(h, "task-sheet"));
        Assert.True(Gone(h, "confirm-ok", 500));                                 // no "deleted for good" confirm: it goes to the Trash
        Assert.True(Gone(h, "task-row-t-nodate"));
        UnifiedNav.Trash(h);
        Find(h, "trash-dialog");
        var row = Find(h, "trash-task-t-nodate");
        Assert.Contains("removed in 60 days", row.Properties.Name.ValueOrDefault ?? "");
        Snap(h, "blockers-trash-task");
        Press(h, "trash-restore-t-nodate");
        Assert.True(Gone(h, "trash-task-t-nodate"));
        Press(h, "trash-close");
        OpenTasks(h, "ribbon-all-tasks");
        Find(h, "task-row-t-nodate");
    });
}
