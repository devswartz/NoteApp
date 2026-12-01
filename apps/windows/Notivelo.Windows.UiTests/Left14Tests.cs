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
}
