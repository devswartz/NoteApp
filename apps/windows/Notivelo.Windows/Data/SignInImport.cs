using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

internal enum ImportResult
{
    /// <summary>No Tauri sign-in on this PC for this server.</summary>
    NoOldSignIn,
    /// <summary>Forked: the native app has its own sign-in now (the token listener kept it); the Tauri one still works.</summary>
    Imported,
    /// <summary>The server rejected the old token (expired, revoked, rotated away): the normal sign-in; not tried again.</summary>
    Rejected,
    /// <summary>No network, a timeout, a 429 or any other answer: the normal sign-in for now, and another try next launch.</summary>
    RetryLater,
}

/// <summary>
/// The sign-in import from the old Tauri app (docs/rewrite/final-release-plan.md §5.3–5.4, §6.1 R1/R5): on a launch with no native token, the Tauri
/// app's refresh token (<see cref="TauriCredential"/>) is forked on the server (<c>Core.ImportSession</c>, POST /auth/fork) into a new, independent
/// sign-in. The Tauri credential is left in place, so both apps keep working side by side. Blocking (HTTP): call it off the UI thread.
/// </summary>
internal static class SignInImport
{
    /// <summary>The one-time hint after an import.</summary>
    public const string Hint = "You’re signed in. You can uninstall the old Notivelo app.";

    /// <summary>Whether this launch should look for the Tauri sign-in: a real run (no preview, no test or sample source), no native token, and no earlier
    /// import settled for this server (one worked or was rejected, or the person signed in or out here since).</summary>
    public static bool ShouldTry(bool preview, string? source, bool hasNativeToken, bool settled) =>
        !preview && string.IsNullOrEmpty(source) && !hasNativeToken && !settled;

    /// <summary>What an import's failure means: only our server's rejection of the old token ends it.</summary>
    public static ImportResult Classify(Exception e) => e is N.CoreException.SignedOut ? ImportResult.Rejected : ImportResult.RetryLater;

    public static (ImportResult Result, N.SignedIn? SignedIn) Run(N.Core core, string server)
    {
        var old = TauriCredential.Read(server);
        if (old is null) return (ImportResult.NoOldSignIn, null);
        try { return (ImportResult.Imported, core.ImportSession(old)); }
        catch (Exception e) { return (Classify(e), null); }
    }
}
