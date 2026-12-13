namespace Notivelo.Windows.Data;

// People (PARITY batch 3): sign-up, the check-email screen, workspace members, roles, email invites and invite links. Plain records for the dialogs and the pure
// rules behind them (the unit tests compile this file without WinUI). The wording and rules are Apple's (Shell/Members.swift, SessionModel.register).

public sealed record PendingInviteInfo(string Email, string Role, string? ExpiresAt);

/// <summary>The workspace's members and (owners and admins only) its pending invites.</summary>
public sealed record PeopleInfo(IReadOnlyList<MemberInfo> Members, IReadOnlyList<PendingInviteInfo> Invites);

/// <summary>What an invite did: Status "added" (a member now) or "invited" (a link was made: <see cref="InviteUrl"/> is shown to be copied, mailed or not).</summary>
public sealed record InviteOutcome(string Status, bool Emailed, string? InviteUrl);

/// <summary>What an invite link is for, before accepting it. <see cref="PageTitle"/> is set for an invite to one page.</summary>
public sealed record InviteLinkInfo(string WorkspaceId, string WorkspaceName, string InvitedBy, string Email, string Role, bool Expired, string? PageTitle, bool PageCanEdit);

/// <summary>Where an accepted invite led: the shared page (single-page invite) or just the workspace.</summary>
public sealed record JoinedInfo(string WorkspaceId, string? PageId);

/// <summary>What the members screen may offer for a workspace (the core's membership_policy). <see cref="Authority"/> is "server" or "core";
/// <see cref="AssignableRoles"/> is in menu order and empty when you can't change roles; <see cref="BlockedReason"/> is a sentence to show when membership
/// changes can't be made from this sign-in (<see cref="BlockedCode"/> says why).</summary>
public sealed record MembershipPolicyInfo(string Authority, string MyRole, bool Personal, bool CanInvite, IReadOnlyList<string> AssignableRoles, bool CanLeave,
    bool CanRename, string? BlockedReason, string? BlockedCode);

/// <summary>The pure rules of the people screens.</summary>
public static class PeopleRules
{
    public static readonly string[] AllRoles = { "owner", "admin", "member", "viewer" };

    /// <summary>The error code of a change the identity core refused because this sign-in predates core member management: "Sign in again" fixes it.</summary>
    public const string ReauthCode = "core_reauth_required";

    /// <summary>The policy worked out here when the core can't be asked (our own server manages members): only managers invite and rename.</summary>
    public static MembershipPolicyInfo LocalPolicy(string? myRole) =>
        new("server", myRole ?? "member", false, CanManage(myRole), RolesFor(myRole), true, CanManage(myRole), null, null);

    /// <summary>The roles to offer: the policy's (empty: none), else <see cref="RolesFor"/> when the policy couldn't be read.</summary>
    public static IReadOnlyList<string> AssignableRoles(MembershipPolicyInfo? policy, string? myRole) => policy?.AssignableRoles ?? RolesFor(myRole);

    /// <summary>The sign-up form's problem as one sentence (Apple's SessionModel.register), or null when it can be sent.</summary>
    public static string? SignUpProblem(string name, string email, string password)
    {
        if (name.Trim().Length == 0 || email.Trim().Length == 0 || password.Length == 0) return "Enter your name, email and a password.";
        if (!PageToolRules.LooksLikeEmail(email)) return "Enter a valid email address.";
        if (password.Length < 8 || password.Length > 72) return "Use a password of 8 to 72 characters.";
        return null;
    }

    public static bool CanManage(string? role) => role is "owner" or "admin";

    /// <summary>The roles the signed-in person may give (Q7): an owner gives any role, an admin only member and viewer, anyone else none.</summary>
    public static IReadOnlyList<string> RolesFor(string? myRole) => myRole switch
    {
        "owner" => AllRoles,
        "admin" => new[] { "member", "viewer" },
        _ => Array.Empty<string>(),
    };

    /// <summary>Whether a member's role can be changed or the member removed by the signed-in person (Q7): not yourself, and an admin only touches members and viewers.</summary>
    public static bool CanEditMember(string? myRole, string memberRole, bool isMe) => CanManage(myRole) && !isMe && (myRole == "owner" || memberRole is "member" or "viewer");

    public static string RoleLabel(string role) => role.Length == 0 ? role : char.ToUpperInvariant(role[0]) + role[1..];

    /// <summary>The token of a pasted invite link (<c>.../invite/&lt;token&gt;</c>) or the token itself; empty for nothing.</summary>
    public static string TokenFromLink(string text)
    {
        var t = text.Trim();
        if (t.Length == 0) return "";
        if (Uri.TryCreate(t, UriKind.Absolute, out var u))
        {
            var parts = u.AbsolutePath.Split('/', StringSplitOptions.RemoveEmptyEntries);
            var i = Array.FindIndex(parts, p => p is "invite" or "invites");
            if (i >= 0 && i + 1 < parts.Length) return parts[i + 1];
            return parts.Length > 0 ? parts[^1] : "";
        }
        var cut = t.IndexOfAny(new[] { '?', '#' });
        if (cut >= 0) t = t[..cut];
        return t.TrimEnd('/').Split('/').LastOrDefault() ?? "";
    }

    /// <summary>The toast after inviting (Apple's wording).</summary>
    public static string InvitedToast(InviteOutcome r, string email) =>
        r.Status == "invited" ? (r.Emailed ? $"Invite sent to {email}. You can also copy the link." : $"Invite created for {email}: copy the link.") : $"{email} is a member now";

    public static string ResentToast(InviteOutcome r, string email) => r.Emailed ? $"Invite sent again to {email}" : $"New link made for {email}: copy it.";
}
