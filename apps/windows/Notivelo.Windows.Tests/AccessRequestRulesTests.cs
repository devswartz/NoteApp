using Notivelo.Windows.Data;
using Xunit;
using N = Notivelo.Native;

namespace Notivelo.Windows.Tests;

/// <summary>"Request access" to a notebook (parity gap 52): the two dialogs' choices, the pending note's request and the request as its dialog words it.</summary>
public class AccessRequestRulesTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 25, 12, 0, 0, TimeSpan.Zero);

    private static N.AccessRequest R(string id = "r1", string notebook = "nb1", N.AccessRequestStatus status = N.AccessRequestStatus.Pending,
        N.GrantRole? role = N.GrantRole.Edit, bool canDecide = false, bool mine = true, string? decidedBy = null) =>
        new(id, notebook, "Plans", "#3b82f6", "ws1", "Team", "u2", "Sam Rivera", canDecide ? "sam@example.com" : null, role, "For the launch", status,
            decidedBy, "2026-12-25T11:55:00.000Z", status == N.AccessRequestStatus.Pending ? null : "2026-12-25T11:58:00.000Z", canDecide, mine, false);

    [Fact]
    public void The_ask_dialog_offers_view_edit_or_either_and_starts_on_edit()
    {
        Assert.Equal(new[] { "View", "Edit", "Either" }, AccessRequestRules.AskRoles);
        Assert.Equal(N.GrantRole.Edit, AccessRequestRules.AskRole(AccessRequestRules.AskDefault));
        Assert.Equal(N.GrantRole.View, AccessRequestRules.AskRole(0));
        Assert.Null(AccessRequestRules.AskRole(2));                       // "Either": no role is sent
    }

    [Fact]
    public void Deciding_starts_on_the_role_asked_for_else_view()
    {
        Assert.Equal(new[] { "View", "Edit", "Manage" }, AccessRequestRules.DecideRoles);
        Assert.Equal(1, AccessRequestRules.DecideIndex(N.GrantRole.Edit));
        Assert.Equal(0, AccessRequestRules.DecideIndex(null));
        for (var i = 0; i < 3; i++) Assert.Equal(i, AccessRequestRules.DecideIndex(AccessRequestRules.DecideRole(i)));
        Assert.NotEqual(AccessRequestRules.RoleHelp(0), AccessRequestRules.RoleHelp(2));
        Assert.NotEqual("", AccessRequestRules.RoleHelp(1));
    }

    [Fact]
    public void Only_an_access_request_notification_opens_a_request()
    {
        Assert.Equal("r9", AccessRequestRules.RequestIdOf("access_request", "/w/ws1/requests/r9"));
        Assert.Null(AccessRequestRules.RequestIdOf("access_request", "/w/ws1/notes?nb=nb1"));      // approved: its link is the notebook
        Assert.Null(AccessRequestRules.RequestIdOf("mention", "/w/ws1/requests/r9"));
        Assert.Null(AccessRequestRules.RequestIdOf("access_request", null));
        Assert.Equal("key-round", AuditRules.InboxIcon("access_request"));
    }

    [Fact]
    public void My_pending_request_for_the_notebook_replaces_the_button()
    {
        var mine = new[]
        {
            AccessRequestInfo.From(R("a", "nb2"), Now),
            AccessRequestInfo.From(R("b", "nb1", N.AccessRequestStatus.Declined), Now),
            AccessRequestInfo.From(R("c", "nb1"), Now),
        };
        Assert.Equal("c", AccessRequestRules.PendingFor(mine, "nb1")?.Id);
        Assert.Null(AccessRequestRules.PendingFor(mine, "nb3"));
        Assert.Null(AccessRequestRules.PendingFor(mine, null));           // asked from a page: the notebook is not known until the request is made
    }

    [Fact]
    public void A_request_is_mine_to_decide_or_mine_to_withdraw()
    {
        var decide = AccessRequestInfo.From(R(canDecide: true, mine: false), Now);
        Assert.True(decide.Decide);
        Assert.False(decide.CanWithdraw);
        Assert.Equal("", decide.Outcome);
        Assert.Equal("Access request · Team", decide.Header);
        Assert.Contains("Sam Rivera", decide.Who);
        Assert.Contains("5 minutes ago", decide.AskedLine);
        Assert.Contains("Sam", decide.GiveLabel);

        var asked = AccessRequestInfo.From(R(), Now);
        Assert.False(asked.Decide);
        Assert.True(asked.CanWithdraw);
        Assert.NotEqual("", asked.Outcome);
        Assert.Contains("Plans", asked.PendingNote);

        var declined = AccessRequestInfo.From(R(status: N.AccessRequestStatus.Declined, decidedBy: "Demo User"), Now);
        Assert.False(declined.Decide);
        Assert.False(declined.CanWithdraw);
        Assert.StartsWith("Declined by Demo User", declined.Outcome);
    }
}
