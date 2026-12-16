namespace Notivelo.Windows.Text;

/// <summary>left18: which activations count as links into the app. A protocol activation by the package carries the notivelo:// scheme or an https address on a host the manifest lists
/// (uap3:AppUriHandler); the path is then read by <see cref="Left12Rules.ParseLink"/> like any other link.</summary>
internal static class AppLinkRules
{
    /// <summary>The hosts Package.appxmanifest registers (production and staging); the server answers /.well-known/windows-app-web-link on each.</summary>
    public static readonly string[] Hosts = { "app.notiveloapp.com", "staging.notiveloapp.com" };

    /// <summary>Whether an activation address is ours: notivelo:// anything, or https on a listed host with a /w/ or /invite/ path; the link itself still has to parse.</summary>
    public static bool IsOurs(string? link)
    {
        if (!Uri.TryCreate(link?.Trim(), UriKind.Absolute, out var u)) return false;
        if (string.Equals(u.Scheme, "notivelo", StringComparison.OrdinalIgnoreCase)) return true;
        return u.Scheme == Uri.UriSchemeHttps && Hosts.Contains(u.Host, StringComparer.OrdinalIgnoreCase)
            && (u.AbsolutePath.StartsWith("/w/", StringComparison.Ordinal) || u.AbsolutePath.StartsWith("/invite/", StringComparison.Ordinal));
    }

    /// <summary>An invite link into the app: <c>https://&lt;our host&gt;/invite/&lt;token&gt;</c> (the emailed one ends in <c>#e=&lt;proof&gt;</c>; keep the whole string) or
    /// <c>notivelo://invite/&lt;token&gt;</c>. The core's <c>ParseInviteLink</c> reads it.</summary>
    public static bool IsInvite(string? link)
    {
        if (!Uri.TryCreate(link?.Trim(), UriKind.Absolute, out var u)) return false;
        if (string.Equals(u.Scheme, "notivelo", StringComparison.OrdinalIgnoreCase))
            return string.Equals(u.Host, "invite", StringComparison.OrdinalIgnoreCase) && u.AbsolutePath.Trim('/').Length > 0;
        return u.Scheme == Uri.UriSchemeHttps && Hosts.Contains(u.Host, StringComparer.OrdinalIgnoreCase)
            && u.AbsolutePath.StartsWith("/invite/", StringComparison.Ordinal) && u.AbsolutePath.Trim('/').Length > "invite/".Length;
    }
}
