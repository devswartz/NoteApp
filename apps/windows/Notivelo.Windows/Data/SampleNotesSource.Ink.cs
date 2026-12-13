using Notivelo.Native;

namespace Notivelo.Windows.Data;

/// <summary>Offline test mode: ink kept in memory per page (the core's stroke builder makes the outlines; hit tests are done on the outline points),
/// with a snapshot undo, so the UI tests can draw, lasso, delete and undo without a server. Apple's InkSession calls, answered locally.</summary>
public sealed partial class SampleNotesSource
{
    private readonly Dictionary<string, List<InkStroke>> _ink = new();
    private readonly Dictionary<string, (Stack<List<InkStroke>> Undo, Stack<List<InkStroke>> Redo)> _inkHistory = new();
    private int _inkSeq;

    private static InkStroke Measured(InkStroke s)
    {
        float x0 = float.MaxValue, y0 = float.MaxValue, x1 = float.MinValue, y1 = float.MinValue;
        foreach (var (x, y, r) in Points(s.Ops)) { x0 = Math.Min(x0, x - r); y0 = Math.Min(y0, y - r); x1 = Math.Max(x1, x + r); y1 = Math.Max(y1, y + r); }
        return x0 > x1 ? s : s with { MinX = x0, MinY = y0, MaxX = x1, MaxY = y1 };
    }

    /// <summary>The outline's points (a circle's centre with its radius).</summary>
    private static IEnumerable<(float X, float Y, float R)> Points(float[] ops)
    {
        for (var i = 0; i < ops.Length;)
            switch ((int)ops[i])
            {
                case 0 or 1 when i + 2 < ops.Length: yield return (ops[i + 1], ops[i + 2], 0); i += 3; break;
                case 2 when i + 3 < ops.Length: yield return (ops[i + 1], ops[i + 2], ops[i + 3]); i += 4; break;
                case 0 or 1 or 2: i = ops.Length; break;
                default: i++; break;
            }
    }

    private List<InkStroke> Strokes(string pageId) => _ink.TryGetValue(pageId, out var l) ? l : _ink[pageId] = DemoInk(pageId).ToList();

    public IReadOnlyList<InkStroke> InkOf(string pageId) => Offline ? Strokes(pageId).ToList() : DemoInk(pageId);

    public bool CanInk(string pageId) => Offline;

    /// <summary>The sample's PDF printout: a two-page form on "Settings and ink", under the ink (the pictures are drawn on first use, PrintoutLayer.SamplePagePng).</summary>
    public IReadOnlyList<PrintoutPage> PrintoutsOf(string pageId) => Bdd ? (_bddPrintouts.TryGetValue(pageId, out var bl) ? bl.ToList() : Array.Empty<PrintoutPage>()) : pageId != "settings-ink" ? Array.Empty<PrintoutPage>() : new[]
    {
        new PrintoutPage("po-1", "po-set", "/uploads/sample-lease.pdf", "Lease.pdf", 1, 2, "/uploads/sample-printout-1.png", 0, 300, 420, 594, true),
        new PrintoutPage("po-2", "po-set", "/uploads/sample-lease.pdf", "Lease.pdf", 2, 2, "/uploads/sample-printout-2.png", 0, 910, 420, 594, true),
    };

    public bool CanInsertPrintout(string pageId) => Offline;

