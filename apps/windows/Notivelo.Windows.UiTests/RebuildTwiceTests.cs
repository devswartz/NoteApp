using System.Diagnostics;
using Xunit;

namespace Notivelo.Windows.UiTests;

/// <summary>"The app opens and closes again": the page was built twice within one frame (it loaded and its theme changed together), the kept box frames were still in the
/// first build's canvas, and adding them to the next one ended the app with COMException 0x800F1000. NOTIVELO_REBUILD_TWICE makes the views that keep elements build
/// themselves again in the frame they load in. Safe next to a real Notivelo: its own instance name and data folder, no keys, mouse or clipboard.</summary>
public class RebuildTwiceTests
{
    private static Dictionary<string, string> Env(string? source = null)
    {
        var env = new Dictionary<string, string> { ["NOTIVELO_REBUILD_TWICE"] = "1", ["NOTIVELO_TEST_INSTANCE"] = Guid.NewGuid().ToString("N") };
        if (source is not null) env["NOTIVELO_SOURCE"] = source;
        return env;
    }

    [Fact]
    public void A_page_built_again_in_the_frame_it_loads_in_keeps_its_boxes()
    {
        using var h = AppHost.Launch(Env());   // waits for both boxes
        Assert.Equal("Second box", h.B.State.Text);
        Assert.False(Process.GetProcessById(h.ProcessId).HasExited);
    }

    /// <summary>The tasks as a calendar: the calendar is kept across builds (TasksView.Across.cs, CalendarBody).</summary>
    [Fact]
    public void The_tasks_calendar_built_again_in_the_frame_it_loads_in_keeps_its_calendar()
    {
        using var h = AppHost.Launch(Env());
        FlaUI.Core.AutomationElements.AutomationElement Find(string id) => AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId(id)), id);
        void Press(string id) { var e = Find(id); if (e.Patterns.Invoke.IsSupported) e.Patterns.Invoke.Pattern.Invoke(); else e.Click(); }
        Press("rail-tasks");
        Press("tasks-show-calendar");
        Find("calendar-grid");
        // away and back: the view loads again with the calendar it kept
        Press("rail-notes");
        AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId("calendar-grid")) is null ? "gone" : null, "the calendar to go");
        Press("rail-tasks");
        Find("calendar-grid");
        Assert.False(Process.GetProcessById(h.ProcessId).HasExited);
    }

    [Fact]
    public void The_sign_in_screen_built_again_in_the_frame_it_loads_in_keeps_its_fields()
    {
        using var h = AppHost.Launch(Env("signup"), 1196, 859);
        foreach (var id in new[] { "signin-email", "signin-password" })
            AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId(id)), id);
        Assert.False(Process.GetProcessById(h.ProcessId).HasExited);
    }
}
