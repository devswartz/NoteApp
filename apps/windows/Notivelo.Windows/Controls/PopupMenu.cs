using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Windows.Foundation;

namespace Notivelo.Windows.Controls;

/// <summary>One row of a popup menu (LOOK 4.9): icon, label, optional hint, danger styling, or a separator.</summary>
/// <remarks><c>Lead</c>: extra left inset in px (the notebook dropdown indents a workspace's rows under its header).</remarks>
internal sealed record MenuEntry(string Text, string? Icon = null, Action? Click = null, bool Danger = false, string? Hint = null, bool Separator = false,
    string? TileColor = null, bool Check = false, bool Lock = false, bool Heading = false, Func<Func<string, Brush>, Action, UIElement>? Custom = null, double CustomHeight = 0, string? Id = null,
    string? DragId = null, Action<string, bool>? DropOn = null, int Indent = 0, bool Partial = false, string? DisabledWhy = null, string? IconTone = null, bool IconFilled = false,
    double Lead = 0, string? DragWorkspace = null)
{
    public static MenuEntry Sep() => new("", Separator: true);
    /// <summary>A small muted section label ("MY NOTEBOOKS").</summary>
    public static MenuEntry Label(string text) => new(text, Heading: true);
    /// <summary>A row of its own content (the account menu's header and theme switch); gets the brush lookup and the menu's close action.</summary>
    public static MenuEntry Block(Func<Func<string, Brush>, Action, UIElement> build, double height) => new("", Custom: build, CustomHeight: height);
    /// <summary>The colour row of the notebook and section menus (Apple's ColorRow): eight circles, the current one ticked; a pick closes the menu.</summary>
    public static MenuEntry Colours(string? current, Action<string> pick) => Block((b, close) =>
    {
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4, Margin = new Thickness(6, 7, 6, 7), Height = 22 };
        AutomationProperties.SetAutomationId(row, "menu-colours");
        AutomationProperties.SetName(row, "Colour");
        foreach (var (hex, name) in Notivelo.Windows.Data.ShellRules.TreeColours)
        {
            var on = Notivelo.Windows.Data.ShellRules.SameColour(hex, current);
            var dot = new Grid { Width = 20, Height = 20 };
            dot.Children.Add(new Microsoft.UI.Xaml.Shapes.Ellipse { Fill = Ui.Hex(hex) });
            if (on) dot.Children.Add(new Icon("check", 12, new SolidColorBrush(Microsoft.UI.Colors.White)) { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center });
            var btn = new Button { Style = Ui.Style("GhostButtonStyle"), Width = 22, Height = 22, Padding = new Thickness(0), CornerRadius = new CornerRadius(11), Content = dot };
            AutomationProperties.SetAutomationId(btn, "colour-" + hex.TrimStart('#'));
            AutomationProperties.SetName(btn, name + (on ? " (selected)" : ""));
            var h = hex;
            btn.Click += (_, _) => { close(); pick(h); };
            row.Children.Add(btn);
        }
        return row;
    }, 36);

    internal double Height => Separator ? 13 : Custom is not null ? CustomHeight : Heading ? 24 : 32;
}

/// <summary>The popover menu of LOOK 4.9, drawn on the <see cref="OverlayHost"/>: --bg-elevated, 1 pt border, radius 12, padding 6, min 220 wide;
/// items 32 high, radius 6, icon column 18 wide; opens 6 pt below its anchor and stays 8 pt inside the window. A menu taller than the window is
/// as tall as the window allows and scrolls (<see cref="Notivelo.Windows.Text.MenuFitRules"/>).</summary>
internal static class PopupMenu
{
    private static TextBlock LetterOf(string name)
    {
        var t = Ui.Text(name.Length > 0 ? name[..1].ToUpperInvariant() : "N", 10, new SolidColorBrush(Microsoft.UI.Colors.White), 700);
        t.HorizontalAlignment = HorizontalAlignment.Center;
        return t;
    }

    public static string Slug(string text) => System.Text.RegularExpressions.Regex.Replace(new string(text.ToLowerInvariant().Select(c => char.IsLetterOrDigit(c) ? c : '-').ToArray()), "-+", "-").Trim('-');

