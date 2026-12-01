using Microsoft.UI.Xaml;

namespace Notivelo.Windows.Views;

// left14: a held arrow key nudges a selected box on every key repeat. The web's undo manager merges edits less than 500 ms apart into one step, so the whole burst is
// one Ctrl+Z; the core's box-geometry history keeps every write as a step of its own, so the box is moved on screen at once and written once the keys have stopped.
internal sealed partial class PageView
{
    /// <summary>How long after the last arrow key the nudge is written (the web merges edits closer than 500 ms).</summary>
    internal const int NudgeQuietMs = 400;

    /// <summary>How many nudge writes were made (a UI test readout: a run of key repeats is one).</summary>
    internal static int NudgeWrites;

    private (string Page, string Box, double X, double Y)? _nudgePending;
    private DispatcherTimer? _nudgeTimer;

    /// <summary>Remember where the box now is and write it when the arrow keys have been quiet for a moment.</summary>
    private void QueueNudge(string pageId, string boxId, double x, double y)
    {
        _nudgePending = (pageId, boxId, x, y);
        if (_nudgeTimer is null)
        {
            _nudgeTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(NudgeQuietMs) };
            _nudgeTimer.Tick += (_, _) => FlushNudge();
        }
        _nudgeTimer.Stop();
        _nudgeTimer.Start();
    }

    /// <summary>Write the box move that is waiting (one write for the whole run of key repeats). Called before anything that reads or changes the page's history.</summary>
    private void FlushNudge()
    {
        _nudgeTimer?.Stop();
        if (_nudgePending is not { } p) return;
        _nudgePending = null;
        NudgeWrites++;
        _source.MoveBox(p.Page, p.Box, p.X, p.Y);
    }
}
