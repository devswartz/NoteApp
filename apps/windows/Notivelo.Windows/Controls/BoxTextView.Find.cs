using Microsoft.Graphics.Canvas;
using Windows.UI;

namespace Notivelo.Windows.Controls;

/// <summary>Find in page (Ctrl+F; the Mac's PageFind): the box's own text as drawn, and its matches painted under the text: yellow, the current one stronger.</summary>
internal sealed partial class BoxTextView
{
    private IReadOnlyList<(int Start, int End)> _findMatches = Array.Empty<(int, int)>();
    private (int Start, int End)? _findCurrent;

    /// <summary>The text find in page searches (view offsets: what <see cref="SetFind"/> and <see cref="OffsetTop"/> take).</summary>
    public string FindableText => _r?.View.Text ?? "";

    /// <summary>The matches to paint, and the current one (null: none here). An empty list clears them.</summary>
    public void SetFind(IReadOnlyList<(int Start, int End)> matches, (int Start, int End)? current)
    {
        if (matches.Count == 0 && _findMatches.Count == 0 && current is null && _findCurrent is null) return;
        _findMatches = matches;
        _findCurrent = current;
        _canvas.Invalidate();
    }

    /// <summary>The top of the line holding a view offset, in this view's coordinates, and the line's height (null when that line is hidden).</summary>
    public (double Top, double Height)? OffsetTop(int offset) => _r is { } r && CaretAt(r, offset) is { } c ? (c.Y, c.H) : null;

    private void DrawFind(CanvasDrawingSession ds)
    {
        if (_findMatches.Count == 0) return;
        foreach (var m in _findMatches)
        {
            var current = _findCurrent is { } c && c == m;
            DrawRange(ds, m.Start, m.End, Color.FromArgb(current ? (byte)217 : (byte)89, 0xFF, 0xCC, 0x00));
        }
    }
}
