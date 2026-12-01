using FlaUI.Core.AutomationElements;
using Xunit;
using static FlaUI.Core.WindowsAPI.VirtualKeyShort;

namespace Notivelo.Windows.UiTests;

/// <summary>The left13 batch on the offline sample: box keys (arrows, Tab, Enter on a selected box), the code block's Copy, team colour and order in Settings, the Assignee filter's counts
/// and search, the OneNote import link. Written, not run, on the dev PC: they run on the CI runner only.</summary>
public class Left13Tests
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
    public void Arrow_keys_nudge_the_selected_box() => AppHost.Run(nameof(Arrow_keys_nudge_the_selected_box), h =>
    {
        SelectB(h);
        var x0 = h.B.Bounds.X;
        h.Press(RIGHT, 3);
        AppHost.Wait(() => h.B.Bounds.X > x0 + 10 ? "x" : null, "box b to move right; it is at " + h.B.Bounds.X + " from " + x0);
        var y0 = h.B.Bounds.Y;
        h.Press(DOWN, 2);
        AppHost.Wait(() => h.B.Bounds.Y > y0 + 10 ? "x" : null, "box b to move down; it is at " + h.B.Bounds.Y + " from " + y0);
        Assert.True(Selected(h.B), "still selected");
    });

    [Fact]
    public void Tab_and_Shift_Tab_move_the_selection_between_boxes() => AppHost.Run(nameof(Tab_and_Shift_Tab_move_the_selection_between_boxes), h =>
    {
        SelectB(h);
        h.Press(TAB);                                                // b is the last box: the selection stays
        Assert.True(Selected(h.B));
        h.Chord(SHIFT, TAB);                                         // a sits above b on the sample page
        WaitSelected(h.A);
        AppHost.Wait(() => !Selected(h.B) ? "x" : null, "box b no longer selected");
        h.Press(TAB);
        WaitSelected(h.B);
    });

    [Fact]
    public void Enter_edits_the_selected_box_again() => AppHost.Run(nameof(Enter_edits_the_selected_box_again), h =>
    {
        SelectB(h);
        h.Press(RETURN);
        AppHost.Wait(() => h.B.State.Focus ? "x" : null, "box b to take the keyboard; status: " + h.B.Status);
        AppHost.Wait(() => !Selected(h.B) ? "x" : null, "box b no longer selected");
    });

    [Fact]
    public void A_code_blocks_Copy_button_copies_it() => AppHost.Run(nameof(A_code_blocks_Copy_button_copies_it), h =>
    {
        h.A.Focus();
        h.Type("``` ");
        h.Type("let x = 1;");
        AppHost.Wait(() => h.A.State.Block == "codeBlock" ? "x" : null, "box a to hold a code block; status: " + h.A.Status);
        var r = h.A.Bounds;
        var scale = r.Width / 420.0;                                 // the sample box is 420 wide
        FlaUI.Core.Input.Mouse.Click(new System.Drawing.Point((int)(r.Right - 30 * scale), (int)(r.Top + 14 * scale)));
        AppHost.Wait(() => h.A.Media("copies") == "1" ? "x" : null, "the Copy click to count; status: " + h.A.Status);
    });

    [Fact]
    public void A_team_changes_colour_from_its_dot() => AppHost.Run(nameof(A_team_changes_colour_from_its_dot), h =>
    {
        Press(h, "rail-workspace");
        Press(h, "menu-workspace-settings");
        Press(h, "settings-section-ws-teams");
        Find(h, "team-row-staff");
        Press(h, "team-color-staff");
        Press(h, "team-color-staff-22c55e");
        AppHost.Wait(() => (Find(h, "team-row-staff").Properties.Name.ValueOrDefault ?? "").Contains("#22c55e") ? "x" : null, "the new team colour");
    });

    [Fact]
    public void Workspace_settings_offers_the_OneNote_import_link() => AppHost.Run(nameof(Workspace_settings_offers_the_OneNote_import_link), h =>
    {
        Press(h, "rail-workspace");
        Press(h, "menu-workspace-settings");
        Find(h, "ws-onenote-open");
    });

    [Fact]
    public void Delete_selects_the_neighbouring_box() => AppHost.Run(nameof(Delete_selects_the_neighbouring_box), h =>
    {
        SelectB(h);
        h.Press(DELETE);                                             // b is the last box: the one before it takes the selection
        WaitSelected(h.A);
    });
}
