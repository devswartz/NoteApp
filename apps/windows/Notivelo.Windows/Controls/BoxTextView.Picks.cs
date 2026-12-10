using Microsoft.UI.Xaml;
using Notivelo.Windows.Text;
using N = Notivelo.Native;

namespace Notivelo.Windows.Controls;

/// <summary>Picked lines and block drags in one box (left10; the web's linePicks.ts and the block handle's drag). The engine keeps a box's picks (exact ranges beside the selection) and does
/// every edit on them; this draws them (accent at 28 %, as the web's <c>.is-range-picked</c>), asks the page for the other boxes' picks when a key acts on all of them, and moves
/// blocks between boxes (<c>takeBlock</c> here, <c>insertBlockAt</c> there, and the source's <c>undo()</c> when the insert is refused). Picks are per box; the page combines them in reading order.</summary>
internal sealed partial class BoxTextView
{
    private N.ViewRange[] _picks = Array.Empty<N.ViewRange>();
    private N.ViewRange? _dragExtent;
    private bool _ctrlToggle;
    private N.ViewRange[] _ctrlSnapshot = Array.Empty<N.ViewRange>();

    /// <summary>Boxes with picked text (as of the last render).</summary>
    public bool HasPicks => _picks.Length > 0;

    /// <summary>The picked ranges, for the page's drag test.</summary>
    public IReadOnlyList<(int From, int To)> PickSpans => _picks.Select(p => ((int)Math.Min(p.Anchor, p.Head), (int)Math.Max(p.Anchor, p.Head))).ToList();

    /// <summary>The box takes edits (a trashed page does not).</summary>
    public bool Editable => Interactive;

    private void RefreshPicks()
    {
        try { _picks = _session.PickCount() > 0 ? _session.Picks() : Array.Empty<N.ViewRange>(); }
        catch (Exception) { _picks = Array.Empty<N.ViewRange>(); }
    }

    /// <summary>Picked text in the engine's colour of a selection, a little stronger (LOOK 4.4: the web's <c>.is-range-picked</c> is accent at 28 %).</summary>
    private void DrawPicks(Microsoft.Graphics.Canvas.CanvasDrawingSession ds)
    {
        foreach (var p in _picks) DrawRange(ds, (int)Math.Min(p.Anchor, p.Head), (int)Math.Max(p.Anchor, p.Head), Alpha(C("Accent"), 0.28));
        if (_dragExtent is { } d) DrawRange(ds, (int)Math.Min(d.Anchor, d.Head), (int)Math.Max(d.Anchor, d.Head), Alpha(C("Accent"), 0.18));
    }

    /// <summary>Highlight the block a drag has hold of (null: none).</summary>
    public void SetDragHighlight(int line)
    {
        N.ViewRange? ext = null;
        try { if (line >= 0 && _r is { } r && line < r.View.Lines.Length) ext = _session.BlockExtent(r.View.Lines[line].Offset); } catch (Exception) { }
        _dragExtent = ext;
        _canvas.Invalidate();
    }

    /// <summary>The view offset of a line's start (where the engine finds the line's block).</summary>
    public uint LineOffset(int line) => _r is { } r && line >= 0 && line < r.View.Lines.Length ? r.View.Lines[line].Offset : 0;

    /// <summary>The lines and view range of the block holding a line.</summary>
    public BlockSpan? BlockSpanAt(int line) => _r is { } r ? BlockOps.Of(r.View.Lines, line) : null;

    /// <summary>Drop the picks of this box (the page clears every box on a plain click).</summary>
    public void ClearPicks(bool collapse)
    {
        if (!Interactive) return;
        try { _session.PickClear(collapse); Render(); } catch (Exception e) { Log("pick clear", e); }
    }

