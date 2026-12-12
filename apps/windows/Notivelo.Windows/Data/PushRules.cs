namespace Notivelo.Windows.Data;

internal enum PushToastKind { Snooze, Open }

/// <summary>What a server push toast's button or body asks for: Snooze (token and option) or Open (an in-app path and/or a task id).</summary>
internal sealed record PushToast(PushToastKind Kind, string? SnoozeToken, string? Option, string? Url, string? TaskId);

/// <summary>left18: the XAML-free rules of WNS push (docs/rewrite/status/notes/windows-store-identity.md on server/windows-push-links): the toast argument formats the server sends,
/// the channel URI check, and the Entra object id.</summary>
internal static class PushRules
{
    public static readonly string[] SnoozeOptions = { "10m", "1h", "tomorrow" };

    /// <summary>Read a server toast's arguments: <c>action=snooze&amp;option=10m|1h|tomorrow&amp;snoozeToken=...</c> or <c>action=open&amp;url=...&amp;taskId=...</c>. Null for anything else, including the app's own local
    /// reminder toasts (they carry <c>task</c> and <c>token</c>, handled elsewhere) and a snooze with no token or an unknown option.</summary>
    public static PushToast? Parse(string? arguments) => Parse(Notivelo.Windows.Text.ReminderRules.ParseArguments(arguments));

    public static PushToast? Parse(IReadOnlyDictionary<string, string> a)
    {
        string? V(string k) => a.TryGetValue(k, out var v) && v.Length > 0 ? v : null;
        switch (V("action"))
        {
            case "snooze":
                return V("snoozeToken") is { } token && V("option") is { } option && SnoozeOptions.Contains(option) ? new PushToast(PushToastKind.Snooze, token, option, null, null) : null;
            case "open":
                var url = V("url"); var task = V("taskId");
                return url is null && task is null ? null : new PushToast(PushToastKind.Open, null, null, url, task);
            default: return null;
        }
    }

    /// <summary>The web address of a toast's in-app path (for the link router), or null when the path is not an in-app path.</summary>
    public static string? LinkOf(string? path) =>
        path is { Length: > 1 } && path[0] == '/' && path[1] != '/' && path[1] != '\\' ? "https://app.notiveloapp.com" + path : null;

    /// <summary>Whether a channel URI is one the server accepts (https on a notify.windows.com host, no port or credentials, at most 2048 characters).</summary>
    public static bool IsChannelUri(string? uri) =>
        uri is { Length: <= 2048 } && Uri.TryCreate(uri, UriKind.Absolute, out var u) && u.Scheme == Uri.UriSchemeHttps && u.IsDefaultPort && string.IsNullOrEmpty(u.UserInfo)
        && u.Host.EndsWith(".notify.windows.com", StringComparison.OrdinalIgnoreCase);

    /// <summary>The Entra object id (the service principal's) from the config value, or null when it is empty or not a GUID: then push is off.</summary>
    public static Guid? ObjectId(string? config) => Guid.TryParse(config?.Trim(), out var g) && g != Guid.Empty ? g : null;
}
