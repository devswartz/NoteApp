using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

public class LockIdleRulesTests
{
    private const long Min = 60_000;

    [Fact]
    public void Nothing_to_do_right_after_unlocking() => Assert.Equal(LockIdleStep.Wait, LockIdleRules.Next(5_000, 0, 0, 5 * Min));

    [Fact]
    public void Activity_is_kept_alive_at_most_once_a_minute()
    {
        Assert.Equal(LockIdleStep.Wait, LockIdleRules.Next(30_000, 20_000, 0, 5 * Min));
        Assert.Equal(LockIdleStep.KeepAlive, LockIdleRules.Next(60_000, 20_000, 0, 5 * Min));
    }

    [Fact]
    public void No_keep_alive_without_activity_since_the_last_one() =>
        Assert.Equal(LockIdleStep.Wait, LockIdleRules.Next(4 * Min, 30_000, 60_000, 5 * Min));

    [Fact]
    public void An_unattended_open_page_locks_after_the_idle_time()
    {
        Assert.Equal(LockIdleStep.Wait, LockIdleRules.Next(5 * Min - 1, 0, 0, 5 * Min));
        Assert.Equal(LockIdleStep.Lock, LockIdleRules.Next(5 * Min, 0, 0, 5 * Min));
    }

    [Fact]
    public void The_servers_idle_time_is_used_and_zero_means_five_minutes()
    {
        Assert.Equal(LockIdleStep.Lock, LockIdleRules.Next(2 * Min, 0, 0, 2 * Min));
        Assert.Equal(LockIdleStep.Wait, LockIdleRules.Next(4 * Min, 0, 0, 0));
        Assert.Equal(LockIdleStep.Lock, LockIdleRules.Next(5 * Min, 0, 0, 0));
    }

    [Theory]
    [InlineData(0x0218u, 4, true)]    // the PC goes to sleep
    [InlineData(0x0218u, 7, false)]   // it wakes
    [InlineData(0x02B1u, 7, true)]    // Win+L
    [InlineData(0x02B1u, 8, false)]   // unlocked again
    [InlineData(0x02B1u, 2, true)]    // the console goes to another person
    [InlineData(0x02B1u, 4, true)]    // remote desktop disconnects
    [InlineData(0x02B1u, 6, true)]    // sign-off
    [InlineData(0x0010u, 7, false)]
    public void The_pc_locking_or_sleeping_locks_the_pages(uint msg, long w, bool locks) => Assert.Equal(locks, LockIdleRules.LocksPages(msg, w));
}
