using Notivelo.Windows.Data;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>The bulk bar's "⋯" rows the web has (BulkActions.tsx, parity gap #34): Make subtask of…, Promote and Move to workspace.</summary>
public class BulkMoreRulesTests
{
    private static TaskItem T(string id, string? parent = null, bool done = false, bool editable = true, string? page = null) =>
        new(id, "Task " + id, done, 0, null, DueTone.None, false, null, null, null, Array.Empty<string>(), 0, 0, ParentId: parent, PageId: page, Editable: editable);

    private static Func<string, TaskItem?> Find(params TaskItem[] all) => id => all.FirstOrDefault(t => t.Id == id);

    [Fact]
    public void The_parents_offered_are_open_top_level_changeable_tasks_that_are_not_picked()
    {
        var all = new[] { T("a"), T("b"), T("b"), T("sub", parent: "b"), T("done", done: true), T("view", editable: false), T("c") };
        Assert.Equal(new[] { "b", "c" }, BulkRules.Parents(all, new[] { "a" }).Select(t => t.Id));
        Assert.Empty(BulkRules.Parents(new[] { T("a") }, new[] { "a" }));
    }

    [Fact]
    public void Make_subtask_of_leaves_out_the_parent_itself_and_what_is_already_under_it()
    {
        var find = Find(T("p"), T("a"), T("b", parent: "p"), T("c", parent: "q"));
        Assert.Equal(new[] { "a", "c" }, BulkRules.ForParent(new[] { "p", "a", "b", "c" }, "p", find));
    }

    [Theory]
    [InlineData(1, "Plan", "Now a subtask of “Plan”")]
    [InlineData(3, "Plan", "3 subtasks of “Plan”")]
    [InlineData(1, "", "Now a subtask of “a task”")]
    public void Make_subtask_of_says_what_the_web_says(int n, string title, string said) => Assert.Equal(said, BulkRules.SubtaskSaid(n, title));

    [Fact]
    public void Promote_takes_the_picked_subtasks_of_the_first_parent()
    {
        var find = Find(T("p", page: "page1"), T("q"), T("a", parent: "p"), T("b", parent: "p"), T("c", parent: "q"), T("top"));
        var (parent, ids) = BulkRules.Promoted(new[] { "top", "a", "c", "b" }, find);
        Assert.Equal("p", parent?.Id);
        Assert.Equal("page1", parent?.PageId);
        Assert.Equal(new[] { "a", "b" }, ids);
    }

    [Fact]
    public void Promote_has_nothing_to_do_without_a_picked_subtask()
    {
        var (parent, ids) = BulkRules.Promoted(new[] { "top", "gone" }, Find(T("top")));
        Assert.Null(parent);
        Assert.Empty(ids);
    }

    [Theory]
    [InlineData(1, "Promoted to a task of its own")]
    [InlineData(2, "2 subtasks promoted")]
    public void Promote_says_what_the_web_says(int n, string said) => Assert.Equal(said, BulkRules.PromoteSaid(n));

    [Fact]
    public void Move_to_workspace_lists_the_workspaces_tasks_may_be_changed_in_when_there_is_more_than_one()
    {
        var a = new WorkspaceInfo("a", "Acme", "owner"); var b = new WorkspaceInfo("b", "Beta", "member"); var c = new WorkspaceInfo("c", "Club", "viewer");
        Assert.Equal(new[] { "a", "b" }, BulkRules.MoveWorkspaces(new[] { a, b, c }).Select(w => w.Id));
        Assert.Empty(BulkRules.MoveWorkspaces(new[] { a, c }));   // one to change tasks in: no section
        Assert.Empty(BulkRules.MoveWorkspaces(new[] { a }));
    }

    [Fact]
    public void A_workspace_move_counts_the_picked_tasks_that_moved_themselves()
    {
        // "sub" went with its picked parent "a"; "kid" was not picked; "b" was already there (not in the answer)
        var moved = new (string, string?)[] { ("a", null), ("sub", "a"), ("kid", "a"), ("c", "elsewhere") };
        Assert.Equal(new[] { "a", "c" }, BulkRules.MovedTops(new[] { "a", "sub", "b", "c" }, moved));
    }

    [Theory]
    [InlineData(1, "Moved 1 task to Beta")]
    [InlineData(4, "Moved 4 tasks to Beta")]
    public void A_workspace_move_says_what_the_web_says(int n, string said) => Assert.Equal(said, BulkRules.WorkspaceSaid(n, "Beta"));
}
