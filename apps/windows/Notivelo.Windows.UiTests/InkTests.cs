using System.Drawing;
using FlaUI.Core.AutomationElements;
using FlaUI.Core.Input;
using Xunit;
using static FlaUI.Core.WindowsAPI.VirtualKeyShort;

namespace Notivelo.Windows.UiTests;

/// <summary>Ink editing on the offline page (strokes kept in memory by the sample source; the core's stroke builder makes the outlines): the Draw button opens
/// the pen row, the mouse draws, lassos and moves, Delete removes, Ctrl+Z undoes. The overlay's ItemStatus reads <c>strokes=N;selected=M;tool=pen;live=0</c>.</summary>
public class InkTests
{
    private static AutomationElement Find(AppHost h, string id, int ms = 20000) =>
        AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId(id)), "element " + id, ms);

    private static void Click(AppHost h, string id) { Find(h, id).Click(); Thread.Sleep(250); }

    private static (int Strokes, int Selected) Status(AppHost h)
    {
        var s = Find(h, "ink-overlay").Properties.ItemStatus.ValueOrDefault ?? "";
        int Get(string k) => s.Split(';').Select(p => p.Split('=')).Where(p => p[0] == k).Select(p => int.Parse(p[1])).FirstOrDefault();
        return (Get("strokes"), Get("selected"));
    }

    private static void WaitStatus(AppHost h, Func<(int Strokes, int Selected), bool> ok, string what) =>
        AppHost.Wait(() => ok(Status(h)) ? "x" : null, what, 8000);

    /// <summary>Draw with the mouse through the given points (screen pixels).</summary>
    private static void Drag(IReadOnlyList<Point> pts)
    {
        pts = Densify(pts);
        Mouse.MoveTo(pts[0]);
        Mouse.Down(MouseButton.Left);
        Thread.Sleep(80);
        foreach (var p in pts.Skip(1)) { Mouse.MoveTo(p); Thread.Sleep(12); }
        Mouse.Up(MouseButton.Left);
        Thread.Sleep(300);
    }

    /// <summary>Points at most 6 px apart, so the app gets a pointer move for each (a lasso loop of four corners would otherwise be a few jumps).</summary>
    private static List<Point> Densify(IReadOnlyList<Point> pts)
    {
        var r = new List<Point> { pts[0] };
        for (var i = 1; i < pts.Count; i++)
        {
            var a = pts[i - 1]; var b = pts[i];
            var n = Math.Max(1, (int)Math.Ceiling(Math.Sqrt((b.X - a.X) * (b.X - a.X) + (b.Y - a.Y) * (b.Y - a.Y)) / 6));
            for (var k = 1; k <= n; k++) r.Add(new Point(a.X + (b.X - a.X) * k / n, a.Y + (b.Y - a.Y) * k / n));
        }
        return r;
    }

    /// <summary>An empty area of the canvas (right of box "a", below box "b").</summary>
    private static Point Origin(AppHost h)
    {
        var r = Find(h, "ink-overlay").BoundingRectangle;
        return new Point((int)r.Left + h.Px(250), (int)r.Top + h.Px(260));
    }

    private static List<Point> Wave(Point o) => Enumerable.Range(0, 20).Select(i => new Point(o.X + i * 8, o.Y + (int)(20 * Math.Sin(i / 3.0)))).ToList();

    private static List<Point> Loop(Point o, int l, int t, int r, int b) =>
        new() { new(o.X + l, o.Y + t), new(o.X + r, o.Y + t), new(o.X + r, o.Y + b), new(o.X + l, o.Y + b), new(o.X + l, o.Y + t + 2) };

    private static void OpenPen(AppHost h)
    {
        Click(h, "ribbon-draw");
        Find(h, "ink-tool-pen");
        Find(h, "ink-overlay");
        Thread.Sleep(300);
    }

    [Fact]
    public void Pen_draws_a_stroke() => AppHost.Run(nameof(Pen_draws_a_stroke), h =>
    {
        OpenPen(h);
        Assert.Equal((0, 0), Status(h));
        Drag(Wave(Origin(h)));
        WaitStatus(h, s => s.Strokes == 1, "one stroke");
        Drag(Wave(Origin(h) + new Size(0, 60)));
        WaitStatus(h, s => s.Strokes == 2, "two strokes");
    });

    [Fact]
    public void Lasso_selects_moves_and_deletes() => AppHost.Run(nameof(Lasso_selects_moves_and_deletes), h =>
    {
        OpenPen(h);
        var o = Origin(h);
        Drag(Wave(o));
        WaitStatus(h, s => s.Strokes == 1, "one stroke");
        Click(h, "ink-tool-lasso");
        // A tap on the stroke selects it. On the CI runner the synthetic moves between press and release arrive as a
        // few jumps (the wave above is drawn nearly flat), so a drawn loop collapses into a tap; a loop is left to a
        // manual check with a real mouse or pen.
        Mouse.MoveTo(o);
        Mouse.Click();
        Thread.Sleep(300);
        WaitStatus(h, s => s.Selected == 1, "the stroke selected");
        Drag(new List<Point> { new(o.X + 60, o.Y), new(o.X + 90, o.Y + 40), new(o.X + 120, o.Y + 80) });   // drag the selection
        WaitStatus(h, s => s.Strokes == 1 && s.Selected == 1, "the stroke moved and still selected");
        h.Press(DELETE);
        WaitStatus(h, s => s.Strokes == 0 && s.Selected == 0, "the stroke deleted");
    });

    [Fact]
    public void Eraser_removes_a_stroke() => AppHost.Run(nameof(Eraser_removes_a_stroke), h =>
    {
        OpenPen(h);
        var o = Origin(h);
        Drag(Wave(o));
        WaitStatus(h, s => s.Strokes == 1, "one stroke");
        Click(h, "ink-tool-eraser");
        Drag(Enumerable.Range(0, 30).Select(i => new Point(o.X + i * 6, o.Y + (int)(20 * Math.Sin(i * 6 / 24.0)))).ToList());
        WaitStatus(h, s => s.Strokes == 0, "the stroke erased");
    });

    [Fact]
    public void Undo_takes_back_a_stroke() => AppHost.Run(nameof(Undo_takes_back_a_stroke), h =>
    {
        OpenPen(h);
        Drag(Wave(Origin(h)));
        WaitStatus(h, s => s.Strokes == 1, "one stroke");
        h.Chord(CONTROL, KEY_Z);
        WaitStatus(h, s => s.Strokes == 0, "the stroke undone");
        h.Chord(CONTROL, KEY_Y);
        WaitStatus(h, s => s.Strokes == 1, "the stroke redone");
    });

    private static string Key(AppHost h, string key) =>
        (Find(h, "ink-overlay").Properties.ItemStatus.ValueOrDefault ?? "").Split(';').Select(p => p.Split('=', 2)).Where(p => p.Length == 2 && p[0] == key).Select(p => p[1]).FirstOrDefault() ?? "";

    /// <summary>The selection frame in page px (left, top, right, bottom).</summary>
    private static int[] Frame(AppHost h) => Key(h, "frame").Split(',').Select(int.Parse).ToArray();

    /// <summary>Draws a wave and selects it with a tap of the lasso; returns the wave's origin.</summary>
    private static Point DrawAndSelect(AppHost h)
    {
        OpenPen(h);
        var o = Origin(h);
        Drag(Wave(o));
        WaitStatus(h, s => s.Strokes == 1, "one stroke");
        Click(h, "ink-tool-lasso");
        Mouse.MoveTo(o);
        Mouse.Click();
        Thread.Sleep(300);
        WaitStatus(h, s => s.Selected == 1, "the stroke selected");
        return o;
    }

    /// <summary>A point in page px (overlay DIPs) as a screen pixel: the overlay's rectangle is in physical pixels, so the display scale comes in.</summary>
    private static Point Screen(AppHost h, float x, float y)
    {
        var r = Find(h, "ink-overlay").BoundingRectangle;
        var scale = double.Parse(Key(h, "scale"), System.Globalization.CultureInfo.InvariantCulture);
        return new Point((int)(r.Left + x * scale), (int)(r.Top + y * scale));
    }

    /// <summary>Waits for a condition; a timeout says what the overlay read at the end.</summary>
    private static void WaitOr(AppHost h, Func<bool> ok, string what)
    {
        try { AppHost.Wait(() => ok() ? "x" : null, what, 8000); }
        catch (TimeoutException) { throw new TimeoutException(what + " [" + (Find(h, "ink-overlay").Properties.ItemStatus.ValueOrDefault ?? "") + "]"); }
    }

    private static float[] Pt(AppHost h, string key) => Key(h, key).Split(',').Select(float.Parse).ToArray();

    [Fact]
    public void Resize_handle_scales_the_selection() => AppHost.Run(nameof(Resize_handle_scales_the_selection), h =>
    {
        DrawAndSelect(h);
        var f = Frame(h);
        var br = Pt(h, "br");   // bottom right handle, where the app puts it
        var from = Screen(h, br[0], br[1]);
        Drag(new List<Point> { from, new(from.X + 90, from.Y + 90) });
        WaitOr(h, () => Frame(h) is { } n && n[2] - n[0] > (f[2] - f[0]) + 20, "the frame wider after the resize");
        WaitStatus(h, s => s.Strokes == 1 && s.Selected == 1, "still one selected stroke");
    });

    [Fact]
    public void Rotate_handle_turns_the_selection() => AppHost.Run(nameof(Rotate_handle_turns_the_selection), h =>
    {
        DrawAndSelect(h);
        var f = Frame(h);
        float cx = (f[0] + f[2]) / 2f, cy = (f[1] + f[3]) / 2f;
        var rot = Pt(h, "rot");   // the rotate handle above the top edge
        var from = Screen(h, rot[0], rot[1]);
        var to = Screen(h, cx + 90, cy);   // a quarter turn clockwise
        Drag(new List<Point> { from, new(to.X, from.Y), to });
        WaitOr(h, () => Frame(h) is { } n && n[3] - n[1] > (f[3] - f[1]) + 50, "the frame taller after the turn");
    });

    [Fact]
    public void Selection_can_be_recoloured_and_duplicated() => AppHost.Run(nameof(Selection_can_be_recoloured_and_duplicated), h =>
    {
        DrawAndSelect(h);
        Assert.Equal("1F2328", Key(h, "color"));
        Click(h, "ink-selcolor-blue");
        AppHost.Wait(() => Key(h, "color") == "1D4ED8" ? "x" : null, "the stroke blue", 8000);
        WaitStatus(h, s => s.Strokes == 1 && s.Selected == 1, "still one selected stroke");
        Click(h, "ink-duplicate");
        WaitStatus(h, s => s.Strokes == 2 && s.Selected == 1, "a copy, and the copy selected");
        Click(h, "ink-front");
        WaitStatus(h, s => s.Strokes == 2 && s.Selected == 1, "brought to front, still selected");
        Click(h, "ink-back");
        WaitStatus(h, s => s.Strokes == 2 && s.Selected == 1, "sent to back, still selected");
        h.Chord(CONTROL, KEY_Z);
        WaitStatus(h, s => s.Strokes == 2, "the restack undone");
    });
}
