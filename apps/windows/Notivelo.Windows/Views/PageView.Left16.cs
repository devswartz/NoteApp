using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Windows.Foundation;

namespace Notivelo.Windows.Views;

// left16: follow a collaborator (the web's collabFollow.ts). Pick a person in "On this page now": the page scrolls to keep their caret in view as they move, until you scroll, click or
// type, press Esc, or they leave the page. The core's remote cursors (box, offset, user) are all it needs.
internal sealed partial class PageView
{
    private string? _followId;
    private string _followName = "";
    private bool _followScrolling;
    private DispatcherQueueTimer? _followTimer;

    /// <summary>Follow this person, or stop when they are the one followed already.</summary>
    private void ToggleFollow(PagePerson p)
    {
        if (_followId == p.Id) { StopFollow(); return; }
        _followId = p.Id; _followName = p.Name;
        _presenceKey = ""; DrawPresence();
        FollowStep();
    }

    private void StopFollow()
    {
        if (_followId is null) return;
        _followId = null; _followName = "";
        _presenceKey = ""; DrawPresence();
    }

    /// <summary>Listen for what stops following: a click, the wheel, a key, or a scroll you make (as opposed to the page's own).</summary>
    private void WireFollow(ScrollViewer sv)
    {
        sv.AddHandler(UIElement.PointerPressedEvent, new PointerEventHandler((_, _) => StopFollow()), true);
        sv.AddHandler(UIElement.PointerWheelChangedEvent, new PointerEventHandler((_, _) => StopFollow()), true);
        sv.AddHandler(UIElement.KeyDownEvent, new KeyEventHandler((_, e) =>
        {
            var ctrl = Microsoft.UI.Input.InputKeyboardSource.GetKeyStateForCurrentThread(global::Windows.System.VirtualKey.Control).HasFlag(global::Windows.UI.Core.CoreVirtualKeyStates.Down);
            if (FollowRules.KeyStops(e.Key.ToString(), ctrl)) StopFollow();
        }), true);
        sv.ViewChanging += (_, e) => { if (_followId is not null && !_followScrolling && e.FinalView.VerticalOffset != sv.VerticalOffset) StopFollow(); };
    }

    /// <summary>Scroll to the followed person's caret when it is not comfortably in view; stop when they are gone.</summary>
    private void FollowStep()
    {
        try { FollowStepCore(); } catch (Exception) { /* the view is not in the tree yet: the next caret change tries again */ }
    }

    private void FollowStepCore()
    {
        if (_followId is not { } id || PageId is null || _scroll is not { Content: UIElement content } sv) return;
        if (!FollowRules.Here(id, People.Select(p => p.Id))) { var name = _followName; StopFollow(); Host?.Toast(name + " left the page.", false); return; }
        var caret = _source.RemoteCarets(PageId).FirstOrDefault(c => c.UserId == id);
        var view = caret is null ? null : _views.Values.FirstOrDefault(v => v.BoxId == caret.BoxId);
        if (caret is null || view is null || view.CaretBand(caret.Head) is not { } band) return;
        var y = view.TransformToVisual(content).TransformPoint(new Point(0, band.Y)).Y;
        if (FollowRules.ScrollTarget(y, band.H, sv.VerticalOffset, sv.ViewportHeight) is not { } to) return;
        _followScrolling = true;
        sv.ChangeView(null, to, null);
        _followTimer ??= DispatcherQueue.CreateTimer();
        _followTimer.Stop();
        _followTimer.Interval = TimeSpan.FromMilliseconds(700);
        _followTimer.IsRepeating = false;
        _followTimer.Tick -= OnFollowScrolled;
        _followTimer.Tick += OnFollowScrolled;
        _followTimer.Start();
    }

    private void OnFollowScrolled(DispatcherQueueTimer t, object o) => _followScrolling = false;

    /// <summary>The "Following Sam" chip next to the avatars (click to stop); null when nobody is followed.</summary>
    private UIElement? FollowChip()
    {
        if (_followId is null) return null;
        var btn = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 28, Padding = new Thickness(8, 0, 8, 0), CornerRadius = new CornerRadius(8), Margin = new Thickness(0, 0, 4, 0), Content = Ui.Text(FollowRules.Label(_followName) + "  ×", 12, B("Accent"), 600) };
        AutomationProperties.SetAutomationId(btn, "page-following");
        AutomationProperties.SetName(btn, FollowRules.Label(_followName));
        ToolTipService.SetToolTip(btn, "Stop following");
        btn.Click += (_, _) => StopFollow();
        return btn;
    }
}
