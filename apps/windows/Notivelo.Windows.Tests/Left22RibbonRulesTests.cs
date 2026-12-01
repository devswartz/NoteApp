using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>left22: the ribbon tightens with the Table group (the web's has-context steps) and further when it would not fit one row.</summary>
public class Left22RibbonRulesTests
{
    private static RibbonShape B(string? word = null, bool menu = false, bool bar = false) => new(false, bar, menu, word);

    /// <summary>The Windows page ribbon with the caret in a table (Text, Lists, Insert, Table, Page, View; Draw, Undo, Redo on the right).</summary>
    private static (List<RibbonGroupShape> Left, List<RibbonShape> Right) PageRibbon(bool table)
    {
        var left = new List<RibbonGroupShape>
        {
            new(new[] { new RibbonShape(true, false, true, null), B(), B(), B(), B(), B(bar: true), B(bar: true), B() }, false),
            new(new[] { B(), B(), B(), B(), B("Task", true) }, false),
            new((table ? Array.Empty<RibbonShape>() : new[] { B("Table") }).Concat(new[] { B("Picture"), B("File"), B(), B(), B() }).ToList(), false),
        };
        if (table) left.Add(new(Enumerable.Range(0, 10).Select(_ => B()).Append(B(menu: true)).ToList(), true));
        left.Add(new(new[] { B(), B(), B(), B() }, false));
        left.Add(new(new[] { B("Outline"), B() }, false));
        return (left, new List<RibbonShape> { B(), B(), B() });
    }

    [Fact]
    public void The_web_steps_apply_only_with_a_contextual_group()
    {
        Assert.Equal(RibbonTight.None, RibbonRules.ForContext(1180, false));
        Assert.Equal(RibbonTight.None, RibbonRules.ForContext(1600, true));
        Assert.Equal(RibbonTight.Snug, RibbonRules.ForContext(1439, true));
        Assert.Equal(RibbonTight.Tight, RibbonRules.ForContext(1182, true));
        Assert.Equal(RibbonTight.Tightest, RibbonRules.ForContext(1023, true));
    }

    [Fact]
    public void Sizes_follow_the_web()
    {
        Assert.Equal(new RibbonSizing(36, 8, 18, 124, 36), RibbonRules.Sizing(false, RibbonTight.None));
        Assert.Equal(new RibbonSizing(32, 5, 18, 124, 36), RibbonRules.Sizing(false, RibbonTight.Snug));
        Assert.Equal(new RibbonSizing(28, 3, 18, 124, 36), RibbonRules.Sizing(false, RibbonTight.Tight));
        Assert.Equal(new RibbonSizing(25, 3, 16, 84, 30), RibbonRules.Sizing(true, RibbonTight.Tight));
        Assert.Equal(new RibbonSizing(21, 1, 16, 64, 30), RibbonRules.Sizing(true, RibbonTight.Tightest));
    }

    [Fact]
    public void Words_drop_outside_the_contextual_group_below_1600()
    {
        Assert.True(RibbonRules.Words(true, 1400, false, false));
        Assert.False(RibbonRules.Words(true, 1400, true, false));
        Assert.True(RibbonRules.Words(true, 1400, true, true));
        Assert.True(RibbonRules.Words(true, 1700, true, false));
        Assert.False(RibbonRules.Words(false, 1700, false, false));
    }

    [Fact]
    public void Without_a_table_the_page_ribbon_needs_at_most_the_first_step_at_1182()
    {
        // the web's page ribbon fits 1180 as it is; Windows' adds Templates, Full width and Draw
        var (l, r) = PageRibbon(false);
        var t = RibbonRules.Fit(l, r, false, false, 1182);
        Assert.True(t <= RibbonTight.Snug);
        Assert.True(RibbonRules.Estimate(l, r, false, false, 1182, t) <= 1182);
        Assert.Equal(RibbonTight.None, RibbonRules.Fit(l, r, false, false, 1279));
    }

    [Fact]
    public void With_a_table_at_1182_it_tightens_until_it_fits()
    {
        var (l, r) = PageRibbon(true);
        var t = RibbonRules.Fit(l, r, false, false, 1182);
        Assert.True(t >= RibbonTight.Tight);
        Assert.True(RibbonRules.Estimate(l, r, false, false, 1182, t) <= 1182);
        // each step is narrower than the one before
        Assert.True(RibbonRules.Estimate(l, r, false, false, 1182, RibbonTight.Tightest) < RibbonRules.Estimate(l, r, false, false, 1182, RibbonTight.Tight));
    }

    [Fact]
    public void A_wide_window_keeps_full_size_buttons()
    {
        var (l, r) = PageRibbon(true);
        Assert.Equal(RibbonTight.None, RibbonRules.Fit(l, r, true, false, 1920));
        Assert.Equal(RibbonTight.None, RibbonRules.Fit(l, r, false, false, 0));
    }
}
