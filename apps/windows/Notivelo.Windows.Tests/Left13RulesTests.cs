using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>left13: box keys, code copy, team order, assignee counts.</summary>
public class Left13RulesTests
{
    [Fact]
    public void Arrows_nudge_ten_or_one_with_shift()
    {
        Assert.Equal((110.0, 50.0), BoxKeyRules.Nudge(100, 50, "Right", false, false));
        Assert.Equal((99.0, 50.0), BoxKeyRules.Nudge(100, 50, "Left", true, false));
        Assert.Equal((100.0, 40.0), BoxKeyRules.Nudge(100, 50, "Up", false, false));
        Assert.Null(BoxKeyRules.Nudge(100, 50, "A", false, false));
    }

    [Fact]
    public void A_box_never_goes_below_zero()
    {
        Assert.Equal((0.0, 0.0), BoxKeyRules.Nudge(4, 3, "Left", false, false));
        Assert.Equal((4.0, 0.0), BoxKeyRules.Nudge(4, 3, "Up", false, false));
    }

    [Fact]
    public void On_a_ruled_page_up_and_down_move_a_whole_unit()
    {
        Assert.Equal((100.0, 84.0), BoxKeyRules.Nudge(100, 60, "Down", true, true));   // 60 snaps to 56, +28
        Assert.Equal((100.0, 28.0), BoxKeyRules.Nudge(100, 56, "Up", false, true));
        Assert.Equal((90.0, 60.0), BoxKeyRules.Nudge(100, 60, "Left", false, true));   // sideways as usual
    }

    private static readonly (string, double, double)[] Boxes = { ("c", 0, 200), ("a", 300, 10), ("b", 20, 10) };

    [Fact]
    public void Tab_goes_in_reading_order_and_stops_at_the_ends()
    {
        Assert.Equal("a", BoxKeyRules.Adjacent(Boxes, "b", 1));
        Assert.Equal("c", BoxKeyRules.Adjacent(Boxes, "a", 1));
        Assert.Null(BoxKeyRules.Adjacent(Boxes, "c", 1));
        Assert.Equal("b", BoxKeyRules.Adjacent(Boxes, "a", -1));
        Assert.Null(BoxKeyRules.Adjacent(Boxes, "b", -1));
        Assert.Equal("b", BoxKeyRules.Adjacent(Boxes, null, 1));
        Assert.Equal("c", BoxKeyRules.Adjacent(Boxes, null, -1));
        Assert.Null(BoxKeyRules.Adjacent(Array.Empty<(string, double, double)>(), "a", 1));
    }
}
