using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

/// <summary>Catch up as the shell holds it (the web's catchup.ts store): the tab's last count, the list on screen, its notebook filter, the follow levels.
/// Calls go through the source, off the UI thread; this class lives on the UI thread. Nothing here feeds the bell's badge or the taskbar badge.</summary>
internal sealed class CatchUpState
{
    private readonly INotesSource _source;
    private int _gen;

    /// <summary>The last count (null: never answered). <see cref="CatchUpRules.ShowTab"/> decides the tab, the toast's Catch up part and the seen rule.</summary>
    public CatchUpTab? Tab { get; private set; }
    public CatchUpList? List { get; private set; }
    /// <summary>"Catch up on this notebook": the notebook the list is filtered to.</summary>
    public string? Scope { get; private set; }
    public bool Loading { get; private set; }
    public bool LoadingMore { get; private set; }
    public string? Error { get; private set; }
    public FollowList? Follow { get; private set; }
    /// <summary>Rows whose edits line was opened: the page id and the line ("edited 4 paragraphs: …"; null while it loads).</summary>
    public Dictionary<string, string?> Edits { get; } = new();
    public event Action? Changed;

    public CatchUpState(INotesSource source) => _source = source;

    public bool Shown => CatchUpRules.ShowTab(Tab);

    /// <summary>Ask the count again (on sign-in, activation, every 5 minutes, opening the panel); also loads the follow levels the first time the server has Catch up.</summary>
    public async Task RefreshCount()
    {
        try
        {
            var c = await _source.CatchUpCount();
            if (c is null) return;   // offline: keep the last one
            Tab = c;
            if (!CatchUpRules.ShowTab(c)) { List = null; Scope = null; Edits.Clear(); }
            Changed?.Invoke();
            if (c.Supported && Follow is null) await LoadFollow();
        }
        catch (Exception) { }
    }

    /// <summary>The list (the first page), all of it or one notebook's.</summary>
    public async void Load(string? scope)
    {
        var gen = ++_gen;
        if (scope != Scope) List = null;
        Scope = scope; Loading = true; Changed?.Invoke();
        try
        {
            var r = await _source.CatchUpFeed(null, scope);
            if (gen != _gen) return;
            Loading = false;
            if (r is { Ok: true, Value: { } l })
            {
                Error = null;
                if (!l.Supported || !l.Enabled) { Tab = (Tab ?? CatchUpTab.Unsupported) with { Supported = l.Supported, Enabled = false, Pages = 0 }; List = null; }
                else
                {
                    List = l;
                    // the list is fresher than the count: the tab's number follows it (the whole list only)
                    if (scope is null && !l.Offline && Tab is { } t) Tab = t with { Pages = l.TotalPages };
                }
            }
            else Error = r.Error;
        }
        catch (Exception) { Loading = false; }
        Changed?.Invoke();
    }

    /// <summary>"+N more pages".</summary>
    public async void LoadMore()
    {
        if (List is not { NextCursor: { } cursor } || LoadingMore) return;
        LoadingMore = true; Changed?.Invoke();
        var gen = _gen;
        try
        {
            var r = await _source.CatchUpFeed(cursor, Scope);
            if (gen != _gen) return;
            if (r is { Ok: true, Value: { } more } && List is { } l) List = CatchUpRules.Append(l, more);
        }
        catch (Exception) { }
        LoadingMore = false;
        Changed?.Invoke();
    }

    /// <summary>Mark read: "all", a notebook id or a page id, up to the list's GeneratedAt; the rows go at once, then the count is asked again.</summary>
    public async void MarkRead(string scope)
    {
        if (List is not { } l) return;
        var upTo = l.GeneratedAt;
        var before = CatchUpRules.Shown(l);
        List = CatchUpRules.Without(l, scope);
        if (Tab is { } t) Tab = t with { Pages = (uint)Math.Max(0, (int)t.Pages - (before - CatchUpRules.Shown(List))) };
        Changed?.Invoke();
        try { await _source.CatchUpMarkRead(scope, upTo); } catch (Exception) { }
        await RefreshCount();
    }