    public System.Threading.Tasks.Task<string?> InsertPrintout(string pageId, string file, string name, IReadOnlyList<PrintoutSheetIn> sheets, double below)
    {
        if (Bdd) return BddInsertPrintout(pageId, file, name, sheets, below);
        Log($"printout {name} {sheets.Count} {string.Join(",", sheets.Select(s => $"{s.Pw:0.##}x{s.Ph:0.##}"))}");
        return System.Threading.Tasks.Task.FromResult<string?>(null);
    }

    /// <summary>Snapshot for undo before a change.</summary>
    private List<InkStroke> Edit(string pageId)
    {
        var cur = Strokes(pageId);
        if (!_inkHistory.TryGetValue(pageId, out var h)) _inkHistory[pageId] = h = (new(), new());
        h.Undo.Push(cur.ToList()); h.Redo.Clear();
        return cur;
    }

    public bool AddInkStroke(string pageId, InkStrokeBuilder builder, byte tool, uint color)
    {
        if (!Offline || builder.PointCount() == 0) return false;
        var list = Edit(pageId);
        list.Add(Measured(new InkStroke("n" + _inkSeq++, tool == 1, color, builder.Preview(Array.Empty<float>()), 0, 0)));
        return true;
    }

    public bool EraseInk(string pageId, float[] track, float radius, bool partial)
    {
        if (!Offline) return false;
        var hit = Strokes(pageId).Where(s => Touches(s, track, radius)).Select(s => s.Id).ToList();
        return hit.Count == 0 || DeleteInkStrokes(pageId, hit);
    }

    private static bool Touches(InkStroke s, float[] track, float radius)
    {
        for (var i = 0; i + 1 < track.Length; i += 2)
        {
            float x = track[i], y = track[i + 1];
            if (x < s.MinX - radius || x > s.MaxX + radius || y < s.MinY - radius || y > s.MaxY + radius) continue;
            if (Points(s.Ops).Any(p => Math.Abs(p.X - x) <= radius + 2 && Math.Abs(p.Y - y) <= radius + 2)) return true;
        }
        return false;
    }

    public IReadOnlyList<string> InkHitLasso(string pageId, float[] polygon)
    {
        if (!Offline) return Array.Empty<string>();
        var res = new List<string>();
        foreach (var s in Strokes(pageId))
        {
            var pts = Points(s.Ops).ToList();
            if (pts.Count > 0 && pts.Count(p => Inside(polygon, p.X, p.Y)) * 2 >= pts.Count) res.Add(s.Id);
        }
        return res;
    }

    private static bool Inside(float[] poly, float x, float y)
    {
        var inside = false;
        var n = poly.Length / 2;
        for (int i = 0, j = n - 1; i < n; j = i++)
        {
            float xi = poly[i * 2], yi = poly[i * 2 + 1], xj = poly[j * 2], yj = poly[j * 2 + 1];
            if ((yi > y) != (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
        }
        return inside;
    }

    public IReadOnlyList<string> InkHitPoint(string pageId, float x, float y, float radius) =>
        Offline ? Strokes(pageId).Where(s => Touches(s, new[] { x, y }, radius)).Select(s => s.Id).ToList() : Array.Empty<string>();

    public IReadOnlyList<(string OldId, string NewId)>? MoveInkStrokes(string pageId, IReadOnlyList<string> ids, float dx, float dy)
    {
        if (!Offline) return null;
        var list = Edit(pageId);
        var moved = new List<(string, string)>();
        for (var i = 0; i < list.Count; i++)
        {
            if (!ids.Contains(list[i].Id)) continue;
            var s = list[i];
            var ops = (float[])s.Ops.Clone();
            for (var k = 0; k < ops.Length;)
                switch ((int)ops[k])
                {
                    case 0 or 1 when k + 2 < ops.Length: ops[k + 1] += dx; ops[k + 2] += dy; k += 3; break;
                    case 2 when k + 3 < ops.Length: ops[k + 1] += dx; ops[k + 2] += dy; k += 4; break;
                    case 0 or 1 or 2: k = ops.Length; break;
                    default: k++; break;
                }
            var id = "n" + _inkSeq++;
            list[i] = s with { Id = id, Ops = ops, MinX = s.MinX + dx, MaxX = s.MaxX + dx, MinY = s.MinY + dy, MaxY = s.MaxY + dy };
            moved.Add((s.Id, id));
        }
        return moved;
    }

    /// <summary>Applies x' = a x + c y + e, y' = b x + d y + f to the outline; circle radii scale by the area factor (the core scales widths the same way).</summary>
    private static float[] Mapped(float[] ops, float[] m)
    {
        float a = m[0], b = m[1], c = m[2], d = m[3], e = m[4], f = m[5];
        var k = (float)Math.Sqrt(Math.Abs(a * d - b * c));
        var r = (float[])ops.Clone();
        for (var i = 0; i < r.Length;)
            switch ((int)r[i])
            {
                case 0 or 1 when i + 2 < r.Length: { float x = r[i + 1], y = r[i + 2]; r[i + 1] = a * x + c * y + e; r[i + 2] = b * x + d * y + f; i += 3; break; }
                case 2 when i + 3 < r.Length: { float x = r[i + 1], y = r[i + 2]; r[i + 1] = a * x + c * y + e; r[i + 2] = b * x + d * y + f; r[i + 3] *= k; i += 4; break; }
                case 0 or 1 or 2: i = r.Length; break;
                default: i++; break;
            }
        return r;
    }

    /// <summary>Replaces the given strokes with new ones (new ids, same place in the order) made by <paramref name="make"/>; the new ids.</summary>
    private IReadOnlyList<string>? Rewrite(string pageId, IReadOnlyList<string> ids, Func<InkStroke, InkStroke> make)
    {
        if (!Offline || ids.Count == 0) return null;
        var list = Edit(pageId);
        var made = new List<string>();
        for (var i = 0; i < list.Count; i++)
        {
            if (!ids.Contains(list[i].Id)) continue;
            var s = Measured(make(list[i]) with { Id = "n" + _inkSeq++ });
            list[i] = s; made.Add(s.Id);
        }
        return made;
    }

    public IReadOnlyList<string>? TransformInk(string pageId, IReadOnlyList<string> ids, float[] matrix) =>
        matrix.Length < 6 ? null : Rewrite(pageId, ids, s => s with { Ops = Mapped(s.Ops, matrix) });

    public IReadOnlyList<string>? RestyleInk(string pageId, IReadOnlyList<string> ids, uint color) => Rewrite(pageId, ids, s => s with { Color = color });

    public IReadOnlyList<string>? DuplicateInk(string pageId, IReadOnlyList<string> ids, float dx, float dy)
    {
        if (!Offline || ids.Count == 0) return null;
        var list = Edit(pageId);
        var made = new List<string>();
        foreach (var s in list.Where(s => ids.Contains(s.Id)).ToList())
        {
            var c = Measured(s with { Id = "n" + _inkSeq++, Ops = Mapped(s.Ops, new[] { 1f, 0f, 0f, 1f, dx, dy }) });
            list.Add(c); made.Add(c.Id);
        }
        return made;
    }

    public IReadOnlyList<string>? InkToFront(string pageId, IReadOnlyList<string> ids) => Restack(pageId, ids, true);
    public IReadOnlyList<string>? InkToBack(string pageId, IReadOnlyList<string> ids) => Restack(pageId, ids, false);

    private IReadOnlyList<string>? Restack(string pageId, IReadOnlyList<string> ids, bool front)
    {
        if (!Offline || ids.Count == 0) return null;
        var list = Edit(pageId);
        var moved = list.Where(s => ids.Contains(s.Id)).Select(s => s with { Id = "n" + _inkSeq++ }).ToList();
        list.RemoveAll(s => ids.Contains(s.Id));
        if (front) list.AddRange(moved); else list.InsertRange(0, moved);
        return moved.Select(s => s.Id).ToList();
    }

    public bool DeleteInkStrokes(string pageId, IReadOnlyList<string> ids)
    {
        if (!Offline) return false;
        Edit(pageId).RemoveAll(s => ids.Contains(s.Id));
        return true;
    }

    /// <summary>Ink steps only: null (the box's own undo) when this page has none in that direction.</summary>
    public bool? PageUndo(string pageId, bool undo)
    {
        if (!Offline || !_inkHistory.TryGetValue(pageId, out var h)) return null;
        var from = undo ? h.Undo : h.Redo; var to = undo ? h.Redo : h.Undo;
        if (from.Count == 0) return null;
        to.Push(Strokes(pageId).ToList());
        _ink[pageId] = from.Pop();
        return true;
    }

    public bool? CanPageUndo(string pageId, bool undo) =>
        Offline && _inkHistory.TryGetValue(pageId, out var h) && (undo ? h.Undo : h.Redo).Count > 0 ? true : null;
}
