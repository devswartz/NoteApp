using System.Text.Json;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

/// <summary>Settings → About → Third-party notices: the packages the app ships with (Assets/third-party-notices.json, written at build time by
/// scripts/notices.mjs: the core's crates and the app's NuGet packages). A filter, a count and one row per package (name, "version · licence");
/// a row's body (author, link, licence text) is built the first time it is opened, so ~160 packages with long texts stay cheap.</summary>
internal sealed class ThirdPartyNotices : ThemedControl
{
    internal sealed record Package(string Name, string Version, string Licence, string? Author, string? Url, int? Text);
    internal sealed record Notices(IReadOnlyList<Package> Packages, IReadOnlyList<string> Texts);

    /// <summary>Read once per run, off the UI thread; null when the file is missing or unreadable.</summary>
    private static Task<Notices?>? _load;
    private readonly HashSet<int> _open = new();
    private string _filter = "";

    public static string FilePath => Path.Combine(AppContext.BaseDirectory, "Assets", "third-party-notices.json");

    public ThirdPartyNotices()
    {
        AutomationProperties.SetAutomationId(this, "settings-third-party-list");
    }

    private static Notices? Read()
    {
        try { return File.Exists(FilePath) ? Parse(File.ReadAllText(FilePath)) : null; }
        catch (Exception) { return null; }
    }

    /// <summary>The notices format (scripts/notices.mjs): { format: 1, packages: [{ name, version, licence, author?, url?, text?, source }], texts: [string] }.</summary>
    internal static Notices? Parse(string json)
    {
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;
        if (!root.TryGetProperty("packages", out var pkgs) || pkgs.ValueKind != JsonValueKind.Array) return null;
        var texts = new List<string>();
        if (root.TryGetProperty("texts", out var ts) && ts.ValueKind == JsonValueKind.Array)
            foreach (var t in ts.EnumerateArray()) texts.Add(t.ValueKind == JsonValueKind.String ? t.GetString() ?? "" : "");
        string? Str(JsonElement e, string k) => e.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(v.GetString()) ? v.GetString() : null;
        var list = new List<Package>();
        foreach (var p in pkgs.EnumerateArray())
        {
            if (p.ValueKind != JsonValueKind.Object) continue;
            int? text = p.TryGetProperty("text", out var tv) && tv.ValueKind == JsonValueKind.Number && tv.TryGetInt32(out var i) && i >= 0 && i < texts.Count ? i : null;
            list.Add(new Package(Str(p, "name") ?? "?", Str(p, "version") ?? "", Str(p, "licence") ?? "", Str(p, "author"), Str(p, "url"), text));
        }
        return new Notices(list, texts);
    }

    protected override UIElement Build()
    {
        var load = _load ??= Task.Run(Read);
        if (!load.IsCompleted)
        {
            var queue = DispatcherQueue;
            load.ContinueWith(_ => queue.TryEnqueue(Rebuild), TaskScheduler.Default);
            return Muted(L10n.AboutThirdPartyLoading, "settings-third-party-loading");
        }
        var notices = load.Result;
        if (notices is null) return Muted(L10n.AboutThirdPartyUnavailable, "settings-third-party-unavailable");

        var sp = new StackPanel { Spacing = 10 };
        var filter = new TextBox { Text = _filter, PlaceholderText = L10n.AboutThirdPartyFilter, Height = 36, FontSize = 14, Padding = new Thickness(10, 7, 10, 7), CornerRadius = new CornerRadius(8) };
        AutomationProperties.SetAutomationId(filter, "settings-third-party-filter");
        AutomationProperties.SetName(filter, L10n.AboutThirdPartyFilter);
        sp.Children.Add(filter);
        var count = Ui.Text("", 12.5, B("TextMuted"));
        AutomationProperties.SetAutomationId(count, "settings-third-party-count");
        sp.Children.Add(count);

        var list = new StackPanel();
        var rows = new List<(Package Pkg, FrameworkElement Row)>();
        for (var i = 0; i < notices.Packages.Count; i++)
        {
            var row = Row(notices, i);
            rows.Add((notices.Packages[i], row));
            list.Children.Add(row);
        }
        var frame = new Border { BorderBrush = B("Border"), BorderThickness = new Thickness(0, 1, 0, 0), Child = list };
        sp.Children.Add(frame);

        void Apply()
        {
            var q = _filter.Trim();
            var shown = 0;
            foreach (var (pkg, row) in rows)
            {
                var on = q.Length == 0 || pkg.Name.Contains(q, StringComparison.OrdinalIgnoreCase) || pkg.Licence.Contains(q, StringComparison.OrdinalIgnoreCase)
                    || (pkg.Author?.Contains(q, StringComparison.OrdinalIgnoreCase) ?? false);
                row.Visibility = on ? Visibility.Visible : Visibility.Collapsed;
                if (on) shown++;
            }
            count.Text = L10n.AboutThirdPartyCount(shown);
            AutomationProperties.SetName(count, count.Text);
        }
        filter.TextChanged += (_, _) => { _filter = filter.Text; Apply(); };
        Apply();
        return sp;
    }

