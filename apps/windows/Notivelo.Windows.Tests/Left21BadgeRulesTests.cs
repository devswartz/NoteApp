using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

public class Left21BadgeRulesTests
{
    [Theory]
    [InlineData(-3, 0)]
    [InlineData(0, 0)]
    [InlineData(1, 1)]
    [InlineData(42, 42)]
    [InlineData(100, 100)]
    [InlineData(999, 999)]
    [InlineData(5000, 999)]
    public void Zero_clears_and_a_count_is_shown_up_to_the_cap(int count, int shown) => Assert.Equal(shown, BadgeRules.Value(count));

    [Fact]
    public void The_badge_xml_is_the_numeric_template() => Assert.Equal("<badge value=\"7\"/>", AuditRules.BadgeXml(BadgeRules.Value(7)));
}
