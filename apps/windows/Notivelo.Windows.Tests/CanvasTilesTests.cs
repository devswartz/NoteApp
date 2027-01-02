using Notivelo.Windows.Platform;
using Xunit;

namespace Notivelo.Windows.Tests;

public class CanvasTilesTests
{
    [Theory]
    [InlineData(16384, 1, false)]
    [InlineData(16385, 1, true)]
    [InlineData(13107.2, 1.25, false)]   // 16384 px
    [InlineData(13108, 1.25, true)]
    [InlineData(8193, 2, true)]
    public void Only_a_canvas_above_the_limit_is_split(double height, double scale, bool split) =>
        Assert.Equal(split, CanvasTiles.Needed(700, height, scale, 16384, tiled: false));

    [Fact]
    public void A_split_canvas_stays_split_until_it_is_well_below_the_limit()
    {
        Assert.True(CanvasTiles.Needed(700, 16300, 1, 16384, tiled: true));
        Assert.False(CanvasTiles.Needed(700, 14700, 1, 16384, tiled: true));
    }

    [Fact]
    public void A_very_wide_canvas_is_split_too() => Assert.True(CanvasTiles.Needed(20000, 800, 1, 16384, tiled: false));

    [Fact]
    public void Tiles_are_below_the_limit_and_end_on_a_whole_pixel_at_every_scale()
    {
        foreach (var limit in new[] { 1000, 2048, 4096, 8192, 16384 })
            for (var percent = 100; percent <= 500; percent++)
            {
                var px = CanvasTiles.Side(percent / 100.0, limit) * percent / 100.0;
                Assert.InRange(px, 1, Math.Min(limit, CanvasTiles.TilePx));
                Assert.Equal(Math.Round(px), px, 6);
            }
    }

    [Theory]
    [InlineData(0, 800, 0, 0)]
    [InlineData(3000, 3800, 0, 1)]
    [InlineData(99200, 100000, 24, 24)]
    [InlineData(-9000, -8000, 0, 0)]       // far above the canvas: the nearest
    [InlineData(500000, 500800, 24, 24)]   // far below it
    public void The_tiles_near_the_visible_part(double from, double to, int first, int last) =>
        Assert.Equal((first, last), CanvasTiles.Range(from, to, 400, 100000, 4000));

    [Fact]
    public void Tiles_cover_the_whole_canvas() => Assert.Equal((0, 7), CanvasTiles.Range(0, 29958, 0, 29958, 4000));
}
