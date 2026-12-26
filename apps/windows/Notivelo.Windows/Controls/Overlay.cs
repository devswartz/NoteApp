using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Windows.System;

namespace Notivelo.Windows.Controls;

/// <summary>The window-wide layer above the shell (LOOK 4.9 popovers, dialogs, the search palette, the task sheet, toasts). Everything is drawn
/// inside the window, so it is part of the UI tree (and the UI tests can find it) and takes the shell's theme.</summary>
internal sealed class OverlayHost : Grid
{
    internal sealed class Layer
    {
        public required Grid Root { get; init; }
        public Action? Closed { get; init; }
        public OverlayHost Host { get; init; } = null!;
        public void Close() => Host.Remove(this);
        public bool IsOpen => Host._layers.Contains(this);
    }

    private readonly List<Layer> _layers = new();
    private readonly StackPanel _toasts = new() { VerticalAlignment = VerticalAlignment.Bottom, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 0, 0, ToastFloor), Spacing = 8, IsHitTestVisible = true };

    public OverlayHost()
    {
        Visibility = Visibility.Collapsed;
        Background = null;
        Children.Add(_toasts);
        Canvas.SetZIndex(_toasts, 100);
        LayoutUpdated += (_, _) => PlaceToasts();
    }

    private const double ToastFloor = Notivelo.Windows.Text.ToastRules.Floor;
    private readonly List<WeakReference<FrameworkElement>> _under = new();

    /// <summary>Toasts stay above <paramref name="bar"/> (a select bar along the bottom) while it is on screen, so their Undo never lies over its buttons.</summary>
    public void KeepToastsAbove(FrameworkElement bar)
    {
        if (_under.Any(w => w.TryGetTarget(out var b) && ReferenceEquals(b, bar))) return;
        _under.Add(new(bar));
        // A bar is redrawn after each action, right after that action's toast shows: the toasts are placed again when the bar comes on
        // screen, changes size or goes (the layout pass alone can run before the new bar counts as loaded). The handlers live on the bar.
        bar.Loaded += (_, _) => PlaceToasts();
        bar.SizeChanged += (_, _) => PlaceToasts();
        bar.Unloaded += (_, _) => PlaceToasts();
    }

    private void PlaceToasts()
    {
        _under.RemoveAll(w => !w.TryGetTarget(out _));
        if (_toasts.Children.Count == 0 || ActualHeight <= 0) return;
        var tops = new List<double>();
        foreach (var w in _under)
        {
            if (!w.TryGetTarget(out var bar) || !OnScreen(bar)) continue;
            try { tops.Add(bar.TransformToVisual(this).TransformPoint(default).Y); }
            catch (Exception) { /* not in this window's tree yet */ }
        }
        var lift = Notivelo.Windows.Text.ToastRules.Lift(ActualHeight, tops);
        if (Math.Abs(_toasts.Margin.Bottom - lift) > 0.5) _toasts.Margin = new Thickness(0, 0, 0, lift);
    }

    private static bool OnScreen(FrameworkElement e)
    {
        if (!e.IsLoaded || e.ActualHeight <= 0) return false;
        for (DependencyObject? d = e; d is not null; d = VisualTreeHelper.GetParent(d))
            if (d is UIElement { Visibility: Visibility.Collapsed }) return false;
        return true;
    }

    public bool IsOpen => _layers.Count > 0;

    /// <summary>Show content over the shell. <paramref name="dim"/> draws the backdrop (the --bg-overlay token, LOOK 2); a click outside the content closes it.</summary>
    public Layer Show(FrameworkElement content, HorizontalAlignment h, VerticalAlignment v, Thickness margin, bool dim = true, Action? closed = null, bool closeOnScrim = true)
    {
        var root = new Grid { Background = dim ? ThemeBrushes.Get("BgOverlay", this) : (Brush)new SolidColorBrush(Colors.Transparent), IsTabStop = false };
        var layer = new Layer { Root = root, Closed = closed, Host = this };
        if (closeOnScrim) root.PointerPressed += (s, e) => { if (ReferenceEquals(e.OriginalSource, root)) layer.Close(); };
        // Esc closes the topmost layer, wherever the keyboard is: a picker opened from the task sheet (focus still on the sheet's row) closes first, the next Esc the sheet
        root.KeyDown += (_, e) => { if (e.Key == VirtualKey.Escape) { e.Handled = true; (_layers.Count > 0 ? _layers[^1] : layer).Close(); } };
        content.HorizontalAlignment = h;
        content.VerticalAlignment = v;
        content.Margin = margin;
        root.Children.Add(content);
        _layers.Add(layer);
        Children.Insert(Children.Count - 1, root);
        Visibility = Visibility.Visible;
        return layer;
    }

    private void Remove(Layer l)
    {
        if (!_layers.Remove(l)) return;
        Children.Remove(l.Root);
        if (_layers.Count == 0 && _toasts.Children.Count == 0) Visibility = Visibility.Collapsed;
        l.Closed?.Invoke();
    }

    public void CloseAll() { foreach (var l in _layers.ToList()) Remove(l); }

    /// <summary>A short notice at the bottom (a result such as "Restored to Corpus", or an error). With <paramref name="until"/> it stays until that work ends.</summary>
    public void Toast(string text, Brush fg, Brush bg, Brush border, Action? undo = null, Brush? accent = null, string actionLabel = "Undo", (string Label, Action Run)? second = null, Brush? secondFg = null, Task? until = null)
    {
        UIElement content = Ui.Text(text, 13, fg, 500);
        var t = new Border
        {
            Background = bg, BorderBrush = border, BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(10), Padding = new Thickness(14, 9, 14, 9),
            Child = undo is null ? content : null, MaxWidth = 520, IsHitTestVisible = undo is not null,
        };
        if (undo is not null)
        {
            // a toast with Undo (Apple's say(_:undo:)), or another action such as the missed-mention notice's Open: the text and a button; it stays a little longer
            var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 14 };
            row.Children.Add(content);
            var b = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 24, Padding = new Thickness(8, 0, 8, 0), CornerRadius = new CornerRadius(6), Content = Ui.Text(actionLabel, 13, accent ?? fg, 650) };
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(b, actionLabel == "Undo" ? "toast-undo" : "toast-action");
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(b, actionLabel);
            b.Click += (_, _) => { _toasts.Children.Remove(t); if (_layers.Count == 0 && _toasts.Children.Count == 0) Visibility = Visibility.Collapsed; undo(); };
            row.Children.Add(b);
            if (second is { } s2)
            {
                // the return toast's "Don't show again": quieter than the main action, right after it
                var b2 = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 24, Margin = new Thickness(-8, 0, 0, 0), Padding = new Thickness(8, 0, 8, 0), CornerRadius = new CornerRadius(6), Content = Ui.Text(s2.Label, 13, secondFg ?? fg, 500) };
                Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(b2, "toast-action-2");
                Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(b2, s2.Label);
                b2.Click += (_, _) => { _toasts.Children.Remove(t); if (_layers.Count == 0 && _toasts.Children.Count == 0) Visibility = Visibility.Collapsed; s2.Run(); };
                row.Children.Add(b2);
            }
            t.Child = row;
        }
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(t, "toast");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(t, text);
        _toasts.Children.Add(t);
        Visibility = Visibility.Visible;
        // a toast with two actions (the return summary) waits longer: it is read after coming back to the PC
        _ = (until ?? Task.Delay(undo is null ? 3200 : second is null ? 7000 : 20000)).ContinueWith(_ => DispatcherQueue.TryEnqueue(() =>
        {
            _toasts.Children.Remove(t);
            if (_layers.Count == 0 && _toasts.Children.Count == 0) Visibility = Visibility.Collapsed;
        }));
    }
}
