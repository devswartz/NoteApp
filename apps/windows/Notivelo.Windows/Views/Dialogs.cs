using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Text;
using Windows.System;

namespace Notivelo.Windows.Views;

/// <summary>Small modal forms on the overlay: a name prompt, a confirmation, a destination picker.</summary>
internal static class Dialogs
{
    public static Button Btn(OverlayHost host, string text, bool primary, bool danger = false, string? id = null)
    {
        Brush B(string k) => ThemeBrushes.Get(k, host);
        var b = new Button
        {
            Style = Ui.Style(primary ? "SolidButtonStyle" : "GhostButtonStyle"), Height = 32, Padding = new Thickness(14, 0, 14, 0), CornerRadius = new CornerRadius(8),
            Content = Ui.Text(text, 13.5, primary || danger ? B("TextOnAccent") : B("Text"), 600),
            Background = danger ? B("Danger") : primary ? B("AccentSolid") : B("BgElevated"),
            BorderBrush = primary || danger ? B("Border") : B("Border"), BorderThickness = new Thickness(primary || danger ? 0 : 1),
        };
        if (id is not null) AutomationProperties.SetAutomationId(b, id);
        AutomationProperties.SetName(b, text);
        return b;
    }

    public static Border Card(OverlayHost host, double width, UIElement content) => new()
    {
        Width = width, Background = ThemeBrushes.Get("BgElevated", host), BorderBrush = ThemeBrushes.Get("Border", host), BorderThickness = new Thickness(1),
        CornerRadius = new CornerRadius(14), Padding = new Thickness(20, 18, 20, 16), Child = content,
    };