    /// <summary>Ctrl+Shift+Space (or "Pick this line"): pick the caret's line, or unpick the picked text on it.</summary>
    public bool PickCaretLine()
    {
        if (!Interactive) return false;
        try
        {
            if (_composing || _r?.View.Marked is not null) { _session.FinishComposition(); _composing = false; _ime.Clear(); }
            var ok = _session.PickToggleLine(_r!.View.Selection.Head);
            Render();
            return ok;
        }
        catch (Exception e) { Log("pick line", e); return false; }
    }

    // ---- gestures -----------------------------------------------------------------------------------------------------------------

    /// <summary>A Ctrl-press (not on a link, not with Alt or Shift): the earlier selection is kept as a pick. A single click also toggles the line, so Ctrl-click on lines picks them;
    /// the second click of a double-click or a drag takes that back (the web's rule: a click alone adds nothing, a word, a drag or a line does).</summary>
    private void CtrlPress(int clicks, int off)
    {
        if (clicks == 1)
        {
            _ctrlSnapshot = _session.Picks();
            _session.PickClick((uint)off);
            _session.PickToggleLine((uint)off);
            _ctrlToggle = true;
        }
        else
        {
            UndoCtrlToggle();
            if (clicks == 2) _session.PickClick((uint)off);   // the word that follows is the live selection; the next Ctrl-press picks it
        }
    }

    private void UndoCtrlToggle()
    {
        if (!_ctrlToggle) return;
        _ctrlToggle = false;
        try
        {
            _session.PickClear(false);
            foreach (var p in _ctrlSnapshot) _session.PickAdd(Math.Min(p.Anchor, p.Head), Math.Max(p.Anchor, p.Head));
        }
        catch (Exception e) { Log("pick undo", e); }
    }

    // ---- keys and clipboard on the page's picks ---------------------------------------------------------------------------------

    /// <summary>The keys that act on picks while any box of the page has some: Delete and Backspace, Cut and Copy, Tab and Shift+Tab, Alt+Shift+Up and Down, Esc.
    /// The picks of every box act, in reading order; this box's live selection acts too.</summary>
    private bool HandlePickKey(string name, bool ctrl, bool alt, bool shift)
    {
        if (Notivelo.Windows.Views.PageView.Current is not { } pv || !pv.PicksOnPage()) return false;
        var views = pv.PickViews(this);
        if (ctrl && !alt && name is "c" or "x") { PickClipboard(views, name == "x"); return true; }
        if (ctrl) return false;
        if (name == "Escape" && !alt && !shift) { pv.ClearAllPicks(true); return true; }
        if (name is "Delete" or "Backspace" && !alt && !shift) { foreach (var v in views) v.PickEdit(s => s.PickDelete()); return true; }
        if (name == "Tab" && !alt) { foreach (var v in views) v.PickEdit(s => shift ? s.PickOutdent() : s.PickIndent()); return true; }
        if (alt && shift && name is "ArrowUp" or "ArrowDown") { foreach (var v in views) v.PickEdit(s => s.PickMove(name == "ArrowUp")); return true; }
        return false;
    }

    internal bool PickEdit(Func<N.EditorSession, bool> edit) => BlockEdit(edit);

    /// <summary>Copy (or cut) every box's picks to the clipboard, joined in reading order.</summary>
    internal static void PickClipboard(IReadOnlyList<BoxTextView> views, bool cut)
    {
        var parts = new List<(string, string)>();
        foreach (var v in views)
        {
            if (!v.Interactive) continue;
            try
            {
                if (v._r!.View.Marked is not null) v._session.FinishComposition();
                var d = cut ? v._session.PickCut() : v._session.PickCopy();
                parts.Add((d.Text, d.Html));
                v.Render();
            }
            catch (Exception e) { Log("pick copy", e); }
        }
        var (text, html) = PickRules.Join(parts);
        WriteClipboard(text, html, cut);
    }

    // ---- block moves, here and between boxes ----------------------------------------------------------------------------------

