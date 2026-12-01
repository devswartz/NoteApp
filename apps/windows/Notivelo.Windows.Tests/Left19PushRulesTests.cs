using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

public class Left19PushRulesTests
{
    [Fact]
    public void A_failed_channel_registration_is_tried_again_further_apart_then_given_up()
    {
        Assert.Equal(TimeSpan.FromSeconds(30), PushRetryRules.NextDelay(1, true));
        Assert.Equal(TimeSpan.FromMinutes(2), PushRetryRules.NextDelay(2, true));
        Assert.Equal(TimeSpan.FromMinutes(10), PushRetryRules.NextDelay(3, true));
        Assert.Equal(TimeSpan.FromMinutes(30), PushRetryRules.NextDelay(4, true));
        Assert.Null(PushRetryRules.NextDelay(5, true));
        Assert.Null(PushRetryRules.NextDelay(0, true));
    }

    [Fact]
    public void Without_the_Entra_id_nothing_is_retried()
    {
        for (var n = 0; n <= 5; n++) Assert.Null(PushRetryRules.NextDelay(n, false));
    }

    [Fact]
    public void Each_wait_is_longer_than_the_one_before()
    {
        for (var i = 1; i < PushRetryRules.Delays.Length; i++) Assert.True(PushRetryRules.Delays[i] > PushRetryRules.Delays[i - 1]);
    }
}
