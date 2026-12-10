using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

public class WelcomeRulesTests
{
    [Fact]
    public void Shown_once_in_the_real_app_until_dismissed()
    {
        Assert.True(WelcomeRules.ShouldShow(null, null, dismissed: false, shownThisRun: false));
        Assert.True(WelcomeRules.ShouldShow("", null, dismissed: false, shownThisRun: false));
        Assert.False(WelcomeRules.ShouldShow(null, null, dismissed: true, shownThisRun: false));   // never again after it is dismissed
        Assert.False(WelcomeRules.ShouldShow(null, null, dismissed: false, shownThisRun: true));   // a second window in the same run
    }

    [Fact]
    public void Test_modes_only_on_request()
    {
        Assert.False(WelcomeRules.ShouldShow("offline", null, dismissed: false, shownThisRun: false));
        Assert.False(WelcomeRules.ShouldShow("sample", null, dismissed: false, shownThisRun: false));
        Assert.True(WelcomeRules.ShouldShow("sample", "1", dismissed: false, shownThisRun: false));
        Assert.True(WelcomeRules.ShouldShow("offline", "1", dismissed: true, shownThisRun: false));
        Assert.False(WelcomeRules.ShouldShow("offline", "1", dismissed: false, shownThisRun: true));
    }

    [Fact]
    public void Whats_new_is_the_guide() => Assert.Equal("https://notiveloapp.com/guide/", WelcomeRules.WhatsNewUrl);
}
