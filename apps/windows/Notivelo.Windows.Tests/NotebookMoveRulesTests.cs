using Notivelo.Windows.Data;
using Xunit;

namespace Notivelo.Windows.Tests;

public class NotebookMoveRulesTests
{
    private static readonly WorkspaceInfo[] Ws =
    {
        new("a", "Devon's space", "owner"), new("b", "Petersen", "member"), new("c", "Scott & Devon", "viewer"), new("d", "Admin one", "admin"),
    };

    [Fact]
    public void Targets_are_other_workspaces_where_you_can_add_notebooks()
    {
        Assert.Equal(new[] { "b", "d" }, NotebookMoveRules.Targets(Ws, "a").Select(w => w.Id));
        Assert.Equal(new[] { "a", "d" }, NotebookMoveRules.Targets(Ws, "b").Select(w => w.Id));
    }

    [Fact]
    public void Drop_needs_manage_another_workspace_and_member_or_above()
    {
        Assert.True(NotebookMoveRules.CanDrop(true, "a", "b", Ws));
        Assert.False(NotebookMoveRules.CanDrop(false, "a", "b", Ws));   // can't Manage the notebook
        Assert.False(NotebookMoveRules.CanDrop(true, "a", "a", Ws));    // same workspace: nothing
        Assert.False(NotebookMoveRules.CanDrop(true, "a", "c", Ws));    // viewer there
        Assert.False(NotebookMoveRules.CanDrop(true, "a", "zzz", Ws));  // unknown
    }

    [Fact]
    public void Menu_entry_needs_manage_and_a_target()
    {
        Assert.True(NotebookMoveRules.CanMove(true, "a", Ws));
        Assert.False(NotebookMoveRules.CanMove(false, "a", Ws));
        Assert.False(NotebookMoveRules.CanMove(true, "a", new[] { Ws[0], Ws[2] }));
    }
}
