using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>left14: toggles, filter popover rules, locked reset, quiet hours.</summary>
public class Left14RulesTests
{
    [Fact]
    public void A_line_belongs_to_the_toggle_of_its_summary()
    {
        var lines = new (bool, bool)[] { (false, false), (true, false), (false, true), (false, true), (false, false), (true, false), (false, true) };
        Assert.Equal(-1, ToggleRules.IndexOfLine(lines, 0));
        Assert.Equal(0, ToggleRules.IndexOfLine(lines, 1));
        Assert.Equal(0, ToggleRules.IndexOfLine(lines, 3));
        Assert.Equal(-1, ToggleRules.IndexOfLine(lines, 4));
        Assert.Equal(1, ToggleRules.IndexOfLine(lines, 5));
        Assert.Equal(1, ToggleRules.IndexOfLine(lines, 6));
        Assert.Equal(-1, ToggleRules.IndexOfLine(lines, 9));
    }

    [Fact]
    public void A_flip_turns_the_documents_state_over_and_goes_when_toggles_come_or_go()
    {
        Assert.True(ToggleRules.IsOpen(false, true));
        Assert.False(ToggleRules.IsOpen(false, false));
        Assert.False(ToggleRules.IsOpen(true, true));
        var flips = new HashSet<int> { 1 };
        Assert.Same(flips, ToggleRules.KeepFlips(flips, 2, 2));
        Assert.Empty(ToggleRules.KeepFlips(flips, 2, 3));
        Assert.Equal("Collapse toggle", ToggleRules.MenuText(true));
        Assert.Equal("Expand toggle", ToggleRules.MenuText(false));
    }
}