    /// <summary>The page was on screen for 3 s: tell the server, and take its row out of the list on screen.</summary>
    public void Seen(string pageId)
    {
        _ = _source.CatchUpPageSeen(pageId);
        if (List is { } l && l.Groups.Any(g => g.Pages.Any(p => p.PageId == pageId)))
        {
            List = CatchUpRules.Without(l, pageId);
            if (Tab is { } t && t.Pages > 0) Tab = t with { Pages = t.Pages - 1 };
            Changed?.Invoke();
        }
    }

    /// <summary>Open (or close again) a row's edits line.</summary>
    public async void ToggleEdits(string pageId)
    {
        if (Edits.Remove(pageId)) { Changed?.Invoke(); return; }
        Edits[pageId] = null; Changed?.Invoke();
        var r = await _source.CatchUpPageEdits(pageId);
        if (!Edits.ContainsKey(pageId)) return;
        Edits[pageId] = r.Ok ? r.Value : r.Error;
        Changed?.Invoke();
    }

    public async Task LoadFollow()
    {
        try
        {
            var f = await _source.FollowLevels();
            if (f is null) return;
            Follow = f;
            Changed?.Invoke();
        }
        catch (Exception) { }
    }

    /// <summary>Set a notebook's level (Follow ▸, Settings); null when done, else a sentence.</summary>
    public async Task<string?> SetLevel(string id, FollowLevelKind level)
    {
        var r = await _source.SetFollowLevel(id, level);
        if (!r.Ok) return r.Error;
        if (Follow is { } f) Follow = CatchUpRules.WithLevel(f, id, r.Value?.Level ?? level);
        Changed?.Invoke();
        _ = RefreshCount();
        return null;
    }

    /// <summary>The settings changed (Catch up on/off, the summary): the tab follows at once.</summary>
    public void SettingsChanged(CatchUpPrefs p)
    {
        if (Tab is { } t) Tab = t with { Supported = p.Supported, Enabled = p.CatchUp, Toast = p.CatchUp && p.Toast };
        if (!p.CatchUp) { List = null; Scope = null; }
        Changed?.Invoke();
        _ = RefreshCount();
    }
}

