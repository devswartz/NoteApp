using Notivelo.Windows.Data;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>An app that stays open for weeks finds a new version, asks once per version and day, and never in the middle of typing.</summary>
public class UpdateScheduleTests
{
    private static readonly DateTime Start = new(2026, 12, 1, 9, 0, 0, DateTimeKind.Utc);
    private static readonly TimeSpan Idle = TimeSpan.FromMinutes(2);

    private static UpdateOffer Offer(string v) => new(v, "https://x.test/a.exe", "s", InstallerKind.Exe, null);
    private static UpdateCheck Found(string v) => new(true, Offer(v));

    /// <summary>Ticks from <paramref name="from"/> for <paramref name="length"/> and returns when checks started; each answers <paramref name="result"/> at once.</summary>
    private static List<DateTime> Run(UpdateSchedule s, DateTime from, TimeSpan length, UpdateCheck result)
    {
        var checks = new List<DateTime>();
        for (var t = from; t <= from + length; t += UpdateSchedule.TickEvery)
            if (s.CheckDue(t)) { checks.Add(t); s.Checked(result, t); }
        return checks;
    }

    private static UpdateSchedule WithOffer(string v)
    {
        var s = new UpdateSchedule(Start);
        Assert.Single(Run(s, Start, TimeSpan.FromMinutes(1), Found(v)));
        return s;
    }

    [Fact]
    public void An_app_that_stays_open_keeps_checking()
    {
        var checks = Run(new UpdateSchedule(Start), Start, TimeSpan.FromDays(11), new(true, null));
        Assert.InRange(checks[0] - Start, UpdateSchedule.FirstDelay, TimeSpan.FromMinutes(1));
        Assert.InRange(checks.Count, 65, 67);   // every four hours
        Assert.All(checks.Zip(checks.Skip(1)), p => Assert.InRange(p.Second - p.First, UpdateSchedule.Every, UpdateSchedule.Every + UpdateSchedule.TickEvery));
    }

    [Fact]
    public void Waking_up_checks_soon_once_the_network_had_time()
    {
        var s = new UpdateSchedule(Start);
        Run(s, Start, TimeSpan.FromMinutes(1), new(true, null));
        var woke = Start + TimeSpan.FromHours(1);
        var checks = Run(s, woke, TimeSpan.FromHours(1), new(true, null));
        Assert.Equal(woke + UpdateSchedule.WakeDelay, Assert.Single(checks));
        woke += TimeSpan.FromDays(2);   // overdue: still not before the network is back
        Assert.Equal(woke + UpdateSchedule.WakeDelay, Assert.Single(Run(s, woke, TimeSpan.FromHours(1), new(true, null))));
    }

    [Fact]
    public void Short_naps_do_not_check_again_and_again()
    {
        var s = new UpdateSchedule(Start);
        var checks = 0;
        for (var t = Start; t < Start + TimeSpan.FromHours(1); t += TimeSpan.FromMinutes(8)) checks += Run(s, t, TimeSpan.FromSeconds(90), new(true, null)).Count;
        Assert.Equal(4, checks);   // eight wake-ups, at least 15 minutes between checks
    }

    [Fact]
    public void An_unreachable_feed_is_tried_again_sooner_and_keeps_the_known_offer()
    {
        var s = WithOffer("1.6.0");
        var later = Start + UpdateSchedule.Every + TimeSpan.FromMinutes(2);
        for (var t = Start + TimeSpan.FromMinutes(1); t < later; t += UpdateSchedule.TickEvery) if (s.CheckDue(t)) s.Checked(default, t);
        Assert.Equal("1.6.0", s.ToAsk(later, true, false, Idle, TimeSpan.Zero)?.Version);
        Assert.Single(Run(s, later, UpdateSchedule.RetryAfter, new(true, null)));
        Assert.Null(s.ToAsk(later, true, false, Idle, TimeSpan.Zero));   // the feed took it back
    }

    [Fact]
    public void Only_one_check_runs_at_a_time()
    {
        var s = new UpdateSchedule(Start);
        Assert.True(s.CheckDue(Start + UpdateSchedule.FirstDelay));
        Assert.False(s.CheckDue(Start + TimeSpan.FromHours(9)));
    }

