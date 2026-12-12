using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using Microsoft.Graphics.Canvas;
using Microsoft.Graphics.Canvas.Svg;
using Microsoft.UI.Input;
using Microsoft.UI.Xaml.Controls;
using Windows.Foundation;

namespace Notivelo.Windows.Controls;

/// <summary>The open hand (over a row's move grip) and the closed hand (while the row is held and dragged): the web's
/// <c>cursor: grab</c> / <c>grabbing</c>. Windows has no such system cursors (InputSystemCursorShape stops at Hand, the
/// pointing hand), so they are drawn here from Lucide's hand and hand-grab (white halo, dark line, as the system cursors)
/// into an HCURSOR and turned into an <see cref="InputCursor"/> with the Windows App SDK's IInputCursorStaticsInterop. If
/// that fails the pointing hand and the four-way arrow stand in.</summary>
internal static class GrabCursors
{
    private const string OpenPaths =
        "M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2 M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2 M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8 " +
        "M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15";
    private const string ClosedPaths =
        "M18 11.5V9a2 2 0 0 0-2-2a2 2 0 0 0-2 2v1.4 M14 10V8a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2 M10 9.9V9a2 2 0 0 0-2-2a2 2 0 0 0-2 2v5 " +
        "M6 14a2 2 0 0 0-2-2a2 2 0 0 0-2 2 M18 11a2 2 0 1 1 4 0v3a8 8 0 0 1-8 8h-4a8 8 0 0 1-8-8 2 2 0 1 1 4 0";

    private static readonly Dictionary<(bool Closed, int Px), InputCursor> Cache = new();

    /// <summary>The open hand, for a grip under the pointer (scale: the XamlRoot's rasterization scale).</summary>
    public static InputCursor Open(double scale = 1) => Get(false, scale);

    /// <summary>The closed hand, while a row is held.</summary>
    public static InputCursor Closed(double scale = 1) => Get(true, scale);

    private static InputCursor Get(bool closed, double scale)
    {
        var px = Math.Clamp((int)Math.Round(32 * (scale > 0 ? scale : 1)), 32, 128);
        if (Cache.TryGetValue((closed, px), out var c)) return c;
        InputCursor made;
        try { made = Make(closed ? ClosedPaths : OpenPaths, px); }
        catch (Exception) { made = InputSystemCursor.Create(closed ? InputSystemCursorShape.SizeAll : InputSystemCursorShape.Hand); }
        Cache[(closed, px)] = made;
        return made;
    }

    private static InputCursor Make(string paths, int px)
    {
        // a 28-unit view round the 24-unit icon, so the halo isn't clipped
        var svg = "<svg xmlns='http://www.w3.org/2000/svg' width='" + px + "' height='" + px + "' viewBox='-2 -2 28 28' fill='none' " +
                  "stroke-linecap='round' stroke-linejoin='round'>" +
                  "<path d='" + paths + "' stroke='#FFFFFF' stroke-width='4.6'/>" +
                  "<path d='" + paths + "' stroke='#000000' stroke-width='1.9'/></svg>";
        var device = CanvasDevice.GetSharedDevice();
        byte[] bgra;
        using (var target = new CanvasRenderTarget(device, px, px, 96))
        {
            using (var ds = target.CreateDrawingSession())
            {
                ds.Clear(Microsoft.UI.Colors.Transparent);
                using var doc = CanvasSvgDocument.LoadFromXml(device, svg);
                ds.DrawSvg(doc, new Size(px, px));
            }
            bgra = target.GetPixelBytes();
        }
        // Win2D gives premultiplied alpha; a cursor's colour bitmap is straight alpha
        for (var i = 0; i + 3 < bgra.Length; i += 4)
        {
            var a = bgra[i + 3];
            if (a is 0 or 255) continue;
            bgra[i] = (byte)Math.Min(255, bgra[i] * 255 / a);
            bgra[i + 1] = (byte)Math.Min(255, bgra[i + 1] * 255 / a);
            bgra[i + 2] = (byte)Math.Min(255, bgra[i + 2] * 255 / a);
        }
        var color = CreateBitmap(px, px, 1, 32, bgra);
        var mask = CreateBitmap(px, px, 1, 1, new byte[((px + 15) / 16) * 2 * px]);
        try
        {
            // the hot spot: the middle of the palm
            var info = new IconInfo { fIcon = false, xHotspot = px * 14 / 28, yHotspot = px * 14 / 28, hbmMask = mask, hbmColor = color };
            var hcursor = CreateIconIndirect(ref info);
            if (hcursor == IntPtr.Zero) throw new InvalidOperationException("CreateIconIndirect failed");
            try { return FromHCursor(hcursor); }
            finally { DestroyIcon(hcursor); }   // the InputCursor keeps its own copy
        }
        finally
        {
            DeleteObject(color);
            DeleteObject(mask);
        }
    }

    /// <summary>IInputCursorStaticsInterop::CreateFromHCursor (Microsoft.UI.Input.InputCursor.Interop.h): slot 6, after
    /// IUnknown's 3 and IInspectable's 3.</summary>
    private static unsafe InputCursor FromHCursor(IntPtr hcursor)
    {
        var factory = WinRT.ActivationFactory.Get("Microsoft.UI.Input.InputCursor");
        var iid = new Guid("ac6f5065-90c4-46ce-beb7-05e138e54117");
        Marshal.ThrowExceptionForHR(Marshal.QueryInterface(factory.ThisPtr, ref iid, out var interop));
        try
        {
            var vtable = *(IntPtr**)interop;
            var create = (delegate* unmanaged[Stdcall]<IntPtr, IntPtr, IntPtr*, int>)vtable[6];
            IntPtr result;
            Marshal.ThrowExceptionForHR(create(interop, hcursor, &result));
            return InputCursor.FromAbi(result);
        }
        finally { Marshal.Release(interop); }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IconInfo
    {
        [MarshalAs(UnmanagedType.Bool)] public bool fIcon;
        public int xHotspot;
        public int yHotspot;
        public IntPtr hbmMask;
        public IntPtr hbmColor;
    }

    [DllImport("gdi32.dll")] private static extern IntPtr CreateBitmap(int width, int height, uint planes, uint bitsPerPixel, byte[] bits);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr obj);
    [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr CreateIconIndirect(ref IconInfo info);
    [DllImport("user32.dll")] private static extern bool DestroyIcon(IntPtr icon);
}

/// <summary>A Button whose pointer cursor can be set (ProtectedCursor is protected): the page's task circles take the pointing
/// hand, the block handle the open and closed hand.</summary>
internal sealed class CursorButton : Button
{
    public InputCursor? Cursor { set { try { ProtectedCursor = value; } catch (Exception) { } } }

    /// <summary>The XamlRoot's rasterization scale (1 before the button is shown).</summary>
    public double Scale => XamlRoot?.RasterizationScale ?? 1;
}
