using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

public class AdminStatsRulesTests
{
    [Fact]
    public void Uptime_reads_in_days_hours_and_minutes()
    {
        Assert.Equal("3 d 4 h", AdminStatsRules.Uptime(3 * 86400 + 4 * 3600 + 59 * 60));
        Assert.Equal("4 h 12 min", AdminStatsRules.Uptime(4 * 3600 + 12 * 60 + 30));
        Assert.Equal("12 min", AdminStatsRules.Uptime(12 * 60 + 5));
        Assert.Equal("0 min", AdminStatsRules.Uptime(30));
    }

    [Fact]
    public void Sizes_times_and_counts()
    {
        Assert.Equal("1,234", AdminStatsRules.Count(1234));
        Assert.Equal("12.3 MB", AdminStatsRules.Mb(12_345_678));
        Assert.Equal("RSS 120 MB, heap 64 MB", AdminStatsRules.Memory(120, 64));
        Assert.Equal("12.5 ms", AdminStatsRules.Ms(12.5));
        Assert.Equal("40 ms", AdminStatsRules.Ms(40UL));
        Assert.Equal("3 / 5", AdminStatsRules.Pair(3, 5));
        Assert.Equal("1,234 (5.6 MB)", AdminStatsRules.Updates(1234, 5_600_000));
        Assert.Equal("p50 12 ms, p95 40 ms, p99 120 ms", AdminStatsRules.Latency(12, 40, 120));
        Assert.Equal("Latency (last 1,000 requests)", AdminStatsRules.LatencyLabel(1000));
        Assert.Equal("Answered 5xx", AdminStatsRules.StatusLabel("5xx"));
        Assert.Equal("not a date", AdminStatsRules.Since("not a date"));
    }
}
