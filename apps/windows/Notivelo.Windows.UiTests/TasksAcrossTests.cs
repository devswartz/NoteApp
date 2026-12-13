using FlaUI.Core.AutomationElements;
using Xunit;

namespace Notivelo.Windows.UiTests;

/// <summary>Tasks across workspaces and Calendar inside Tasks (docs/rewrite/tasks-workspaces-calendar.md §4-5) on the offline sample with a second workspace
/// (NOTIVELO_SAMPLE_WORKSPACES=2: "Side project", where the user is a viewer, with a view shared there and a view whose workspaces are gone).
/// Written, not run, on the dev PC: they run on the CI runner only.</summary>
public class TasksAcrossTests
{
    private static AutomationElement Find(AppHost h, string id, int ms = 20000) =>
        AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId(id)), "element " + id, ms);

    private static bool Gone(AppHost h, string id) => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId(id)) is null;

    private static void Retry(Action a)
    {
        var sw = System.Diagnostics.Stopwatch.StartNew();
        while (true)
        {
            try { a(); return; }
            catch (Exception) when (sw.ElapsedMilliseconds < 15000) { Thread.Sleep(200); }
        }
    }

    private static void Press(AppHost h, string id) => Retry(() => { var e = Find(h, id); if (e.Patterns.Invoke.IsSupported) e.Patterns.Invoke.Pattern.Invoke(); else e.Click(); });
    private static string Status(AppHost h, string id) => Find(h, id).Properties.ItemStatus.ValueOrDefault ?? "";

    private static string Log(AppHost h) { try { return File.ReadAllText(h.TaskLog); } catch (IOException) { return ""; } }

    private static void Two(string name, Action<AppHost> body)
    {
        using var h = AppHost.Launch(new Dictionary<string, string> { ["NOTIVELO_SAMPLE_WORKSPACES"] = "2" });
        try { body(h); }
        catch { h.Shot(name); throw; }
    }

    [Fact]
    public void Shared_views_are_listed_only_while_their_workspace_is_in_the_filter() => Two(nameof(Shared_views_are_listed_only_while_their_workspace_is_in_the_filter), h =>
    {
        Retry(() => Find(h, "rail-tasks").Click());
        Press(h, "ribbon-all-tasks");
        Find(h, "tasks-ws-chips");                                       // two workspaces: the workspace filter shows
        Find(h, "sidebar-views-shared-side");                            // All: "Shared in Side project"
        Find(h, "sidebar-view-view-side");
        Press(h, "tasks-ws-workspace");                                  // only "Workspace"
        AppHost.Wait(() => Gone(h, "sidebar-view-view-side") ? "x" : null, "the Side project view to leave the list");
        Find(h, "sidebar-view-view-urgent");                             // My views stay
        Find(h, "sidebar-view-view-mine");                               // shared in Workspace, which is in the filter
        AppHost.Wait(() => Log(h).Contains("task workspaces sample") ? "x" : null, "the filter set");
        Press(h, "tasks-ws-all");
        Find(h, "sidebar-view-view-side");
        Press(h, "sidebar-view-view-side");                              // opening a shared view sets the filter to its workspace
        AppHost.Wait(() => Log(h).Contains("task workspaces side") ? "x" : null, "the filter on Side project");
    });

    [Fact]
    public void A_view_whose_workspaces_are_gone_asks_to_pick_again_and_opens_as_its_calendar() => Two(nameof(A_view_whose_workspaces_are_gone_asks_to_pick_again_and_opens_as_its_calendar), h =>
    {
        Retry(() => Find(h, "rail-tasks").Click());
        Press(h, "sidebar-view-view-gone");
        Find(h, "tasks-scope-gone");
        Find(h, "calendar-grid");                                        // the view remembers calendar (and week)
        Assert.Equal("show=calendar", Status(h, "tasks-presentation"));
        Press(h, "tasks-scope-pick");
        Press(h, "menu-scope-all");
        AppHost.Wait(() => Log(h).Contains("view update Old project workspaces all") ? "x" : null, "the view's workspaces saved");
        AppHost.Wait(() => Gone(h, "tasks-scope-gone") ? "x" : null, "the notice to go");
    });

    [Fact]
    public void List_or_calendar_marks_a_saved_view_modified_and_saves_with_it() => Two(nameof(List_or_calendar_marks_a_saved_view_modified_and_saves_with_it), h =>
    {
        Retry(() => Find(h, "rail-tasks").Click());
        Press(h, "sidebar-view-view-urgent");
        AppHost.Wait(() => Status(h, "tasks-title") == "modified=0" ? "x" : null, "the view as saved");
        Press(h, "tasks-show-calendar");
        Find(h, "calendar-grid");
        AppHost.Wait(() => Status(h, "tasks-title") == "modified=1" ? "x" : null, "calendar marks it modified");
        Press(h, "tasks-view-save");
        AppHost.Wait(() => Log(h).Contains("view update Urgent this week") && Log(h).Contains(" calendar month") ? "x" : null, "saved as a calendar");
        AppHost.Wait(() => Status(h, "tasks-title") == "modified=0" ? "x" : null, "no longer modified");
    });

    [Fact]
    public void The_calendar_rail_entry_is_gone_and_the_ribbon_switches_list_and_calendar() => Two(nameof(The_calendar_rail_entry_is_gone_and_the_ribbon_switches_list_and_calendar), h =>
    {
        Assert.True(Gone(h, "rail-calendar"));
        Retry(() => Find(h, "rail-tasks").Click());
        Press(h, "ribbon-my-tasks");
        Press(h, "ribbon-show-calendar");                                 // the ribbon's List | Calendar
        Find(h, "calendar-grid");
        Find(h, "ribbon-go-to-today");                                    // the calendar group joins the Tasks ribbon
        Press(h, "ribbon-show-list");
        AppHost.Wait(() => Gone(h, "calendar-grid") ? "x" : null, "the list again");
        Assert.True(Gone(h, "ribbon-go-to-today"));
    });
}
