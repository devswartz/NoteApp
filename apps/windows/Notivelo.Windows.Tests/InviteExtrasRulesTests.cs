using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>The Teams and notebooks of an invite (parity gap 53): the web's MembersPanel rules and words.</summary>
public class InviteExtrasRulesTests
{
    private static readonly InviteExtrasInfo Both = new(
        new[] { new InviteChoice("t1", "Design"), new InviteChoice("t2", "Sales") },
        new[] { new InviteChoice("n1", "Handbook") });

    [Fact]
    public void The_pickers_show_only_when_there_is_something_to_pick()
    {
        Assert.False(InviteExtrasRules.Offered(null));
        Assert.False(InviteExtrasRules.Offered(InviteExtrasInfo.None));
        Assert.True(InviteExtrasRules.Offered(Both));
        Assert.True(InviteExtrasRules.Offered(new InviteExtrasInfo(Both.Teams, Array.Empty<InviteChoice>())));
        Assert.True(InviteExtrasRules.Offered(new InviteExtrasInfo(Array.Empty<InviteChoice>(), Both.Notebooks)));
    }

    [Fact]
    public void The_buttons_count_what_is_picked()
    {
        Assert.Equal("Add to Teams", InviteExtrasRules.TeamsLabel(0));
        Assert.Equal("Teams (2)", InviteExtrasRules.TeamsLabel(2));
        Assert.Equal("Give notebooks", InviteExtrasRules.NotebooksLabel(0));
        Assert.Equal("Notebooks (1)", InviteExtrasRules.NotebooksLabel(1));
        Assert.Equal("Notebooks you manage", InviteExtrasRules.NotebooksHeading);
    }

    [Fact]
    public void Picking_a_team_twice_takes_it_off()
    {
        var picked = InviteExtrasRules.ToggleTeam(Array.Empty<string>(), "t2");
        picked = InviteExtrasRules.ToggleTeam(picked, "t1");
        Assert.Equal(new[] { "t2", "t1" }, picked);
        Assert.Equal(new[] { "t1" }, InviteExtrasRules.ToggleTeam(picked, "t2"));
    }

    [Fact]
    public void A_picked_notebook_starts_with_edit_and_its_access_can_change()
    {
        var give = InviteExtrasRules.ToggleNotebook(Array.Empty<InviteNotebookPick>(), "n1");
        Assert.Equal(new[] { new InviteNotebookPick("n1", "edit") }, give);
        give = InviteExtrasRules.SetRole(give, "n1", "manage");
        Assert.Equal(new[] { new InviteNotebookPick("n1", "manage") }, give);
        Assert.Empty(InviteExtrasRules.ToggleNotebook(give, "n1"));
        Assert.Equal(new[] { "view", "edit", "manage" }, InviteExtrasRules.Roles);
        Assert.Equal(new[] { "View", "Edit", "Manage" }, InviteExtrasRules.Roles.Select(InviteExtrasRules.RoleLabel));
    }

    [Fact]
    public void Chips_are_named_like_the_web()
    {
        Assert.Equal("Design", InviteExtrasRules.TeamChip(Both, "t1"));
        Assert.Equal("Team", InviteExtrasRules.TeamChip(Both, "gone"));
        Assert.Equal("Handbook", InviteExtrasRules.NotebookChip(Both, "n1"));
        Assert.Equal("Notebook", InviteExtrasRules.NotebookChip(Both, "gone"));
        Assert.Equal("Don’t add to Design", InviteExtrasRules.RemoveTeamName(Both, "t1"));
        Assert.Equal("Don’t add to team", InviteExtrasRules.RemoveTeamName(Both, "gone"));
        Assert.Equal("Don’t give Handbook", InviteExtrasRules.RemoveNotebookName(Both, "n1"));
        Assert.Equal("Don’t give notebook", InviteExtrasRules.RemoveNotebookName(Both, "gone"));
        Assert.Equal("Access to Handbook", InviteExtrasRules.AccessName(Both, "n1"));
        Assert.Equal("Access to notebook", InviteExtrasRules.AccessName(Both, "gone"));
    }
}
