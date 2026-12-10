using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>left10: the rules around picked lines and block drags.</summary>
public class Left10RulesTests
{
    [Fact]
    public void A_drop_below_the_middle_of_a_line_goes_after_its_block()
    {
        Assert.False(PickRules.After(100, 20, 109));
        Assert.True(PickRules.After(100, 20, 111));
    }

    [Fact]
    public void A_pick_touches_a_block_it_shares_a_character_with()
    {
        var picks = new[] { (10, 15), (30, 40) };
        Assert.True(PickRules.Touches(picks, 12, 20));
        Assert.True(PickRules.Touches(picks, 0, 11));
        Assert.False(PickRules.Touches(picks, 15, 30));   // only edges meet
        Assert.False(PickRules.Touches(picks, 41, 50));
        Assert.True(PickRules.Touches(picks, 12, 12));    // an empty block inside a pick
        Assert.False(PickRules.Touches(new[] { (5, 5) }, 5, 9));
    }

    [Fact]
    public void A_drop_in_the_same_box_inside_the_taken_block_does_nothing()
    {
        Assert.Equal(PickRules.Drop.None, PickRules.Plan(true, 3, 2, 4));
        Assert.Equal(PickRules.Drop.Within, PickRules.Plan(true, 5, 2, 4));
        Assert.Equal(PickRules.Drop.Within, PickRules.Plan(true, 1, 2, 4));
        Assert.Equal(PickRules.Drop.Across, PickRules.Plan(false, 3, 2, 4));
    }

    [Fact]
    public void The_clipboard_of_several_boxes_is_joined_in_order_and_empty_boxes_are_left_out()
    {
        var (text, html) = PickRules.Join(new[] { ("a", "<p>a</p>"), ("", ""), ("b\nc", "<p>b</p><p>c</p>") });
        Assert.Equal("a\nb\nc", text);
        Assert.Equal("<p>a</p><p>b</p><p>c</p>", html);
        Assert.Equal(("", ""), PickRules.Join(new[] { ("", "") }));
    }

    [Fact]
    public void Boxes_read_top_to_bottom_then_left_to_right_and_have_neighbours()
    {
        var boxes = new[] { (Id: "r", X: 400.0, Y: 12.0), (Id: "l", X: 20.0, Y: 5.0), (Id: "low", X: 20.0, Y: 300.0) };
        var ordered = PickRules.ReadingOrder(boxes, b => (b.X, b.Y)).Select(b => b.Id).ToList();
        Assert.Equal(new[] { "l", "r", "low" }, ordered);
        Assert.Equal("r", PickRules.Neighbour(ordered, "l", true));
        Assert.Null(PickRules.Neighbour(ordered, "l", false));
        Assert.Null(PickRules.Neighbour(ordered, "low", true));
        Assert.Null(PickRules.Neighbour(ordered, "none", true));
    }
}
