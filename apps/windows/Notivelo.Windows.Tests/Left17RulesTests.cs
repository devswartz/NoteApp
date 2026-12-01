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
}
