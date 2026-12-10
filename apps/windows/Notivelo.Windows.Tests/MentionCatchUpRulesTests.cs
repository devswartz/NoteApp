using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

public class MentionCatchUpRulesTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 8, 15, 30, 0, 250, TimeSpan.Zero);

    [Fact]
    public void One_mention_names_its_page_or_falls_back_to_the_title()
    {
        Assert.Equal("You were mentioned in “Roadmap”", MentionCatchUpRules.Text(1, "Ann mentioned you in “Roadmap”", "Roadmap"));
        Assert.Equal("Ann mentioned you", MentionCatchUpRules.Text(1, "Ann mentioned you", null));
        Assert.Equal("Ann mentioned you", MentionCatchUpRules.Text(1, "Ann mentioned you", "  "));
    }

    [Fact]
    public void Several_mentions_give_the_count_and_the_newest_page()
    {
        Assert.Equal("3 new mentions · newest in “Roadmap”", MentionCatchUpRules.Text(3, "Ann mentioned you in “Roadmap”", "Roadmap"));
        Assert.Equal("2 new mentions", MentionCatchUpRules.Text(2, "Ann mentioned you", null));
        var n = new MentionNotice(4, "n1", "t", "Plan", "/w/ws/p/pg", "pg", "2026-12-08T10:00:00.000Z", 7);
        Assert.Equal("4 new mentions · newest in “Plan”", MentionCatchUpRules.Text(n));
    }

    [Fact]
    public void The_first_ask_looks_back_a_day_then_uses_the_stored_marker()
    {
        Assert.Equal("2026-12-07T15:30:00.250Z", MentionCatchUpRules.SeenAfter(null, Now));
        Assert.Equal("2026-12-07T15:30:00.250Z", MentionCatchUpRules.SeenAfter("", Now));
        Assert.Equal("2026-12-08T09:00:00.000Z", MentionCatchUpRules.SeenAfter("2026-12-08T09:00:00.000Z", Now));
    }

    [Fact]
    public void Markers_are_utc_iso_with_milliseconds()
    {
        Assert.Equal("2026-12-08T15:30:00.250Z", MentionCatchUpRules.Iso(Now));
        Assert.Equal("2026-12-08T15:30:00.250Z", MentionCatchUpRules.Iso(Now.ToOffset(TimeSpan.FromHours(-6))));
    }

    [Fact]
    public void Asks_are_at_most_every_30_seconds()
    {
        Assert.True(MentionCatchUpRules.Due(null, Now));
        Assert.False(MentionCatchUpRules.Due(Now, Now));
        Assert.False(MentionCatchUpRules.Due(Now - TimeSpan.FromSeconds(29), Now));
        Assert.True(MentionCatchUpRules.Due(Now - TimeSpan.FromSeconds(30), Now));
        Assert.True(MentionCatchUpRules.Due(Now + TimeSpan.FromMinutes(5), Now));   // the clock went back
    }

    [Fact]
    public void The_marker_is_kept_per_server_and_account()
    {
        Assert.Equal("https://app.notiveloapp.com|u1", MentionCatchUpRules.MarkerKey("https://app.notiveloapp.com/", "u1"));
        Assert.NotEqual(MentionCatchUpRules.MarkerKey("https://a", "u1"), MentionCatchUpRules.MarkerKey("https://a", "u2"));
    }

    [Fact]
    public void Only_a_single_mention_is_marked_read_on_open()
    {
        Assert.True(MentionCatchUpRules.OpenMarksRead(1));
        Assert.False(MentionCatchUpRules.OpenMarksRead(2));
    }

    [Theory]
    [InlineData("/w/ws/p/pg?thread=t1")]
    [InlineData("/w/ws/p/pg?a=1&thread=t1")]
    [InlineData("/w/ws/p/pg")]
    public void A_mention_link_with_a_thread_still_opens_the_page(string path)
    {
        Assert.Equal(new DeepLink("ws", DeepLinkKind.Page, "pg"), Left12Rules.ParseLink(PushRules.LinkOf(path)));
    }

    [Fact]
    public void A_push_toast_with_a_thread_link_opens_the_page()
    {
        var push = PushRules.Parse("action=open&url=" + Uri.EscapeDataString("/w/ws/p/pg?thread=t1"));
        Assert.NotNull(push);
        Assert.Equal(new DeepLink("ws", DeepLinkKind.Page, "pg"), Left12Rules.ParseLink(PushRules.LinkOf(push!.Url)));
    }
}
