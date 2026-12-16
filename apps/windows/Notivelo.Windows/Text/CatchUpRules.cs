using System.Globalization;

namespace Notivelo.Windows.Text;

// Catch up (docs/design/catch-up-plan.md §3, §4.2; the core's crates/nv-core/src/catch_up_feed.rs) as the Windows app draws it: the bell's second tab,
// the Follow ▸ menu, the merged return toast and the settings rows. These records are the app's copy of the core's answers (the source maps them),
// so the views and the tests need no native types.

public enum FollowLevelKind { All, CatchUp, Muted }

public enum BellTabKind { ForYou, CatchUp }

/// <summary>What others did on a page.</summary>
public sealed record CatchUpCountsInfo(uint Comments = 0, uint Replies = 0, uint Resolved = 0, uint Edits = 0, uint Renames = 0, uint TasksAdded = 0, uint TasksDone = 0);

/// <summary>A page row of the Catch up list: title, "Ann, Sam" (<see cref="Who"/>), the newest change (ISO), the counts line, the grey snippet.</summary>
public sealed record CatchUpRow(string PageId, string Title, string Who, string LatestAt, CatchUpCountsInfo Counts, string Summary, string? Snippet, bool Locked);

/// <summary>A notebook's pages (NotebookId null: "Shared with me", pages shared on their own; marked read one by one).</summary>
public sealed record CatchUpGroupInfo(string? NotebookId, string Title, string? WorkspaceId, IReadOnlyList<CatchUpRow> Pages);

/// <summary>The Catch up tab's list. <see cref="GeneratedAt"/> goes back as Mark read's "up to", so changes that came after stay.</summary>
public sealed record CatchUpList(bool Supported, bool Enabled, bool Offline, string GeneratedAt, IReadOnlyList<CatchUpGroupInfo> Groups, uint TotalPages, string? NextCursor);

/// <summary>The quiet grey count on the Catch up tab (never part of the bell or the taskbar badge), and whether the tab and the return summary are on.</summary>
public sealed record CatchUpTab(bool Supported, bool Enabled, bool Toast, uint Pages, uint Changes, uint Notebooks)
{
    /// <summary>A server without Catch up (or nothing asked yet): no tab, no Follow menu, no settings rows.</summary>
    public static readonly CatchUpTab Unsupported = new(false, false, false, 0, 0, 0);
}

/// <summary>A notebook (or a page shared on its own) and how closely you follow it.</summary>
public sealed record FollowItem(string Id, bool IsPage, string Name, string? WorkspaceId, FollowLevelKind Level);

public sealed record FollowList(bool Supported, IReadOnlyList<FollowItem> Items)
{
    public static readonly FollowList Unsupported = new(false, Array.Empty<FollowItem>());
}

/// <summary>The Catch up and push switches of Settings → Notifications (Supported false: the server has no Catch up; the group is hidden).</summary>
public sealed record CatchUpPrefs(bool Supported, bool CatchUp, bool Toast, bool PushMentions, bool PushFollowed);

/// <summary>What to change; null stays as it is.</summary>
public sealed record CatchUpPrefsChange(bool? CatchUp = null, bool? Toast = null, bool? PushMentions = null, bool? PushFollowed = null);

/// <summary>The one return toast (mentions and Catch up merged): its sentence, the mention part (its CreatedAt is the device's marker), the tab it opens.</summary>
public sealed record ReturnSummaryInfo(string Text, MentionNotice? Mention, uint Changes, uint Notebooks, uint Pages, BellTabKind OpenTab);

/// <summary>The XAML-free rules of Catch up on Windows (unit-tested in CatchUpRulesTests).</summary>
internal static class CatchUpRules
{
    /// <summary>A page open with the window in front this long leaves Catch up (plan §1.4, C10).</summary>
    public static readonly TimeSpan SeenAfter = TimeSpan.FromSeconds(3);

    /// <summary>The tab's count is asked again this often while the app runs (and on every activation).</summary>
    public static readonly TimeSpan CountEvery = TimeSpan.FromMinutes(5);

