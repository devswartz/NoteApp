using System.Globalization;

namespace Notivelo.Windows.Data;

// Models and pure rules for the notification inbox, the save state, the public share link and account deletion (Apple's Inbox.swift, AppBadge.swift, SettingsAccount).

/// <summary>One notification of the inbox. <see cref="ActorName"/> is the person who caused it (none for a reminder). <see cref="RequestId"/>: the access
/// request it opens (an ask to decide, or a decline).</summary>
public sealed record InboxItem(
    string Id, string Kind, string? ActorName, string? ActorColor, string Title, string Body, string CreatedAt, bool IsRead, string? WorkspaceId, string? PageId, string? TaskId, string? RequestId = null);

public sealed record InboxPage(IReadOnlyList<InboxItem> Items, int Unread, string? NextBefore);

/// <summary>What the page bar says about saving: Saved, Saving (edits not yet confirmed), Offline, Offline with edits kept on the device.</summary>
public enum SaveState { Saved, Saving, Offline, OfflineKept }

/// <summary>What deleting the account would do (the server's preview). Confirm: the server's deleteConfirm ("password", "reauth", "shared"; null from older servers = password).
/// SharedUrl: for "shared", the server's page for deleting the whole shared account, as it sent it. Provider: what the server calls the shared account.
/// Deleted: the workspaces deleted for everyone (others are in them, or an older server didn't say). DeletedAlone: those nobody else is in. Closing: shared only, the team
/// workspaces closed when the account is deleted. Blocked: shared only, the organisations the deletion is refused for.</summary>
public sealed record DeletionPreviewInfo(
    IReadOnlyList<string> Deleted, IReadOnlyList<(string Name, string NewOwner)> Transferred, IReadOnlyList<string> SharedOwnership, IReadOnlyList<string> Left, int PrivateNotebooks,
    string? Confirm = null, string? SharedUrl = null, string? Provider = null,
    IReadOnlyList<string>? DeletedAlone = null, IReadOnlyList<string>? Closing = null, IReadOnlyList<string>? Blocked = null);

/// <summary>How "Delete account" is confirmed. Password: here, with the password. Shared: the account is on the shared login and is deleted as a whole on the sign-in service's
/// page, opened in the system browser. SharedUnavailable: shared, but the server sent no address that can be opened; the dialog says so. A shared account never gets the password form.</summary>
public enum DeleteStep { Password, Shared, SharedUnavailable }

public static class AuditRules
{
    public static SaveState SaveOf(bool offline, long unsentUpdates, int unsentPages)
    {
        var unsent = unsentUpdates > 0 || unsentPages > 0;
        return offline ? (unsent ? SaveState.OfflineKept : SaveState.Offline) : unsent ? SaveState.Saving : SaveState.Saved;
    }

    /// <summary>What the bar shows now: the polled state, read against whether the connection is down at this moment.</summary>
    public static SaveState Combine(bool offline, SaveState polled) =>
        offline ? (polled is SaveState.Saving or SaveState.OfflineKept ? SaveState.OfflineKept : SaveState.Offline) : polled is SaveState.Saving ? SaveState.Saving : SaveState.Saved;

    public static string SaveText(SaveState s) => s switch
    {
        SaveState.Saving => "Saving…", SaveState.Offline => "Offline", SaveState.OfflineKept => "Offline — changes kept", _ => "Saved",
    };

    /// <summary>"6 minutes ago" (the web's formatDistanceToNow with a suffix).</summary>
    public static string Ago(string iso, DateTimeOffset now)
    {
        if (!DateTimeOffset.TryParse(iso, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var t)) return "";
        var s = (now - t).TotalSeconds;
        if (s < 45) return "less than a minute ago";
        string N(double n, string unit) { var r = (int)Math.Round(n); return r + " " + unit + (r == 1 ? "" : "s") + " ago"; }
        if (s < 90) return "1 minute ago";
        if (s < 45 * 60) return N(s / 60, "minute");
        if (s < 90 * 60) return "about 1 hour ago";
        if (s < 22 * 3600) return "about " + N(s / 3600, "hour");
        if (s < 36 * 3600) return "1 day ago";
        if (s < 26 * 86400) return N(s / 86400, "day");
        if (s < 330 * 86400) return "about " + N(s / (30 * 86400.0), "month");
        return N(s / (365 * 86400.0), "year");
    }

    /// <summary>The taskbar badge's XML (the numeric badge template).</summary>
    public static string BadgeXml(int count) => "<badge value=\"" + count.ToString(CultureInfo.InvariantCulture) + "\"/>";

    public static string BellLabel(int unread) => unread > 0 ? $"Notifications, {unread} unread" : "Notifications";
    public static string BadgeText(int unread) => unread > 99 ? "99+" : unread.ToString(CultureInfo.InvariantCulture);

