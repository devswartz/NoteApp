namespace Notivelo.Windows.Text;

/// <summary>left18: which activations count as links into the app. A protocol activation by the package carries the notivelo:// scheme or an https address on a host the manifest lists
/// (uap3:AppUriHandler); the path is then read by <see cref="Left12Rules.ParseLink"/> like any other link.</summary>
internal static class AppLinkRules
{
    /// <summary>The hosts Package.appxmanifest registers (production and staging); the server answers /.well-known/windows-app-web-link on each.</summary>
    public static readonly string[] Hosts = { "app.notiveloapp.com", "staging.notiveloapp.com" };

    /// <summary>Whether an activation address is ours: notivelo:// anything, or https on a listed host with a /w/ path; the link itself still has to parse.</summary>
    public static bool IsOurs(string? link)
    {
        if (!Uri.TryCreate(link?.Trim(), UriKind.Absolute, out var u)) return false;
        if (string.Equals(u.Scheme, "notivelo", StringComparison.OrdinalIgnoreCase)) return true;
        return u.Scheme == Uri.UriSchemeHttps && Hosts.Contains(u.Host, StringComparer.OrdinalIgnoreCase) && u.AbsolutePath.StartsWith("/w/", StringComparison.Ordinal);
    }
}
