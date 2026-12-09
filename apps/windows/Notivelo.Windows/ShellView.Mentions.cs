using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Notivelo.Windows.Views;

namespace Notivelo.Windows;

/// <summary>The return toast (docs/design/catch-up-plan.md §3.6; it replaces the missed-mention notice of docs/design/mention-push.md): on sign-in or restore and
/// whenever the window comes to the front (at most every 30 s), ask the core's <c>CatchUpReturnSummary</c> with how long this device was away and this device's
/// mention marker, and show ONE in-app toast: unread @mentions newer than the marker (as before, at any time) and, after 8 h away with Catch up and its summary on,
/// "2 mentions · 14 changes in 3 notebooks". Open shows what it is about; "Don't show again" turns the summary off. A server without Catch up gives exactly
/// today's mention notice. A push may have been missed (a test build has no WNS), so this is the catch-up every build gets.
/// Also here: the Catch up tab's count (on activation and every 5 minutes) and the seen rule (a page open 3 s with the window in front leaves Catch up).</summary>
public sealed partial class ShellView
{
    private DateTimeOffset? _mentionsAsked;
    private DateTimeOffset? _countAsked;
    private readonly global::Microsoft.UI.Xaml.DispatcherTimer _catchUpTimer = new() { Interval = CatchUpRules.CountEvery };
    private readonly global::Microsoft.UI.Xaml.DispatcherTimer _seenTimer = new() { Interval = TimeSpan.FromSeconds(1) };
    private string? _seenCandidate;
    private DateTimeOffset _seenSince;
    private string? _seenSent;

    private void WireMentionCatchUp()
    {
        Action activated = () => DispatcherQueue.TryEnqueue(() => { CheckMentions(); RefreshCatchUpCount(false); });
        Action deactivated = () => DispatcherQueue.TryEnqueue(StampActive);
        Loaded += (_, _) =>
        {
            MainWindow.WindowActivated += activated; MainWindow.WindowDeactivated += deactivated;
            CheckMentions(); RefreshCatchUpCount(true);
            _catchUpTimer.Start(); _seenTimer.Start();
        };
        Unloaded += (_, _) =>
        {
            MainWindow.WindowActivated -= activated; MainWindow.WindowDeactivated -= deactivated;
            _catchUpTimer.Stop(); _seenTimer.Stop();
            StampActive();
        };
        _catchUpTimer.Tick += (_, _) => { if (MainWindow.InFront) StampActive(); RefreshCatchUpCount(true); };
        _seenTimer.Tick += (_, _) => CheckSeen();
        // opening the bell's inbox counts as having seen the mentions
        _host.InboxOpened = () => { if (_source.MentionMarkerKey is { } key) AppSettings.SetMentionSeen(key, MentionCatchUpRules.Iso(DateTimeOffset.UtcNow)); };
        // the return toast and Follow ▸ "Catch up on this notebook" open the panel beside the rail's bell
        _host.OpenBell = (tab, scope) =>
        {
            _overlay.CloseAll();
            var anchor = _rail.BellAnchor is { XamlRoot: not null } b ? b : (Microsoft.UI.Xaml.FrameworkElement)_rail;
            InboxPopover.Show(_host, anchor, tab, scope);
        };
    }

    /// <summary>"Last in front" for this account on this device (the away time of the next return is measured from it).</summary>
    private void StampActive()
    {
        if (_source.MentionMarkerKey is { } key) AppSettings.SetLastActive(key, MentionCatchUpRules.Iso(DateTimeOffset.UtcNow));
    }

    /// <summary>The Catch up tab's quiet count (never the bell's badge). Activations ask at most every 30 s; the 5-minute timer and sign-in always ask.</summary>
    private void RefreshCatchUpCount(bool always)
    {
        var now = DateTimeOffset.UtcNow;
        if (!always && !MentionCatchUpRules.Due(_countAsked, now)) return;
        _countAsked = now;
        _ = _host.CatchUp.RefreshCount();
    }

    private async void CheckMentions()
    {
        var now = DateTimeOffset.UtcNow;
        if (_source.MentionMarkerKey is not { } key || !MentionCatchUpRules.Due(_mentionsAsked, now)) return;
        _mentionsAsked = now;
        // how long this device was away (never stamped: not away, so no Catch up summary), then "in front" from now: at most once per return
        var away = CatchUpRules.AwaySecs(AppSettings.LastActive(key), now);
        AppSettings.SetLastActive(key, MentionCatchUpRules.Iso(now));
        try
        {
            var summary = await _source.CatchUpReturnSummary(away, MentionCatchUpRules.SeenAfter(AppSettings.MentionSeen(key), now));
            if (summary is null || _source.MentionMarkerKey != key) return;
            if (summary.Mention is { } m) AppSettings.SetMentionSeen(key, m.CreatedAt);
            _host.Inbox.Refresh(false);
            (string, Action)? dontShow = CatchUpRules.OffersDontShow(summary) ? ("Don’t show again", TurnSummaryOff) : null;
            _host.Toast(summary.Text, "Open", () => OpenReturn(summary), dontShow);
        }
        catch (Exception) { }
    }

    /// <summary>The toast's Open: only mentions (as today's notice): one is marked read and its link followed; with Catch up in it, the bell's panel on the tab it names.</summary>
    private async void OpenReturn(ReturnSummaryInfo summary)
    {
        MainWindow.Instance?.Activate();
        if (CatchUpRules.OpenFollowsMention(summary) && summary.Mention is { } m)
        {
            if (CatchUpRules.OpenMarksMention(summary))
            {
                try { await _source.MarkNotificationRead(m.NotificationId); } catch (Exception) { }
                _host.Inbox.Refresh(false);
            }
            var link = PushRules.LinkOf(m.Link) ?? m.Link;
            if (Left12Rules.ParseLink(link) is { } parsed) FollowLink(parsed);
            else if (m.PageId is { Length: > 0 } page) _host.OpenPage(page);
            return;
        }
        _host.OpenBell(summary.OpenTab, null);
    }

    /// <summary>"Don't show again": the Catch up summary off (synced across devices; Settings › Notifications turns it back on).</summary>
    private async void TurnSummaryOff()
    {
        var r = await _source.UpdateCatchUpSettings(new CatchUpPrefsChange(Toast: false));
        if (r is { Ok: true, Value: { } p }) { _host.CatchUp.SettingsChanged(p); _host.Toast("Summary turned off. Settings › Notifications turns it back on."); }
        else _host.Toast(r.Error ?? "Couldn’t change the setting.", true);
    }

    /// <summary>The seen rule, checked every second: the same page open on the Notes screen with the window in front for 3 s leaves Catch up (once per visit),
    /// only while the last count said Catch up is on.</summary>
    private void CheckSeen()
    {
        var page = _route == AppRoute.Notes && _shownTrashed is null ? _pageId : null;
        var candidate = CatchUpRules.SeenDue(_host.CatchUp.Tab, page, _route == AppRoute.Notes, MainWindow.InFront) ? page : null;
        var now = DateTimeOffset.UtcNow;
        if (candidate != _seenCandidate) { _seenCandidate = candidate; _seenSince = now; return; }
        if (candidate is null || candidate == _seenSent || now - _seenSince < CatchUpRules.SeenAfter) return;
        _seenSent = candidate;
        _host.CatchUp.Seen(candidate);
    }
}