/// <summary>The bell panel's Catch up tab (the web's CatchUpList.tsx and inbox.css): notebook groups in small caps with "Mark notebook read" on hover,
/// then page rows (title, "who · 2 h ago", the counts line, a grey one-line snippet) with × on hover; "+N more pages"; the empty and offline lines.</summary>
internal static class CatchUpPanel
{
    public static UIElement Build(ShellHost host, Func<string, Brush> B, Action close)
    {
        var cu = host.CatchUp;
        var list = new StackPanel { Padding = new Thickness(4) };
        AutomationProperties.SetAutomationId(list, "catchup-list");
        AutomationProperties.SetName(list, "Catch up");
        var l = cu.List;
        AutomationProperties.SetItemStatus(list, $"pages={(l is null ? 0 : CatchUpRules.Shown(l))};offline={(l?.Offline == true ? 1 : 0)};scope={cu.Scope ?? ""}");
        if (l?.Offline == true) list.Children.Add(Note(CatchUpRules.OfflineNote, B("TextMuted"), "catchup-offline", new Thickness(8, 8, 8, 2)));
        if (cu.Scope is { } scope)
        {
            var name = l?.Groups.FirstOrDefault(g => g.NotebookId == scope)?.Title ?? cu.Follow?.Items.FirstOrDefault(i => i.Id == scope)?.Name ?? "";
            var row = new Grid { Padding = new Thickness(8, 6, 8, 0) };
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            row.Children.Add(Ui.Text(name, 12.5, B("TextMuted")).With(t => t.VerticalAlignment = VerticalAlignment.Center));
            var all = new HyperlinkButton { Content = Ui.Text("Show all", 12.5, B("Accent"), 500), Padding = new Thickness(0), MinHeight = 0 };
            AutomationProperties.SetAutomationId(all, "catchup-show-all");
            AutomationProperties.SetName(all, "Show all");
            all.Click += (_, _) => cu.Load(null);
            Grid.SetColumn(all, 1);
            row.Children.Add(all);
            list.Children.Add(row);
        }
        if (l is null)
        {
            list.Children.Add(cu.Error is { } err && !cu.Loading
                ? Note(err, B("TextMuted"), "catchup-error", new Thickness(8, 12, 8, 12))
                : Note(CatchUpRules.Loading, B("TextMuted"), "catchup-loading", new Thickness(8, 12, 8, 12)));
        }
        else if (l.Groups.Count == 0)
        {
            if (!cu.Loading) list.Children.Add(Note(CatchUpRules.Empty, B("TextMuted"), "catchup-empty", new Thickness(8, 12, 8, 12)));
        }
        else
        {
            var first = true;
            foreach (var g in l.Groups)
            {
                var group = Group(host, B, close, g);
                if (!first) group.Margin = new Thickness(0, 6, 0, 0);
                first = false;
                list.Children.Add(group);
            }
            if (CatchUpRules.More(l) is { } moreText)
            {
                var more = new Button
                {
                    Style = Ui.Style("GhostButtonStyle"), Height = 32, HorizontalAlignment = HorizontalAlignment.Stretch, CornerRadius = new CornerRadius(8), Margin = new Thickness(0, 4, 0, 0), IsEnabled = !cu.LoadingMore,
                    Content = Ui.Text(cu.LoadingMore ? CatchUpRules.Loading : moreText, 12.5, B("Text2"), 500).With(t => t.HorizontalAlignment = HorizontalAlignment.Center),
                };
                AutomationProperties.SetAutomationId(more, "catchup-more");
                AutomationProperties.SetName(more, moreText);
                more.Click += (_, _) => cu.LoadMore();
                list.Children.Add(more);
            }
        }
        return new ScrollViewer { MaxHeight = 440, Content = list, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
    }

    private static TextBlock Note(string text, Brush fg, string id, Thickness margin) => Ui.Text(text, 12.5, fg).With(t =>
    {
        t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; t.Margin = margin;
        AutomationProperties.SetAutomationId(t, id); AutomationProperties.SetName(t, text);
    });

    /// <summary>A small hover-only button (the web's .catchup-x: 26×26, hidden until the row or header is hovered or it has keyboard focus).</summary>
    internal static Button HoverButton(string icon, string name, string id, Func<string, Brush> B)
    {
        var b = new Button
        {
            Style = Ui.Style("GhostButtonStyle"), Width = 26, Height = 26, Padding = new Thickness(0), CornerRadius = new CornerRadius(6), Opacity = 0,
            Content = new Icon(icon, 14, B("TextMuted")) { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center },
        };
        ToolTipService.SetToolTip(b, name);
        AutomationProperties.SetAutomationId(b, id);
        AutomationProperties.SetName(b, name);
        b.GotFocus += (_, _) => b.Opacity = 1;
        b.LostFocus += (_, _) => b.Opacity = 0;
        return b;
    }

    internal static void ShowOnHover(FrameworkElement area, Button b, Action<bool>? hover = null)
    {
        area.PointerEntered += (_, _) => { b.Opacity = 1; hover?.Invoke(true); };
        area.PointerExited += (_, _) => { if (b.FocusState == FocusState.Unfocused) b.Opacity = 0; hover?.Invoke(false); };
    }

    private static StackPanel Group(ShellHost host, Func<string, Brush> B, Action close, CatchUpGroupInfo g)
    {
        var cu = host.CatchUp;
        var sp = new StackPanel();
        AutomationProperties.SetAutomationId(sp, "catchup-group-" + (g.NotebookId ?? "shared"));
        AutomationProperties.SetName(sp, g.Title);
        var head = new Grid { MinHeight = 26, Padding = new Thickness(8, 4, 4, 0), Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent) };
        head.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        head.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        head.Children.Add(Ui.Text(g.Title.ToUpperInvariant(), 11, B("TextMuted"), 600, tracking: 0.04).With(t => t.VerticalAlignment = VerticalAlignment.Center));
        if (g.NotebookId is { } nb)
        {
            var read = HoverButton("check-check", "Mark notebook read", "catchup-nb-read-" + nb, B);
            read.Click += (_, _) => cu.MarkRead(nb);
            Grid.SetColumn(read, 1);
            head.Children.Add(read);
            ShowOnHover(head, read);
            head.RightTapped += (_, e) =>
            {
                e.Handled = true;
                PopupMenu.Show(host.Overlay, new[] { new MenuEntry("Mark notebook read", "check-check", () => cu.MarkRead(nb), Id: "menu-catchup-nb-read") }, null,
                    at: e.GetPosition(null), id: "menu-catchup-group", width: 220);
            };
        }
        sp.Children.Add(head);
        foreach (var p in g.Pages) sp.Children.Add(Row(host, B, close, p));
        return sp;
    }

