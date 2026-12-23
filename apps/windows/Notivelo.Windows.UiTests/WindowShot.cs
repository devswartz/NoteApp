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
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW")] private static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr result);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] private static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] private static extern int GetWindowLong(IntPtr hwnd, int index);
    [StructLayout(LayoutKind.Sequential)] private struct BitmapInfo { public int Size, Width, Height; public short Planes, BitCount; public int Compression, SizeImage, XPels, YPels, ClrUsed, ClrImportant; }
    [DllImport("gdi32.dll")] private static extern IntPtr CreateDIBSection(IntPtr hdc, ref BitmapInfo info, uint usage, out IntPtr bits, IntPtr section, uint offset);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr hdc);
    [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr hdc, IntPtr obj);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr obj);
    [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr hdc);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out Rect rect, int size);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int value, int size);

    private const uint PwRenderFullContent = 2;          // includes what is drawn with DirectComposition (WinUI)
    private const int DwmExtendedFrameBounds = 9, DwmCloaked = 14;
    private const int GwlStyle = -16, WsCaption = 0x00C00000;

    /// <summary>A PNG of the process's windows. With <paramref name="frameOf"/> the picture is that window's visible frame (the menus and popups
    /// that lie over it are in it); without, it is large enough for every window of the process. Hidden and minimised windows are left out, and so is
    /// one that doesn't answer or can't draw, unless it is <paramref name="frameOf"/> or the only one: then this throws and writes no file.</summary>
    public static void Save(int processId, string path, IntPtr frameOf = default)
    {
        var dpi = SetThreadDpiAwarenessContext(-4);   // per-monitor aware: every rectangle in physical pixels
        try
        {
            var desktop = new Rectangle(GetSystemMetrics(76), GetSystemMetrics(77), GetSystemMetrics(78), GetSystemMetrics(79));   // SM_*VIRTUALSCREEN: all screens
            var windows = RunRules.InPicture(TopLevel(), processId, desktop);
            var canvas = RunRules.Canvas(windows, frameOf, desktop);
            using var picture = new Bitmap(canvas.Width, canvas.Height, PixelFormat.Format32bppRgb);
            var drawn = 0;
            using (var g = Graphics.FromImage(picture))
            {
                // EnumWindows lists the top window first: draw from the bottom up
                for (var i = windows.Count - 1; i >= 0; i--)
                {
                    if (Draw(g, windows[i], canvas)) drawn++;
                    else if (windows[i].Handle == frameOf) throw new InvalidOperationException("the app's main window did not draw itself");
                }
            }
            if (drawn == 0) throw new InvalidOperationException("no window of the app drew itself (is it hanging?)");
            picture.Save(path, ImageFormat.Png);
        }
        finally { if (dpi != default) SetThreadDpiAwarenessContext(dpi); }
    }

    private static List<ShotWindow> TopLevel()
    {
        var found = new List<ShotWindow>();
        EnumWindows((hwnd, _) =>
        {
            GetWindowThreadProcessId(hwnd, out var pid);
            var cloaked = DwmGetWindowAttribute(hwnd, DwmCloaked, out int c, sizeof(int)) == 0 && c != 0;
            found.Add(new ShotWindow(hwnd, (int)pid, IsWindowVisible(hwnd), cloaked, IsIconic(hwnd), Frame(hwnd)));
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

    /// <summary>False when the window doesn't answer (PrintWindow would wait for a hanging app without end) or can't draw itself.</summary>
    private static bool Draw(Graphics canvasGraphics, ShotWindow window, Rectangle canvas)
    {
        var hwnd = window.Handle;
        var frame = window.Frame;
        if (SendMessageTimeout(hwnd, 0 /* WM_NULL */, default, default, 2 /* SMTO_ABORTIFHUNG */, 3000, out _) == default) return false;
        if (!GetWindowRect(hwnd, out var r) || r.Right <= r.Left || r.Bottom <= r.Top) return false;
        var whole = Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom);
        // a window with a title bar is opaque, whatever alpha it reports; menus and popups (no title bar) are clear around what they show
        var popup = (GetWindowLong(hwnd, GwlStyle) & WsCaption) != WsCaption;
        if (PrintToPixels(hwnd, whole.Width, whole.Height) is not { } pixels) return false;
        if (popup) RunRules.PopupAlpha(pixels, whole.Width);
        using var own = new Bitmap(whole.Width, whole.Height, popup ? PixelFormat.Format32bppPArgb : PixelFormat.Format32bppRgb);
        var data = own.LockBits(new Rectangle(0, 0, whole.Width, whole.Height), ImageLockMode.WriteOnly, own.PixelFormat);
        try { Marshal.Copy(pixels, 0, data.Scan0, pixels.Length); }   // 32 bits a pixel: the rows have no padding
        finally { own.UnlockBits(data); }
        canvasGraphics.DrawImage(own,
            new Rectangle(frame.X - canvas.X, frame.Y - canvas.Y, frame.Width, frame.Height),
            new Rectangle(frame.X - whole.X, frame.Y - whole.Y, frame.Width, frame.Height), GraphicsUnit.Pixel);
        return true;
    }

    /// <summary>The window's own drawing as 0xAARRGGBB, top row first, or null when it can't draw. Into a bitmap of our own that starts all zero,
    /// which keeps the alpha (a GDI+ Graphics' device context does not).</summary>
    private static int[]? PrintToPixels(IntPtr hwnd, int width, int height)
    {
        var info = new BitmapInfo { Size = Marshal.SizeOf<BitmapInfo>(), Width = width, Height = -height, Planes = 1, BitCount = 32 };
        var bitmap = CreateDIBSection(default, ref info, 0, out var bits, default, 0);
        if (bitmap == default) return null;
        var hdc = CreateCompatibleDC(default);
        try
        {
            var before = SelectObject(hdc, bitmap);
            var drawn = PrintWindow(hwnd, hdc, PwRenderFullContent);
            SelectObject(hdc, before);
            if (!drawn) return null;
            var pixels = new int[width * height];
            Marshal.Copy(bits, pixels, 0, pixels.Length);
            return pixels;
        }
        finally { DeleteDC(hdc); DeleteObject(bitmap); }
    }
}
