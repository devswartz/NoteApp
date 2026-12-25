using Notivelo.Windows.Text;
using Xunit;
using Sel = Notivelo.Windows.Text.PageSelectRules.Selection;

namespace Notivelo.Windows.Tests;

/// <summary>Several picked pages (the web's treeDnd.ts selectPageClick / movePages).</summary>
public class PageSelectRulesTests
{
    private static readonly string[] List = { "a", "b", "c", "d", "e" };

    /// <summary>Do the single-page moves the way the core does: take the page out, put it at the index among the others.</summary>
    private static List<string> Apply(IEnumerable<string> target, IEnumerable<(string Id, int Index)> steps)
    {
        var now = target.ToList();
        foreach (var (id, index) in steps) { now.Remove(id); now.Insert(index, id); }
        return now;
    }

    [Fact]
    public void First_ctrl_click_keeps_the_open_page_picked()
    {
        var s = PageSelectRules.Toggle(Sel.None, "c", "a");
        Assert.Equal(new[] { "a", "c" }, s.Ids);
        Assert.Equal("c", s.Anchor);
    }

    [Fact]
    public void Ctrl_click_on_the_open_page_alone_picks_just_it()
    {
        Assert.Equal(new[] { "a" }, PageSelectRules.Toggle(Sel.None, "a", "a").Ids);
        Assert.Equal(new[] { "a" }, PageSelectRules.Toggle(Sel.None, "a", null).Ids);
    }

    [Fact]
    public void Ctrl_click_adds_then_removes()
    {
        var s = PageSelectRules.Toggle(Sel.None, "c", "a");
        s = PageSelectRules.Toggle(s, "e", "a");
        Assert.Equal(new[] { "a", "c", "e" }, s.Ids);
        s = PageSelectRules.Toggle(s, "c", "a");
        Assert.Equal(new[] { "a", "e" }, s.Ids);
        Assert.Equal("c", s.Anchor);
        // the open page is not added again once there is a selection
        s = PageSelectRules.Toggle(s, "a", "a");
        Assert.Equal(new[] { "e" }, s.Ids);
    }

    [Fact]
    public void Shift_click_ranges_from_the_open_page_either_way()
    {
        Assert.Equal(new[] { "b", "c", "d" }, PageSelectRules.Range(Sel.None, "d", "b", List).Ids);
        Assert.Equal(new[] { "b", "c", "d" }, PageSelectRules.Range(Sel.None, "b", "d", List).Ids);
        Assert.Equal("b", PageSelectRules.Range(Sel.None, "d", "b", List).Anchor);
    }

    [Fact]
    public void Shift_click_ranges_from_the_anchor_and_keeps_it()
    {
        var s = PageSelectRules.Toggle(Sel.None, "c", "a");          // anchor c
        s = PageSelectRules.Range(s, "e", "a", List);
        Assert.Equal(new[] { "c", "d", "e" }, s.Ids);
        s = PageSelectRules.Range(s, "a", "a", List);               // the anchor stays: the range turns round
        Assert.Equal(new[] { "a", "b", "c" }, s.Ids);
        Assert.Equal("c", s.Anchor);
    }

    [Fact]
    public void Shift_click_with_an_end_off_the_list_picks_the_row()
    {
        Assert.Equal(new[] { "d" }, PageSelectRules.Range(Sel.None, "d", "zzz", List).Ids);
        Assert.Equal(new[] { "d" }, PageSelectRules.Range(Sel.None, "d", null, List).Ids);
    }

    [Fact]
    public void A_picked_row_acts_for_all_in_list_order()
    {
        var sel = new Sel(new[] { "d", "a", "c" }, "c");
        Assert.Equal(new[] { "a", "c", "d" }, PageSelectRules.Acting(sel, "c", List));
        // unlisted ones go last
        Assert.Equal(new[] { "a", "d", "x" }, PageSelectRules.Acting(new Sel(new[] { "x", "d", "a" }, null), "a", List));
    }

    [Fact]
    public void A_row_outside_the_selection_or_a_single_pick_acts_alone()
    {
        Assert.Equal(new[] { "b" }, PageSelectRules.Acting(new Sel(new[] { "d", "a" }, null), "b", List));
        Assert.Equal(new[] { "d" }, PageSelectRules.Acting(new Sel(new[] { "d" }, null), "d", List));
        Assert.Equal(new[] { "d" }, PageSelectRules.Acting(Sel.None, "d", List));
    }

    [Fact]
    public void Pages_from_another_section_land_together_at_the_index()
    {
        var target = new[] { "p", "q", "r" };
        Assert.Equal(new[] { "p", "a", "b", "q", "r" }, Apply(target, PageSelectRules.Steps(target, new[] { "a", "b" }, 1)));
        Assert.Equal(new[] { "a", "b", "p", "q", "r" }, Apply(target, PageSelectRules.Steps(target, new[] { "a", "b" }, 0)));
        Assert.Equal(new[] { "p", "q", "r", "a", "b" }, Apply(target, PageSelectRules.Steps(target, new[] { "a", "b" }, null)));
        Assert.Equal(new[] { ("a", 3), ("b", 4) }, PageSelectRules.Steps(target, new[] { "a", "b" }, null));
    }

    [Fact]
    public void Pages_of_the_same_section_move_down_past_the_others()
    {
        // a and b after d: the index is among the pages that stay (c, d), so 2; a naive "index + k" would leave a before d
        Assert.Equal(new[] { "c", "d", "a", "b" }, Apply(List[..4], PageSelectRules.Steps(List[..4], new[] { "a", "b" }, 2)));
        Assert.Equal(new[] { "c", "a", "b", "d" }, Apply(List[..4], PageSelectRules.Steps(List[..4], new[] { "a", "b" }, 1)));
    }

    [Fact]
    public void Pages_of_the_same_section_move_up_and_close_ranks()
    {
        Assert.Equal(new[] { "b", "d", "a", "c", "e" }, Apply(List, PageSelectRules.Steps(List, new[] { "b", "d" }, 0)));
        Assert.Equal(new[] { "a", "b", "d", "c", "e" }, Apply(List, PageSelectRules.Steps(List, new[] { "b", "d" }, 1)));
        Assert.Equal(new[] { "a", "c", "e", "b", "d" }, Apply(List, PageSelectRules.Steps(List, new[] { "b", "d" }, null)));
    }

    [Fact]
    public void A_mix_of_sections_lands_in_the_order_given()
    {
        var target = new[] { "p", "q", "r" };
        Assert.Equal(new[] { "p", "x", "r", "y", "q" }, Apply(target, PageSelectRules.Steps(target, new[] { "x", "r", "y" }, 1)));
        // an index past the end is the end
        Assert.Equal(new[] { "p", "q", "x", "r" }, Apply(target, PageSelectRules.Steps(target, new[] { "x", "r" }, 9)));
    }

    [Fact]
    public void Pages_that_are_gone_leave_the_selection()
    {
        var sel = new Sel(new[] { "a", "gone", "c" }, "gone");
        var kept = PageSelectRules.Keep(sel, id => id != "gone");
        Assert.Equal(new[] { "a", "c" }, kept.Ids);
        Assert.Null(kept.Anchor);
        Assert.Same(sel, PageSelectRules.Keep(sel, _ => true));
    }

    [Fact]
    public void The_drag_caption_counts_the_pages() => Assert.Equal("3 pages", PageSelectRules.Badge(3));
}
