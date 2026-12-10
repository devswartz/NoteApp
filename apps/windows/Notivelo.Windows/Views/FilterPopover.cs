using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

/// <summary>What a filter popover shows and changes (the web's KindMenu props).</summary>
internal sealed class FilterPopoverSpec
{
    public required string Id { get; init; }
    public required IReadOnlyList<PopOption> Options { get; init; }
    /// <summary>The ticked values now.</summary>
    public required Func<IReadOnlyCollection<string>> Get { get; init; }
    /// <summary>Replace the ticked values; the caller saves and redraws the list.</summary>
    public required Action<IReadOnlyList<string>> Set { get; init; }
    /// <summary>Whether a ticked parent covers the rows under it (Team: only with Include subteams on); null: it does.</summary>
    public Func<bool>? CoverParents { get; init; }
    /// <summary>"Include subteams": shown when this says true.</summary>
    public Func<bool>? SubteamsOffered { get; init; }
    public Func<bool>? Subteams { get; init; }
    public Action<bool>? SetSubteams { get; init; }
    /// <summary>"Is not" (the web's Is / Is not switch); leave both null for a filter that has none.</summary>
    public Func<bool>? Not { get; init; }
    public Action<bool>? SetNot { get; init; }
}

/// <summary>The popover of the Tasks ribbon's multi-pick filters (Assignee, Tags, Team, Priority), as the web's <c>.fp</c>: it stays open while you tick, says how many are ticked
/// with Select all and Clear, and offers Include subteams once a ticked team has subteams. Drawn on the overlay like <see cref="PopupMenu"/>.</summary>
internal static class FilterPopover
{
    private static OverlayHost.Layer? _open;

    /// <summary>Close the one that is open (a filter was cleared elsewhere, or another menu opens).</summary>
    public static void Close() { var l = _open; _open = null; l?.Close(); }

    /// <summary>Where the popover goes: under the anchor. Taken before any wait, because the ribbon is drawn again when a filter changes and the anchor may be gone by then.</summary>
    public static (double X, double Bottom) Where(FrameworkElement anchor)
    {
        try { var p = anchor.TransformToVisual(null).TransformPoint(new global::Windows.Foundation.Point(0, 0)); return (p.X, p.Y + anchor.ActualHeight); }
        catch (Exception) { return (8, 90); }
    }

