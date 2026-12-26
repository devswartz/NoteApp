using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>left13: box keys, code copy, team order, assignee counts.</summary>
public class Left13RulesTests
{
    [Fact]
    public void Arrows_nudge_ten_or_one_with_shift()
    {
        Assert.Equal((110.0, 50.0), BoxKeyRules.Nudge(100, 50, "Right", false, false));
        Assert.Equal((99.0, 50.0), BoxKeyRules.Nudge(100, 50, "Left", true, false));
        Assert.Equal((100.0, 40.0), BoxKeyRules.Nudge(100, 50, "Up", false, false));
        Assert.Null(BoxKeyRules.Nudge(100, 50, "A", false, false));
    }

    [Fact]
    public void A_box_never_goes_below_zero()
    {
        Assert.Equal((0.0, 3.0), BoxKeyRules.Nudge(4, 3, "Left", false, false));
        Assert.Equal((4.0, 0.0), BoxKeyRules.Nudge(4, 3, "Up", false, false));
    }

    [Fact]
    public void On_a_ruled_page_up_and_down_move_a_whole_unit()
    {
        Assert.Equal((100.0, 84.0), BoxKeyRules.Nudge(100, 60, "Down", true, true));   // 60 snaps to 56, +28
        Assert.Equal((100.0, 28.0), BoxKeyRules.Nudge(100, 56, "Up", false, true));
        Assert.Equal((90.0, 60.0), BoxKeyRules.Nudge(100, 60, "Left", false, true));   // sideways as usual
    }

    private static readonly (string, double, double)[] Boxes = { ("c", 0, 200), ("a", 300, 10), ("b", 20, 10) };

    [Fact]
    public void Tab_goes_in_reading_order_and_stops_at_the_ends()
    {
        Assert.Equal("a", BoxKeyRules.Adjacent(Boxes, "b", 1));
        Assert.Equal("c", BoxKeyRules.Adjacent(Boxes, "a", 1));
        Assert.Null(BoxKeyRules.Adjacent(Boxes, "c", 1));
        Assert.Equal("b", BoxKeyRules.Adjacent(Boxes, "a", -1));
        Assert.Null(BoxKeyRules.Adjacent(Boxes, "b", -1));
        Assert.Equal("b", BoxKeyRules.Adjacent(Boxes, null, 1));
        Assert.Equal("c", BoxKeyRules.Adjacent(Boxes, null, -1));
        Assert.Null(BoxKeyRules.Adjacent(Array.Empty<(string, double, double)>(), "a", 1));
    }

    [Fact]
    public void Copy_takes_the_whole_code_block_and_nothing_else()
    {
        const string text = "intro\nlet a = 1;\nlet b = 2;\nafter";
        var lines = new (uint, string, uint, uint)[] { (1, "paragraph", 0, 5), (7, "codeBlock", 6, 10), (7, "codeBlock", 17, 10), (30, "paragraph", 28, 5) };
        Assert.Equal("let a = 1;\nlet b = 2;", CodeCopyRules.CodeBlockText(lines, text, 1));
        Assert.Equal("let a = 1;\nlet b = 2;", CodeCopyRules.CodeBlockText(lines, text, 2));
        Assert.Equal("", CodeCopyRules.CodeBlockText(lines, text, 0));
        Assert.Equal("", CodeCopyRules.CodeBlockText(lines, text, 9));
    }

    [Fact]
    public void Open_tasks_are_counted_per_person_and_per_team()
    {
        var open = AssigneeCountRules.OpenByAssignee(new (string?, bool)[] { ("u1", false), ("u1", false), ("u1", true), ("u2", false), (null, false) });
        Assert.Equal(2, open["u1"]);
        Assert.Equal(1, open["u2"]);
        Assert.False(open.ContainsKey("u3"));
        Assert.Equal("2", AssigneeCountRules.Hint(new[] { "u1" }, open));
        Assert.Equal("3", AssigneeCountRules.Hint(new[] { "u1", "u2", "u1" }, open));   // a person in two subteams counts once
        Assert.Null(AssigneeCountRules.Hint(new[] { "u3" }, open));
    }

    [Fact]
    public void The_OneNote_import_links_to_the_workspace_settings_on_the_web()
    {
        Assert.Equal("https://app.notiveloapp.com/w/ws1/settings?scope=workspace", OneNoteLinkRules.Url(null, "ws1"));
        Assert.Equal("http://127.0.0.1:4417/w/a%20b/settings?scope=workspace", OneNoteLinkRules.Url("127.0.0.1:4417", "a b"));
        Assert.True(OneNoteLinkRules.Offered("member"));
        Assert.False(OneNoteLinkRules.Offered("viewer"));
        Assert.False(OneNoteLinkRules.Offered(null));
    }

    [Fact]
    public void Copy_link_gives_the_pages_web_address()
    {
        Assert.Equal("https://app.notiveloapp.com/w/ws1/p/p1", PageLinkRules.Url("https://app.notiveloapp.com/", "ws1", "p1"));
        Assert.Equal("http://127.0.0.1:4417/w/ws1/p/p1", PageLinkRules.Url("127.0.0.1:4417", "ws1", "p1"));
        Assert.Null(PageLinkRules.Url("https://app.notiveloapp.com", null, "p1"));
        Assert.Null(PageLinkRules.Url("https://app.notiveloapp.com", "ws1", ""));
    }
}
