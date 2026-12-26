using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

// "Request access" to a notebook (the web's RequestAccess.tsx and AccessRequestPage.tsx, v1.5.40): the request as the screens read it and the small rules
// of its two dialogs. The words are the core's (one copy for every app); the relative times are this app's (AuditRules.Ago).

/// <summary>One request, with its times worded ("5 minutes ago").</summary>
public sealed record AccessRequestInfo(N.AccessRequest R, string AskedAgo, string DecidedAgo)
{
    public static AccessRequestInfo From(N.AccessRequest r, DateTimeOffset now) =>
        new(r, AuditRules.Ago(r.CreatedAt, now), r.DecidedAt is { Length: > 0 } d ? AuditRules.Ago(d, now) : "");

    public string Id => R.Id;
    public string NotebookId => R.NotebookId;
    public string NotebookName => R.NotebookName;
    public bool Pending => R.Status == N.AccessRequestStatus.Pending;
    /// <summary>Pending and mine to decide: Approve / Decline are shown.</summary>
    public bool Decide => Pending && R.CanDecide;
    /// <summary>Pending and mine: "Withdraw request" is shown.</summary>
    public bool CanWithdraw => Pending && R.Mine && !R.CanDecide;
    /// <summary>"Access request · Team".</summary>
    public string Header => "Access request · " + R.WorkspaceName;
    public string Who => N.NvCore.AccessRequestWho(R);
    public string AskedLine => N.NvCore.AccessRequestAskedLine(R, AskedAgo);
    /// <summary>Where it stands; empty while it is mine to decide.</summary>
    public string Outcome => N.NvCore.AccessRequestOutcome(R, DecidedAgo);
    public string GiveLabel => N.NvCore.AccessRequestGiveLabel(R);
    public string SentText => N.NvCore.AccessRequestSentText(R);
    public string PendingNote => N.NvCore.AccessRequestPendingNote(R.NotebookName);
    public string ApprovedText(int roleIndex) => N.NvCore.AccessRequestApprovedText(R, AccessRequestRules.DecideRole(roleIndex));
    public string DeclinedText => N.NvCore.AccessRequestDeclinedText(R);
}

/// <summary>The user's pending requests. <see cref="Supported"/> false on a server without the feature: "Request access" is then hidden, as on the web.</summary>
public sealed record AccessRequestsInfo(bool Supported, IReadOnlyList<AccessRequestInfo> Incoming, IReadOnlyList<AccessRequestInfo> Outgoing)
{
    public static readonly AccessRequestsInfo None = new(false, Array.Empty<AccessRequestInfo>(), Array.Empty<AccessRequestInfo>());
}

public static class AccessRequestRules
{
    /// <summary>The ask dialog's "Ask to" choice; Edit is preselected.</summary>
    public static readonly IReadOnlyList<string> AskRoles = new[] { "View", "Edit", "Either" };
    public const int AskDefault = 1;
    /// <summary>The role sent for a choice of <see cref="AskRoles"/>: none for "Either".</summary>
    public static N.GrantRole? AskRole(int index) => index switch { 0 => N.GrantRole.View, 1 => N.GrantRole.Edit, _ => null };

    /// <summary>The roles someone who decides can give.</summary>
    public static readonly IReadOnlyList<string> DecideRoles = new[] { "View", "Edit", "Manage" };
    public static N.GrantRole DecideRole(int index) => index switch { 2 => N.GrantRole.Manage, 1 => N.GrantRole.Edit, _ => N.GrantRole.View };
    /// <summary>The role preselected when deciding: the one asked for, else View.</summary>
    public static int DecideIndex(N.GrantRole? asked) => asked switch { N.GrantRole.Manage => 2, N.GrantRole.Edit => 1, _ => 0 };
    public static string RoleHelp(int index) => N.NvCore.AccessRequestRoleHelp(DecideRole(index));

    /// <summary>My pending request for the notebook, if there is one (the button's place then shows the "Access requested" note).</summary>
    public static AccessRequestInfo? PendingFor(IReadOnlyList<AccessRequestInfo> outgoing, string? notebookId) =>
        notebookId is null ? null : outgoing.FirstOrDefault(r => r.Pending && r.NotebookId == notebookId);

    /// <summary>The line under the ask dialog's title: for a notebook by name, or for a page that could not be opened.</summary>
    public static string AskDescription(string? name, bool page) => N.NvCore.AccessRequestAskDescription(name, page);

    /// <summary>The request a notification opens (its link is /w/&lt;workspace&gt;/requests/&lt;id&gt;); none for other notifications.</summary>
    public static string? RequestIdOf(string kind, string? link) => kind == "access_request" ? N.NvCore.AccessRequestIdInLink(link) : null;

    public const int MaxMessage = 500;
}
