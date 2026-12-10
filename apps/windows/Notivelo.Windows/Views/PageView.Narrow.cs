using Microsoft.UI.Xaml.Controls;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

// Narrow windows: a wide box squeezed by a narrow window (View > Full width) wraps taller; the boxes under it are drawn pushed down so nothing overlaps
// (NarrowRules, the web's pushDown). View only: the page keeps its saved positions; a box dragged from where it is drawn is saved there.
internal sealed partial class PageView
{
    private bool _pushQueued;

    /// <summary>Lay the boxes out again (once, after the current layout pass) when a box's height or the canvas width changed.</summary>
    private void QueuePushDown()
    {
        if (_pushQueued) return;
        _pushQueued = true;
        DispatcherQueue.TryEnqueue(Microsoft.UI.Dispatching.DispatcherQueuePriority.Low, () => { _pushQueued = false; ApplyPushDown(); });
    }

    private void ApplyPushDown()
    {
        if (_surface is not { } surface || _dragging is not null) return;
        var list = new List<NarrowRules.Drawn>();
        var frames = new Dictionary<string, BoxFrame>();
        foreach (var (field, f) in _frames)
        {
            if (f.Box is not { } box || !ReferenceEquals(f.Parent, surface)) continue;
            var h = f.View.Host.ActualHeight;
            list.Add(new(field, box.X, PageSettingsRules.BoxY(box.Y, _rules), f.BoxWidth, h > 0 ? h : 48, box.Wide, box.Wide ? 819 : box.Width));
            frames[field] = f;
        }
        var ro = new Dictionary<string, Microsoft.UI.Xaml.Controls.Border>();
        for (var i = 0; i < _readOnlyBoxes.Count; i++)
        {
            var (b, box) = _readOnlyBoxes[i];
            if (!ReferenceEquals(b.Parent, surface)) continue;
            var id = "ro:" + i;
            list.Add(new(id, box.X, PageSettingsRules.BoxY(box.Y, _rules), b.Width, b.ActualHeight > 0 ? b.ActualHeight : 48, box.Wide, box.Wide ? 819 : box.Width));
            ro[id] = b;
        }
        var ys = NarrowRules.PushDown(list);
        var bottom = 0.0;
        foreach (var d in list)
        {
            var y = ys[d.Id];
            bottom = Math.Max(bottom, y + d.H);
            if (frames.TryGetValue(d.Id, out var f)) { if (Math.Abs(f.Y - y) > 0.25) f.SetTop(y); }
            else if (ro.TryGetValue(d.Id, out var b) && Math.Abs(Canvas.GetTop(b) - y) > 0.25) Canvas.SetTop(b, y);
        }
        if (bottom + 320 > surface.Height) surface.Height = bottom + 320;
    }
}
