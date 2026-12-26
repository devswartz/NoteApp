using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>Tab on the Tasks lists: under the top-level task above, as the web's indentUnderAbove.</summary>
public class TaskTabRulesTests
{
    // a, then a's subtask a1, then b, c
    private static readonly string[] Order = { "a", "a1", "b", "c" };
    private static string? ParentOf(string id) => id == "a1" ? "a" : null;

    [Fact]
    public void A_row_goes_under_the_top_level_task_above_not_the_subtask_row_above()
    {
        Assert.Equal("a", TaskTabRules.ParentAbove(Order, new[] { "b" }, ParentOf));
        Assert.Equal("b", TaskTabRules.ParentAbove(Order, new[] { "c" }, ParentOf));
    }

    [Fact]
    public void Never_under_the_hidden_parent_of_the_subtask_row_above()
    {
        // "s" has a row of its own: its parent is a finished task the list doesn't show. "b" goes under "a", the task on screen, never under that parent.
        var order = new[] { "a", "s", "b" };
        Assert.Equal("a", TaskTabRules.ParentAbove(order, new[] { "b" }, id => id == "s" ? "hidden" : null));
        Assert.Null(TaskTabRules.ParentAbove(new[] { "s", "b" }, new[] { "b" }, id => id == "s" ? "hidden" : null));
    }

    [Fact]
    public void Picked_rows_go_under_the_task_above_the_first_of_them()
    {
        Assert.Equal("a", TaskTabRules.ParentAbove(Order, new[] { "c", "b" }, ParentOf));
    }

    [Fact]
    public void Nothing_above_gives_no_parent()
    {
        Assert.Null(TaskTabRules.ParentAbove(Order, new[] { "a" }, ParentOf));
        Assert.Null(TaskTabRules.ParentAbove(Order, new[] { "a", "b" }, ParentOf));
        // a subtask row is not a row Tab acts on
        Assert.Null(TaskTabRules.ParentAbove(Order, new[] { "a1" }, ParentOf));
        Assert.Null(TaskTabRules.ParentAbove(Order, System.Array.Empty<string>(), ParentOf));
    }

    [Fact]
    public void The_toast_counts_the_rows()
    {
        Assert.Equal("Made a subtask of “Plan”", TaskTabRules.Said(1, "Plan"));
        Assert.Equal("3 tasks made subtasks of “Plan”", TaskTabRules.Said(3, "Plan"));
    }
}
