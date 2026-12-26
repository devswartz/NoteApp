using Xunit;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Tests;

/// <summary>The toasts sit above a select bar along the bottom, so their Undo is never over its Done.</summary>
public class ToastRulesTests
{
    [Fact]
    public void With_no_bar_the_toasts_sit_at_the_floor()
    {
        Assert.Equal(ToastRules.Floor, ToastRules.Lift(700, Array.Empty<double>()));
    }

    [Fact]
    public void A_bar_along_the_bottom_lifts_the_toasts_above_its_top()
    {
        // the bar's top is 60 px above the bottom edge: the toasts end 8 px above it
        Assert.Equal(68, ToastRules.Lift(700, new[] { 640.0 }));
    }

    [Fact]
    public void The_highest_bar_counts()
    {
        Assert.Equal(108, ToastRules.Lift(700, new[] { 640.0, 600.0, 660.0 }));
    }

    [Fact]
    public void A_bar_lower_than_the_floor_leaves_the_toasts_at_the_floor()
    {
        Assert.Equal(ToastRules.Floor, ToastRules.Lift(700, new[] { 690.0 }));
        Assert.Equal(ToastRules.Floor, ToastRules.Lift(700, new[] { 760.0 }));   // under the window's edge
    }
}

/// <summary>A drag lights one drop target; the light goes whichever way the drag ends.</summary>
public class DropLightTests
{
    [Fact]
    public void A_drag_that_ends_over_a_target_puts_it_out()
    {
        var lit = new DropLight();
        var a = new object(); var on = true;
        lit.Show(a, () => on = false);
        Assert.True(on);
        lit.Clear();   // Esc, let go outside or a refused drop: only the dragged row hears of it
        Assert.False(on);
    }

    [Fact]
    public void Moving_to_another_target_puts_the_first_out()
    {
        var lit = new DropLight();
        var a = new object(); var b = new object(); var aOn = true; var bOn = true;
        lit.Show(a, () => aOn = false);
        lit.Show(b, () => bOn = false);
        Assert.False(aOn);
        Assert.True(bOn);
        lit.Clear();
        Assert.False(bOn);
    }

    [Fact]
    public void Leaving_a_target_puts_only_that_one_out()
    {
        var lit = new DropLight();
        var a = new object(); var b = new object(); var bOn = true;
        lit.Show(a, () => { });
        lit.Show(b, () => bOn = false);
        lit.Leave(a);   // the first row's leave, heard after the next row lit
        Assert.True(bOn);
        lit.Leave(b);
        Assert.False(bOn);
    }

    [Fact]
    public void A_target_is_put_out_once()
    {
        var lit = new DropLight();
        var a = new object(); var outs = 0;
        lit.Show(a, () => outs++);
        lit.Show(a, () => outs++);   // each move over the same row
        lit.Leave(a);
        lit.Clear();
        lit.Clear();
        Assert.Equal(1, outs);
    }
}
