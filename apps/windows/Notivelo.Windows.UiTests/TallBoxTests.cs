using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using FlaUI.Core.AutomationElements;
using FlaUI.Core.Definitions;
using FlaUI.Core.Input;
using Xunit;

namespace Notivelo.Windows.UiTests;

/// <summary>"A very tall text box crashes the Windows app": a box (or an ink layer) was one bitmap as tall as itself, and above the graphics device's largest bitmap
/// (16384 px) the app ended as soon as the page showed, so also at every next start. The sample makes the tall page (NOTIVELO_SAMPLE_TALL,
/// NOTIVELO_SAMPLE_TALL_INK). A machine without a graphics card may have no such limit, so most tests give the app a lower one (NOTIVELO_TEST_MAX_BITMAP), above which
/// it refuses a bitmap as Win2D does. The pictures are the app's own window, kept in memory.</summary>
public class TallBoxTests
{
    private const int LineH = 27;   // a line is 27.2 px, and 33.6 px from one sample line (a paragraph) to the next
    private const int Limit = 3000; // the lower limit: more than the window, far less than the pages here

    private static Dictionary<string, string> Env(int lines = 0, int inkY = 0, int limit = Limit, string theme = "light")
    {
        var env = new Dictionary<string, string> { ["NOTIVELO_TEST_INSTANCE"] = Guid.NewGuid().ToString("N"), ["NOTIVELO_THEME"] = theme };
        if (lines > 0) env["NOTIVELO_SAMPLE_TALL"] = lines.ToString();
        if (inkY > 0) env["NOTIVELO_SAMPLE_TALL_INK"] = inkY.ToString();
        if (limit > 0) env["NOTIVELO_TEST_MAX_BITMAP"] = limit.ToString();
        return env;
    }

    /// <summary>Launch, and wait for the page or for the app to end (a launch that waits for the boxes would only time out).</summary>
    private static AppHost Open(Dictionary<string, string> env)
    {
        var h = AppHost.Launch(env, 1200, 800, readyWhen: a => Ended(a) || Find(a, "box-box-b") is not null);
        Thread.Sleep(3000);   // the page is drawn after it is in the tree
        Alive(h);
        return h;
    }

