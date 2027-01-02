using Notivelo.Native;

namespace Notivelo.Windows.Data;

/// <summary>Offline test mode: a page far taller than the graphics device's largest bitmap (TallBoxTests). <c>NOTIVELO_SAMPLE_TALL</c> = the number of lines in box "b";
/// <c>NOTIVELO_SAMPLE_TALL_INK</c> = the y (page px) of a pen stroke right of the boxes.</summary>
public sealed partial class SampleNotesSource
{
    private static int Setting(string name) => int.TryParse(Environment.GetEnvironmentVariable(name), out var n) && n > 0 ? n : 0;

    private static string? TallText() => Setting("NOTIVELO_SAMPLE_TALL") is > 0 and var n
        ? string.Join("\n", Enumerable.Range(1, n).Select(i => i == n ? "The last line" : "Line " + i)) : null;

    private static IReadOnlyList<InkStroke> TallInk()
    {
        if (Setting("NOTIVELO_SAMPLE_TALL_INK") is not (> 0 and var y)) return Array.Empty<InkStroke>();
        using var b = new InkStrokeBuilder(0, 0x1D4ED8FF, 6, false, false);
        b.PushMany(Enumerable.Range(0, 30).SelectMany(i => new[] { 520.0 + i * 5, y, 0.5, 1.2, 0, i * 8.0 }).ToArray());
        return new[] { Measured(new InkStroke("tall", false, 0x1D4ED8FF, b.Preview(Array.Empty<float>()), 0, 0)) };
    }
}
