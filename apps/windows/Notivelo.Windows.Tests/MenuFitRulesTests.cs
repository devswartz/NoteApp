using Xunit;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Tests;

/// <summary>A popup menu in the room the window has: past that its rows scroll (the notebook menu's bottom rows in a short window).</summary>
public class MenuFitRulesTests
{
    [Fact]
    public void A_menu_that_fits_opens_where_asked_and_does_not_scroll()
    {
        Assert.False(MenuFitRules.Scrolls(300, 700));
        Assert.Equal(120, MenuFitRules.Top(120, 300, 700));
    }

    [Fact]
    public void A_menu_that_would_pass_the_bottom_edge_moves_up()
    {
        Assert.False(MenuFitRules.Scrolls(300, 700));
        Assert.Equal(392, MenuFitRules.Top(600, 300, 700));   // 700 - 300 - 8
    }

    [Fact]
    public void A_menu_as_tall_as_the_room_still_fits()
    {
        Assert.False(MenuFitRules.Scrolls(684, 700));
        Assert.Equal(8, MenuFitRules.Top(40, 684, 700));
    }

    [Fact]
    public void A_menu_taller_than_the_window_scrolls_in_the_room_there_is()
    {
        Assert.True(MenuFitRules.Scrolls(685, 700));
        Assert.Equal(684, MenuFitRules.MaxHeight(700));
        Assert.Equal(8, MenuFitRules.Top(300, 900, 700));
        // its bottom is inside the window: top + shown height = window - edge
        Assert.Equal(700 - MenuFitRules.Edge, MenuFitRules.Top(300, 900, 700) + MenuFitRules.MaxHeight(700));
    }

    [Fact]
    public void No_room_is_never_a_negative_height()
    {
        Assert.Equal(0, MenuFitRules.MaxHeight(10));
        Assert.True(MenuFitRules.Scrolls(32, 10));
        Assert.Equal(8, MenuFitRules.Top(0, 32, 10));
    }
}
