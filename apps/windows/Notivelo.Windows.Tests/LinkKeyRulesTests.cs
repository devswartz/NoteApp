using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

public class LinkKeyRulesTests
{
    [Fact]
    public void ACaretOutsideALinkLeavesCtrlKToThePalette() => Assert.False(LinkKeyRules.EditsLink(hasSelection: false, caretInLink: false));

    [Fact]
    public void SelectedTextEditsALink() => Assert.True(LinkKeyRules.EditsLink(hasSelection: true, caretInLink: false));

    [Fact]
    public void ACaretInALinkEditsThatLink()
    {
        Assert.True(LinkKeyRules.EditsLink(hasSelection: false, caretInLink: true));
        Assert.True(LinkKeyRules.EditsLink(hasSelection: true, caretInLink: true));
    }
}