    public const string Empty = "You’re all caught up.";
    public const string OfflineNote = "Catch up needs a connection";
    public const string Loading = "Loading…";
    public const string SharedWithMe = "Shared with me";

    /// <summary>The For you | Catch up tabs (and the Catch up list) show only when the server has Catch up and it is turned on; otherwise the panel is today's.</summary>
    public static bool ShowTab(CatchUpTab? c) => c is { Supported: true, Enabled: true };

    /// <summary>The tab the panel opens on: Catch up only while the tab shows.</summary>
    public static BellTabKind PanelTab(BellTabKind asked, CatchUpTab? c) => asked == BellTabKind.CatchUp && ShowTab(c) ? BellTabKind.CatchUp : BellTabKind.ForYou;

    /// <summary>The grey count beside "Catch up": the pages to catch up on; none at 0 (the web's <c>count</c> left out), "99+" above 99.</summary>
    public static string? TabCount(CatchUpTab? c) => !ShowTab(c) || c!.Pages == 0 ? null : c.Pages > 99 ? "99+" : c.Pages.ToString(CultureInfo.InvariantCulture);

    /// <summary>"2 h ago": short and relative, from the row's newest change. Unreadable: "".</summary>
    public static string Ago(string iso, DateTimeOffset now)
    {
        if (!DateTimeOffset.TryParse(iso, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var t)) return "";
        var s = (now - t).TotalSeconds;
        if (s < 60) return "just now";
        if (s < 3600) return (int)(s / 60) + " min ago";
        if (s < 86400) return (int)(s / 3600) + " h ago";
        if (s < 7 * 86400) return (int)(s / 86400) + " d ago";
        if (s < 30 * 86400) return (int)(s / (7 * 86400)) + " w ago";
        var local = t.ToLocalTime();
        return local.Year == now.ToLocalTime().Year ? local.ToString("MMM d", CultureInfo.InvariantCulture) : local.ToString("MMM d, yyyy", CultureInfo.InvariantCulture);
    }

    /// <summary>The row's second line: "Ann, Sam · 2 h ago" (no names: only the time).</summary>
    public static string Byline(string who, string ago) =>
        string.IsNullOrWhiteSpace(who) ? ago : ago.Length == 0 ? who.Trim() : who.Trim() + " · " + ago;

    /// <summary>The pages on screen.</summary>
    public static int Shown(CatchUpList l) => l.Groups.Sum(g => g.Pages.Count);

    /// <summary>"+N more pages" under the list when the server has a next page; null when it has not.</summary>
    public static string? More(CatchUpList l)
    {
        if (l.NextCursor is null) return null;
        var n = Math.Max(0, (int)l.TotalPages - Shown(l));
        return n == 0 ? "More pages" : n == 1 ? "+1 more page" : "+" + n.ToString(CultureInfo.InvariantCulture) + " more pages";
    }

    /// <summary>The list without what was just marked read: "all", a notebook id (its group) or a page id (its row; an emptied group goes).</summary>
    public static CatchUpList Without(CatchUpList l, string scope)
    {
        IReadOnlyList<CatchUpGroupInfo> groups = scope == "all"
            ? Array.Empty<CatchUpGroupInfo>()
            : l.Groups.Where(g => g.NotebookId != scope).Select(g => g.Pages.Any(p => p.PageId == scope) ? g with { Pages = g.Pages.Where(p => p.PageId != scope).ToList() } : g)
                .Where(g => g.Pages.Count > 0).ToList();
        var gone = Shown(l) - groups.Sum(g => g.Pages.Count);
        return l with { Groups = groups, TotalPages = (uint)Math.Max(0, (int)l.TotalPages - gone) };
    }