    private static string? _dragging;
    private static string? _draggingWorkspace;
    /// <summary>The notebook being dragged in the notebook dropdown and the workspace it is in (null when no drag): the workspace headers use them as drop targets (move it there).</summary>
    internal static (string Id, string? Workspace)? DraggedNotebook => _dragging is { } d ? (d, _draggingWorkspace) : null;
    /// <summary>The row or workspace header the drag has lit. It goes out when the drag ends, wherever that is (a drag cancelled over a target tells only its source).</summary>
    internal static readonly Notivelo.Windows.Text.DropLight Lit = new();
    internal static void EndDrag() { _dragging = null; _draggingWorkspace = null; Lit.Clear(); }

    /// <summary>A row that can be dragged onto another reorderable row (the notebook picker): the top half drops before it, the bottom half after. Move up and Move down in the notebook menu are the keyboard path.</summary>
    private static void MakeReorderable(Button b, string dragId, string? workspace, Action<string, bool>? dropOn, Func<string, Brush> brush, Action close)
    {
        b.CanDrag = true; b.AllowDrop = true;
        b.DragStarting += (_, e) => { _dragging = dragId; _draggingWorkspace = workspace; e.Data.SetText("notivelo:notebook:" + dragId); e.Data.RequestedOperation = global::Windows.ApplicationModel.DataTransfer.DataPackageOperation.Move; };
        b.DropCompleted += (_, _) => { EndDrag(); b.BorderThickness = new Thickness(0); };
        b.DragOver += (_, e) =>
        {
            if (dropOn is null || _dragging is null || _dragging == dragId || _draggingWorkspace != workspace) { e.AcceptedOperation = global::Windows.ApplicationModel.DataTransfer.DataPackageOperation.None; Lit.Clear(); return; }
            e.AcceptedOperation = global::Windows.ApplicationModel.DataTransfer.DataPackageOperation.Move;
            e.DragUIOverride.IsCaptionVisible = false;
            var after = e.GetPosition(b).Y > b.ActualHeight / 2;
            Lit.Show(b, () => b.BorderThickness = new Thickness(0));
            b.BorderBrush = brush("Accent"); b.BorderThickness = after ? new Thickness(0, 0, 0, 2) : new Thickness(0, 2, 0, 0);
            e.Handled = true;
        };
        b.DragLeave += (_, _) => { Lit.Leave(b); b.BorderThickness = new Thickness(0); };
        b.Drop += (_, e) =>
        {
            var from = _dragging; EndDrag(); b.BorderThickness = new Thickness(0);
            e.Handled = true;
            if (from is null || from == dragId || dropOn is null) return;
            var after = e.GetPosition(b).Y > b.ActualHeight / 2;
            close();
            dropOn(from, after);
        };
    }

