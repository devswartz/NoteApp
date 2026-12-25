using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>The "Move to…" picker: the nesting limit and the filter.</summary>
public class MoveRulesTests
{
    private static Section Sec(string name, params Section[] children) => new(name, name, "#888888", Array.Empty<PageSummary>(), children);

    [Fact]
    public void A_section_takes_its_subsections_levels_with_it()
    {
        Assert.Equal(1, MoveRules.Height(Sec("Leaf")));
        Assert.Equal(3, MoveRules.Height(Sec("Projects", Sec("Q4", Sec("Deep")), Sec("Q3"))));
    }

    [Fact]
    public void A_section_goes_under_another_only_within_three_levels()
    {
        Assert.True(MoveRules.CanNest(1, 1));     // a leaf under a top-level section
        Assert.True(MoveRules.CanNest(2, 1));     // and under a second-level one: it sits at 3
        Assert.False(MoveRules.CanNest(3, 1));    // not under a third-level one
        Assert.True(MoveRules.CanNest(1, 2));
        Assert.False(MoveRules.CanNest(2, 2));
        Assert.False(MoveRules.CanNest(1, 3));    // three levels fit only at the top of a notebook
    }

    private static readonly (bool Heading, string Text)[] Rows =
    {
        (true, "Work"), (false, "Work"), (false, "Work › Inbox"), (false, "Work › Inbox › Later"),
        (true, "Home"), (false, "Home"), (false, "Home › Garden"),
    };

    private static string[] Left(string? q) => MoveRules.Filter(Rows, r => r.Heading, r => r.Text, q).Select(r => (r.Heading ? "# " : "") + r.Text).ToArray();

    [Fact]
    public void An_empty_filter_leaves_every_row()
    {
        Assert.Equal(7, Left("").Length);
        Assert.Equal(7, Left("  ").Length);
        Assert.Equal(7, Left(null).Length);
    }

    [Fact]
    public void The_filter_looks_in_the_whole_path_in_any_case()
    {
        Assert.Equal(new[] { "# Work", "Work › Inbox", "Work › Inbox › Later" }, Left("INBOX"));
        Assert.Equal(new[] { "# Home", "Home", "Home › Garden" }, Left("home"));
        Assert.Equal(new[] { "# Home", "Home › Garden" }, Left(" gard "));
    }

    [Fact]
    public void A_notebook_with_nothing_left_loses_its_heading()
    {
        Assert.Empty(Left("nowhere"));
        Assert.DoesNotContain("# Work", Left("garden"));
    }

    [Fact]
    public void The_path_names_the_notebook_then_each_section() =>
        Assert.Equal("Work › Inbox › Later", MoveRules.Path("Work", new[] { "Inbox", "Later" }));
}
