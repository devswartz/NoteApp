using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

public class Left17RulesTests
{
    [Fact]
    public void A_full_width_box_runs_to_the_canvas_edge_and_not_below_the_minimum()
    {
        Assert.Equal(860, FullWidthRules.WideWidth(40, 900, 819));
        Assert.Equal(860, FullWidthRules.WideWidth(40, 900.6, 819));
        Assert.Equal(819, FullWidthRules.WideWidth(40, 0, 819));
        Assert.Equal(120, FullWidthRules.WideWidth(800, 850, 819));
    }
    [Fact]
    public void A_narrow_window_pushes_boxes_under_a_squeezed_wide_box_down_view_only()
    {
        NarrowRules.Drawn W(string id, double y, double w, double h) => new(id, 0, y, w, h, true, 819);
        // a column of wide boxes (the connector's pages): as saved while not squeezed, pushed down when squeezed and taller
        Assert.Equal(200, NarrowRules.PushDown(new[] { W("a", 0, 900, 400), W("b", 200, 900, 100) })["b"]);
        var ys = NarrowRules.PushDown(new[] { W("a", 0, 400, 300), W("b", 200, 400, 300), W("c", 400, 400, 50) });
        Assert.Equal(new[] { 0, 316.0, 632 }, new[] { ys["a"], ys["b"], ys["c"] });
        Assert.Equal(200, NarrowRules.PushDown(new[] { W("a", 0, 400, 150), W("b", 200, 400, 150) })["b"]);
        // a box beside it stays; a pushed box pushes the box under it
        var side = NarrowRules.PushDown(new NarrowRules.Drawn[] { W("a", 0, 400, 300), new("s", 500, 100, 200, 40, false, 200), new("u", 0, 220, 300, 100, false, 300), new("v", 100, 260, 300, 40, false, 300) });
        Assert.Equal(100, side["s"]);
        Assert.Equal(316, side["u"]);
        Assert.Equal(432, side["v"]);
    }
}