    /// <summary>A name form. <paramref name="submit"/> returns an error sentence to show (the form stays open) or null (it closes). <paramref name="check"/>
    /// (optional) is asked as you type: a sentence to show under the field (the button waits), or null when the name is fine.</summary>
    public static void Prompt(OverlayHost host, string title, string label, string initial, string okText, Func<string, Task<string?>> submit, bool allowEmpty = false, string? placeholder = null, Func<string, string?>? check = null, UIElement? below = null)
    {
        Brush B(string k) => ThemeBrushes.Get(k, host);
        var panel = new StackPanel { Spacing = 10 };
        panel.Children.Add(Ui.Text(title, 16, B("Text"), 650));
        panel.Children.Add(Ui.Text(label, 12.5, B("TextMuted")));
        var input = new TextBox { Text = initial, Height = 36, FontSize = 14, Padding = new Thickness(10, 7, 10, 7), CornerRadius = new CornerRadius(8), PlaceholderText = placeholder ?? "" };
        AutomationProperties.SetAutomationId(input, "prompt-input");
        AutomationProperties.SetName(input, label);
        panel.Children.Add(input);
        if (below is not null) panel.Children.Add(below);   // more of the form under the name (the New workspace dialog's icon picker)
        var error = Ui.Text("", 12.5, B("Danger"));
        error.TextWrapping = TextWrapping.Wrap; error.TextTrimming = TextTrimming.None; error.Visibility = Visibility.Collapsed;
        panel.Children.Add(error);
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 6, 0, 0) };
        var cancel = Btn(host, "Cancel", false, id: "prompt-cancel");
        var ok = Btn(host, okText, true, id: "prompt-ok");
        row.Children.Add(cancel); row.Children.Add(ok);
        panel.Children.Add(row);
        var layer = host.Show(Card(host, 400, panel), HorizontalAlignment.Center, VerticalAlignment.Top, new Thickness(0, 140, 0, 0));
        var busy = false;
        string? Problem() => check?.Invoke(input.Text.Trim());
        void Recheck()
        {
            var msg = Problem();
            error.Text = msg ?? ""; error.Visibility = msg is null ? Visibility.Collapsed : Visibility.Visible;
            ok.IsEnabled = !busy && msg is null;
        }
        if (check is not null) input.TextChanged += (_, _) => Recheck();
        async void Go()
        {
            var text = input.Text.Trim();
            if (busy || (text.Length == 0 && !allowEmpty) || Problem() is not null) return;
            busy = true; ok.IsEnabled = false;
            var err = await submit(text);
            busy = false; ok.IsEnabled = true;
            if (err is null) layer.Close();
            else { error.Text = err; error.Visibility = Visibility.Visible; }
        }
        ok.Click += (_, _) => Go();
        cancel.Click += (_, _) => layer.Close();
        input.KeyDown += (_, e) => { if (e.Key == VirtualKey.Enter) { e.Handled = true; Go(); } };
        input.Loaded += (_, _) => { input.Focus(FocusState.Programmatic); input.SelectAll(); };
    }

    /// <summary>A question with Cancel and one action. <paramref name="focusCancel"/>: for a question the user didn't ask for, so an Enter or Space meant for something else can't confirm it.</summary>
    public static OverlayHost.Layer Confirm(OverlayHost host, string title, string body, string okText, bool danger, Func<Task<string?>> run, bool focusCancel = false)
    {
        Brush B(string k) => ThemeBrushes.Get(k, host);
        var panel = new StackPanel { Spacing = 8 };
        panel.Children.Add(Ui.Text(title, 16, B("Text"), 650).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; }));
        panel.Children.Add(Ui.Text(body, 13.5, B("Text2")).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; }));
        var error = Ui.Text("", 12.5, B("Danger"));
        error.TextWrapping = TextWrapping.Wrap; error.TextTrimming = TextTrimming.None; error.Visibility = Visibility.Collapsed;
        panel.Children.Add(error);
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 8, 0, 0) };
        var cancel = Btn(host, "Cancel", false, id: "confirm-cancel");
        var ok = Btn(host, okText, !danger, danger, "confirm-ok");
        row.Children.Add(cancel); row.Children.Add(ok);
        panel.Children.Add(row);
        var layer = host.Show(Card(host, 400, panel), HorizontalAlignment.Center, VerticalAlignment.Top, new Thickness(0, 140, 0, 0));
        ok.Click += async (_, _) =>
        {
            ok.IsEnabled = false;
            var err = await run();
            ok.IsEnabled = true;
            if (err is null) layer.Close(); else { error.Text = err; error.Visibility = Visibility.Visible; }
        };
        cancel.Click += (_, _) => layer.Close();
        // the confirm button has the focus (the web's autoFocus): Enter confirms, Esc cancels (the overlay closes the card)
        var first = focusCancel ? cancel : ok;
        first.Loaded += (_, _) => first.Focus(FocusState.Programmatic);
        return layer;
    }

    /// <summary>A question with Cancel and two actions (the web's threeWayDialog, in its order: Cancel, the other way, the danger button): <paramref name="run"/> gets
    /// true for <paramref name="keepText"/> and false for <paramref name="okText"/>; an error stays on the card.</summary>
    public static OverlayHost.Layer ConfirmOrKeep(OverlayHost host, string title, string body, string keepText, string okText, Func<bool, Task<string?>> run)
    {
        Brush B(string k) => ThemeBrushes.Get(k, host);
        var panel = new StackPanel { Spacing = 8 };
        panel.Children.Add(Ui.Text(title, 16, B("Text"), 650).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; }));
        panel.Children.Add(Ui.Text(body, 13.5, B("Text2")).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; }));
        var error = Ui.Text("", 12.5, B("Danger"));
        error.TextWrapping = TextWrapping.Wrap; error.TextTrimming = TextTrimming.None; error.Visibility = Visibility.Collapsed;
        panel.Children.Add(error);
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 8, 0, 0) };
        var cancel = Btn(host, "Cancel", false, id: "confirm-cancel");
        var keep = Btn(host, keepText, false, id: "confirm-alt");
        var ok = Btn(host, okText, false, true, "confirm-ok");
        row.Children.Add(cancel); row.Children.Add(keep); row.Children.Add(ok);
        panel.Children.Add(row);
        var layer = host.Show(Card(host, 460, panel), HorizontalAlignment.Center, VerticalAlignment.Top, new Thickness(0, 140, 0, 0));
        async void Pick(bool keeping)
        {
            keep.IsEnabled = ok.IsEnabled = false;
            var err = await run(keeping);
            keep.IsEnabled = ok.IsEnabled = true;
            if (err is null) layer.Close(); else { error.Text = err; error.Visibility = Visibility.Visible; }
        }
        keep.Click += (_, _) => Pick(true);
        ok.Click += (_, _) => Pick(false);
        cancel.Click += (_, _) => layer.Close();
        ok.Loaded += (_, _) => ok.Focus(FocusState.Programmatic);   // the web's autoFocus on the confirm button
        return layer;
    }

    /// <summary>A question with two answers (the web's chooseDialog): <paramref name="pick"/> gets true for the confirm button and false for the other; Escape answers neither.</summary>
    public static void Choose(OverlayHost host, string title, string body, string confirmText, string otherText, Action<bool> pick)
    {
        Brush B(string k) => ThemeBrushes.Get(k, host);
        var panel = new StackPanel { Spacing = 8 };
        panel.Children.Add(Ui.Text(title, 16, B("Text"), 650).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; }));
        panel.Children.Add(Ui.Text(body, 13.5, B("Text2")).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; }));
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 8, 0, 0) };
        var other = Btn(host, otherText, false, id: "choose-secondary");
        var ok = Btn(host, confirmText, true, id: "choose-primary");
        row.Children.Add(other); row.Children.Add(ok);
        panel.Children.Add(row);
        var layer = host.Show(Card(host, 400, panel), HorizontalAlignment.Center, VerticalAlignment.Top, new Thickness(0, 140, 0, 0));
        ok.Click += (_, _) => { layer.Close(); pick(true); };
        other.Click += (_, _) => { layer.Close(); pick(false); };
        ok.Loaded += (_, _) => ok.Focus(FocusState.Programmatic);
    }

    /// <summary>One destination of the "Move to…" picker: a label only (not pickable: a notebook when moving a page) or a row to pick, indented by depth.</summary>
    /// <paramref name="Find"/>: what the filter looks in (a section's whole path); <paramref name="Slug"/>: what its automation id is made from, where the label is not telling ("Top level").
    internal sealed record Dest(string Label, int Depth, bool Pickable, string NotebookId, string? SectionId, bool Current = false, string? Find = null, string? Slug = null);

    /// <summary>The "Move to…" picker over every notebook and section (it scrolls past 360; a short list keeps the card short). With <paramref name="copy"/> (a page) a
    /// Move to / Copy to switch heads it (the web's page menu): copying may also go to the page's own section, which is ticked. <paramref name="startCopying"/>:
    /// it opens on Copy to (the page menu's "Copy to…"). <paramref name="filter"/>: a "Filter…" box heads the list, with the focus (the web's MoveDialog).</summary>
    public static void Pick(OverlayHost host, string title, IReadOnlyList<Dest> dests, Func<Dest, Task<string?>> choose, Func<Dest, Task<string?>>? copy = null, string? copyTitle = null, bool startCopying = false, bool filter = false)
    {
        var needle = "";
        Brush B(string k) => ThemeBrushes.Get(k, host);
        var panel = new StackPanel { Spacing = 8 };
        var heading = Ui.Text(title, 16, B("Text"), 650);
        panel.Children.Add(heading);
        var copying = startCopying && copy is not null;   // the page menu's "Copy to…" opens it copying
        var list = new StackPanel();
        OverlayHost.Layer? layer = null;
        var error = Ui.Text("", 12.5, B("Danger"));
        error.TextWrapping = TextWrapping.Wrap; error.TextTrimming = TextTrimming.None; error.Visibility = Visibility.Collapsed;
        void Fill()
        {
            list.Children.Clear();
            foreach (var d in MoveRules.Filter(dests, x => !x.Pickable, x => x.Find ?? x.Label, needle))
            {
                if (!d.Pickable)
                {
                    list.Children.Add(Ui.Text(d.Label.ToUpperInvariant(), 11.5, B("TextMuted"), 600, tracking: 0.04).With(t => t.Margin = new Thickness(10, list.Children.Count == 0 ? 2 : 12, 0, 4)));
                    continue;
                }
                var dest = d;
                var g = new Grid { ColumnSpacing = 8, Margin = new Thickness(14 * d.Depth, 0, 0, 0) };
                g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                g.Children.Add(new Icon(d.SectionId is null ? "book-open" : "folder", 14, B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center });
                var shut = d.Current && !copying;   // moving to where it is does nothing; a copy may go there
                var label = Ui.Text(d.Label + (shut ? "  (current)" : ""), 14, shut ? B("TextMuted") : B("Text"));
                Grid.SetColumn(label, 1);
                g.Children.Add(label);
                if (d.Current) { var tick = new Icon("check", 14, B("Accent")) { VerticalAlignment = VerticalAlignment.Center }; Grid.SetColumn(tick, 2); g.Children.Add(tick); }
                var b = new Button
                {
                    Style = Ui.Style("GhostButtonStyle"), Height = 32, Padding = new Thickness(10, 0, 10, 0), CornerRadius = new CornerRadius(6), IsEnabled = !shut,
                    HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch, Content = g,
                };
                AutomationProperties.SetAutomationId(b, "dest-" + PopupMenu.Slug(d.Slug ?? d.Label));
                AutomationProperties.SetName(b, d.Label);
                if (d.Current) AutomationProperties.SetItemStatus(b, "current");
                b.Click += async (_, _) =>
                {
                    var err = await (copying && copy is not null ? copy(dest) : choose(dest));
                    if (err is null) layer?.Close(); else { error.Text = err; error.Visibility = Visibility.Visible; }
                };
                list.Children.Add(b);
            }
        }
        if (copy is not null)
        {
            // Move to | Copy to, a two-segment switch on a subtle track
            var seg = new Grid { ColumnSpacing = 2, Padding = new Thickness(2), CornerRadius = new CornerRadius(8), Background = B("BgHover"), HorizontalAlignment = HorizontalAlignment.Left };
            seg.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            seg.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            var moveSeg = new Button(); var copySeg = new Button();
            void Segs()
            {
                foreach (var (btn, on, icon, text) in new[] { (moveSeg, !copying, "folder-input", "Move to"), (copySeg, copying, "copy", "Copy to") })
                {
                    var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
                    sp.Children.Add(new Icon(icon, 13, on ? B("Text") : B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center });
                    sp.Children.Add(Ui.Text(text, 13, on ? B("Text") : B("TextMuted"), 600));
                    btn.Style = Ui.Style("GhostButtonStyle"); btn.Height = 28; btn.Padding = new Thickness(10, 0, 10, 0); btn.CornerRadius = new CornerRadius(6);
                    btn.Content = sp; btn.Background = on ? B("BgElevated") : null;
                    AutomationProperties.SetName(btn, text + (on ? " (selected)" : ""));
                }
                heading.Text = copying ? copyTitle ?? title : title;
            }
            AutomationProperties.SetAutomationId(moveSeg, "pick-mode-move");
            AutomationProperties.SetAutomationId(copySeg, "pick-mode-copy");
            moveSeg.Click += (_, _) => { if (!copying) return; copying = false; Segs(); Fill(); };
            copySeg.Click += (_, _) => { if (copying) return; copying = true; Segs(); Fill(); };
            Grid.SetColumn(copySeg, 1);
            seg.Children.Add(moveSeg); seg.Children.Add(copySeg);
            Segs();
            panel.Children.Add(seg);
        }
        if (filter)
        {
            var box = new TextBox { Height = 36, FontSize = 14, Padding = new Thickness(10, 7, 10, 7), CornerRadius = new CornerRadius(8), PlaceholderText = L10n.MoveNotebookFilter };
            AutomationProperties.SetAutomationId(box, "pick-filter");
            AutomationProperties.SetName(box, "Filter destinations");
            box.TextChanged += (_, _) => { needle = box.Text; Fill(); };
            box.Loaded += (_, _) => box.Focus(FocusState.Programmatic);   // the web's autoFocus
            panel.Children.Add(box);
        }
        Fill();
        panel.Children.Add(new ScrollViewer { MaxHeight = 360, Content = list, VerticalScrollBarVisibility = ScrollBarVisibility.Auto });
        panel.Children.Add(error);
        var row = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 4, 0, 0) };
        var cancel = Btn(host, "Cancel", false, id: "pick-cancel");
        row.Children.Add(cancel);
        panel.Children.Add(row);
        layer = host.Show(Card(host, 420, panel), HorizontalAlignment.Center, VerticalAlignment.Top, new Thickness(0, 100, 0, 0));
        cancel.Click += (_, _) => layer.Close();
    }
}
