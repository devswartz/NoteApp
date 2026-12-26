using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

/// <summary>The notification inbox behind the bell (Apple's InboxModel; the web's inbox.ts): the newest notifications, how many are unread, "Load more" for older ones.
/// Online only (nothing is kept on the device). Calls go through the source, off the UI thread; this class lives on the UI thread.</summary>
internal sealed class InboxState
{
    private readonly INotesSource _source;
    private int _gen;

    public IReadOnlyList<InboxItem> Items { get; private set; } = Array.Empty<InboxItem>();
    public int Unread { get; private set; }
    public string? NextBefore { get; private set; }
    public bool Loaded { get; private set; }
    public bool LoadingMore { get; private set; }
    public string? Error { get; private set; }
    /// <summary>"Show read": read notifications are listed too. For this session only (not saved).</summary>
    public bool ShowRead { get; private set; }
    public event Action? Changed;

    public InboxState(INotesSource source) => _source = source;

    public void ToggleShowRead() { ShowRead = !ShowRead; Changed?.Invoke(); }

    /// <summary>Ask again: the bell's count, and with <paramref name="list"/> (the inbox is open) the newest page too, unless older pages were loaded below it (then only the count follows).</summary>
    public async void Refresh(bool list)
    {
        var gen = _gen;
        try
        {
            if (list && (!Loaded || Items.Count <= 30))
            {
                var r = await _source.LoadInbox(null);
                if (gen != _gen) return;
                if (r.Ok) { Items = r.Value!.Items; Unread = r.Value.Unread; NextBefore = r.Value.NextBefore; Loaded = true; Error = null; }
                else if (!Loaded) Error = r.Error;
            }
            else
            {
                var n = await _source.UnreadCount();
                if (gen != _gen || n is not { } v) return;
                Unread = v;
            }
            Changed?.Invoke();
        }
        catch (Exception) { }
    }

    public async void LoadMore()
    {
        if (NextBefore is not { } before || LoadingMore) return;
        LoadingMore = true; Changed?.Invoke();
        var gen = _gen;
        try
        {
            var r = await _source.LoadInbox(before);
            if (gen != _gen) return;
            LoadingMore = false;
            if (r.Ok) { Items = AuditRules.Append(Items, r.Value!.Items); NextBefore = r.Value.NextBefore; Unread = r.Value.Unread; }
        }
        catch (Exception) { LoadingMore = false; }
        Changed?.Invoke();
    }

    public void MarkRead(string id)
    {
        var (items, unread) = AuditRules.MarkRead(Items, Unread, id);
        if (ReferenceEquals(items, Items)) return;
        Items = items; Unread = unread; Changed?.Invoke();
        _ = _source.MarkNotificationRead(id);
    }

    public void MarkAll()
    {
        (Items, Unread) = AuditRules.MarkAll(Items);
        Changed?.Invoke();
        _ = _source.MarkAllNotificationsRead();
    }

    public void Dismiss(string id)
    {
        var (items, unread) = AuditRules.Dismiss(Items, Unread, id);
        if (ReferenceEquals(items, Items)) return;
        Items = items; Unread = unread; Changed?.Invoke();
        _ = _source.DismissNotification(id);
    }

    public void ClearRead()
    {
        Items = AuditRules.ClearRead(Items);
        Changed?.Invoke();
        _ = _source.ClearReadNotifications();
    }
}

