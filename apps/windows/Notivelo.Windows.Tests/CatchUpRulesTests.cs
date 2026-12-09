using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

public class CatchUpRulesTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 9, 15, 30, 0, TimeSpan.Zero);

    private static CatchUpRow Row(string id, uint edits = 0) => new(id, "T " + id, "Ann", "2026-12-09T13:30:00.000Z", new CatchUpCountsInfo(Edits: edits), edits > 0 ? "edited" : "1 comment", null, false);

    private static CatchUpList List() => new(true, true, false, "2026-12-09T15:00:00.000Z", new[]
    {
        new CatchUpGroupInfo("nb1", "Projects", "ws", new[] { Row("p1", 2), Row("p2") }),
        new CatchUpGroupInfo(null, "Shared with me", null, new[] { Row("p3") }),
    }, 5, "c2");

    [Fact]
    public void Tab_shows_only_when_supported_and_enabled()
    {
        Assert.False(CatchUpRules.ShowTab(null));
        Assert.False(CatchUpRules.ShowTab(CatchUpTab.Unsupported));
        Assert.False(CatchUpRules.ShowTab(new CatchUpTab(true, false, false, 0, 0, 0)));   // turned off: no tab
        Assert.False(CatchUpRules.ShowTab(new CatchUpTab(false, true, true, 3, 3, 1)));
        Assert.True(CatchUpRules.ShowTab(new CatchUpTab(true, true, true, 0, 0, 0)));
    }

    [Fact]
    public void Panel_opens_on_catch_up_only_while_the_tab_shows()
    {
        var on = new CatchUpTab(true, true, true, 2, 4, 1);
        Assert.Equal(BellTabKind.CatchUp, CatchUpRules.PanelTab(BellTabKind.CatchUp, on));
        Assert.Equal(BellTabKind.ForYou, CatchUpRules.PanelTab(BellTabKind.CatchUp, CatchUpTab.Unsupported));
        Assert.Equal(BellTabKind.ForYou, CatchUpRules.PanelTab(BellTabKind.CatchUp, null));
        Assert.Equal(BellTabKind.ForYou, CatchUpRules.PanelTab(BellTabKind.ForYou, on));
    }

    [Fact]
    public void Tab_count_is_quiet_and_capped()
    {
        Assert.Null(CatchUpRules.TabCount(new CatchUpTab(true, true, true, 0, 0, 0)));
        Assert.Null(CatchUpRules.TabCount(new CatchUpTab(true, false, false, 7, 7, 1)));
        Assert.Equal("7", CatchUpRules.TabCount(new CatchUpTab(true, true, true, 7, 20, 2)));
        Assert.Equal("99+", CatchUpRules.TabCount(new CatchUpTab(true, true, true, 120, 400, 9)));
    }

    [Theory]
    [InlineData("2026-12-09T15:29:30.000Z", "just now")]
    [InlineData("2026-12-09T15:25:00.000Z", "5 min ago")]
    [InlineData("2026-12-09T13:30:00.000Z", "2 h ago")]
    [InlineData("2026-12-09T13:00:00Z", "2 h ago")]
    [InlineData("2026-12-08T15:30:00.000Z", "1 d ago")]
    [InlineData("2026-12-02T15:00:00.000Z", "1 w ago")]
    [InlineData("2026-11-01T12:00:00.000Z", "Nov 1")]
    [InlineData("2025-11-01T12:00:00.000Z", "Nov 1, 2025")]
    [InlineData("not a date", "")]
    public void Ago_is_short(string iso, string expected) => Assert.Equal(expected, CatchUpRules.Ago(iso, Now));

    [Fact]
    public void Byline_joins_who_and_when()
    {
        Assert.Equal("Ann, Sam · 2 h ago", CatchUpRules.Byline("Ann, Sam", "2 h ago"));
        Assert.Equal("2 h ago", CatchUpRules.Byline("", "2 h ago"));
        Assert.Equal("Ann", CatchUpRules.Byline("Ann", ""));
    }

    [Fact]
    public void More_line_counts_what_is_not_on_screen()
    {
        Assert.Equal("+2 more pages", CatchUpRules.More(List()));
        Assert.Equal("+1 more page", CatchUpRules.More(List() with { TotalPages = 4 }));
        Assert.Null(CatchUpRules.More(List() with { NextCursor = null }));
    }

    [Fact]
    public void Marking_read_takes_out_a_page_a_notebook_or_all()
    {
        var l = CatchUpRules.Without(List(), "p2");
        Assert.Equal(2, CatchUpRules.Shown(l));
        Assert.Equal(4u, l.TotalPages);
        l = CatchUpRules.Without(l, "p3");   // the emptied "Shared with me" group goes
        Assert.Single(l.Groups);
        l = CatchUpRules.Without(List(), "nb1");
        Assert.Equal(new[] { "p3" }, l.Groups.SelectMany(g => g.Pages).Select(p => p.PageId));
        Assert.Equal(3u, l.TotalPages);
        l = CatchUpRules.Without(List(), "all");
        Assert.Empty(l.Groups);
        Assert.Equal("2026-12-09T15:00:00.000Z", l.GeneratedAt);
    }

    [Fact]
    public void More_pages_join_their_notebook()
    {
        var more = new CatchUpList(true, true, false, "x", new[] { new CatchUpGroupInfo("nb1", "Projects", "ws", new[] { Row("p4"), Row("p1") }), new CatchUpGroupInfo("nb2", "Docs", "ws", new[] { Row("p5") }) }, 5, null);
        var l = CatchUpRules.Append(List(), more);
        Assert.Equal(new[] { "p1", "p2", "p4" }, l.Groups[0].Pages.Select(p => p.PageId));
        Assert.Equal("nb2", l.Groups[2].NotebookId);
        Assert.Null(l.NextCursor);
        Assert.Equal("2026-12-09T15:00:00.000Z", l.GeneratedAt);   // mark read stays "up to" the first answer
    }

    [Fact]
    public void Seen_needs_catch_up_on_a_page_on_screen_and_the_window_in_front()
    {
        var on = new CatchUpTab(true, true, true, 1, 1, 1);
        Assert.True(CatchUpRules.SeenDue(on, "p1", true, true));
        Assert.False(CatchUpRules.SeenDue(on, "p1", true, false));
        Assert.False(CatchUpRules.SeenDue(on, "p1", false, true));
        Assert.False(CatchUpRules.SeenDue(on, null, true, true));
        Assert.False(CatchUpRules.SeenDue(new CatchUpTab(true, false, false, 0, 0, 0), "p1", true, true));
        Assert.False(CatchUpRules.SeenDue(null, "p1", true, true));
        Assert.Equal(TimeSpan.FromSeconds(3), CatchUpRules.SeenAfter);
    }

    [Fact]
    public void Away_time_from_the_last_stamp()
    {
        Assert.Equal(0ul, CatchUpRules.AwaySecs(null, Now));
        Assert.Equal(0ul, CatchUpRules.AwaySecs("garbage", Now));
        Assert.Equal(0ul, CatchUpRules.AwaySecs("2026-12-09T16:00:00.000Z", Now));   // a clock that went back
        Assert.Equal(9ul * 3600, CatchUpRules.AwaySecs("2026-12-09T06:30:00.000Z", Now));
        Assert.Equal(9ul * 3600, CatchUpRules.AwaySecs(MentionCatchUpRules.Iso(Now.AddHours(-9)), Now));
    }

    [Fact]
    public void Toast_actions_depend_on_what_it_carries()
    {
        var one = new MentionNotice(1, "n1", "Ann mentioned you", "Roadmap", "/w/x/p/y", "y", "2026-12-09T15:00:00.000Z", 1);
        var mentionsOnly = new ReturnSummaryInfo("You were mentioned in “Roadmap”", one, 0, 0, 0, BellTabKind.ForYou);
        Assert.False(CatchUpRules.OffersDontShow(mentionsOnly));
        Assert.True(CatchUpRules.OpenFollowsMention(mentionsOnly));
        Assert.True(CatchUpRules.OpenMarksMention(mentionsOnly));
        Assert.False(CatchUpRules.OpenMarksMention(mentionsOnly with { Mention = one with { Count = 3 } }));

        var merged = new ReturnSummaryInfo("1 mention · 14 changes in 3 notebooks", one, 14, 3, 6, BellTabKind.ForYou);
        Assert.True(CatchUpRules.OffersDontShow(merged));
        Assert.False(CatchUpRules.OpenFollowsMention(merged));   // opens the panel on For you instead
        Assert.False(CatchUpRules.OpenMarksMention(merged));

        var changesOnly = new ReturnSummaryInfo("14 changes in 3 notebooks", null, 14, 3, 6, BellTabKind.CatchUp);
        Assert.True(CatchUpRules.OffersDontShow(changesOnly));
        Assert.False(CatchUpRules.OpenFollowsMention(changesOnly));
    }

    [Fact]
    public void Follow_levels()
    {
        Assert.Equal(new[] { "All activity", "Catch-up only", "Muted" }, CatchUpRules.Levels.Select(l => l.Label));
        Assert.Equal("Changes collect quietly in Catch up", CatchUpRules.Levels[1].Note);
        var f = new FollowList(true, new[]
        {
            new FollowItem("nb2", false, "zeta", "ws", FollowLevelKind.All),
            new FollowItem("nb1", false, "Alpha", "ws", FollowLevelKind.CatchUp),
            new FollowItem("p9", true, "A page", "ws", FollowLevelKind.Muted),
        });
        Assert.Equal(FollowLevelKind.All, CatchUpRules.LevelOf(f, "nb2"));
        Assert.Null(CatchUpRules.LevelOf(f, "mine-only"));          // not shared: no Follow menu
        Assert.Null(CatchUpRules.LevelOf(FollowList.Unsupported, "nb2"));
        Assert.Null(CatchUpRules.LevelOf(null, "nb2"));
        Assert.Equal(FollowLevelKind.Muted, CatchUpRules.LevelOf(CatchUpRules.WithLevel(f, "nb1", FollowLevelKind.Muted), "nb1"));
        Assert.Equal(new[] { "Alpha", "zeta" }, CatchUpRules.FollowedNotebooks(f).Select(i => i.Name));   // pages left out, by name
        Assert.Empty(CatchUpRules.FollowedNotebooks(FollowList.Unsupported));
    }
}