    public static string InboxIcon(string kind) => kind switch
    {
        "mention" => "at-sign", "comment" => "message-square", "shared" => "share-2", "invite" => "user-plus", "assigned" => "user-plus", "reminder" => "alarm-clock", "access_request" => "key-round", _ => "bell",
    };

    /// <summary>Mark one read in a loaded list (the list and count follow at once; the server is told after).</summary>
    public static (IReadOnlyList<InboxItem> Items, int Unread) MarkRead(IReadOnlyList<InboxItem> items, int unread, string id)
    {
        var i = items.ToList().FindIndex(x => x.Id == id);
        if (i < 0 || items[i].IsRead) return (items, unread);
        var copy = items.ToList(); copy[i] = copy[i] with { IsRead = true };
        return (copy, Math.Max(0, unread - 1));
    }

    public static (IReadOnlyList<InboxItem> Items, int Unread) MarkAll(IReadOnlyList<InboxItem> items) => (items.Select(x => x with { IsRead = true }).ToList(), 0);

    /// <summary>The For you list on screen: read notifications are hidden unless "Show read" is on (clearing one = marking it read).</summary>
    public static IReadOnlyList<InboxItem> Visible(IReadOnlyList<InboxItem> items, bool showRead) => showRead ? items : items.Where(x => !x.IsRead).ToList();

    /// <summary>How many loaded notifications are read (the N of "Show read (N)").</summary>
    public static int ReadCount(IReadOnlyList<InboxItem> items) => items.Count(x => x.IsRead);
    /// <summary>Dismiss one: it leaves the list, and the count drops if it was unread.</summary>
    public static (IReadOnlyList<InboxItem> Items, int Unread) Dismiss(IReadOnlyList<InboxItem> items, int unread, string id)
    {
        var n = items.FirstOrDefault(x => x.Id == id);
        if (n is null) return (items, unread);
        return (items.Where(x => x.Id != id).ToList(), n.IsRead ? unread : Math.Max(0, unread - 1));
    }

    /// <summary>"Clear read": only the unread ones stay.</summary>
    public static IReadOnlyList<InboxItem> ClearRead(IReadOnlyList<InboxItem> items) => items.Where(x => !x.IsRead).ToList();

    /// <summary>Older items joined below the loaded ones, none twice.</summary>
    public static IReadOnlyList<InboxItem> Append(IReadOnlyList<InboxItem> have, IReadOnlyList<InboxItem> more)
    {
        var ids = have.Select(x => x.Id).ToHashSet();
        return have.Concat(more.Where(x => !ids.Contains(x.Id))).ToList();
    }

    /// <summary>The sentences of the delete-account dialog, from the preview.</summary>
    public static IReadOnlyList<string> DeletionLines(DeletionPreviewInfo p)
    {
        var l = new List<string>();
        foreach (var w in p.Deleted) l.Add($"“{w}” will be deleted for everyone: you are its only member who can run it.");
        foreach (var (name, owner) in p.Transferred) l.Add($"“{name}” will go to {owner}, who becomes its owner.");
        foreach (var w in p.SharedOwnership) l.Add($"“{w}” has another owner and carries on without you.");
        foreach (var w in p.Left) l.Add($"You will be removed from “{w}”.");
        if (p.PrivateNotebooks > 0) l.Add($"{p.PrivateNotebooks} private notebook{(p.PrivateNotebooks == 1 ? "" : "s")} and everything in {(p.PrivateNotebooks == 1 ? "it" : "them")} will be deleted.");
        return l;
    }

    /// <summary>Workspace names as the web lists them: “A”, “B”. Empty for none.</summary>
    public static string Names(IReadOnlyList<string>? names) => names is null ? "" : string.Join(", ", names.Select(n => $"“{n}”"));

    /// <summary>The server's error code when deleting is refused because the account is on the shared login (409).</summary>
    public const string DeleteAtCore = "delete_at_core";

    /// <summary>Password, the shared account's page, or shared without a usable address.</summary>
    public static DeleteStep DeletionStep(DeletionPreviewInfo p) => p.Confirm != "shared" ? DeleteStep.Password : SharedDeleteUri(p) is null ? DeleteStep.SharedUnavailable : DeleteStep.Shared;

    /// <summary>The page to open for a shared account: the server's address unchanged, only when it is an absolute https address. The app never builds it.</summary>
    public static Uri? SharedDeleteUri(DeletionPreviewInfo p) =>
        p.Confirm == "shared" && p.SharedUrl is { Length: > 8 } url && url.StartsWith("https://", StringComparison.OrdinalIgnoreCase)
        && Uri.TryCreate(url, UriKind.Absolute, out var u) && u.Scheme == Uri.UriSchemeHttps && u.Host.Length > 0 ? u : null;

    /// <summary>The share link's address, shown in full and copied as is.</summary>
    public static bool LooksLikeLink(string? url) => url is { Length: > 8 } && (url.StartsWith("https://", StringComparison.Ordinal) || url.StartsWith("http://", StringComparison.Ordinal));
}
