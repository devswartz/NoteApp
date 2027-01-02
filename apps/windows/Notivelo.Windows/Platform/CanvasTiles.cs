namespace Notivelo.Windows.Platform;

/// <summary>How a canvas is split when it is larger than the graphics device's largest bitmap (16384 physical px on most devices, so a text box of some 500 short paragraphs at
/// 100 %). Plain arithmetic, in DIPs unless named px. Below the limit nothing is split.</summary>
internal static class CanvasTiles
{
    /// <summary>No device's limit is above this one (Direct3D), and none is below <see cref="EveryDevice"/>.</summary>
    public const int Largest = 16384, EveryDevice = 2048;
    /// <summary>A tile's side at most (physical px): a screen needs one or two, and each is at most a quarter of the largest bitmap high.</summary>
    public const int TilePx = 4096;

    public static double Px(double dips, double scale) => Math.Ceiling(dips * scale - 0.001);

    /// <summary>Whether a canvas of this size needs tiles. One that has them goes back to a single bitmap only well below the limit, so typing at the limit doesn't
    /// switch to and fro.</summary>
    public static bool Needed(double width, double height, double scale, int limit, bool tiled) =>
        Px(Math.Max(width, height), scale) > (tiled ? limit * 0.9 : limit);

    /// <summary>A tile's side: a whole number of physical pixels at every scale of whole percents, so the tiles meet on a pixel edge.</summary>
    public static double Side(double scale, int limit)
    {
        var most = Math.Min(limit, TilePx) / scale;
        return most >= 100 ? Math.Floor(most / 100 + 1e-9) * 100 : Math.Max(1, Math.Floor(most));
    }

    /// <summary>The tiles (first, last) along one direction that lie within <paramref name="margin"/> of the visible part; the nearest one when none does.</summary>
    public static (int First, int Last) Range(double visibleFrom, double visibleTo, double margin, double length, double side)
    {
        var count = Math.Max(1, (int)Math.Ceiling(length / side - 1e-9));
        int At(double v) => (int)Math.Clamp(Math.Floor(v / side), 0, count - 1);
        var first = At(visibleFrom - margin);
        return (first, Math.Max(first, At(visibleTo + margin)));
    }
}
