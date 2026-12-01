namespace Notivelo.Windows.Text;

/// <summary>View > Full width (PARITY 122, native only: a per-device setting kept in local settings; off is the look so far).</summary>
internal static class FullWidthRules
{
    /// <summary>The narrowest a wide box is drawn (the web's BOX_MIN_W).</summary>
    public const double MinBoxWidth = 120;

    /// <summary>The width a wide box has on a canvas <paramref name="canvasWidth"/> wide when it starts at <paramref name="x"/>: everything to the right edge (the web's wideWidth);
    /// <paramref name="fallback"/> while the canvas has not been measured.</summary>
    public static double WideWidth(double x, double canvasWidth, double fallback)
        => canvasWidth <= 0 ? fallback : Math.Max(MinBoxWidth, Math.Floor(canvasWidth - x));
}
