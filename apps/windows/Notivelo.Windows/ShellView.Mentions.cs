using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows;

/// <summary>The missed-mention notice (docs/design/mention-push.md): on sign-in or restore and whenever the window comes to the front (at most every 30 s),
/// ask the core for unread @mentions newer than this device's marker and show one in-app toast with Open. A push may have been missed (a test build has no WNS),
/// so this is the catch-up every build gets.</summary>
public sealed partial class ShellView
{
    private DateTimeOffset? _mentionsAsked;

    private void WireMentionCatchUp()
    {
        Action activated = () => DispatcherQueue.TryEnqueue(CheckMentions);
        Loaded += (_, _) => { MainWindow.WindowActivated += activated; CheckMentions(); };
        Unloaded += (_, _) => MainWindow.WindowActivated -= activated;
        // opening the bell's inbox counts as having seen them
        _host.InboxOpened = () => { if (_source.MentionMarkerKey is { } key) AppSettings.SetMentionSeen(key, MentionCatchUpRules.Iso(DateTimeOffset.UtcNow)); };
    }

    private async void CheckMentions()
    {
        var now = DateTimeOffset.UtcNow;
        if (_source.MentionMarkerKey is not { } key || !MentionCatchUpRules.Due(_mentionsAsked, now)) return;
        _mentionsAsked = now;
        try
        {
            var notice = await _source.MentionCatchUp(MentionCatchUpRules.SeenAfter(AppSettings.MentionSeen(key), now));
            if (notice is null || _source.MentionMarkerKey != key) return;
            AppSettings.SetMentionSeen(key, notice.CreatedAt);
            _host.Inbox.Refresh(false);
            _host.Toast(MentionCatchUpRules.Text(notice), "Open", () => OpenMention(notice));
        }
        catch (Exception) { }
    }

    /// <summary>The notice's Open: one mention is marked read; then its link goes through the same router as a push toast's (a page link may carry ?thread=).</summary>
    private async void OpenMention(MentionNotice notice)
    {
        MainWindow.Instance?.Activate();
        if (MentionCatchUpRules.OpenMarksRead(notice.Count))
        {
            try { await _source.MarkNotificationRead(notice.NotificationId); } catch (Exception) { }
            _host.Inbox.Refresh(false);
        }
        var link = PushRules.LinkOf(notice.Link) ?? notice.Link;
        if (Left12Rules.ParseLink(link) is { } parsed) FollowLink(parsed);
        else if (notice.PageId is { Length: > 0 } page) _host.OpenPage(page);
    }
}
