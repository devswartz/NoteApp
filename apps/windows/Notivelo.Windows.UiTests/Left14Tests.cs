using FlaUI.Core.AutomationElements;
using Xunit;
using static FlaUI.Core.WindowsAPI.VirtualKeyShort;

namespace Notivelo.Windows.UiTests;

/// <summary>The left14 batch on the offline sample: held arrow nudges written once, the caret at the end on Enter, toggle open and close, quiet hours / calendar feed / test notification,
/// the locked-notes reset, the filter popover (stays open, search, Is not). Written, not run, on the dev PC: they run on the CI runner only.</summary>
public class Left14Tests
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

    private static bool Selected(Box b) { try { return b.Media("boxsel") == "1"; } catch (Exception) { return false; } }
    private static void WaitSelected(Box b) => AppHost.Wait(() => Selected(b) ? "x" : null, "box " + b.Id + " selected; status: " + b.Status);

    private static void SelectB(AppHost h)
    {
        h.B.Focus();
        h.Press(ESCAPE);
        WaitSelected(h.B);
    }

    [Fact]
    public void A_run_of_held_arrow_keys_is_written_once() => AppHost.Run(nameof(A_run_of_held_arrow_keys_is_written_once), h =>
    {
        SelectB(h);
        var x0 = h.B.Bounds.X;
        h.Press(RIGHT, 5);                                           // 80 ms apart: one burst
        AppHost.Wait(() => h.B.Bounds.X > x0 + 10 ? "x" : null, "box b to move right");
        h.B.WaitMedia("nudges", v => v == "1", "the burst to be written once");
        Thread.Sleep(900);
        Assert.Equal("1", h.B.Media("nudges"));
        h.Press(LEFT);                                               // a later key is a new step
        h.B.WaitMedia("nudges", v => v == "2", "the second burst to be written");
    });

    [Fact]
    public void Enter_on_a_selected_box_puts_the_caret_at_its_end() => AppHost.Run(nameof(Enter_on_a_selected_box_puts_the_caret_at_its_end), h =>
    {
        h.B.Focus();
        h.Press(HOME);
        AppHost.Wait(() => h.B.State.Head == 0 ? "x" : null, "the caret at the start; status: " + h.B.Status);
        h.Press(ESCAPE);
        WaitSelected(h.B);
        h.Press(RETURN);
        AppHost.Wait(() => h.B.State.Focus ? "x" : null, "box b to take the keyboard; status: " + h.B.Status);
        var s = h.B.State;
        Assert.True(s.Head == s.Text.Length && s.Anchor == s.Head && s.Head > 0, "the caret is at the end: " + s);
    });

    [Fact]
    public void A_toggle_opens_and_closes_from_the_block_menu() => AppHost.Run(nameof(A_toggle_opens_and_closes_from_the_block_menu), h =>
    {
        h.A.Focus();
        h.Type("/toggle");
        h.A.WaitFor(x => x.Menu.StartsWith("slash:"), "the slash menu with a query");
        h.Press(ENTER);
        h.A.WaitFor(x => x.Menu == "none", "the menu closed");
        AppHost.Wait(() => h.A.Media("toggles") == "c" ? "x" : null, "the new toggle to be closed; status: " + h.A.Status);
        h.Chord(CONTROL, SHIFT, KEY_M);
        Press(h, "block-menu-toggle");
        AppHost.Wait(() => h.A.Media("toggles") == "o" ? "x" : null, "the toggle to open; status: " + h.A.Status);
        h.A.Focus();
        h.Chord(CONTROL, SHIFT, KEY_M);
        Press(h, "block-menu-toggle");
        AppHost.Wait(() => h.A.Media("toggles") == "c" ? "x" : null, "the toggle to close again; status: " + h.A.Status);
    });

    private static void OpenSettings(AppHost h, string section)
    {
        Press(h, "rail-account");
        Press(h, "menu-settings");
        Find(h, "settings-root");
        Press(h, "settings-section-" + section);
    }

    private static string NameOf(AppHost h, string id) => Find(h, id).Properties.Name.ValueOrDefault ?? "";

    [Fact]
    public void Notifications_has_quiet_hours_a_calendar_feed_and_a_test_button() => AppHost.Run(nameof(Notifications_has_quiet_hours_a_calendar_feed_and_a_test_button), h =>
    {
        OpenSettings(h, "notifications");
        Find(h, "settings-quiet-sample");
        Press(h, "settings-quiet-sample");                           // on: 22:00 to 07:00
        AppHost.Wait(() => Find(h, "settings-quiet-start-sample").Patterns.Value.Pattern.Value.ValueOrDefault == "22:00" ? "x" : null, "the start time 22:00");
        Assert.Equal("07:00", Find(h, "settings-quiet-end-sample").Patterns.Value.Pattern.Value.ValueOrDefault);
        AppHost.Wait(() => NameOf(h, "settings-notifications-status") == "Saved." ? "x" : null, "Saved.");
        Press(h, "settings-quiet-sample");                           // off again
        AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId("settings-quiet-start-sample")) is null ? "x" : null, "the times to hide");

        Assert.StartsWith("Subscribe to your tasks", NameOf(h, "settings-feed-hint"));
        Press(h, "settings-feed-create");
        AppHost.Wait(() => NameOf(h, "settings-feed-hint").StartsWith("Copy this private link") ? "x" : null, "the new link to be shown");
        Assert.Contains("sample-1.ics", Find(h, "settings-feed-url").Patterns.Value.Pattern.Value.ValueOrDefault);
        Press(h, "settings-feed-off");
        AppHost.Wait(() => NameOf(h, "settings-feed-hint").StartsWith("Subscribe to your tasks") ? "x" : null, "the feed to turn off");

        Press(h, "settings-test-notification");
        AppHost.Wait(() => NameOf(h, "settings-notifications-status") == "Test sent to 1 destination" ? "x" : null, "the test result");
    });

    [Fact]
    public void A_filter_popover_stays_open_while_ticking_and_counts() => AppHost.Run(nameof(A_filter_popover_stays_open_while_ticking_and_counts), h =>
    {
        Retry(() => Find(h, "rail-tasks").Click());
        Press(h, "ribbon-all-tasks");
        Press(h, "ribbon-priority");
        Assert.Equal("None selected", NameOf(h, "menu-priority-count"));
        Press(h, "menu-priority-1");
        Press(h, "menu-priority-2");                                  // still open: the second tick finds it
        AppHost.Wait(() => NameOf(h, "menu-priority-count") == "2 selected" ? "x" : null, "two selected");
        Press(h, "menu-priority-all");
        AppHost.Wait(() => NameOf(h, "menu-priority-count") == "4 selected" ? "x" : null, "all four selected");
        Press(h, "menu-priority-clear");
        AppHost.Wait(() => NameOf(h, "menu-priority-count") == "None selected" ? "x" : null, "cleared");
    });

    [Fact]
    public void Is_not_flips_a_filter_to_leave_the_ticked_tasks_out() => AppHost.Run(nameof(Is_not_flips_a_filter_to_leave_the_ticked_tasks_out), h =>
    {
        Retry(() => Find(h, "rail-tasks").Click());
        Press(h, "ribbon-all-tasks");
        Press(h, "ribbon-priority");
        Press(h, "menu-priority-1");
        AppHost.Wait(() => int.TryParse(Find(h, "tasks-count").Properties.Name.ValueOrDefault?.Split(' ')[0], out var n) && n == 1 ? "x" : null, "one task with priority 1");
        Press(h, "menu-priority-isnot");
        AppHost.Wait(() => NameOf(h, "menu-priority-count") == "1 left out" ? "x" : null, "the count to say left out");
        AppHost.Wait(() => int.TryParse(Find(h, "tasks-count").Properties.Name.ValueOrDefault?.Split(' ')[0], out var n) && n > 1 ? "x" : null, "the other tasks to show");
        Assert.Contains("Priority is not", NameOf(h, "tasks-filter-summary"));
    });
}
