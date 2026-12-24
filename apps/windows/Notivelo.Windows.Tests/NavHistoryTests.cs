using Notivelo.Native;
using Notivelo.Windows.Data;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>Back and Forward: the keys, and the core's history through the C# bindings the app uses.</summary>
public class NavHistoryTests
{
    [Fact]
    public void AltArrowsAndBrowserKeysGoBackAndForward()
    {
        Assert.Equal(ShellKey.Back, ShellKeys.History(false, false, true, 0x25));
        Assert.Equal(ShellKey.Forward, ShellKeys.History(false, false, true, 0x27));
        Assert.Equal(ShellKey.Back, ShellKeys.History(false, false, false, 0xA6));
        Assert.Equal(ShellKey.Forward, ShellKeys.History(false, false, false, 0xA7));
        Assert.Equal(ShellKey.None, ShellKeys.History(false, false, false, 0x25));   // a plain arrow moves the caret
        Assert.Equal(ShellKey.None, ShellKeys.History(false, true, true, 0x25));
        Assert.Equal(ShellKey.None, ShellKeys.History(true, false, true, 0x27));
    }

    [Fact]
    public void BackSkipsDeletedPagesAndANewPlaceDropsTheOnesAhead()
    {
        static NavPlace Page(string id) => new(NavKind.Page, id, null);
        var history = new NavHistory();
        foreach (var id in new[] { "a", "b", "c" }) history.Visit(Page(id));
        Assert.False(history.CanGo(false, Page("c"), Array.Empty<NavPlace>()));
        Assert.Equal("a", history.Go(true, Page("c"), new[] { Page("b") })?.Id);
        Assert.Equal("b", history.Go(false, Page("a"), Array.Empty<NavPlace>())?.Id);
        history.Visit(Page("d"));
        Assert.False(history.CanGo(false, Page("d"), Array.Empty<NavPlace>()));
        Assert.Equal("b", history.Go(true, Page("d"), Array.Empty<NavPlace>())?.Id);
    }
}
