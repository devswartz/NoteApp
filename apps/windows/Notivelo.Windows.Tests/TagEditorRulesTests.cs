using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

public class TagEditorRulesTests
{
    private static readonly TagInfo[] Tags = { new("1", "Urgent", "#ef4444"), new("2", "Home", "#10b981") };

    [Fact]
    public void Clean_drops_the_hash_and_spaces() => Assert.Equal("Home", TagEditorRules.Clean("  ##Home "));

    [Fact]
    public void Problems_match_the_web()
    {
        Assert.Equal(TagNameProblem.Empty, TagEditorRules.Problem("  # ", Tags));
        Assert.Equal(TagNameProblem.TooLong, TagEditorRules.Problem(new string('a', 41), Tags));
        Assert.Equal(TagNameProblem.None, TagEditorRules.Problem(new string('a', 40), Tags));
        Assert.Equal(TagNameProblem.Duplicate, TagEditorRules.Problem("#urgent", Tags));
        Assert.Equal(TagNameProblem.None, TagEditorRules.Problem("URGENT", Tags, "1"));
        Assert.Equal(TagNameProblem.Duplicate, TagEditorRules.Problem("home", Tags, "1"));
    }

    [Fact]
    public void Roles_gate_the_controls()
    {
        Assert.False(TagEditorRules.CanAdd("viewer"));
        Assert.True(TagEditorRules.CanAdd("member"));
        Assert.False(TagEditorRules.CanManage("member"));
        Assert.True(TagEditorRules.CanManage("admin"));
        Assert.True(TagEditorRules.CanManage("owner"));
    }

    [Fact]
    public void New_tags_cycle_the_colours() => Assert.Equal("#0ea5e9", TagEditorRules.NextColour(10, new[] { "#6366f1", "#0ea5e9", "#10b981" }));
}
