using Microsoft.UI.Dispatching;
using Windows.Foundation;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Controls;

// The code block's Copy button (the web's `.code-copy`): the "Copy" at the right of the block's header puts the block's text on the clipboard and says "Copied" for a moment.
internal sealed partial class BoxTextView
{
    private int _copiedLine = -1;
    private DispatcherQueueTimer? _copiedTimer;
    private int _copyCount;

    /// <summary>The code block whose header Copy button is under the point, or null.</summary>
    private Deco? CodeCopyAt(Point p)
    {
        foreach (var d in _decos)
            if (d.Kind == DecoKind.CodeBlock && d.Line >= 0 && CodeCopyRect(d).Contains(p)) return d;
        return null;
    }

    private static Rect CodeCopyRect(Deco d) => new(d.Rect.Right - 14 - 60, d.Rect.Y, 60 + 14, Math.Min(26, d.Rect.Height));

    /// <summary>Copy the code block's text; the button reads "Copied" for 1.2 s.</summary>
    private void CopyCode(Deco d)
    {
        if (_r is not { } r) return;
        var lines = r.View.Lines.Select(l => (l.Pos, l.Kind, l.Offset, l.Len)).ToList();
        var text = CodeCopyRules.CodeBlockText(lines, r.View.Text, d.Line);
        if (text.Length == 0) return;
        WriteClipboard(text, "", false);
        _copyCount++;
        _copiedLine = d.Line;
        Render();
        _copiedTimer ??= DispatcherQueue.CreateTimer();
        _copiedTimer.Stop();
        _copiedTimer.Interval = TimeSpan.FromMilliseconds(1200);
        _copiedTimer.IsRepeating = false;
        _copiedTimer.Tick -= OnCopiedDone;
        _copiedTimer.Tick += OnCopiedDone;
        _copiedTimer.Start();
    }

    private void OnCopiedDone(DispatcherQueueTimer t, object o)
    {
        _copiedLine = -1;
        if (_r is null || !IsLoaded) return;
        Render();
    }
}