/// <summary>The bell's popover (the web's NotificationBell): title, "Mark all read" and "Clear read", the list, an empty note; opens to the right of the rail's bell.
/// With Catch up on (supported and enabled) it has two tabs under the title, For you | Catch up (a quiet grey count, never red); "Mark all read" works on the tab shown.
/// Without Catch up it is exactly today's panel. Clearing is marking read (nothing is deleted): For you hides read notifications behind "Show read (N)" | "Hide read"
/// (this session only). Each unread row has a × on hover or focus that marks just that one read; every row has a trash button that dismisses it (deleted on every device), also in its right-click menu; "Clear read" dismisses every read one.</summary>
internal static class InboxPopover
{
    public static void Show(ShellHost host, FrameworkElement anchor, BellTabKind asked = BellTabKind.ForYou, string? scope = null)
    {
        var o = host.Overlay; var inbox = host.Inbox; var cu = host.CatchUp;
        host.InboxOpened();
        var tab = CatchUpRules.PanelTab(asked, cu.Tab);
        // asked for Catch up before the first count came: open on it once the count says the tab shows
        var waitingFor = asked == BellTabKind.CatchUp && tab == BellTabKind.ForYou && cu.Tab is null;
        if (tab == BellTabKind.CatchUp) cu.Load(scope);
        Microsoft.UI.Xaml.Media.Brush B(string k) => ThemeBrushes.Get(k, o);
        var body = new StackPanel();
        var card = new Border
        {
            Width = 360, Background = B("BgElevated"), BorderBrush = B("Border"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(12), Child = body,
        };
        AutomationProperties.SetAutomationId(body, "inbox-popover");
        AutomationProperties.SetName(body, "Notifications");
        OverlayHost.Layer? layer = null;
        void Draw()
        {
            body.Children.Clear();
            var tabs = cu.Shown;
            // (the load is queued: it may answer at once and redraw, which must not happen inside this draw)
            if (waitingFor && tabs) { waitingFor = false; tab = BellTabKind.CatchUp; body.DispatcherQueue.TryEnqueue(() => cu.Load(scope)); }
            if (!tabs) tab = BellTabKind.ForYou;   // Catch up turned off (or not there): back to today's panel
            var onCatchUp = tab == BellTabKind.CatchUp;
            var visible = AuditRules.Visible(inbox.Items, inbox.ShowRead);
            var readCount = AuditRules.ReadCount(inbox.Items);
            AutomationProperties.SetItemStatus(body, $"unread={inbox.Unread};items={inbox.Items.Count};shown={visible.Count};read={readCount};showRead={(inbox.ShowRead ? 1 : 0)};more={(inbox.NextBefore is null ? 0 : 1)};tabs={(tabs ? 1 : 0)};tab={(onCatchUp ? "catchup" : "foryou")}");
            var head = new Grid { Padding = new Thickness(12, 10, 12, 10), ColumnSpacing = 8 };
            head.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            head.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            head.Children.Add(Ui.Text("Notifications", 14, B("Text"), 600));
            var actions = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4 };
            Grid.SetColumn(actions, 1);
            head.Children.Add(actions);
            if (onCatchUp && cu.List is { } cl && CatchUpRules.Shown(cl) > 0)
            {
                var all = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 28, Padding = new Thickness(8, 0, 8, 0), CornerRadius = new CornerRadius(6) };
                var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4 };
                sp.Children.Add(new Icon("check-check", 14, B("Text2")));
                sp.Children.Add(Ui.Text(L10n.InboxMarkAllRead, 12.5, B("Text2"), 500));
                all.Content = sp;
                AutomationProperties.SetAutomationId(all, "catchup-mark-all");
                AutomationProperties.SetName(all, L10n.InboxMarkAllRead);
                // a notebook's list marks that notebook; the whole list marks everything
                all.Click += (_, _) => cu.MarkRead(cu.Scope ?? "all");
                actions.Children.Add(all);
            }
            else if (!onCatchUp && inbox.Unread > 0)
            {
                var all = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 28, Padding = new Thickness(8, 0, 8, 0), CornerRadius = new CornerRadius(6) };
                var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4 };
                sp.Children.Add(new Icon("check-check", 14, B("Text2")));
                sp.Children.Add(Ui.Text(L10n.InboxMarkAllRead, 12.5, B("Text2"), 500));
                all.Content = sp;
                AutomationProperties.SetAutomationId(all, "inbox-mark-all");
                AutomationProperties.SetName(all, L10n.InboxMarkAllRead);
                all.Click += (_, _) => inbox.MarkAll();
                actions.Children.Add(all);
            }
            if (!onCatchUp && inbox.Items.Any(n => n.IsRead))
            {
                var clear = new Button
                {
                    Style = Ui.Style("GhostButtonStyle"), Height = 28, Padding = new Thickness(8, 0, 8, 0), CornerRadius = new CornerRadius(6),
                    Content = Ui.Text(L10n.InboxClearRead, 12.5, B("Text2"), 500),
                };
                AutomationProperties.SetAutomationId(clear, "inbox-clear-read");
                AutomationProperties.SetName(clear, L10n.InboxClearRead);
                clear.Click += (_, _) => inbox.ClearRead();
                actions.Children.Add(clear);
            }
            body.Children.Add(head);
            body.Children.Add(Ui.HLine(B("Border")));
            if (tabs) body.Children.Add(Tabs(onCatchUp));
            if (onCatchUp) body.Children.Add(CatchUpPanel.Build(host, B, () => layer?.Close()));
            else if (!inbox.Loaded)
                body.Children.Add(Note(inbox.Error ?? "Loading…", inbox.Error is null ? B("TextMuted") : B("Danger"), "inbox-note"));
            else if (inbox.Items.Count == 0)
                body.Children.Add(Note("You’re all caught up. Mentions, replies and shares show up here.", B("TextMuted"), "inbox-empty"));
            else
            {
                var list = new StackPanel { Padding = new Thickness(4) };
                // read ones are hidden unless "Show read" is on; nothing unread left: the caught-up note, then the link
                if (visible.Count == 0)
                {
                    var caught = Note(L10n.InboxAllCaughtUp, B("TextMuted"), "inbox-caught-up");
                    caught.Margin = new Thickness(8, 12, 8, 4);
                    list.Children.Add(caught);
                }
                foreach (var n in visible) list.Children.Add(Row(n));
                if (inbox.NextBefore is not null)
                {
                    var more = new Button
                    {
                        Style = Ui.Style("GhostButtonStyle"), Height = 36, HorizontalAlignment = HorizontalAlignment.Stretch, CornerRadius = new CornerRadius(8), IsEnabled = !inbox.LoadingMore,
                        Content = Ui.Text(inbox.LoadingMore ? "Loading…" : "Load more", 12.5, B("Text2"), 500).With(t => t.HorizontalAlignment = HorizontalAlignment.Center),
                    };
                    AutomationProperties.SetAutomationId(more, "inbox-load-more");
                    AutomationProperties.SetName(more, "Load more");
                    more.Click += (_, _) => inbox.LoadMore();
                    list.Children.Add(more);
                }
                if (readCount > 0)
                {
                    var toggle = AuthParts.Link(B, inbox.ShowRead ? L10n.InboxHideRead : L10n.InboxShowRead(readCount), 12.5, "inbox-show-read", muted: true);
                    toggle.Margin = new Thickness(8, 6, 8, 6);
                    AutomationProperties.SetItemStatus(toggle, inbox.ShowRead ? "showing" : "hidden");
                    toggle.Click += (_, _) => inbox.ToggleShowRead();
                    list.Children.Add(toggle);
                }
                body.Children.Add(new ScrollViewer { MaxHeight = 440, Content = list, VerticalScrollBarVisibility = ScrollBarVisibility.Auto });
            }
        }
        // the web's <Tabs className="inbox-tabs">: padding 0 8, a 1 pt line under them; each tab 36 high, padding 0 12, 13 pt weight 500, muted (the active one in
        // the text colour over a 2 pt accent line); Catch up's count is the neutral badge (18 high, grey, never red)
        UIElement Tabs(bool onCatchUp)
        {
            var g = new Grid();
            var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4, Padding = new Thickness(8, 0, 8, 0) };
            AutomationProperties.SetAutomationId(row, "inbox-tabs");
            AutomationProperties.SetName(row, "Notification lists");
            row.Children.Add(TabButton("For you", null, !onCatchUp, "inbox-tab-foryou", () => { tab = BellTabKind.ForYou; Draw(); }));
            row.Children.Add(TabButton("Catch up", CatchUpRules.TabCount(cu.Tab), onCatchUp, "inbox-tab-catchup", () => { tab = BellTabKind.CatchUp; cu.Load(null); }));
            var line = Ui.HLine(B("Border"));
            line.VerticalAlignment = VerticalAlignment.Bottom;
            g.Children.Add(line);
            g.Children.Add(row);
            return g;
        }
        Button TabButton(string label, string? count, bool active, string id, Action pick)
        {
            var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6, VerticalAlignment = VerticalAlignment.Center };
            sp.Children.Add(Ui.Text(label, 13, active ? B("Text") : B("TextMuted"), 500).With(t => t.VerticalAlignment = VerticalAlignment.Center));
            if (count is not null)
                sp.Children.Add(new Border
                {
                    Height = 18, MinWidth = 18, Padding = new Thickness(6, 0, 6, 0), CornerRadius = new CornerRadius(9), Background = B("BgHover"), VerticalAlignment = VerticalAlignment.Center,
                    Child = Ui.Text(count, 11, B("Text2"), 600).With(t => { t.HorizontalAlignment = HorizontalAlignment.Center; t.VerticalAlignment = VerticalAlignment.Center; t.TextTrimming = TextTrimming.None; }),
                }.With(c => AutomationProperties.SetAutomationId(c, id + "-count")));
            var b = new Button
            {
                Style = Ui.Style("GhostButtonStyle"), Height = 36, Padding = new Thickness(12, 0, 12, 0), CornerRadius = new CornerRadius(0), Content = sp,
                BorderBrush = active ? B("Accent") : new Microsoft.UI.Xaml.Media.SolidColorBrush(Microsoft.UI.Colors.Transparent), BorderThickness = new Thickness(0, 0, 0, 2),
            };
            AutomationProperties.SetAutomationId(b, id);
            AutomationProperties.SetName(b, count is null ? label : label + ", " + count);
            AutomationProperties.SetItemStatus(b, (active ? "selected" : "") + (count is null ? "" : ";count=" + count));
            b.Click += (_, _) => { if (!active) pick(); };
            return b;
        }
        TextBlock Note(string text, Microsoft.UI.Xaml.Media.Brush fg, string id) => Ui.Text(text, 12.5, fg).With(t =>
        {
            t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; t.Margin = new Thickness(12, 16, 12, 16);
            AutomationProperties.SetAutomationId(t, id); AutomationProperties.SetName(t, text);
        });
        UIElement Row(InboxItem n)
        {
            var g = new Grid { ColumnSpacing = 10, Padding = new Thickness(8, 8, 60, 8) };
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            UIElement avatar = n.ActorName is { } who
                ? Ui.Avatar(AccountRules.Initials(who, ""), 28, n.ActorColor is { Length: 7 } c && c[0] == '#' ? c : "#6366f1")
                : new Border { Width = 28, Height = 28, CornerRadius = new CornerRadius(14), Background = B("BgSubtle"), Child = new Icon(AuditRules.InboxIcon(n.Kind), 15, B("Text2")) { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center } };
            ((FrameworkElement)avatar).VerticalAlignment = VerticalAlignment.Top;
            g.Children.Add(avatar);
            var col = new StackPanel { Spacing = 2 };
            col.Children.Add(Ui.Text(n.Title, 13, B("Text"), n.IsRead ? 400 : 600).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; }));
            if (n.Body.Length > 0) col.Children.Add(Ui.Text(n.Body, 12, B("TextMuted")));
            col.Children.Add(Ui.Text(AuditRules.Ago(n.CreatedAt, DateTimeOffset.UtcNow), 12, B("TextMuted")));
            Grid.SetColumn(col, 1);
            g.Children.Add(col);
            Border? dot = null;
            if (!n.IsRead)
            {
                dot = new Border { Width = 8, Height = 8, CornerRadius = new CornerRadius(4), Background = B("Accent"), VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(0, 6, 0, 0) };
                Grid.SetColumn(dot, 2);
                g.Children.Add(dot);
            }
            var b = new Button
            {
                Style = Ui.Style("GhostButtonStyle"), Padding = new Thickness(0), CornerRadius = new CornerRadius(8), HorizontalAlignment = HorizontalAlignment.Stretch,
                HorizontalContentAlignment = HorizontalAlignment.Stretch, Content = g,
            };
            AutomationProperties.SetAutomationId(b, "inbox-item-" + n.Id);
            AutomationProperties.SetName(b, n.Title);
            AutomationProperties.SetItemStatus(b, n.IsRead ? "read" : "unread");
            b.Click += (_, _) =>
            {
                inbox.MarkRead(n.Id);
                layer?.Close();
                // a notification from another workspace switches to it first
                if (n.WorkspaceId is { Length: > 0 } nw && nw != host.Source.CurrentWorkspaceId && host.Source.Workspaces.Any(w => w.Id == nw)) host.Source.SelectWorkspace(nw);
                if (n.RequestId is { } req) AccessRequestDialogs.Show(host, req);
                else if (n.TaskId is { } t) host.OpenTask(t); else if (n.PageId is { } p) host.OpenPage(p);
            };
            // × (unread only): marks just this one read; trash: dismisses it. Both show on hover or keyboard focus, where the dot sits.
            var buttons = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(0, 4, 4, 0) };
            var trash = CatchUpPanel.HoverButton("trash", L10n.InboxDismiss, "inbox-dismiss-" + n.Id, B);
            trash.Click += (_, _) => inbox.Dismiss(n.Id);
            Button? x = null;
            if (dot is not null)
            {
                x = CatchUpPanel.HoverButton("x", L10n.InboxMarkRead, "inbox-read-" + n.Id, B);
                x.Click += (_, _) => inbox.MarkRead(n.Id);
                x.GotFocus += (_, _) => dot.Opacity = 0;
                x.LostFocus += (_, _) => dot.Opacity = 1;
                buttons.Children.Add(x);
            }
            buttons.Children.Add(trash);
            var menu = new MenuFlyout();
            if (!n.IsRead)
            {
                var read = new MenuFlyoutItem { Text = L10n.InboxMarkRead };
                read.Click += (_, _) => inbox.MarkRead(n.Id);
                menu.Items.Add(read);
            }
            var dis = new MenuFlyoutItem { Text = L10n.InboxDismiss };
            dis.Click += (_, _) => inbox.Dismiss(n.Id);
            menu.Items.Add(dis);
            b.ContextFlyout = menu;
            var row = new Grid();
            row.Children.Add(b);
            row.Children.Add(buttons);
            // the trash button follows the pointer too; the dot gives way to the × only when there is one
            row.PointerEntered += (_, _) => { trash.Opacity = 1; if (dot is not null) dot.Opacity = 0; };
            row.PointerExited += (_, _) =>
            {
                if (trash.FocusState == FocusState.Unfocused) trash.Opacity = 0;
                if (dot is not null && x!.FocusState == FocusState.Unfocused) dot.Opacity = 1;
            };
            if (x is not null) CatchUpPanel.ShowOnHover(row, x);
            return row;
        }
        Action redraw = Draw;
        inbox.Changed += redraw;
        cu.Changed += redraw;
        Draw();
        var tl = anchor.TransformToVisual(null).TransformPoint(new global::Windows.Foundation.Point(0, 0));
        var hh = o.XamlRoot.Size.Height;
        var y = Math.Max(8, Math.Min(tl.Y - 200, hh - 480));
        layer = o.Show(card, HorizontalAlignment.Left, VerticalAlignment.Top, new Thickness(tl.X + anchor.ActualWidth + 6, y, 0, 0), dim: false, closed: () => { inbox.Changed -= redraw; cu.Changed -= redraw; });
        inbox.Refresh(list: true);
        _ = cu.RefreshCount();
    }
}
