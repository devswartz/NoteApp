using Notivelo.Windows.Data;
using Xunit;

namespace Notivelo.Windows.Tests;

public class Left15RulesTests
{
    private static readonly TaskContext Ctx = new("me", new DateOnly(2026, 11, 30), Array.Empty<MemberInfo>(), Array.Empty<TeamInfo>(), _ => null);

    private static TaskFact Fact(string id, string? pageId = null, IReadOnlyList<string>? tags = null) =>
        new(new TaskItem(id, id, false, 0, null, DueTone.None, false, null, null, null, Array.Empty<string>(), 0, 0), 4, null, null, null, null,
            tags ?? Array.Empty<string>(), pageId, "2026-01-01T00:00:00Z", null, "");

    [Fact]
    public void Source_is_not_keeps_the_other_kind_and_reads_in_the_summary()
    {
        var tasks = new[] { Fact("a", "p1"), Fact("b") };
        var s = new TaskViewState();
        s.Source.Add("notes");
        Assert.Equal("a", TaskViewLogic.Filter(tasks, s, Ctx).Single().Item.Id);
        s.SourceNot = true;
        Assert.Equal("b", TaskViewLogic.Filter(tasks, s, Ctx).Single().Item.Id);
        Assert.StartsWith("Source is not ", s.Summary("source", Ctx, Array.Empty<TagInfo>()));
        s.Clear("source");
        Assert.False(s.SourceNot);
    }

    [Fact]
    public void Source_is_not_is_written_and_read_by_saved_views()
    {
        var s = new TaskViewState { SourceNot = true };
        s.Source.Add("standalone");
        var back = SavedViewRules.FromQueryJson(SavedViewRules.ToQueryJson(s));
        Assert.True(back.SourceNot);
        Assert.Contains("standalone", back.Source);
        var to = new TaskViewState();
        SavedViewRules.Apply(back, to);
        Assert.True(to.SourceNot);
    }
}
