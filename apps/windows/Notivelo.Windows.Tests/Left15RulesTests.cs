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
    public void Without_tags_drops_tasks_that_carry_a_ticked_tag()
    {
        var tasks = new[] { Fact("a", tags: new[] { "t1" }), Fact("b", tags: new[] { "t2" }), Fact("c") };
        var s = new TaskViewState();
        s.TagsNone.Add("t1");
        Assert.Equal(new[] { "b", "c" }, TaskViewLogic.Filter(tasks, s, Ctx).Select(t => t.Item.Id).ToArray());
        Assert.True(s.IsOn("notags"));
        Assert.Contains("notags", s.ActiveFilters);
        Assert.Equal("Without tags: Launch", s.Summary("notags", Ctx, new[] { new TagInfo("t1", "Launch", "#ff0000") }));
        var back = SavedViewRules.FromQueryJson(SavedViewRules.ToQueryJson(s));
        Assert.Contains("t1", back.TagsNone);
        s.Clear("notags");
        Assert.False(s.IsOn("notags"));
    }

    internal static readonly Notebook[] Books =
    {
        new("nb1", "Work", "W", "#000", false, new Section[] { new("s1", "Plans", "#000", new[] { new PageSummary("p1", "A", 0) }, new Section[] { new("s1a", "Q1", "#000", new[] { new PageSummary("p2", "B", 0) }, Array.Empty<Section>()) }) }),
        new("nb2", "Home", "H", "#000", false, new Section[] { new("s2", "Chores", "#000", new[] { new PageSummary("p3", "C", 0) }, Array.Empty<Section>()) }),
    };
    private static readonly TaskContext Tree = new("me", new DateOnly(2026, 11, 30), Array.Empty<MemberInfo>(), Array.Empty<TeamInfo>(), _ => null, new TreeIndex(Books));

    [Fact]
    public void Notebook_filter_keeps_tasks_on_pages_in_the_notebook_and_is_not_inverts()
    {
        var tasks = new[] { Fact("a", "p1"), Fact("b", "p2"), Fact("c", "p3"), Fact("d") };
        var s = new TaskViewState();
        s.Notebooks.Add("nb1");
        Assert.Equal(new[] { "a", "b" }, TaskViewLogic.Filter(tasks, s, Tree).Select(t => t.Item.Id).ToArray());
        s.NotebookNot = true;
        Assert.Equal(new[] { "c", "d" }, TaskViewLogic.Filter(tasks, s, Tree).Select(t => t.Item.Id).ToArray());
        Assert.Equal("Notebook is not Work", s.Summary("notebook", Tree, Array.Empty<TagInfo>()));
        var back = SavedViewRules.FromQueryJson(SavedViewRules.ToQueryJson(s));
        Assert.True(back.NotebookNot);
        Assert.Contains("nb1", back.Notebooks);
        s.Clear("notebook");
        Assert.False(s.NotebookNot);
    }

    [Fact]
    public void Section_filter_covers_subsections_and_lists_notebooks_as_captions()
    {
        var tasks = new[] { Fact("a", "p1"), Fact("b", "p2"), Fact("c", "p3"), Fact("d") };
        var s = new TaskViewState();
        s.Sections.Add("s1");
        Assert.Equal(new[] { "a", "b" }, TaskViewLogic.Filter(tasks, s, Tree).Select(t => t.Item.Id).ToArray());
        s.Sections = new() { "s1a" };
        Assert.Equal(new[] { "b" }, TaskViewLogic.Filter(tasks, s, Tree).Select(t => t.Item.Id).ToArray());
        s.SectionNot = true;
        Assert.Equal(new[] { "a", "c", "d" }, TaskViewLogic.Filter(tasks, s, Tree).Select(t => t.Item.Id).ToArray());
        var back = SavedViewRules.FromQueryJson(SavedViewRules.ToQueryJson(s));
        Assert.True(back.SectionNot);
        Assert.Contains("s1a", back.Sections);
        Assert.Equal("Section is not Q1", s.Summary("section", Tree, Array.Empty<TagInfo>()));
        var rows = Notivelo.Windows.Text.SectionFilterRules.Options(Books);
        Assert.Equal(new[] { "notebook:nb1", "s1", "s1a", "notebook:nb2", "s2" }, rows.Select(r => r.Value).ToArray());
        Assert.True(rows[0].Heading);
        Assert.Equal(1, rows[2].Depth);
        Assert.Equal("s1", rows[2].Parent);
        Assert.Equal("Work › Plans › Q1", rows[2].Sub);
    }

    [Fact]
    public void A_ticked_parent_covers_the_rows_under_it()
    {
        var opts = new List<Notivelo.Windows.Text.PopOption>
        {
            new("t1", "Staff"), new("t2", "Worship", Depth: 1, Parent: "t1"), new("t3", "Choir", Depth: 2, Parent: "t2"), new("t4", "Other"),
        };
        var ticked = new[] { "t1" };
        Assert.False(Notivelo.Windows.Text.FilterPopoverRules.CoveredByParent(opts[0], opts, ticked));      // ticked itself
        Assert.True(Notivelo.Windows.Text.FilterPopoverRules.CoveredByParent(opts[1], opts, ticked));
        Assert.True(Notivelo.Windows.Text.FilterPopoverRules.CoveredByParent(opts[2], opts, ticked));       // two levels down
        Assert.False(Notivelo.Windows.Text.FilterPopoverRules.CoveredByParent(opts[3], opts, ticked));
        Assert.False(Notivelo.Windows.Text.FilterPopoverRules.CoveredByParent(opts[1], opts, new[] { "t1", "t2" }));   // ticked on its own
    }

    [Fact]
    public void Arrow_keys_step_through_the_popover_rows_without_wrapping()
    {
        var step = (int count, int cur, string key) => Notivelo.Windows.Text.FilterPopoverRules.Step(count, cur, key);
        Assert.Equal(0, step(3, -1, "Down"));
        Assert.Equal(2, step(3, -1, "Up"));
        Assert.Equal(1, step(3, 0, "Down"));
        Assert.Equal(2, step(3, 2, "Down"));       // the last row stays
        Assert.Equal(-1, step(3, 0, "Up"));        // off the top: the search box (or nothing)
        Assert.Equal(0, step(3, 2, "Home"));
        Assert.Equal(2, step(3, 0, "End"));
        Assert.Equal(-1, step(0, -1, "Down"));
    }

    [Fact]
    public void The_outline_follows_the_heading_at_the_reading_line()
    {
        var tops = new[] { 40.0, 300.0, 900.0 };
        Assert.Equal(0, Notivelo.Windows.Text.OutlineRules.ActiveAt(tops, 96));
        Assert.Equal(0, Notivelo.Windows.Text.OutlineRules.ActiveAt(tops, 10));      // before any: the first
        Assert.Equal(1, Notivelo.Windows.Text.OutlineRules.ActiveAt(tops, 300));
        Assert.Equal(2, Notivelo.Windows.Text.OutlineRules.ActiveAt(tops, 5000));
        Assert.Equal(-1, Notivelo.Windows.Text.OutlineRules.ActiveAt(Array.Empty<double>(), 96));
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