    /// <summary>Open the menu under <paramref name="anchor"/> (end-aligned for "..." buttons; <paramref name="above"/>: over it, for the bulk bars at the bottom edge)
    /// or, with <paramref name="at"/>, at a point in the host's coordinates.</summary>
    public static void Show(OverlayHost host, IReadOnlyList<MenuEntry> items, FrameworkElement? anchor, bool endAlign = false, Point? at = null, string? id = null, double width = 252, bool above = false)
    {
        Brush B(string k) => ThemeBrushes.Get(k, host);
        var list = new StackPanel();
        OverlayHost.Layer? layer = null;
        foreach (var it in items)
        {
            if (it.Separator)
            {
                var sep = Ui.HLine(B("Border"));
                sep.Margin = new Thickness(-6, 6, -6, 6);
                list.Children.Add(sep);
                continue;
            }
            if (it.Custom is not null) { list.Children.Add(it.Custom(B, () => layer?.Close())); continue; }
            if (it.Heading)
            {
                var h = Ui.Text(it.Text.ToUpperInvariant(), 11, B("TextMuted"), 600, tracking: 0.04);
                h.Margin = new Thickness(10, 6, 10, 4);
                list.Children.Add(h);
                continue;
            }
            var fg = it.Danger ? B("Danger") : B("Text");
            var g = new Grid { ColumnSpacing = 10, Margin = new Thickness(14 * it.Indent + it.Lead, 0, 0, 0) };
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(18) });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            if (it.Icon is not null)
            {
                // a tinted icon (the priority menu's coloured flags): IconTone is a theme brush key, IconFilled fills the shape with it
                var tone = it.Danger ? B("Danger") : it.IconTone is { } k ? B(k) : B("TextMuted");
                g.Children.Add(new Icon(it.Icon, 15, tone) { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, Fill = it.IconFilled ? tone : null });
            }
            if (it.TileColor is not null)
                g.Children.Add(new Border
                {
                    Width = 18, Height = 18, CornerRadius = new CornerRadius(5), Background = Ui.Hex(it.TileColor), VerticalAlignment = VerticalAlignment.Center,
                    Child = LetterOf(it.Text),
                });
            var label = Ui.Text(it.Text, 14, fg);
            UIElement mid = label;
            if (it.Check || it.Lock || it.Partial)
            {
                var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, VerticalAlignment = VerticalAlignment.Center };
                row.Children.Add(label);
                if (it.Check) row.Children.Add(new Icon("check", 14, B("Accent")) { VerticalAlignment = VerticalAlignment.Center });
                if (it.Partial) row.Children.Add(new Icon("minus", 14, B("Accent")) { VerticalAlignment = VerticalAlignment.Center });
                if (it.Lock) row.Children.Add(new Icon("lock", 13, B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center });
                mid = row;
            }
            Grid.SetColumn((FrameworkElement)mid, 1);
            g.Children.Add(mid);
            if (it.Hint is not null)
            {
                var hint = Ui.Text(it.Hint, 12, B("TextMuted"));
                Grid.SetColumn(hint, 2);
                g.Children.Add(hint);
            }
            var b = new Button
            {
                Style = Ui.Style("GhostButtonStyle"), Height = 32, Padding = new Thickness(10, 0, 10, 0), CornerRadius = new CornerRadius(6),
                HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch, Content = g, Foreground = fg,
            };
            AutomationProperties.SetAutomationId(b, it.Id ?? "menu-" + Slug(it.Text));
            AutomationProperties.SetName(b, it.Text);
            var click = it.Click;
            b.Click += (_, _) => { layer?.Close(); click?.Invoke(); };
            if (it.DisabledWhy is { } why)
            {
                // greyed, still shown; the tooltip says why (the web's aria-disabled menu items)
                b.IsEnabled = false; b.Opacity = 0.6;
                ToolTipService.SetToolTip(g, why);
                AutomationProperties.SetHelpText(b, why);
            }
            if (it.DragId is { } dragId) MakeReorderable(b, dragId, it.DragWorkspace, it.DropOn, B, () => layer?.Close());
            list.Children.Add(b);
        }
        var card = new Border
        {
            Background = B("BgElevated"), BorderBrush = B("Border"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(12), Padding = new Thickness(6),
            MinWidth = Math.Min(220, width), Child = list,
        };
        if (id is not null) { AutomationProperties.SetAutomationId(list, id); AutomationProperties.SetName(list, id); }   // on the StackPanel: a Border has no UIA peer
        var height = items.Sum(i => i.Height) + 14;
        card.Width = Math.Max(card.MinWidth, width);
        var hw = host.XamlRoot.Size.Width; var hh = host.XamlRoot.Size.Height;
        double x, y;
        if (at is { } p) { x = p.X; y = p.Y; }
        else
        {
            var tl = anchor!.TransformToVisual(null).TransformPoint(new Point(0, 0));
            x = endAlign ? tl.X + anchor.ActualWidth - width : tl.X;
            y = above ? Math.Max(8, tl.Y - height - 6) : tl.Y + anchor.ActualHeight + 6;
        }
        x = Math.Max(8, Math.Min(x, hw - width - 8));
        if (Notivelo.Windows.Text.MenuFitRules.Scrolls(height, hh))
        {
            // taller than the window: the card is as tall as the window allows and its rows scroll in it (the bottom rows were cut off with no way
            // to reach them). The scroller takes the card's padding at the sides, so the separators still run edge to edge.
            card.Padding = new Thickness(0, 6, 0, 6);
            list.Margin = new Thickness(6, 0, 6, 0);
            card.Child = null;   // the list moves into the scroller
            card.Child = new ScrollViewer
            {
                Content = list, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, VerticalScrollMode = ScrollMode.Auto,
                HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled, HorizontalScrollMode = ScrollMode.Disabled, IsTabStop = false,
            };
            card.MaxHeight = Notivelo.Windows.Text.MenuFitRules.MaxHeight(hh);
        }
        y = Notivelo.Windows.Text.MenuFitRules.Top(y, height, hh);
        layer = host.Show(card, HorizontalAlignment.Left, VerticalAlignment.Top, new Thickness(x, y, 0, 0), dim: false);
        card.Loaded += (_, _) => { if (list.Children.OfType<Button>().FirstOrDefault() is { } first) first.Focus(FocusState.Programmatic); };
    }
}
