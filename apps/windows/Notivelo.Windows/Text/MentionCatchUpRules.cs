using System.Globalization;

namespace Notivelo.Windows.Text;

/// <summary>The core's catch-up for missed @mentions (Core.MentionCatchUp, crates/nv-core/src/catch_up.rs), as the shell uses it.</summary>
public sealed record MentionNotice(uint Count, string NotificationId, string Title, string? PageTitle, string? Link, string? PageId, string CreatedAt, uint Unread);

/// <summary>The missed-mention notice (docs/design/mention-push.md): when the app opens or comes to the front it asks the core for unread @mentions newer than
/// this device's "last shown" instant (kept per account in AppSettings) and shows one in-app toast with Open. XAML-free, so it is unit-tested.</summary>
internal static class MentionCatchUpRules
{
    /// <summary>At most one ask per this long (window activations come in bursts).</summary>
    public static readonly TimeSpan Throttle = TimeSpan.FromSeconds(30);

    /// <summary>How far back the first ask on a device looks.</summary>
    public static readonly TimeSpan FirstLookBack = TimeSpan.FromHours(24);

    /// <summary>Whether to ask now: never asked, or the last ask was at least <see cref="Throttle"/> ago (a clock that went back counts as due).</summary>
    public static bool Due(DateTimeOffset? lastAsked, DateTimeOffset now) => lastAsked is not { } last || now - last >= Throttle || now < last;

    /// <summary>An instant as the server writes <c>createdAt</c> (UTC, milliseconds, Z), so the core's string comparison works.</summary>
    public static string Iso(DateTimeOffset at) => at.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);

    /// <summary>What to pass as <c>seenAfter</c>: the stored marker, or 24 hours ago the first time.</summary>
    public static string SeenAfter(string? stored, DateTimeOffset now) => stored is { Length: > 0 } s ? s : Iso(now - FirstLookBack);

    /// <summary>The settings key of the marker: per server and account.</summary>
    public static string MarkerKey(string? server, string? userId) => (server ?? "").TrimEnd('/') + "|" + (userId ?? "");

    /// <summary>The toast's sentence: one mention names its page (or uses the notification's title), several give the count and the newest page.</summary>
    public static string Text(uint count, string title, string? pageTitle)
    {
        var page = string.IsNullOrWhiteSpace(pageTitle) ? null : pageTitle.Trim();
        if (count <= 1) return page is null ? title : "You were mentioned in “" + page + "”";
        return page is null ? count + " new mentions" : count + " new mentions · newest in “" + page + "”";
    }

    public static string Text(MentionNotice n) => Text(n.Count, n.Title, n.PageTitle);

    /// <summary>Open marks the notification read only when the notice is about that one alone.</summary>
    public static bool OpenMarksRead(uint count) => count == 1;
}
