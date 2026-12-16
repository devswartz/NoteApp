using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>M7 offline wiring: the pill and save-status words, the sync toast, refusals, the timer and id remaps.</summary>
public class OfflineRulesTests
{
    [Fact]
    public void Pill_says_how_many_changes_wait()
    {
        Assert.Equal(ShellRules.OfflineText, OfflineRules.PillText(0));
        Assert.Equal("Offline. 1 change waiting to sync.", OfflineRules.PillText(1));
        Assert.Equal("Offline. 3 changes waiting to sync.", OfflineRules.PillText(3));
    }

    [Fact]
    public void Save_tip_only_when_something_waits()
    {
        Assert.Null(OfflineRules.WaitingTip(true, 0));
        Assert.Equal("2 changes kept on this device; they sync when you reconnect.", OfflineRules.WaitingTip(true, 2));
        Assert.Equal("Sending 1 change…", OfflineRules.WaitingTip(false, 1));
    }

    [Fact]
    public void Sync_result_reads_offline_waiting_and_errors()
    {
        Assert.Equal("Synced.", OfflineRules.SyncResult(false, 0, null));
        Assert.Equal("Synced. 2 changes still waiting.", OfflineRules.SyncResult(false, 2, null));
        Assert.Equal("Offline. 4 changes waiting to sync.", OfflineRules.SyncResult(true, 4, null));
        Assert.Equal("Boom.", OfflineRules.SyncResult(false, 0, "Boom."));
    }

    [Fact]
    public void Refusals_become_one_toast()
    {
        Assert.Null(OfflineRules.RefusedNotice(Array.Empty<string>()));
        Assert.Equal("Not found", OfflineRules.ReasonOf("page abc: Not found"));
        Assert.Equal("odd", OfflineRules.ReasonOf("odd"));
        Assert.Equal("A change made offline couldn't be saved. Section is gone.", OfflineRules.RefusedNotice(new[] { "page p1: Section is gone." }));
        Assert.Equal("2 changes made offline couldn't be saved. Not allowed.", OfflineRules.RefusedNotice(new[] { "section s: Not allowed", "page p: x" }));
    }

    [Fact]
    public void Timer_syncs_every_45_seconds_only_in_front()
    {
        var now = new DateTime(2026, 12, 3, 12, 0, 0, DateTimeKind.Utc);
        Assert.True(OfflineRules.SyncDue(null, now, true));
        Assert.False(OfflineRules.SyncDue(null, now, false));
        Assert.False(OfflineRules.SyncDue(now.AddSeconds(-20), now, true));
        Assert.True(OfflineRules.SyncDue(now.AddSeconds(-45), now, true));
    }

    [Fact]
    public void Remap_follows_local_ids()
    {
        var map = new Dictionary<string, string> { ["local-1"] = "srv-1" };
        Assert.Equal("srv-1", OfflineRules.Remap("local-1", map));
        Assert.Equal("other", OfflineRules.Remap("other", map));
        Assert.Null(OfflineRules.Remap(null, map));
    }

    [Fact]
    public void Palette_has_sync_commands()
    {
        var ids = Left9Rules.Commands(false, "other").Select(c => c.Id).ToList();
        Assert.Contains("app.sync", ids);
        Assert.Contains("app.resync", ids);
    }
}