    private static Grid Row(ShellHost host, Func<string, Brush> B, Action close, CatchUpRow p)
    {
        var cu = host.CatchUp;
        var col = new StackPanel { Spacing = 2 };
        var title = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4 };
        if (p.Locked) title.Children.Add(new Icon("lock", 12, B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center });
        title.Children.Add(Ui.Text(p.Title, 13, B("Text"), 600));
        col.Children.Add(title);
        var by = CatchUpRules.Byline(p.Who, CatchUpRules.Ago(p.LatestAt, DateTimeOffset.UtcNow));
        if (by.Length > 0) col.Children.Add(Ui.Text(by, 12.5, B("TextMuted")));
        if (p.Summary.Length > 0) col.Children.Add(Ui.Text(p.Summary, 12.5, B("Text2")).With(t => AutomationProperties.SetAutomationId(t, "catchup-counts-" + p.PageId)));
        if (cu.Edits.TryGetValue(p.PageId, out var edits))
            col.Children.Add(Ui.Text(edits ?? CatchUpRules.Loading, 12, B("Text2")).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; AutomationProperties.SetAutomationId(t, "catchup-edits-" + p.PageId); }));
        if (p.Snippet is { Length: > 0 } snip) col.Children.Add(Ui.Text(snip, 12, B("TextMuted")).With(t => { t.TextWrapping = TextWrapping.NoWrap; t.TextTrimming = TextTrimming.CharacterEllipsis; t.MaxLines = 1; }));
        var open = new Button
        {
            Style = Ui.Style("GhostButtonStyle"), Padding = new Thickness(8, 8, 32, 8), CornerRadius = new CornerRadius(8), HorizontalAlignment = HorizontalAlignment.Stretch,
            HorizontalContentAlignment = HorizontalAlignment.Stretch, Content = col,
        };
        AutomationProperties.SetAutomationId(open, "catchup-row-" + p.PageId);
        AutomationProperties.SetName(open, p.Title);
        AutomationProperties.SetHelpText(open, by + (p.Summary.Length > 0 ? ". " + p.Summary : ""));
        open.Click += (_, _) => { close(); host.OpenPage(p.PageId); };
        var x = HoverButton("x", "Mark read", "catchup-read-" + p.PageId, B);
        x.HorizontalAlignment = HorizontalAlignment.Right; x.VerticalAlignment = VerticalAlignment.Top; x.Margin = new Thickness(0, 6, 6, 0);
        x.Click += (_, _) => cu.MarkRead(p.PageId);
        var row = new Grid();
        row.Children.Add(open);
        row.Children.Add(x);
        ShowOnHover(row, x);
        // right-click: the same as the row's hover actions, plus the edits line when someone edited (the web's click on the counts line)
        row.RightTapped += (_, e) =>
        {
            e.Handled = true;
            var items = new List<MenuEntry> { new("Open", "file-text", () => { close(); host.OpenPage(p.PageId); }, Id: "menu-catchup-open") };
            if (CatchUpRules.CanExpandEdits(p)) items.Add(new(cu.Edits.ContainsKey(p.PageId) ? "Hide edits" : "Show edits", "pencil", () => cu.ToggleEdits(p.PageId), Id: "menu-catchup-edits"));
            items.Add(new("Mark read", "check", () => cu.MarkRead(p.PageId), Id: "menu-catchup-read"));
            PopupMenu.Show(host.Overlay, items, null, at: e.GetPosition(null), id: "menu-catchup-row", width: 220);
        };
        return row;
    }
}
