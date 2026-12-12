using System.Text.Json;
using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

/// <summary>Opening the app with a kept sign-in but no network (the PARITY row "Opens offline from a cold start"): the rules, without WinUI or the core's I/O.
/// The shell opens from what the core stored on this device (CachedWorkspaces / CachedTree / CachedTasks) and the session is restored again in the background.</summary>
internal static class OfflineStart
{
    /// <summary>The last signed-in user of a server, kept in settings: the core cannot say who a kept sign-in belongs to until the server has answered.</summary>
    public sealed record Kept(string Id, string Email, string Name, string Color, bool EmailVerified = true);

    public static string Encode(N.User u) => JsonSerializer.Serialize(new Kept(u.Id, u.Email, u.Name, u.Color, u.EmailVerified));

    public static Kept? Decode(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return null;
        try { return JsonSerializer.Deserialize<Kept>(json) is { Id.Length: > 0 } k ? k : null; } catch { return null; }
    }

    /// <summary>Launch with a kept sign-in: the user to open the shell as AT ONCE from the store (the session is restored in the background), or null to restore first
    /// behind the "Signing in…" card (nothing on this device to show). Opens from the store when the device knows the signed-in user, or holds a stored workspace list.
    /// An address not confirmed yet needs the server (the check-email screen), so it restores first. The core has no call that names the user of a kept sign-in before
    /// the server has answered (<c>User()</c> reads the live session only and <c>CachedWorkspaces</c> carries no owner), so without a kept record (an install that signed
    /// in before this build) the shell opens with a placeholder identity (<see cref="Unknown"/>, an empty id); the real user is filled in when the session comes back.</summary>
    public static N.User? OpenFromStore(int cachedWorkspaces, Kept? kept)
    {
        if (kept is null) return cachedWorkspaces > 0 ? Unknown : null;
        return kept.EmailVerified ? new N.User(kept.Id, kept.Email, kept.Name, kept.Color, true) : null;
    }

    /// <summary>Whose stored data it is, when nobody knows yet: an empty id, so nothing is "mine" until the session answers.</summary>
    public static readonly N.User Unknown = new("", "", "", "#6366f1", true);

    /// <summary>Whether the user has a real id (assignee "me", the task counts and presence need one).</summary>
    public static bool IsKnown(N.User? u) => u is { Id.Length: > 0 };

    /// <summary>The wait before the next try to restore the session: 5, 10, 20, 40 seconds, then a minute.</summary>
    public static TimeSpan RetryDelay(int attempt) => TimeSpan.FromSeconds(Math.Min(60, 5 * Math.Pow(2, Math.Clamp(attempt, 0, 6))));

    /// <summary>The sign-in card's sentence when a kept sign-in could not be resumed and nothing is stored to open instead (the kept token stays; "Try again").</summary>
    public static string ResumeProblem(N.ResumeOutcome outcome) => outcome switch
    {
        N.ResumeOutcome.Failed { Message.Length: > 0 } f => f.Message,
        N.ResumeOutcome.Failed { Status: { } status } => $"The server answered {status}. Try again.",
        N.ResumeOutcome.Failed => "Couldn't sign in. Try again.",
        _ => "Can't reach the server. Check your connection and try again.",
    };

    /// <summary>What a failed background try means: a rejected token (<c>ErrorText.TokenRejected</c>: the core's SignedOut only) ends the session (sign in again);
    /// anything else (still no network, a timeout, a server or proxy error) keeps the kept sign-in and tries again.</summary>
    public static bool GiveUp(bool tokenRejected) => tokenRejected;
}
