using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

/// <summary>Core errors as one sentence for the screen.</summary>
internal static class ErrorText
{
    public static string Message(Exception e, bool signingIn = false)
    {
        switch (e)
        {
            case N.CoreException.SignedOut:
                return "You were signed out. Sign in again.";
            case N.CoreException.Network:
                return "Can't reach the server. Check your connection and try again.";
            case N.CoreException.Server s:
                if (signingIn && (s.status == 401 || s.status == 400)) return "Wrong email or password.";
                if (s.status == 429) return "Too many tries. Wait a moment and try again.";
                return string.IsNullOrWhiteSpace(s.message) ? $"The server answered {s.status}." : s.message;
            case N.CoreException.InvalidPage p:
                return p.message;
            default:
                return e.Message;
        }
    }

    /// <summary>A failed upload or download as one sentence (Text/MediaRules.UploadError has the wording).</summary>
    public static string Media(Exception e, string name) => e switch
    {
        N.CoreException.Network => Notivelo.Windows.Text.MediaRules.UploadError(null, null, null, name, true),
        N.CoreException.Server s => Notivelo.Windows.Text.MediaRules.UploadError(s.status, s.code, s.message, name, false),
        _ => Message(e),
    };

    /// <summary>The server rejected the kept refresh token: only the core's SignedOut (its refresh maps a 401 from /auth/refresh to it). A 401 or 403 from anything
    /// else (a proxy, a network filter, a challenge page, another endpoint) is not a sign-out and must never cost the kept sign-in.</summary>
    public static bool TokenRejected(Exception e) => e is N.CoreException.SignedOut;
}
