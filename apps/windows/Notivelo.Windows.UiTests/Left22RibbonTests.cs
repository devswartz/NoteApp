using FlaUI.Core.AutomationElements;
using Xunit;

namespace Notivelo.Windows.UiTests;

/// <summary>left22: with the caret in a table the 1180-wide window's ribbon stays one row: the Table group (tinted) and the right side (Draw) are on screen and apart.
/// Written, not run, on the dev PC: they run on the CI runner only.</summary>
public class Left22RibbonTests
{
    private static AutomationElement Find(AppHost h, string id, int ms = 20000) =>
        AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId(id)), "element " + id, ms);

    private static void Press(AppHost h, string id)
    {
        var e = Find(h, id);
        if (e.Patterns.Invoke.IsSupported) e.Patterns.Invoke.Pattern.Invoke(); else e.Click();
    }

    [Fact]
    public void The_Table_group_and_the_right_side_fit_an_1180_wide_window()
    {
        using var h = AppHost.Launch(width: 1180, height: 820);
        try
        {
            h.B.Focus();
            Press(h, "ribbon-table");
            h.B.WaitMedia("tables", v => v == "3x3", "a 3x3 table");
            Find(h, "ribbon-context-table");
            var win = h.Window.BoundingRectangle;
            var tools = Find(h, "ribbon-table-tools").BoundingRectangle;
            var draw = Find(h, "ribbon-draw").BoundingRectangle;
            h.Shot("ribbon-table-1180");
            Assert.True(draw.Right <= win.Right, $"Draw is past the window's edge: {draw} in {win}");
            Assert.True(tools.Right <= draw.Left, $"Table tools {tools} runs under Draw {draw}");
            Assert.True(tools.Width > h.Px(10), "Table tools is cut off");
        }
        catch { h.Shot(nameof(The_Table_group_and_the_right_side_fit_an_1180_wide_window)); throw; }
    }
}
