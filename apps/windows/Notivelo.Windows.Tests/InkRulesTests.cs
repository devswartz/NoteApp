using Notivelo.Windows.Data;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>The pure parts of the ink input and selection edits: pen tilt as altitude and azimuth, recolouring keeps a highlighter see-through, the frame.</summary>
public class InkRulesTests
{
    [Fact]
    public void Upright_pen_is_straight_up()
    {
        var (alt, az) = InkRules.Tilt(0, 0);
        Assert.Equal(Math.PI / 2, alt, 6);
        Assert.Equal(0, az, 6);
    }

    [Fact]
    public void Leaning_pen_gets_a_lower_altitude_and_its_direction()
    {
        var (alt, az) = InkRules.Tilt(45, 0);
        Assert.Equal(Math.PI / 4, alt, 6);   // leaning 45 degrees: half way down
        Assert.Equal(0, az, 6);
        var (alt2, az2) = InkRules.Tilt(0, 45);
        Assert.Equal(Math.PI / 4, alt2, 6);
        Assert.Equal(Math.PI / 2, az2, 6);
        Assert.InRange(InkRules.Tilt(90, 90).Altitude, 0, 0.05);   // clamped, never NaN
    }

    [Fact]
    public void Recolour_keeps_each_kinds_alpha()
    {
        Assert.Equal(0x1D4ED8FFu, InkRules.Recolor(0x1D4ED8, false));
        Assert.Equal(0x1D4ED859u, InkRules.Recolor(0x1D4ED8, true));
    }

    [Fact]
    public void Frame_is_the_union_of_the_selected_boxes_and_kinds_split()
    {
        var a = new InkStroke("a", false, 1, Array.Empty<float>(), 50, 30, 10, 5);
        var b = new InkStroke("b", true, 1, Array.Empty<float>(), 90, 70, 40, 20);
        var c = new InkStroke("c", false, 1, Array.Empty<float>(), 500, 500, 400, 400);
        var sel = new HashSet<string> { "a", "b" };
        Assert.Equal((10f, 5f, 90f, 70f), InkRules.Frame(new[] { a, b, c }, sel));
        Assert.Null(InkRules.Frame(new[] { c }, sel));
        Assert.Equal(new[] { "a" }, InkRules.OfKind(new[] { a, b, c }, sel, false));
        Assert.Equal(new[] { "b" }, InkRules.OfKind(new[] { a, b, c }, sel, true));
    }

    [Fact]
    public void A_pure_move_is_told_from_a_resize()
    {
        Assert.True(InkRules.IsMoveOnly(new float[] { 1, 0, 0, 1, 20, 5 }));
        Assert.False(InkRules.IsMoveOnly(new float[] { 2, 0, 0, 2, 0, 0 }));
        Assert.False(InkRules.IsMoveOnly(new float[] { 0, 1, -1, 0, 0, 0 }));
    }
}
