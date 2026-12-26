using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>The workspace icon and order rules (parity gap 54): what an icon draws, what counts as one emoji, and Move up / Move down.</summary>
public class WorkspaceLookRulesTests
{
    [Fact]
    public void An_icon_draws_its_preset_glyph_or_the_folder()
    {
        Assert.Equal("folder", WorkspaceLookRules.Glyph(null));
        Assert.Equal("house", WorkspaceLookRules.Glyph("home"));
        Assert.Equal("users", WorkspaceLookRules.Glyph("team"));
        Assert.Equal("folder", WorkspaceLookRules.Glyph("rocket"));          // a preset this version doesn't know
        Assert.Equal("folder", WorkspaceLookRules.PresetId("emoji:🚀"));
        Assert.Equal("church", WorkspaceLookRules.PresetId("church"));
        Assert.Equal(8, WorkspaceLookRules.Presets.Count);
        Assert.Equal(9, WorkspaceLookRules.Colors.Count);
    }

    [Fact]
    public void An_emoji_icon_is_read_and_written()
    {
        Assert.Equal("🚀", WorkspaceLookRules.Emoji("emoji:🚀"));
        Assert.Null(WorkspaceLookRules.Emoji("emoji:"));
        Assert.Null(WorkspaceLookRules.Emoji("star"));
        Assert.Null(WorkspaceLookRules.Emoji(null));
        Assert.Equal("emoji:🚀", WorkspaceLookRules.EmojiIcon(" 🚀 "));
        Assert.Equal("emoji:👨‍👩‍👧", WorkspaceLookRules.EmojiIcon("👨‍👩‍👧"));   // one joined family
        Assert.Equal("emoji:🇳🇱", WorkspaceLookRules.EmojiIcon("🇳🇱"));
        Assert.Null(WorkspaceLookRules.EmojiIcon("🚀🚀"));
        Assert.Null(WorkspaceLookRules.EmojiIcon("a"));
        Assert.Null(WorkspaceLookRules.EmojiIcon("é"));
        Assert.Null(WorkspaceLookRules.EmojiIcon(""));
    }

    [Fact]
    public void Only_a_hex_colour_is_drawn()
    {
        Assert.Equal("#0ea5e9", WorkspaceLookRules.Color("#0EA5E9"));
        Assert.Null(WorkspaceLookRules.Color("red"));
        Assert.Null(WorkspaceLookRules.Color("#12345g"));
        Assert.Null(WorkspaceLookRules.Color(null));
    }

    [Fact]
    public void Workspaces_follow_the_saved_order_and_the_rest_come_after()
    {
        var list = new[] { "a", "b", "c", "d" };
        Assert.Equal(new[] { "c", "a", "b", "d" }, WorkspaceLookRules.InOrder(list, x => x, new[] { "c", "gone", "a" }));
        Assert.Equal(list, WorkspaceLookRules.InOrder(list, x => x, Array.Empty<string>()));
    }

    [Fact]
    public void Move_up_and_down_stop_at_the_ends()
    {
        var ids = new[] { "a", "b", "c" };
        Assert.False(WorkspaceLookRules.CanMoveUp(ids, "a"));
        Assert.True(WorkspaceLookRules.CanMoveDown(ids, "a"));
        Assert.True(WorkspaceLookRules.CanMoveUp(ids, "c"));
        Assert.False(WorkspaceLookRules.CanMoveDown(ids, "c"));
        Assert.False(WorkspaceLookRules.CanMoveUp(new[] { "a" }, "a"));
        Assert.False(WorkspaceLookRules.CanMoveDown(new[] { "a" }, "a"));
        Assert.False(WorkspaceLookRules.CanMoveDown(ids, "x"));
        Assert.Equal(new[] { "b", "a", "c" }, WorkspaceLookRules.Moved(ids, "a", 1));
        Assert.Equal(new[] { "a", "c", "b" }, WorkspaceLookRules.Moved(ids, "c", -1));
        Assert.Null(WorkspaceLookRules.Moved(ids, "a", -1));
        Assert.Null(WorkspaceLookRules.Moved(ids, "c", 1));
        Assert.Null(WorkspaceLookRules.Moved(ids, "x", 1));
    }
}
