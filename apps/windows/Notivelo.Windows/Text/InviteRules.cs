namespace Notivelo.Windows.Text;

/// <summary>An invite link kept on this device until it has done its work (AppSettings, across restarts): the token, the emailed link's proof (<c>#e=</c>; none for a
/// copied link, and dropped once sign-up or verify-invite has used it), and what looking the invite up said: the workspace (workspace invites only) and the invited address.</summary>
internal sealed record PendingInvite(string Token, string? Proof, string? WorkspaceId, string? Email);

/// <summary>What to do with a kept invite once signed in and confirmed.</summary>
internal enum InviteStep { None, OpenWorkspace, LookUp, Join, Drop }

/// <summary>Invite links and the "Check your email" code (the web's InvitePage.tsx and CheckEmail.tsx, server PR #298).</summary>
internal static class InviteRules
{
    /// <summary>Signed in and confirmed, the workspace list loaded: a workspace already in the list was joined (sign-up or verify-invite did it): open it, no Join
    /// dialog. Otherwise look the invite up first.</summary>
    public static InviteStep OnShell(PendingInvite? p, IEnumerable<string> workspaceIds) =>
        p is null ? InviteStep.None : p.WorkspaceId is { } ws && workspaceIds.Contains(ws) ? InviteStep.OpenWorkspace : InviteStep.LookUp;

    /// <summary>After looking the invite up (<paramref name="status"/> null: found; else the HTTP status, or -1 for no answer): a 404 means it was used, so it is
    /// "already joined": open the workspace when it is in the list, else forget the link. Found, or any other failure: the Join dialog (it shows its own errors).</summary>
    public static InviteStep AfterLookUp(string? workspaceId, int? status, IEnumerable<string> workspaceIds) => status switch
    {
        404 => workspaceId is { } ws && workspaceIds.Contains(ws) ? InviteStep.OpenWorkspace : InviteStep.Drop,
        _ => InviteStep.Join,
    };

    /// <summary>The same invite arriving again keeps what was learned about it, and a copied link (no proof) never drops the emailed link's proof.</summary>
    public static PendingInvite Merge(PendingInvite? kept, string token, string? proof) =>
        kept is not null && kept.Token == token ? kept with { Proof = proof ?? kept.Proof } : new PendingInvite(token, proof, null, null);

    public const int CodeLength = 6;

    /// <summary>What the code field keeps of typed or pasted text: digits only, at most six.</summary>
    public static string CodeDigits(string? text)
    {
        var d = new string((text ?? "").Where(char.IsAsciiDigit).ToArray());
        return d.Length > CodeLength ? d[..CodeLength] : d;
    }

    public static bool CodeReady(string? code) => code is { Length: CodeLength } && code.All(char.IsAsciiDigit);

    /// <summary>The code can't work any more (too many tries, or expired): empty the field; a new email brings a new code.</summary>
    public static bool ClearsCode(string? errorCode) => errorCode is "code_too_many" or "code_expired";
}
