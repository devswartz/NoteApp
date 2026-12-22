using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

namespace Notivelo.Windows.UiTests;

/// <summary>Pictures of the app under test only. Each window is asked to draw itself (PrintWindow), so nothing of the desktop or of another
/// program is in the file, not even where one lies on top. The UI tests run on a real, logged-in PC and their pictures become CI artifacts:
/// never capture the screen or a screen rectangle here (no FlaUI <c>Capture</c>), and there is no fallback to it when a window can't draw.</summary>
internal static class WindowShot
{
    [StructLayout(LayoutKind.Sequential)] private struct Rect { public int Left, Top, Right, Bottom; }
    private delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc proc, IntPtr lParam);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] private static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out Rect rect, int size);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int value, int size);

    private const uint PwRenderFullContent = 2;          // includes what is drawn with DirectComposition (WinUI)
    private const int DwmExtendedFrameBounds = 9, DwmCloaked = 14;

    /// <summary>A PNG of the process's windows. With <paramref name="frameOf"/> the picture is that window's visible frame (the menus and popups
    /// that lie over it are in it); without, it is large enough for every window of the process.</summary>
    public static void Save(int processId, string path, IntPtr frameOf = default)
    {
        var dpi = SetThreadDpiAwarenessContext(-4);   // per-monitor aware: every rectangle in physical pixels
        try
        {
            var windows = Windows(processId);
            if (windows.Count == 0) throw new InvalidOperationException("the app has no window to capture");
            var canvas = frameOf != default ? Frame(frameOf) : windows.Select(Frame).Aggregate(Rectangle.Union);
            if (canvas.Width <= 0 || canvas.Height <= 0) throw new InvalidOperationException("the app window has no size");
            using var picture = new Bitmap(canvas.Width, canvas.Height, PixelFormat.Format32bppRgb);
            using (var g = Graphics.FromImage(picture))
            {
                // EnumWindows lists the top window first: draw from the bottom up
                for (var i = windows.Count - 1; i >= 0; i--) Draw(g, windows[i], canvas);
            }
            picture.Save(path, ImageFormat.Png);
        }
        finally { if (dpi != default) SetThreadDpiAwarenessContext(dpi); }
    }

    private static List<IntPtr> Windows(int processId)
    {
        var found = new List<IntPtr>();
        EnumWindows((hwnd, _) =>
        {
            GetWindowThreadProcessId(hwnd, out var pid);
            if (pid == processId && IsWindowVisible(hwnd) && !(DwmGetWindowAttribute(hwnd, DwmCloaked, out int cloaked, sizeof(int)) == 0 && cloaked != 0)
                && Frame(hwnd) is { Width: > 0, Height: > 0 }) found.Add(hwnd);
            return true;
        }, default);
        return found;
    }

    /// <summary>The visible frame (without the invisible resize border that GetWindowRect adds), else the window rectangle.</summary>
    private static Rectangle Frame(IntPtr hwnd)
    {
        if (DwmGetWindowAttribute(hwnd, DwmExtendedFrameBounds, out Rect r, Marshal.SizeOf<Rect>()) != 0 || r.Right <= r.Left) GetWindowRect(hwnd, out r);
        return Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom);
    }

    private static void Draw(Graphics canvasGraphics, IntPtr hwnd, Rectangle canvas)
    {
        GetWindowRect(hwnd, out var r);
        var whole = Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom);
        var frame = Frame(hwnd);
        if (whole.Width <= 0 || whole.Height <= 0 || !frame.IntersectsWith(canvas)) return;
        using var own = new Bitmap(whole.Width, whole.Height, PixelFormat.Format32bppRgb);
        using (var g = Graphics.FromImage(own))
        {
            var hdc = g.GetHdc();
            try { if (!PrintWindow(hwnd, hdc, PwRenderFullContent)) throw new InvalidOperationException("the window did not draw itself"); }
            finally { g.ReleaseHdc(hdc); }
        }
        canvasGraphics.DrawImage(own,
            new Rectangle(frame.X - canvas.X, frame.Y - canvas.Y, frame.Width, frame.Height),
            new Rectangle(frame.X - whole.X, frame.Y - whole.Y, frame.Width, frame.Height), GraphicsUnit.Pixel);
    }
}
