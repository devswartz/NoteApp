using FlaUI.Core.AutomationElements;
using Xunit;
using static FlaUI.Core.WindowsAPI.VirtualKeyShort;

namespace Notivelo.Windows.UiTests;

/// <summary>The left10 batch on the offline sample: picked lines (Ctrl+Shift+Space picks the caret's line, the keyboard way to the Ctrl-click; Delete, Esc and Undo act on the picks) and moving a
/// block to the next box from the block menu (the take and insert a drag makes). Nothing depends on a drag or a pixel. Written, not run, on the dev PC: they run on the CI runner only.</summary>
public class Left10Tests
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

    private static void Lines(Box b, string text) => b.WaitFor(s => s.Text.TrimEnd((char)10) == text, "text " + text.Replace((char)10, (char)124));

    private static void ThreeLines(AppHost h)
    {
        h.A.Focus();
        h.Type("one"); h.Press(ENTER); h.Type("two"); h.Press(ENTER); h.Type("three");
        Lines(h.A, "one\ntwo\nthree");
    }

    private static void PickCaretLine(AppHost h) => h.Chord(CONTROL, SHIFT, SPACE);

    [Fact]
    public void Picked_lines_are_deleted_together_cleared_by_Esc_and_undone() => AppHost.Run(nameof(Picked_lines_are_deleted_together_cleared_by_Esc_and_undone), h =>
    {
        ThreeLines(h);
        PickCaretLine(h);                                                // "three"
        h.Press(UP);
        PickCaretLine(h);                                                // "two"
        h.A.WaitFor(s => true, "state");
        Assert.NotEqual("0", h.A.Media("picks"));
        h.Press(ESCAPE);                                                 // Esc drops the picks
        AppHost.Wait(() => h.A.Media("picks") == "0" ? "x" : null, "no picks after Esc");
        h.A.WaitFor(s => s.Text.TrimEnd((char)10) == "one\ntwo\nthree", "nothing was deleted by Esc");

        h.A.Focus();
        h.Chord(CONTROL, END);                                           // the click may have put the caret on the first line
        PickCaretLine(h);
        h.Press(UP);
        PickCaretLine(h);
        h.Press(DELETE);                                                 // both picked lines go in one step
        h.A.WaitFor(s => s.Text.StartsWith("one") && !s.Text.Contains("two") && !s.Text.Contains("three"), "the picked lines are deleted");
        h.Chord(CONTROL, KEY_Z);
        Lines(h.A, "one\ntwo\nthree");                                   // one undo brings both back
    });

    [Fact]
    public void A_block_moves_to_the_next_box_from_the_block_menu() => AppHost.Run(nameof(A_block_moves_to_the_next_box_from_the_block_menu), h =>
    {
        ThreeLines(h);
        Press(h, "block-handle");                                        // at "three"
        Press(h, "block-menu-next-box");
        Lines(h.A, "one\ntwo");
        h.B.WaitFor(s => s.Text.TrimEnd((char)10).Replace("\n", "|") == "three|Second box", "the block is in the next box, before its first block");
    });
}