    /// <summary>Move the block of a line before or after the block of another line in this box (the engine's <c>moveBlock</c>, one undo step).</summary>
    public bool BlockMoveTo(int line, int toLine, bool after) => BlockEdit(s => s.MoveBlock(LineOffset(line), LineOffset(toLine), after));

    /// <summary>Drag the picks of this box to a line of this box (the engine's <c>pickMoveTo</c>, one undo step).</summary>
    public bool PickMoveTo(int toLine, bool after) => BlockEdit(s => s.PickMoveTo(LineOffset(toLine), after));

    /// <summary>Take a block (or the picks) out of one box and put it before or after a line's block in another. The source's own undo puts it back when the insert is refused; the page's undo
    /// undoes both together (<c>linkUndoSteps</c>, left19; not linked on the failure path).</summary>
    public static bool MoveAcross(BoxTextView from, int line, bool picks, BoxTextView to, int toLine, bool after, N.LivePage? live = null)
    {
        if (!from.Interactive || !to.Interactive) return false;
        try
        {
            if (from._composing || from._r?.View.Marked is not null) { from._session.FinishComposition(); from._composing = false; from._ime.Clear(); }
            var slice = picks ? from._session.TakePicks() : from._session.TakeBlock(from.LineOffset(line));
            if (slice is null) return false;
            var ok = false;
            try { ok = to._session.InsertBlockAt(to.LineOffset(toLine), slice, after); }
            catch (Exception e) { Log("insert block", e); }
            if (!ok) from._session.Undo();
            else LinkSteps(live, from._session, to._session);
            from.Render(); to.Render();
            return ok;
        }
        catch (Exception e) { Log("move across", e); return false; }
    }

    /// <summary>Drag the picks of several boxes (in reading order, none of them the target) to a line of another box: <c>takePicks</c> in each, <c>mergeBlockSlices</c>, one <c>insertBlockAt</c>, then
    /// the page's undo takes it all back in one step. A refused insert puts each source back with its own undo, last first (not linked).</summary>
    public static bool MovePicksAcross(IReadOnlyList<BoxTextView> sources, BoxTextView to, int toLine, bool after, N.LivePage? live)
    {
        if (!to.Interactive || sources.Count == 0 || sources.Any(s => !s.Interactive || ReferenceEquals(s, to))) return false;
        var taken = new List<(BoxTextView View, N.BlockSlice Slice)>();
        try
        {
            foreach (var s in sources)
            {
                if (s._composing || s._r?.View.Marked is not null) { s._session.FinishComposition(); s._composing = false; s._ime.Clear(); }
                if (s._session.TakePicks() is { } slice) taken.Add((s, slice));
            }
            if (taken.Count == 0) return false;
            var ok = false;
            try
            {
                var merged = taken.Count == 1 ? taken[0].Slice : N.NvCore.MergeBlockSlices(taken.Select(t => t.Slice).ToArray());
                ok = to._session.InsertBlockAt(to.LineOffset(toLine), merged, after);
            }
            catch (Exception e) { Log("insert picks", e); }
            if (ok) LinkSteps(live, taken.Select(t => t.View._session).Append(to._session).ToArray());
            else for (var i = taken.Count - 1; i >= 0; i--) { try { taken[i].View._session.Undo(); } catch (Exception e) { Log("undo take", e); } }
            foreach (var t in taken) t.View.Render();
            to.Render();
            return ok;
        }
        catch (Exception e)
        {
            Log("move picks across", e);
            for (var i = taken.Count - 1; i >= 0; i--) { try { taken[i].View._session.Undo(); } catch (Exception) { } }
            return false;
        }
    }

    /// <summary>Make the edits of a move one undo step of the page: sessions in the order their edits were made (each once per edit). Nothing to do without a live page.</summary>
    internal static void LinkSteps(N.LivePage? live, params N.EditorSession[] sessions)
    {
        if (live is null) return;
        try { live.LinkUndoSteps(sessions); }
        catch (Exception e) { Log("link undo", e); }
    }
}