    private TextBlock Muted(string s, string id) => Ui.Text(s, 13, B("TextMuted"), lineHeight: 18).With(t =>
    {
        t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None;
        AutomationProperties.SetAutomationId(t, id);
    });

    /// <summary>One package: a header button (chevron, name, "version · licence") over a body that is built on first open.</summary>
    private FrameworkElement Row(Notices notices, int index)
    {
        var pkg = notices.Packages[index];
        var meta = string.Join(" · ", new[] { pkg.Version, pkg.Licence }.Where(s => s.Length > 0));
        var head = new Grid { ColumnSpacing = 8 };
        head.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(14) });
        head.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        head.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        var chevron = new Icon(_open.Contains(index) ? "chevron-down" : "chevron-right", 14, B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center };
        head.Children.Add(chevron);
        head.Children.Add(Ui.Text(pkg.Name, 13.5, B("Text"), 600).With(t => Grid.SetColumn(t, 1)));
        head.Children.Add(Ui.Text(meta, 12.5, B("TextMuted")).With(t => Grid.SetColumn(t, 2)));
        var button = new Button
        {
            Style = Ui.Style("GhostButtonStyle"), MinHeight = 34, Padding = new Thickness(6, 6, 10, 6), CornerRadius = new CornerRadius(7), HorizontalAlignment = HorizontalAlignment.Stretch,
            HorizontalContentAlignment = HorizontalAlignment.Stretch, Content = head,
        };
        AutomationProperties.SetAutomationId(button, "settings-third-party-" + pkg.Name);
        AutomationProperties.SetName(button, pkg.Name + ", " + meta);

        var body = new Border { Padding = new Thickness(28, 2, 6, 12), Visibility = Visibility.Collapsed };
        void Show(bool open)
        {
            if (open && body.Child is null) body.Child = Body(notices, pkg);
            body.Visibility = open ? Visibility.Visible : Visibility.Collapsed;
            chevron.Kind = open ? "chevron-down" : "chevron-right";
            AutomationProperties.SetItemStatus(button, open ? "expanded" : "collapsed");
        }
        button.Click += (_, _) =>
        {
            var open = !_open.Contains(index);
            if (open) _open.Add(index); else _open.Remove(index);
            Show(open);
        };
        if (_open.Contains(index)) Show(true);

        var row = new StackPanel { BorderBrush = B("Border"), BorderThickness = new Thickness(0, 0, 0, 1), Padding = new Thickness(0, 2, 0, 2) };
        row.Children.Add(button);
        row.Children.Add(body);
        return row;
    }

    private UIElement Body(Notices notices, Package pkg)
    {
        var sp = new StackPanel { Spacing = 8 };
        if (pkg.Author is { } author)
            sp.Children.Add(Ui.Text(L10n.AboutThirdPartyBy(author), 13, B("TextMuted")).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; }));
        if (pkg.Url is { } url && Uri.TryCreate(url, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps)
        {
            var link = AuthParts.Link(B, url, 13, "settings-third-party-url-" + pkg.Name);
            link.Click += async (_, _) => { try { await global::Windows.System.Launcher.LaunchUriAsync(uri); } catch (Exception) { } };
            sp.Children.Add(link);
        }
        if (pkg.Text is { } i)
        {
            var text = new TextBlock
            {
                Text = notices.Texts[i], FontFamily = Ui.Mono, FontSize = 11.5, LineHeight = 17, Foreground = B("Text2"),
                TextWrapping = TextWrapping.Wrap, IsTextSelectionEnabled = true,
            };
            AutomationProperties.SetAutomationId(text, "settings-third-party-text-" + pkg.Name);
            sp.Children.Add(new Border
            {
                Background = B("BgSubtle"), BorderBrush = B("Border"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(8),
                Child = new ScrollViewer { MaxHeight = 320, Padding = new Thickness(12, 10, 12, 10), Content = text, VerticalScrollBarVisibility = ScrollBarVisibility.Auto },
            });
        }
        else sp.Children.Add(Muted(L10n.AboutThirdPartyNoText(pkg.Licence), "settings-third-party-notext-" + pkg.Name));
        return sp;
    }
}