    [Fact]
    public void A_clock_set_back_does_not_stop_the_checks()
    {
        var s = new UpdateSchedule(Start);
        Run(s, Start, TimeSpan.FromMinutes(1), new(true, null));
        Assert.NotEmpty(Run(s, Start - TimeSpan.FromDays(300), TimeSpan.FromMinutes(5), new(true, null)));
    }

    [Fact]
    public void A_version_is_asked_about_once_a_day_and_a_newer_one_at_once()
    {
        var s = WithOffer("1.6.0");
        var day = new DateTime(2026, 12, 1, 10, 0, 0);
        var offer = s.ToAsk(day, true, false, Idle, TimeSpan.Zero);
        Assert.Equal("1.6.0", offer?.Version);
        s.Asked(offer!, day);
        Assert.Null(s.ToAsk(day.AddMinutes(1), true, false, Idle, TimeSpan.Zero));
        Run(s, Start + TimeSpan.FromHours(5), TimeSpan.FromMinutes(5), Found("1.6.0"));   // found again by the next check
        Assert.Null(s.ToAsk(day.AddHours(13), true, false, Idle, TimeSpan.FromHours(3)));
        Assert.NotNull(s.ToAsk(day.Date.AddDays(1), true, false, Idle, TimeSpan.Zero));
        Run(s, Start + TimeSpan.FromHours(11), TimeSpan.FromMinutes(5), Found("1.7.0"));
        Assert.Equal("1.7.0", s.ToAsk(day.AddHours(11), true, false, Idle, TimeSpan.Zero)?.Version);
        Assert.NotNull(WithOffer("1.6.0").ToAsk(day, true, false, Idle, TimeSpan.Zero));   // a restart may ask again
    }

    [Fact]
    public void It_never_asks_while_someone_types_or_over_another_dialog_or_in_the_tray()
    {
        var s = WithOffer("1.6.0");
        Assert.Null(s.ToAsk(Start, true, false, TimeSpan.FromSeconds(2), TimeSpan.Zero));
        Assert.Null(s.ToAsk(Start, true, true, Idle, TimeSpan.Zero));
        Assert.Null(s.ToAsk(Start, false, false, Idle, TimeSpan.Zero));
        Assert.Null(s.ToAsk(Start, true, false, TimeSpan.Zero, TimeSpan.FromSeconds(5)));   // back from a quick look elsewhere
        Assert.NotNull(s.ToAsk(Start, true, false, TimeSpan.Zero, TimeSpan.FromHours(2)));   // opened from the tray
    }

    [Fact]
    public void The_store_package_never_updates_itself()
    {
        Assert.True(UpdateRules.MayUpdate(false, null, null, "1.5.90"));
        Assert.False(UpdateRules.MayUpdate(true, null, null, "1.5.90"));
        Assert.False(UpdateRules.MayUpdate(false, "sample", null, "1.5.90"));
        Assert.False(UpdateRules.MayUpdate(false, null, "1", "1.5.90"));
        Assert.False(UpdateRules.MayUpdate(false, null, null, "1.0.0"));
    }

    /// <summary>The installer closes the app, so Cancel has to hold until the moment it starts, also while the download is being written to disk.</summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Cancelling_while_the_installer_is_written_does_not_start_it(bool cancel)
    {
        var dir = Path.Combine(AppContext.BaseDirectory, "update-" + Guid.NewGuid().ToString("N"));
        var started = 0;
        try
        {
            var written = () => Directory.Exists(dir) && Directory.EnumerateFiles(dir).Any();
            var err = await UpdateRules.RunInstallerAsync(new byte[1000], Offer("9.0.0"), dir, () => !(cancel && written()), (_, _, _) => started++);
            Assert.Equal(cancel ? 0 : 1, started);
            Assert.Equal(cancel, err is not null);
            Assert.Equal(!cancel, Directory.Exists(dir));   // a cancelled download leaves nothing behind
        }
        finally { if (Directory.Exists(dir)) Directory.Delete(dir, true); }
    }
}