    private static AutomationElement? Find(AppHost h, string id) => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId(id));

    private static bool Ended(AppHost h)
    {
        try { return Process.GetProcessById(h.ProcessId).HasExited; } catch (ArgumentException) { return true; }
    }

    private static void Alive(AppHost h) => Assert.False(Ended(h), "the app ended by itself");

    // ---- the page: how tall it is and where a part of it is on the screen (UIA cuts a box's rectangle off at the visible part) ----

    private static AutomationElement Page(AppHost h) => AppHost.Wait(() => Find(h, "page-scroll"), "the page");

    /// <summary>The height of all that scrolls, in screen pixels.</summary>
    private static double Extent(AppHost h)
    {
        var p = Page(h);
        return p.BoundingRectangle.Height * 100.0 / p.Patterns.Scroll.Pattern.VerticalViewSize.Value;
    }

    private static void ScrollTo(AppHost h, double percent)
    {
        Page(h).Patterns.Scroll.Pattern.SetScrollPercent(-1, percent);
        Thread.Sleep(1000);
        Alive(h);
    }

    [DllImport("user32.dll")] private static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);

    /// <summary>Screen pixels per page px.</summary>
    private static double Scale(AppHost h) => GetDpiForWindow(h.Window.Properties.NativeWindowHandle.Value) / 96.0;

    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr hwnd);

    private static Bitmap Picture(AppHost h)
    {
        var w = h.Window.BoundingRectangle;
        var bmp = new Bitmap(w.Width, w.Height, PixelFormat.Format32bppRgb);
        using var g = Graphics.FromImage(bmp);
        var dc = g.GetHdc();
        try { Assert.True(PrintWindow(h.Window.Properties.NativeWindowHandle.Value, dc, 2)); } finally { g.ReleaseHdc(dc); }   // 2: with what DirectComposition draws
        return bmp;
    }

    /// <summary>The page's visible part without its scroll bar, in the window's picture.</summary>
    private static Rectangle PageArea(AppHost h)
    {
        var w = h.Window.BoundingRectangle;
        var r = Page(h).BoundingRectangle;
        r.Offset(-w.X, -w.Y);
        r.Width -= 24;
        r.Intersect(new Rectangle(Point.Empty, w.Size));
        return r;
    }

    /// <summary>The page's visible part, as raw pixels.</summary>
    private static byte[] PagePixels(AppHost h)
    {
        using var bmp = Picture(h);
        var r = PageArea(h);
        var d = bmp.LockBits(r, ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
        try
        {
            var all = new byte[r.Width * r.Height * 4];
            for (var y = 0; y < r.Height; y++) Marshal.Copy(d.Scan0 + y * d.Stride, all, y * r.Width * 4, r.Width * 4);
            return all;
        }
        finally { bmp.UnlockBits(d); }
    }

    /// <summary>How many of the pixels differ.</summary>
    private static int Different(byte[] a, byte[] b)
    {
        if (a.Length != b.Length) return int.MaxValue;
        var n = 0;
        for (var i = 0; i < a.Length; i += 4) if (a[i] != b[i] || a[i + 1] != b[i + 1] || a[i + 2] != b[i + 2]) n++;
        return n;
    }

    private static void Save(byte[] pixels, int width, string name)
    {
        try
        {
            using var bmp = new Bitmap(width, pixels.Length / 4 / width, PixelFormat.Format32bppRgb);
            var d = bmp.LockBits(new Rectangle(Point.Empty, bmp.Size), ImageLockMode.WriteOnly, bmp.PixelFormat);
            Marshal.Copy(pixels, 0, d.Scan0, pixels.Length);
            bmp.UnlockBits(d);
            Directory.CreateDirectory(AppHost.ScreenshotDir);
            bmp.Save(Path.Combine(AppHost.ScreenshotDir, name + ".png"));
        }
        catch { }
    }

    /// <summary>Where and how much two pictures (<paramref name="width"/> px wide) differ; null when they are the same.</summary>
    private static string? Difference(byte[] a, byte[] b, int width)
    {
        if (a.Length != b.Length) return "another size";
        int n = 0, most = 0, x0 = int.MaxValue, y0 = int.MaxValue, x1 = -1, y1 = -1;
        for (var i = 0; i < a.Length; i += 4)
        {
            var d = Math.Max(Math.Abs(a[i] - b[i]), Math.Max(Math.Abs(a[i + 1] - b[i + 1]), Math.Abs(a[i + 2] - b[i + 2])));
            if (d == 0) continue;
            int x = i / 4 % width, y = i / 4 / width;
            n++; most = Math.Max(most, d); x0 = Math.Min(x0, x); x1 = Math.Max(x1, x); y0 = Math.Min(y0, y); y1 = Math.Max(y1, y);
        }
        return n == 0 ? null : $"{n} pixels, by at most {most} of 255, in x {x0}-{x1} y {y0}-{y1}";
    }

    /// <summary>How many pixels of this screen rectangle the app drew in another colour than the rectangle's first pixel.</summary>
    private static int Drawn(AppHost h, Rectangle r)
    {
        using var bmp = Picture(h);
        var w = h.Window.BoundingRectangle;
        r.Offset(-w.X, -w.Y);
        Assert.True(new Rectangle(Point.Empty, bmp.Size).Contains(r), $"{r} is not in the window ({bmp.Size})");
        var back = bmp.GetPixel(r.X, r.Y);
        var n = 0;
        for (var y = r.Top; y < r.Bottom; y++)
            for (var x = r.Left; x < r.Right; x++)
            {
                var p = bmp.GetPixel(x, y);
                if (Math.Abs(p.R - back.R) + Math.Abs(p.G - back.G) + Math.Abs(p.B - back.B) > 150) n++;
            }
        return n;
    }

    private static void WaitDrawn(AppHost h, Func<Rectangle> where, string what) => AppHost.Wait(() => Drawn(h, where()) > 30 ? "x" : null, what + " to be drawn", 10000);

    /// <summary>The last (or first) line of box "b" on the screen.</summary>
    private static Rectangle Line(AppHost h, bool last)
    {
        var b = h.B.Bounds;
        int lh = (int)(LineH * Scale(h)), pad = (int)(8 * Scale(h));
        return new Rectangle(b.X + 2, last ? b.Bottom - pad - lh : b.Y + 2, (int)(150 * Scale(h)), lh);
    }

    private static void CheckEnds(AppHost h, int lines)
    {
        Assert.True(Extent(h) > lines * LineH * Scale(h), $"the page is {Extent(h)} px tall");
        WaitDrawn(h, () => Line(h, false), "the first line");
        ScrollTo(h, 50);
        ScrollTo(h, 100);
        WaitDrawn(h, () => Line(h, true), "the last line");
    }

    private static void Run(Dictionary<string, string> env, string name, Action<AppHost> test)
    {
        using var h = Open(env);
        try { test(h); Alive(h); }
        catch { try { h.Shot(name); } catch { } throw; }
    }

    /// <summary>Above 30,000 px and above 100,000 px (no limit that only moved), with the lower limit and with the machine's own.</summary>
    [Theory]
    [InlineData(1200, Limit)]
    [InlineData(3800, Limit)]
    [InlineData(1200, 0)]
    [InlineData(3800, 0)]
    public void A_very_tall_text_box_opens_scrolls_to_its_last_line_and_opens_again(int lines, int limit)
    {
        var data = Path.Combine(Path.GetTempPath(), "notivelo-uitest-tall-" + Guid.NewGuid().ToString("N"));
        var env = Env(lines, limit: limit);
        env["NOTIVELO_DATA_DIR"] = data;
        try
        {
            Run(env, $"tall-{lines}-{limit}", h => CheckEnds(h, lines));
            Run(env, $"tall-{lines}-{limit}-again", h => CheckEnds(h, lines));   // the next start, onto the same page with the same data folder
        }
        finally { try { Directory.Delete(data, true); } catch { } }
    }

    /// <summary>A box in parts looks exactly like the same box in one piece: text, selection and ink, over the parts' edges too, in both themes.</summary>
    [Theory]
    [InlineData("light")]
    [InlineData("dark")]
    public void A_box_drawn_in_parts_looks_the_same_as_in_one_piece(string theme)
    {
        const int lines = 460;   // 15,456 px: below every device's own limit at 100 %
        var places = new[] { 0.0, 3000, 3600, 6000, 9050, 12_000, 20_000 };
        var width = 0;
        var steps = new List<string>();
        // at each place every picture the page shows by itself: two where the caret blinks
        List<List<byte[]>> Pictures(int limit, bool selected)
        {
            var all = new List<List<byte[]>>();
            Run(Env(lines, 3000, limit, theme), $"parts-{theme}-{limit}-{selected}", h =>
            {
                if (selected)
                {
                    h.B.Focus();
                    h.Chord(FlaUI.Core.WindowsAPI.VirtualKeyShort.CONTROL, FlaUI.Core.WindowsAPI.VirtualKeyShort.KEY_A);
                    h.B.WaitFor(x => x.Anchor != x.Head, "everything selected");
                }
                var page = Page(h).BoundingRectangle;
                Mouse.MoveTo(new Point(page.X + (int)(620 * Scale(h)), page.Y + page.Height / 2));   // right of the boxes
                width = PageArea(h).Width;
                foreach (var y in places)
                {
                    WheelTo(h, y * Scale(h));
                    Thread.Sleep(1000);
                    var here = new List<byte[]>();
                    for (var i = 0; i < 12; i++)
                    {
                        var now = PagePixels(h);
                        if (here.All(x => Different(x, now) > 0)) here.Add(now);
                        Thread.Sleep(150);
                    }
                    all.Add(here);
                    steps.Add($"limit {limit}, selected {selected}, around {y} px: at {Page(h).Patterns.Scroll.Pattern.VerticalScrollPercent.Value:0.000} %, {here.Count} pictures");
                }
                if (selected) Assert.True(h.B.State is { Focus: true, Anchor: var from, Head: var to } && from != to, "still selected");
            });
            return all;
        }
        var all = new List<string>();
        List<List<byte[]>>? plain = null;
        foreach (var selected in new[] { false, true })
        {
            var one = Pictures(0, selected);
            var parts = Pictures(Limit, selected);
            Assert.True(Different(one[0][0], one[3][0]) > 1000, "the pictures show different parts of the page");
            for (var i = 0; i < places.Length; i++)
            {
                if (plain is not null && Different(plain[i][0], one[i][0]) < 1000) all.Add($"around {places[i]} px: no selection in the picture");
                foreach (var (from, to, what) in new[] { (one[i], parts[i], "only in one piece"), (parts[i], one[i], "only in parts") })
                    foreach (var x in from.Where(x => to.All(y => Different(x, y) > 0)))
                    {
                        all.Add($"around {places[i]} px, selected {selected}, {what}: {Difference(x, to.MinBy(y => Different(x, y))!, width)}");
                        Save(one[i][0], width, $"parts-{theme}-{selected}-{places[i]}-one");
                        Save(parts[i][0], width, $"parts-{theme}-{selected}-{places[i]}-parts");
                    }
            }
            plain ??= one;
        }
        Assert.True(all.Count == 0, string.Join("\n", all.Concat(steps)));
    }

    /// <summary>Scroll down with the wheel until this distance from the top is in the middle, as a person does (scrolling through UI automation moves the focus to the first box).</summary>
    private static void WheelTo(AppHost h, double fromTop)
    {
        var scroll = Page(h).Patterns.Scroll.Pattern;
        var view = Page(h).BoundingRectangle.Height;
        var goal = Math.Clamp((fromTop - view / 2.0) / (Extent(h) - view) * 100, 0, 100);
        double at = scroll.VerticalScrollPercent.Value;
        for (var i = 0; i < 300 && at < goal - 0.01; i++)
        {
            Mouse.Scroll(-3);
            var before = at;
            for (var quiet = 0; quiet < 3;)   // the wheel's glide
            {
                Thread.Sleep(50);
                double now = scroll.VerticalScrollPercent.Value;
                quiet = now == at ? quiet + 1 : 0;
                at = now;
            }
            if (at == before && i > 2) break;
        }
        Assert.True(at >= goal - 0.5, $"the wheel scrolled to {at:0.0} %, not {goal:0.0} %");
        Alive(h);
    }

    /// <summary>Typing at the end of a tall box: the text goes in, the box grows and the new line is drawn.</summary>
    [Fact]
    public void Typing_at_the_end_of_a_very_tall_text_box_draws_the_new_line() => Run(Env(1200), "tall-typing", h =>
    {
        ClickEnd(h);
        var before = Extent(h);
        h.Press(FlaUI.Core.WindowsAPI.VirtualKeyShort.ENTER);
        h.Type("added below");
        h.B.WaitFor(s => s.Text.EndsWith("The last line\nadded below"), "the typed line");
        ScrollTo(h, 100);
        Assert.True(Extent(h) > before + 20, "the page grew");
        WaitDrawn(h, () => Line(h, true), "the typed line");
    });

    private static void ClickEnd(AppHost h)
    {
        ScrollTo(h, 100);
        var r = Line(h, true);
        Mouse.Click(new Point(h.B.Bounds.Right - 12, r.Y + r.Height / 2));
        h.B.WaitFor(s => s.Focus, "focus");
        h.Press(FlaUI.Core.WindowsAPI.VirtualKeyShort.END);
    }

    /// <summary>A box that grows over the limit while typing, shrinks to one line and grows again (undo).</summary>
    [Fact]
    public void A_box_can_grow_over_the_limit_and_shrink_again() => Run(Env(85), "tall-grow", h =>   // 2,856 px
    {
        ClickEnd(h);
        for (var i = 1; i <= 12; i++)
        {
            h.Press(FlaUI.Core.WindowsAPI.VirtualKeyShort.ENTER);
            h.Type("more " + i);
            Alive(h);
        }
        h.B.WaitFor(s => s.Text.EndsWith("more 12"), "the typed lines");
        ScrollTo(h, 100);
        WaitDrawn(h, () => Line(h, true), "the last typed line");
        h.Chord(FlaUI.Core.WindowsAPI.VirtualKeyShort.CONTROL, FlaUI.Core.WindowsAPI.VirtualKeyShort.KEY_A);
        h.Type("short");
        h.B.WaitText("short");
        ScrollTo(h, 0);
        WaitDrawn(h, () => Line(h, false), "the only line");
        for (var i = 0; i < 6 && h.B.State.Text.Length < 500; i++) { h.Chord(FlaUI.Core.WindowsAPI.VirtualKeyShort.CONTROL, FlaUI.Core.WindowsAPI.VirtualKeyShort.KEY_Z); Thread.Sleep(300); }
        h.B.WaitFor(s => s.Text.Length > 500, "the lines back");
        ScrollTo(h, 100);
        WaitDrawn(h, () => Line(h, true), "the last line");
    });

    /// <summary>Ink: a stroke far down the page makes both ink layers as tall as the page.</summary>
    [Theory]
    [InlineData(40_000, Limit)]
    [InlineData(120_000, Limit)]
    [InlineData(40_000, 0)]
    [InlineData(120_000, 0)]
    public void A_stroke_far_down_the_page_is_drawn(int y, int limit) => Run(Env(inkY: y, limit: limit), $"tall-ink-{y}-{limit}", h =>
    {
        ScrollTo(h, 0);
        var left = h.A.Bounds.X;
        ScrollTo(h, 100);   // the page ends 40 px below the stroke
        Assert.True(Extent(h) > y * Scale(h), $"the page is {Extent(h)} px tall");
        var s = Scale(h);
        var end = Page(h).BoundingRectangle.Bottom;
        WaitDrawn(h, () => new Rectangle(left + (int)(465 * s), end - (int)(75 * s), (int)(110 * s), (int)(65 * s)), "the stroke");   // it runs from x 520, box "a" starts at 40
    });

    /// <summary>The pen row over a tall text box: the layers and the live stroke are as tall as the page too.</summary>
    [Fact]
    public void The_pen_draws_at_the_end_of_a_very_tall_page() => Run(Env(1200), "tall-pen", h =>
    {
        ScrollTo(h, 100);
        AppHost.Wait(() => Find(h, "ribbon-draw"), "the Draw button").Click();
        AppHost.Wait(() => Find(h, "ink-tool-pen"), "the pen");
        AppHost.Wait(() => Find(h, "ink-overlay"), "the ink overlay");
        Thread.Sleep(1000);
        Alive(h);
        ScrollTo(h, 100);
        var b = h.B.Bounds;
        var s = Scale(h);
        var from = new Point(b.Right + (int)(40 * s), b.Bottom - (int)(60 * s));
        Mouse.MoveTo(from);
        Mouse.Down(MouseButton.Left);
        Thread.Sleep(80);
        for (var i = 1; i <= 20; i++) { Mouse.MoveTo(new Point(from.X + i * 5, from.Y)); Thread.Sleep(12); }
        Mouse.Up(MouseButton.Left);
        AppHost.Wait(() => (Find(h, "ink-overlay")?.Properties.ItemStatus.ValueOrDefault ?? "").Contains("strokes=1") ? "x" : null, "one stroke", 8000);
        WaitDrawn(h, () => new Rectangle(from.X - 10, from.Y - 10, 120, 20), "the stroke");
    });
}
