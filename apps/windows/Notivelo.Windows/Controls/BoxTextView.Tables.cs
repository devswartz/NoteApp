using Microsoft.UI.Xaml.Input;
using Windows.Foundation;
using Notivelo.Windows.Text;
using N = Notivelo.Native;

namespace Notivelo.Windows.Controls;

/// <summary>Table cells in a box (apple-left3): the ribbon's merge and split read <c>TableState</c> from the session; merging runs the engine's <c>mergeCells</c> over the
/// selected cells (a text selection that starts and ends in different cells), or, when the selection stays in one cell, over the caret's cell and its neighbour, so merging
/// has a keyboard and menu path that needs no drag.</summary>
internal sealed partial class BoxTextView
{
    /// <summary>The engine's view of the table at the caret (null when the caret is not in a table).</summary>
    public N.TableState? TableStateNow()
    {
        try { return _session.TableState(); } catch (Exception) { return null; }
    }

    /// <summary>Merge: the selected cells; failing that (the selection is inside one cell) the caret's cell with the one to its right, or below with <paramref name="down"/>.</summary>
    public bool MergeCells(bool down = false)
    {
        if (!down && RunCommand("mergeCells")) return true;
        if (CaretCell() is not { } c) return false;
        var bottom = c.Row + c.RowSpan - 1 + (down ? 1 : 0);
        var right = c.Col + c.ColSpan - 1 + (down ? 0 : 1);
        return RunCommand("mergeCells", System.Text.Json.JsonSerializer.Serialize(new { top = c.Row, left = c.Col, bottom, right }));
    }

    /// <summary>The cell of the caret (grid slot and spans), from the document's table shapes.</summary>
    internal TableCell? CaretCell()
    {
        var r = _r;
        if (r is null) return null;
        try
        {
            var doc = DocInfo.Parse(SafeDoc());
            var (li, _) = RunMap.ToLine(r.View.Lines, (int)r.View.Selection.Head);
            foreach (var t in TableMap.Find(r.View.Lines, doc.Tables, doc.TableSpans))
                foreach (var c in t.Cells) if (c.Line == li) return c;
        }
        catch (Exception) { }
        return null;
    }

    /// <summary>"merged=N;tstate=MS" for the UI tests: how many merged cells the box's tables hold, and whether merge (M) and split (S) are offered at the caret.</summary>
    private string TableReadout()
    {
        try
        {
            var n = TableTools.Merged(DocInfo.Parse(SafeDoc()).TableSpans);
            var s = _focused || ReferenceEquals(Target, this) ? TableStateNow() : null;
            return $"{ColumnWidthReadout()};merged={n};tstate={(s is null ? "-" : (s.CanMerge ? "M" : "") + (s.CanSplit ? "S" : "") + (s.HeaderRow ? "H" : ""))}";
        }
        catch (Exception) { return "merged=0;tstate=-"; }
    }
}

// Table column width (the web's column resize handle, left16): dragging the edge between two columns (or the table's right edge) sets the column's width; the new width is shown while
// dragging and written with the core's `setColumnWidth` (one undo step) on release.
internal sealed partial class BoxTextView
{
    /// <summary>One draggable column edge: its hit area, the table (its first line), the column to its left (grid index), that column's left x and width now, and a line in the table.</summary>
    private sealed record ColEdge(Rect Hit, int Table, int Col, double Left, double Width, int CellLine);

    /// <summary>A drag in progress: the width the column has now (a value the layout uses), and where it started.</summary>
    private sealed record ColDrag(int Table, int Col, double Width, double StartX, double StartWidth, int CellLine);

    private readonly List<ColEdge> _colEdges = new();
    private ColDrag? _colDrag;

    private ColEdge? ColEdgeAt(Point p)
    {
        if (!Interactive) return null;
        foreach (var e in _colEdges) if (e.Hit.Contains(p)) return e;
        return null;
    }

    private bool BeginColResize(Point p, PointerRoutedEventArgs e)
    {
        if (ColEdgeAt(p) is not { } edge) return false;
        _colDrag = new ColDrag(edge.Table, edge.Col, edge.Width, p.X, edge.Width, edge.CellLine);
        _root.CapturePointer(e.Pointer);
        return true;
    }

    private void MoveColResize(Point p)
    {
        if (_colDrag is not { } d) return;
        var w = TableColumnRules.Dragged(d.StartWidth, p.X - d.StartX);
        if (Math.Abs(w - d.Width) < 0.5) return;
        _colDrag = d with { Width = w };
        _textRev = ulong.MaxValue; Render();
    }

    private void EndColResize(PointerRoutedEventArgs e)
    {
        if (_colDrag is not { } d) return;
        MoveColResize(e.GetCurrentPoint(_root).Position);
        d = _colDrag ?? d;
        _colDrag = null;
        try { _root.ReleasePointerCapture(e.Pointer); } catch { }
        try
        {
            if (_r is { } r && d.CellLine < r.View.Lines.Length && Math.Abs(d.Width - d.StartWidth) >= 0.5)
            {
                var off = r.View.Lines[d.CellLine].Offset;
                _session.SetViewSelection(off, off);
                RunCommand("setColumnWidth", TableColumnRules.Args(d.Col, d.Width));
            }
        }
        catch (Exception ex) { Log("column resize", ex); }
        _textRev = ulong.MaxValue; Render();
    }

    /// <summary>"colw=a/b/c" for the UI tests: the widths of the caret's table's columns as the core stores them (0 for none).</summary>
    private string ColumnWidthReadout()
    {
        try
        {
            if (!(_focused || ReferenceEquals(Target, this))) return "colw=-";
            var w = _session.ColumnWidths();
            return "colw=" + (w is null ? "-" : string.Join("/", w.Select(x => ((int)Math.Round(x)).ToString())));
        }
        catch (Exception) { return "colw=-"; }
    }
}