    /// <summary>Another page of the list ("+N more pages") under the one on screen: groups of the same notebook join.</summary>
    public static CatchUpList Append(CatchUpList l, CatchUpList more)
    {
        var groups = l.Groups.ToList();
        foreach (var g in more.Groups)
        {
            var i = groups.FindIndex(x => x.NotebookId == g.NotebookId);
            if (i < 0) groups.Add(g);
            else groups[i] = groups[i] with { Pages = groups[i].Pages.Concat(g.Pages.Where(p => groups[i].Pages.All(q => q.PageId != p.PageId))).ToList() };
        }
        return l with { Groups = groups, NextCursor = more.NextCursor, TotalPages = Math.Max(more.TotalPages, (uint)groups.Sum(g => g.Pages.Count)) };
    }

    /// <summary>The counts line can open the edits ("edited 4 paragraphs: …") only when someone edited.</summary>
    public static bool CanExpandEdits(CatchUpRow r) => r.Counts.Edits > 0;

    /// <summary>The seen rule: a page open on the Notes screen, the window in front, and the last count said Catch up is on.</summary>
    public static bool SeenDue(CatchUpTab? last, string? pageId, bool onNotes, bool inFront) => ShowTab(last) && !string.IsNullOrEmpty(pageId) && onNotes && inFront;

    // ---- the return toast ----

    /// <summary>How long this device was away: from the stored "last in front" instant to now, in whole seconds (never asked before, unreadable or a clock that went back: 0).</summary>
    public static ulong AwaySecs(string? lastActive, DateTimeOffset now)
    {
        if (string.IsNullOrEmpty(lastActive) || !DateTimeOffset.TryParse(lastActive, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var t)) return 0;
        var s = (now - t).TotalSeconds;
        return s <= 0 ? 0 : (ulong)s;
    }

    /// <summary>"Don't show again" is offered only when the toast carries Catch up (it turns off the Catch up summary, not the mention notice).</summary>
    public static bool OffersDontShow(ReturnSummaryInfo s) => s.Changes > 0;

    /// <summary>Open marks the mention read only when the toast is about that one mention alone (as today's mention notice).</summary>
    public static bool OpenMarksMention(ReturnSummaryInfo s) => s.Changes == 0 && s.Mention is { Count: 1 };

    /// <summary>Open follows the mention's link when the toast is only about mentions (as today); with Catch up in it, Open shows the panel on <see cref="ReturnSummaryInfo.OpenTab"/>.</summary>
    public static bool OpenFollowsMention(ReturnSummaryInfo s) => s.Changes == 0 && s.Mention is not null;

    // ---- follow levels ----

    /// <summary>The Follow ▸ menu's three radio items, in order: label and the line under it (plan §3.3).</summary>
    public static readonly IReadOnlyList<(FollowLevelKind Level, string Label, string Note)> Levels = new[]
    {
        (FollowLevelKind.All, "All activity", "Catch up, plus a notification when someone edits"),
        (FollowLevelKind.CatchUp, "Catch-up only", "Changes collect quietly in Catch up"),
        (FollowLevelKind.Muted, "Muted", "Nothing from this notebook, except things for you"),
    };

    public static string LevelLabel(FollowLevelKind l) => Levels.First(x => x.Level == l).Label;

    /// <summary>The level of one notebook (or a shared page) from the follow list; null: not one you share (or no Catch up), so no Follow ▸ menu.</summary>
    public static FollowLevelKind? LevelOf(FollowList? f, string id) => f is { Supported: true } && f.Items.FirstOrDefault(i => i.Id == id) is { } item ? item.Level : null;

    /// <summary>The follow list with one entry's new level.</summary>
    public static FollowList WithLevel(FollowList f, string id, FollowLevelKind level) =>
        f with { Items = f.Items.Select(i => i.Id == id ? i with { Level = level } : i).ToList() };

    /// <summary>Settings' "Followed notebooks": the notebooks (pages shared on their own are left out, as on the web), by name.</summary>
    public static IReadOnlyList<FollowItem> FollowedNotebooks(FollowList? f) =>
        f is { Supported: true } ? f.Items.Where(i => !i.IsPage).OrderBy(i => i.Name, StringComparer.CurrentCultureIgnoreCase).ToList() : Array.Empty<FollowItem>();
}
