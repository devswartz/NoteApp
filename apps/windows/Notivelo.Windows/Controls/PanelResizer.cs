using Microsoft.UI;
using Microsoft.UI.Input;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Windows.System;

namespace Notivelo.Windows.Controls;

/// <summary>The grabber on a side panel's right edge (the web's sidebar / pages-panel resizer, LOOK 3.1): a 6 pt hit strip straddling the panel's border, a 2 pt
/// accent line while hovered, dragged or keyboard-focused, the west-east cursor; a drag resizes, a double-click goes back to the default, Left / Right nudge by
/// 16 when it has the keyboard. <c>set(width, commit)</c>: <c>commit</c> is false while a drag is under way (apply only) and true when the width settles (keep it).
/// Put it in a cell over the panel (right aligned) and give that cell a higher z-index than the column to its right, as it overhangs it by 3.</summary>
internal sealed class PanelResizer : UserControl
{
    private const double Step = 16;
    private readonly double _min, _max, _reset;
    private readonly Func<double> _get;
    private readonly Action<double, bool> _set;
    private readonly Border _line;
    private bool _over, _drag, _keyFocus, _navigated;
    private double _startX, _startW;

    public PanelResizer(string name, string automationId, double min, double max, double reset, Func<double> get, Action<double, bool> set)
    {
        _min = min; _max = max; _reset = reset; _get = get;
        // the panel's width rides along in ItemStatus ("width=N", device-independent pixels) for the UI tests, as the web's aria-valuenow
        _set = (w, keep) => { set(w, keep); AutomationProperties.SetItemStatus(this, "width=" + Math.Round(_get())); };
        Loaded += (_, _) => AutomationProperties.SetItemStatus(this, "width=" + Math.Round(_get()));
        Width = 6;
        HorizontalAlignment = HorizontalAlignment.Right;
        VerticalAlignment = VerticalAlignment.Stretch;
        Margin = new Thickness(0, 0, -3, 0);
        IsTabStop = true;
        UseSystemFocusVisuals = false;
        _line = new Border { Width = 2, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Stretch, Visibility = Visibility.Collapsed, IsHitTestVisible = false };
        var strip = new Grid { Background = new SolidColorBrush(Colors.Transparent) };
        strip.Children.Add(_line);
        Content = strip;
        try { ProtectedCursor = InputSystemCursor.Create(InputSystemCursorShape.SizeWestEast); } catch (Exception) { }
        AutomationProperties.SetName(this, name);
        AutomationProperties.SetAutomationId(this, automationId);
        ToolTipService.SetToolTip(this, Notivelo.Windows.Text.L10n.PanelResizeHint);

        PointerEntered += (_, _) => { _over = true; Show(); };
        PointerExited += (_, _) => { _over = false; Show(); };
        PointerPressed += (_, e) =>
        {
            var pt = e.GetCurrentPoint(null);
            if (e.Pointer.PointerDeviceType == Microsoft.UI.Input.PointerDeviceType.Mouse && !pt.Properties.IsLeftButtonPressed) return;
            _drag = true;
            _startX = pt.Position.X;
            _startW = _get();
            CapturePointer(e.Pointer);
            Show();
        };
        PointerMoved += (_, e) =>
        {
            if (!_drag) return;
            _set(Clamp(_startW + e.GetCurrentPoint(null).Position.X - _startX), false);
        };
        PointerReleased += (_, e) =>
        {
            if (!_drag) return;
            _drag = false;
            ReleasePointerCapture(e.Pointer);
            _set(Clamp(_get()), true);
            Show();
        };
        PointerCaptureLost += (_, _) =>
        {
            if (!_drag) return;
            _drag = false;
            _set(Clamp(_get()), true);
            Show();
        };
        DoubleTapped += (_, e) =>
        {
            e.Handled = true;
            _drag = false;
            ReleasePointerCaptures();
            _set(_reset, true);
            Show();
        };
        // The line is for a keyboard user who came here (Tab). Focus that WinUI hands over by itself, because the focused control was removed (the rail and
        // sidebar are rebuilt while the app loads, when these resizers may be all there is to take it), has no direction but still says Keyboard.
        GettingFocus += (_, e) => _navigated = e.Direction != FocusNavigationDirection.None;
        GotFocus += (_, _) => { _keyFocus = _navigated && FocusState == FocusState.Keyboard; Show(); };
        LostFocus += (_, _) => { _keyFocus = false; Show(); };
        KeyDown += (_, e) =>
        {
            if (e.Key is not (VirtualKey.Left or VirtualKey.Right)) return;
            e.Handled = true;
            _keyFocus = true;   // being used from the keyboard: show where it is
            Show();
            _set(Clamp(_get() + (e.Key == VirtualKey.Left ? -Step : Step)), true);
        };
    }

    private double Clamp(double w) => Math.Clamp(w, _min, _max);

    private void Show()
    {
        var on = _over || _drag || _keyFocus;
        if (on) _line.Background = ThemeBrushes.Get("Accent", this);
        _line.Visibility = on ? Visibility.Visible : Visibility.Collapsed;
    }
}
