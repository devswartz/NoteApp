using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Windows.ApplicationModel.DataTransfer;

namespace Notivelo.Windows.Views;

// left14: Settings > Notifications gets what the web's panel has under the digest: quiet hours per workspace, the private calendar feed and "Send a test notification".
internal sealed partial class SettingsView
{
    /// <summary>A row of the notification panel: the title, a muted line under it, and the controls (the web's ns-row).</summary>
    private StackPanel NsRow(string title, string hint, string? hintId, UIElement controls)
    {
        var sp = new StackPanel { Spacing = 4 };
        sp.Children.Add(Ui.Text(title, 13, B("Text"), 600));
        var h = Ui.Text(hint, 12.5, B("TextMuted"), lineHeight: 18).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; });
        if (hintId is not null) { AutomationProperties.SetAutomationId(h, hintId); AutomationProperties.SetName(h, hint); }
        sp.Children.Add(h);
        sp.Children.Add(controls);
        return sp;
    }

    /// <summary>Quiet hours for each workspace, the calendar feed, and the test button, below the digest rows. Each loads by itself; one that cannot load (offline) is left out.</summary>
    private async void AddNotificationExtras(StackPanel body, TextBlock status)
    {
        var quiet = await _source.LoadQuietHours();
        if (quiet is { Ok: true, Value: { } loaded }) AddQuietRows(body, status, loaded);
        var feed = await _source.LoadCalendarFeed();
        if (feed is { Ok: true, Value: var on }) AddFeedRow(body, status, on);
        var test = Dialogs.Btn(_h(), "Send a test notification", false, id: "settings-test-notification");
        test.HorizontalAlignment = HorizontalAlignment.Left;
        test.Click += async (_, _) =>
        {
            test.IsEnabled = false;
            var r = await _source.SendTestNotification();
            test.IsEnabled = true;
            if (r is { Ok: true, Value: var sent }) Say(status, NotificationExtrasRules.TestResult(sent), B("TextMuted"));
            else SayFail(status, r.Offline, r.Error);
        };
        // above the status line, which stays last
        var at = body.Children.IndexOf(status);
        body.Children.Insert(at < 0 ? body.Children.Count : at, test);
    }

    private void AddQuietRows(StackPanel body, TextBlock status, IReadOnlyList<QuietWindow> loaded)
    {
        var list = loaded;
        var spaces = _source.Workspaces;
        var at = body.Children.IndexOf(status);
        foreach (var w in spaces)
        {
            var id = w.Id;
            var q0 = NotificationExtrasRules.Find(list, id);
            var line = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
            var on = new ToggleSwitch { OnContent = "On", OffContent = "Off", IsOn = q0 is not null };
            AutomationProperties.SetAutomationId(on, "settings-quiet-" + id);
            AutomationProperties.SetName(on, "Quiet hours for " + w.Name);
            var start = Box(q0?.Start ?? NotificationExtrasRules.DefaultStart); start.Width = 90;
            var end = Box(q0?.End ?? NotificationExtrasRules.DefaultEnd); end.Width = 90;
            AutomationProperties.SetAutomationId(start, "settings-quiet-start-" + id); AutomationProperties.SetName(start, "Quiet hours start for " + w.Name);
            AutomationProperties.SetAutomationId(end, "settings-quiet-end-" + id); AutomationProperties.SetName(end, "Quiet hours end for " + w.Name);
            var dash = Ui.Text("–", 14, B("TextMuted")); dash.VerticalAlignment = VerticalAlignment.Center;
            line.Children.Add(on); line.Children.Add(start); line.Children.Add(dash); line.Children.Add(end);
            var shown = true; string? sent = null;
            void Show(QuietWindow? q)
            {
                shown = false;
                on.IsOn = q is not null;
                if (q is not null) { start.Text = q.Start; end.Text = q.End; }
                start.Visibility = end.Visibility = dash.Visibility = q is null ? Visibility.Collapsed : Visibility.Visible;
                shown = true;
            }
            async Task Save(string s, string e)
            {
                Say(status, "Saving...", B("TextMuted"));
                var r = await _source.SetQuietHours(id, s, e);
                if (r is { Ok: true, Value: { } now }) { list = NotificationExtrasRules.With(list, now); Show(now); Say(status, "Saved.", B("TextMuted")); }
                else { Show(NotificationExtrasRules.Find(list, id)); SayFail(status, r.Offline, r.Error); }
            }
            async void Commit()
            {
                if (!shown || NotificationExtrasRules.Find(list, id) is not { } cur) return;
                var s = AccountRules.NormalizeTime(start.Text); var e = AccountRules.NormalizeTime(end.Text);
                if (s is null || e is null) { Say(status, "Quiet hours need times like 22:00.", B("Danger")); Show(cur); return; }
                if ((s != cur.Start || e != cur.End) && sent != s + e) { sent = s + e; await Save(s, e); sent = null; }
            }
            on.Toggled += async (_, _) =>
            {
                if (!shown) return;
                if (on.IsOn) { await Save(NotificationExtrasRules.DefaultStart, NotificationExtrasRules.DefaultEnd); return; }
                Say(status, "Saving...", B("TextMuted"));
                var r = await _source.ClearQuietHours(id);
                if (r.Ok) { list = NotificationExtrasRules.Without(list, id); Show(null); Say(status, "Saved.", B("TextMuted")); }
                else { Show(NotificationExtrasRules.Find(list, id)); SayFail(status, r.Offline, r.Error); }
            };
            start.LostFocus += (_, _) => Commit(); end.LostFocus += (_, _) => Commit();
            foreach (var box in new[] { start, end }) box.KeyDown += (_, e) => { if (e.Key == global::Windows.System.VirtualKey.Enter) { e.Handled = true; Commit(); } };
            Show(q0);
            var row = NsRow(NotificationExtrasRules.QuietTitle(w.Name, spaces.Count), "Reminders for this workspace wait until quiet hours end", null, line);
            AutomationProperties.SetAutomationId(row, "settings-quiet-row-" + id);
            AutomationProperties.SetName(row, "Quiet hours " + w.Name);
            if (at < 0) body.Children.Add(row); else body.Children.Insert(at++, row);
        }
    }

    private void AddFeedRow(StackPanel body, TextBlock status, bool enabled)
    {
        var url = new TextBox { IsReadOnly = true, Height = 36, FontSize = 13, Padding = new Thickness(10, 7, 10, 7), CornerRadius = new CornerRadius(8), MinWidth = 280, Visibility = Visibility.Collapsed };
        AutomationProperties.SetAutomationId(url, "settings-feed-url"); AutomationProperties.SetName(url, "Calendar feed URL");
        var create = Dialogs.Btn(_h(), "Create link", false, id: "settings-feed-create");
        var off = Dialogs.Btn(_h(), "Turn off", false, id: "settings-feed-off");
        var copy = Dialogs.Btn(_h(), "Copy", false, id: "settings-feed-copy");
        var sub = Dialogs.Btn(_h(), "Subscribe", false, id: "settings-feed-subscribe");
        var buttons = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        var link = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, Visibility = Visibility.Collapsed };
        link.Children.Add(url); link.Children.Add(copy); link.Children.Add(sub);
        var all = new StackPanel { Spacing = 8 };
        buttons.Children.Add(create); buttons.Children.Add(off);
        all.Children.Add(buttons); all.Children.Add(link);
        var hint = Ui.Text("", 12.5, B("TextMuted"), lineHeight: 18).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; });
        AutomationProperties.SetAutomationId(hint, "settings-feed-hint");
        var shownUrl = (string?)null;
        void Refresh()
        {
            var text = NotificationExtrasRules.FeedHint(enabled, shownUrl is not null);
            hint.Text = text; AutomationProperties.SetName(hint, text);
            create.Content = Ui.Text(enabled ? "Reset link" : "Create link", 13.5, B("Text"), 600);
            AutomationProperties.SetName(create, enabled ? "Reset link" : "Create link");
            off.Visibility = enabled ? Visibility.Visible : Visibility.Collapsed;
            link.Visibility = shownUrl is null ? Visibility.Collapsed : Visibility.Visible;
            url.Visibility = link.Visibility;
            url.Text = shownUrl ?? "";
        }
        create.Click += async (_, _) =>
        {
            create.IsEnabled = false;
            var r = await _source.ResetCalendarFeed();
            create.IsEnabled = true;
            if (r is { Ok: true, Value: { } made }) { enabled = true; shownUrl = made; Refresh(); }
            else SayFail(status, r.Offline, r.Error);
        };
        off.Click += async (_, _) =>
        {
            var r = await _source.DisableCalendarFeed();
            if (r.Ok) { enabled = false; shownUrl = null; Refresh(); } else SayFail(status, r.Offline, r.Error);
        };
        copy.Click += (_, _) =>
        {
            if (shownUrl is null) return;
            try { var p = new DataPackage(); p.SetText(shownUrl); Clipboard.SetContent(p); Say(status, "Link copied.", B("TextMuted")); } catch (Exception) { }
        };
        sub.Click += async (_, _) =>
        {
            if (shownUrl is null || Environment.GetEnvironmentVariable("NOTIVELO_TEST_NOLAUNCH") is not null) return;
            try { await global::Windows.System.Launcher.LaunchUriAsync(new Uri(NotificationExtrasRules.WebcalUrl(shownUrl))); } catch (Exception) { }
        };
        Refresh();
        var row = NsRow("Calendar feed", "", null, all);
        // the row's own hint line is the one above; replace the empty text block NsRow made
        row.Children.RemoveAt(1);
        row.Children.Insert(1, hint);
        AutomationProperties.SetAutomationId(row, "settings-feed-row");
        AutomationProperties.SetName(row, "Calendar feed");
        var at = body.Children.IndexOf(status);
        if (at < 0) body.Children.Add(row); else body.Children.Insert(at, row);
    }
}