    public static void Show(OverlayHost host, FrameworkElement anchor, FilterPopoverSpec spec, (double X, double Bottom)? where = null)
    {
        Close();
        Brush B(string k) => ThemeBrushes.Get(k, host);
        var root = new StackPanel { Spacing = 8 };
        AutomationProperties.SetAutomationId(root, spec.Id);
        AutomationProperties.SetName(root, spec.Id);
        var count = Ui.Text("", 12.5, B("TextMuted"));
        count.VerticalAlignment = VerticalAlignment.Center;
        AutomationProperties.SetAutomationId(count, spec.Id + "-count");
        Button Link(string text, string id)
        {
            var b = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 24, Padding = new Thickness(6, 0, 6, 0), CornerRadius = new CornerRadius(5), Content = Ui.Text(text, 12, B("Accent"), 600) };
            AutomationProperties.SetAutomationId(b, id); AutomationProperties.SetName(b, text);
            return b;
        }
        var all = Link("Select all", spec.Id + "-all");
        var clear = Link("Clear", spec.Id + "-clear");
        var bulk = new Grid { Margin = new Thickness(4, 0, 0, 0), MinHeight = 24 };
        bulk.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        bulk.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        bulk.Children.Add(count);
        var links = new StackPanel { Orientation = Orientation.Horizontal };
        links.Children.Add(all); links.Children.Add(clear);
        Grid.SetColumn(links, 1);
        bulk.Children.Add(links);
        var query = ""; Action? refreshNow = null;
        Button? isBtn = null, notBtn = null;
        if (spec.Not is not null && spec.SetNot is not null)
        {
            Button Seg(string text, string id)
            {
                var b = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 26, Padding = new Thickness(0), CornerRadius = new CornerRadius(13), HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Center, Content = Ui.Text(text, 13, B("TextMuted"), 500) };
                AutomationProperties.SetAutomationId(b, id); AutomationProperties.SetName(b, text);
                return b;
            }
            isBtn = Seg("Is", spec.Id + "-is"); notBtn = Seg("Is not", spec.Id + "-isnot");
            Grid.SetColumn(notBtn, 1);
            var mode = new Grid { Padding = new Thickness(2), ColumnSpacing = 2, Background = B("BgHover"), CornerRadius = new CornerRadius(15) };
            mode.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            mode.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            mode.Children.Add(isBtn); mode.Children.Add(notBtn);
            AutomationProperties.SetAutomationId(mode, spec.Id + "-mode"); AutomationProperties.SetName(mode, "Match");
            root.Children.Add(mode);
            isBtn.Click += (_, _) => { spec.SetNot(false); refreshNow?.Invoke(); };
            notBtn.Click += (_, _) => { spec.SetNot(true); refreshNow?.Invoke(); };
        }
        if (FilterPopoverRules.OffersSearch(spec.Options))
        {
            var box = new TextBox { PlaceholderText = "Search…", Height = 30, FontSize = 13, Padding = new Thickness(10, 4, 10, 4), CornerRadius = new CornerRadius(8) };
            AutomationProperties.SetAutomationId(box, spec.Id + "-search"); AutomationProperties.SetName(box, "Search options");
            box.TextChanged += (_, _) => { query = box.Text; refreshNow?.Invoke(); };
            root.Children.Add(box);
            box.Loaded += (_, _) => box.Focus(FocusState.Programmatic);
        }
        root.Children.Add(bulk);
        var list = new StackPanel();
        // arrow keys walk the rows (Tab still reaches the buttons above): Down from the search box goes to the first row, Up from the first row to the search box
        root.AddHandler(UIElement.KeyDownEvent, new Microsoft.UI.Xaml.Input.KeyEventHandler((_, e) =>
        {
            var name = e.Key switch { global::Windows.System.VirtualKey.Down => "Down", global::Windows.System.VirtualKey.Up => "Up", global::Windows.System.VirtualKey.Home => "Home", global::Windows.System.VirtualKey.End => "End", _ => "" };
            if (name.Length == 0 || e.OriginalSource is TextBox && name is "Home" or "End") return;
            var rows = list.Children.OfType<Button>().ToList();
            var cur = Microsoft.UI.Xaml.Input.FocusManager.GetFocusedElement(host.XamlRoot) is Button fb ? rows.IndexOf(fb) : -1;
            if (cur < 0 && name == "Up") return;   // Up from the search box or the buttons above does nothing
            var to = FilterPopoverRules.Step(rows.Count, cur, name);
            if (to < 0)
            {
                if (name == "Up" && cur == 0 && root.Children.OfType<TextBox>().FirstOrDefault() is { } sb) { sb.Focus(FocusState.Keyboard); e.Handled = true; }
                return;
            }
            rows[to].Focus(FocusState.Keyboard);
            e.Handled = true;
        }), true);
        var scroll = new ScrollViewer { MaxHeight = 240, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Content = list };
        root.Children.Add(scroll);
        var subHost = new StackPanel();
        root.Children.Add(subHost);

        void Write(IReadOnlyList<string> values) { spec.Set(values); Refresh(); }

        Button Row(PopOption o)
        {
            var ticked = spec.Get();
            var state = o.Group is { } g ? Left12Rules.TickState(g, ticked.ToHashSet()) : ticked.Contains(o.Value) ? "all" : "none";
            var covered = state == "none" && query.Length == 0 && (spec.CoverParents?.Invoke() ?? true) && FilterPopoverRules.CoveredByParent(o, spec.Options, ticked);
            var box = new Border { Width = 16, Height = 16, CornerRadius = new CornerRadius(5), BorderThickness = new Thickness(1.5), VerticalAlignment = VerticalAlignment.Center };
            if (state == "none" && !covered) box.BorderBrush = B("BorderStrong");
            else if (covered)
            {
                var tone = spec.Not?.Invoke() == true ? B("Danger") : B("Accent");
                box.Background = B("AccentSoft"); box.BorderBrush = tone;
                box.Child = new Icon(spec.Not?.Invoke() == true ? "x" : "check", 11, tone) { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
            }
            else
            {
                var not = spec.Not?.Invoke() == true;
                var tone = not ? B("Danger") : B("Accent");
                box.Background = state == "all" ? tone : B("AccentSoft");
                box.BorderBrush = tone;
                box.Child = new Icon(state == "all" ? (not ? "x" : "check") : "minus", 11, state == "all" ? new SolidColorBrush(Microsoft.UI.Colors.White) : tone) { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
            }
            var g2 = new Grid { ColumnSpacing = 10, Margin = new Thickness(20 * o.Depth, 0, 0, 0) };
            g2.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            g2.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            g2.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            g2.Children.Add(box);
            var label = Ui.Text(o.Label + (query.Length > 0 && o.Sub is { Length: > 0 } sub ? " · " + sub : ""), 14, B("Text"), o.Group is not null ? 600 : 400);
            Grid.SetColumn(label, 1);
            g2.Children.Add(label);
            if (o.Hint is not null) { var h = Ui.Text(o.Hint, 12, B("TextMuted")); Grid.SetColumn(h, 2); g2.Children.Add(h); }
            var b = new Button
            {
                Style = Ui.Style("GhostButtonStyle"), Height = 32, Padding = new Thickness(10, 0, 10, 0), CornerRadius = new CornerRadius(6),
                HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch, Content = g2,
            };
            AutomationProperties.SetAutomationId(b, o.Id ?? spec.Id + "-" + o.Value);
            AutomationProperties.SetName(b, o.Label);
            if (covered) { ToolTipService.SetToolTip(b, "Included with the one above"); AutomationProperties.SetItemStatus(b, "covered"); }
            b.Click += (_, _) =>
            {
                var cur = spec.Get().ToHashSet();
                if (o.Group is { } grp) Left12Rules.ToggleGroup(grp, cur);
                else if (!cur.Remove(o.Value)) cur.Add(o.Value);
                Write(cur.ToList());
            };
            return b;
        }

        void Refresh()
        {
            var ticked = spec.Get();
            var not = spec.Not?.Invoke() == true;
            var text = FilterPopoverRules.Count(ticked.Count, not);
            if (isBtn is not null && notBtn is not null)
            {
                isBtn.Background = not ? null : B("BgElevated"); isBtn.Content = Ui.Text("Is", 13, not ? B("TextMuted") : B("Text"), 500);
                notBtn.Background = not ? B("BgElevated") : null; notBtn.Content = Ui.Text("Is not", 13, not ? B("Danger") : B("TextMuted"), 500);
            }
            count.Text = text; AutomationProperties.SetName(count, text);
            var shown = FilterPopoverRules.Visible(spec.Options, query);
            all.IsEnabled = FilterPopoverRules.CanSelectAll(ticked, shown);
            clear.IsEnabled = ticked.Count > 0;
            var focusId = Microsoft.UI.Xaml.Input.FocusManager.GetFocusedElement(host.XamlRoot) is FrameworkElement fe ? AutomationProperties.GetAutomationId(fe) : "";
            list.Children.Clear();
            foreach (var o in shown)
            {
                if (o.Heading) { list.Children.Add(Ui.Text(o.Label.ToUpperInvariant(), 11, B("TextMuted"), 600, tracking: 0.04).With(t => t.Margin = new Thickness(10, 8, 10, 4))); continue; }
                list.Children.Add(Row(o));
            }
            if (shown.Count == 0) list.Children.Add(Ui.Text(spec.Options.Count == 0 ? "Nothing to pick yet." : "No matches.", 12.5, B("TextMuted")).With(t => t.Margin = new Thickness(10, 6, 10, 6)));
            subHost.Children.Clear();
            if (spec.SubteamsOffered?.Invoke() == true && spec.Subteams is not null && spec.SetSubteams is not null)
            {
                var on = spec.Subteams();
                var tick = new Border { Width = 16, Height = 16, CornerRadius = new CornerRadius(5), BorderThickness = new Thickness(1.5), BorderBrush = on ? B("Accent") : B("BorderStrong"), Background = on ? B("Accent") : null, VerticalAlignment = VerticalAlignment.Center };
                if (on) tick.Child = new Icon("check", 11, new SolidColorBrush(Microsoft.UI.Colors.White)) { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
                var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 10 };
                row.Children.Add(tick); row.Children.Add(Ui.Text("Include subteams", 14, B("Text")));
                var b = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 32, Padding = new Thickness(10, 0, 10, 0), CornerRadius = new CornerRadius(6), HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Left, Content = row };
                AutomationProperties.SetAutomationId(b, "menu-team-subteams"); AutomationProperties.SetName(b, "Include subteams");
                b.Click += (_, _) => { spec.SetSubteams(!spec.Subteams()); Refresh(); };
                subHost.Children.Add(Ui.HLine(B("Border")).With(h => h.Margin = new Thickness(-8, 0, -8, 4)));
                subHost.Children.Add(b);
            }
            Refocus(focusId);
        }
        all.Click += (_, _) => Write(FilterPopoverRules.SelectAll(spec.Get(), FilterPopoverRules.Visible(spec.Options, query)));
        clear.Click += (_, _) => Write(Array.Empty<string>());
        refreshNow = Refresh; Refresh();
        void Refocus(string id) { if (id.Length == 0) return; var t = list.Children.OfType<Button>().Concat(new[] { all, clear }.Concat(new[] { isBtn, notBtn }.OfType<Button>())).FirstOrDefault(b => AutomationProperties.GetAutomationId(b) == id && b.IsEnabled); t?.Focus(FocusState.Programmatic); }

        var card = new Border { Background = B("BgElevated"), BorderBrush = B("Border"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(12), Padding = new Thickness(8), Width = 264, Child = root };
        var w = where ?? Where(anchor); var tl = new global::Windows.Foundation.Point(w.X, 0);
        var hw = host.XamlRoot.Size.Width; var hh = host.XamlRoot.Size.Height;
        var x = Math.Max(8, Math.Min(tl.X, hw - 264 - 8));
        var y = w.Bottom + 6;
        if (y + 340 > hh - 8) y = Math.Max(8, hh - 340 - 8);
        _open = host.Show(card, HorizontalAlignment.Left, VerticalAlignment.Top, new Thickness(x, y, 0, 0), dim: false, closed: () => { _open = null; if (spec.SetNot is not null && spec.Get().Count == 0) spec.SetNot(false); });
        card.Loaded += (_, _) => { if (!FilterPopoverRules.OffersSearch(spec.Options) && list.Children.OfType<Button>().FirstOrDefault() is { } first) first.Focus(FocusState.Programmatic); };
    }
}
