using Microsoft.UI.Xaml;
using Windows.Foundation;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Controls;

// left14: Enter on a selected box edits it again with the caret at the end of its text (the web's focusBox(id, 'end')); toggles open and close.
internal sealed partial class BoxTextView
{
    /// <summary>Take the keyboard with the caret after the last character.</summary>
    public void FocusAtEnd()
    {
        try
        {
            var n = (uint)_session.ViewRender().View.Text.Length;
            _session.SetViewSelection(n, n);
        }
        catch (Exception e) { Log("focus at end", e); }
        Focus(FocusState.Programmatic);
        Render();
    }

    /// <summary>Take the keyboard with the caret before the first character (Tab from the box before; Mac audit #25).</summary>
    public void FocusAtStart()
    {
        try { _session.SetViewSelection(0, 0); }
        catch (Exception e) { Log("focus at start", e); }
        Focus(FocusState.Programmatic);
        Render();
    }

    // ---- toggles: a click on the arrow (or the block menu) opens or closes one; the state is the reader's, never saved (the web's Toggle is persist: false) ----

    private HashSet<int> _toggleFlips = new();
    private int _toggleCount;
    private string _toggleStates = "";

    /// <summary>Called by the layout with the toggles in the document: states drop when toggles are added or removed.</summary>
    private void SyncToggles(int count)
    {
        _toggleFlips = ToggleRules.KeepFlips(_toggleFlips, _toggleCount, count);
        _toggleCount = count;
    }

    /// <summary>The layout records each toggle's shown state ('o' open, 'c' closed) for the status readout.</summary>
    private void NoteToggle(bool open) => _toggleStates += open ? "o" : "c";

    /// <summary>The toggle a line belongs to, or -1.</summary>
    internal int ToggleOfLine(int line)
    {
        if (_r is not { } r) return -1;
        return ToggleRules.IndexOfLine(r.View.Lines.Select(l => (Metrics.InSummary(l), Metrics.InDetailsContent(l))).ToList(), line);
    }

    /// <summary>Whether that toggle shows its content now.</summary>
    internal bool ToggleIsOpen(int index) => index >= 0 && index < _toggleStates.Length && _toggleStates[index] == 'o';

    /// <summary>Open a closed toggle or close an open one (a view change; the document is not touched).</summary>
    internal void FlipToggle(int index)
    {
        if (index < 0 || index >= _toggleCount) return;
        if (!_toggleFlips.Remove(index)) _toggleFlips.Add(index);
        _textRev = ulong.MaxValue;
        Render();
    }

    /// <summary>The toggle whose arrow is under the point, or -1.</summary>
    private int ToggleArrowAt(Point p)
    {
        foreach (var d in _decos)
            if (d.Kind == DecoKind.ToggleArrow && d.Line >= 0 && d.Rect.Contains(p)) return ToggleOfLine(d.Line);
        return -1;
    }

    /// <summary>The line of the checklist item whose box is under the point (a little wider than drawn), or -1.</summary>
    private int CheckboxAt(Point p)
    {
        foreach (var d in _decos)
        {
            if (d.Kind != DecoKind.Checkbox || d.Line < 0) continue;
            var r = d.Rect;
            if (p.X >= r.X - 4 && p.X <= r.Right + 4 && p.Y >= r.Y - 4 && p.Y <= r.Bottom + 4) return d.Line;
        }
        return -1;
    }

    /// <summary>Tick or untick the checklist item on that line (its `checked` attribute; saved and synced like any edit).</summary>
    private void ToggleChecked(int line)
    {
        if (_r is not { } r || line < 0 || line >= r.View.Lines.Length) return;
        try { if (_session.ToggleChecked(r.View.Lines[line].Offset)) Render(); }
        catch (Exception e) { Log("toggle checked", e); }
    }
}
