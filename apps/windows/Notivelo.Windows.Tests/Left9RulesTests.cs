using Notivelo.Windows;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>left9: the palette commands, Favourites, F6 order, the legal links and the title-bar colours.</summary>
public class Left9RulesTests
{
    [Theory]
    [InlineData(true, true, true, true)]      // Ctrl+Enter on a task: completes it
    [InlineData(false, true, true, false)]    // Enter: opens it
    [InlineData(true, false, true, false)]    // Ctrl+Enter on a page or a command: runs it as Enter does
    [InlineData(true, true, false, false)]    // a view-only task is opened, not changed
    public void Ctrl_Enter_in_the_palette_completes_only_a_task_that_can_be_changed(bool ctrl, bool isTask, bool editable, bool toggles) =>
        Assert.Equal(toggles, Left9Rules.EnterTogglesTask(ctrl, isTask, editable));

    [Fact]
    public void Commands_depend_on_editing_and_where_you_are()
    {
        var edit = Left9Rules.Commands(true, "page").Select(c => c.Id).ToList();
        Assert.Contains("pages.new", edit); Assert.Contains("tasks.new", edit); Assert.Contains("view.print", edit);
        var viewer = Left9Rules.Commands(false, "other").Select(c => c.Id).ToList();
        Assert.DoesNotContain("pages.new", viewer); Assert.DoesNotContain("notebooks.new", viewer); Assert.DoesNotContain("view.print", viewer);
        Assert.Contains("nav.settings", viewer);
        Assert.Equal("Print page…", Left9Rules.Commands(true, "page").First(c => c.Id == "view.print").Title);
        Assert.Equal("Print this view…", Left9Rules.Commands(true, "tasks").First(c => c.Id == "view.print").Title);
        Assert.Equal(Left9Rules.Commands(true, "page").Count, Left9Rules.Commands(true, "page").Select(c => c.Id).Distinct().Count());
    }

    [Theory]
    [InlineData("", 21)]   // + Sync now, Refresh everything (M7)
    [InlineData("calendar", 1)]
    [InlineData("go to cal", 1)]
    [InlineData("dark mode", 1)]
    [InlineData("zzz", 0)]
    public void The_query_must_match_every_word_of_title_group_or_keywords(string query, int expected)
    {
        var all = Left9Rules.Commands(true, "page");
        Assert.Equal(expected, Left9Rules.Match(all, query).Count);
    }

    [Fact]
    public void The_theme_cycles_in_the_webs_order()
    {
        Assert.Equal(ThemeMode.Dark, Left9Rules.NextTheme(ThemeMode.Light));
        Assert.Equal(ThemeMode.Hybrid, Left9Rules.NextTheme(ThemeMode.Dark));
        Assert.Equal(ThemeMode.System, Left9Rules.NextTheme(ThemeMode.Hybrid));
        Assert.Equal(ThemeMode.Light, Left9Rules.NextTheme(ThemeMode.System));
    }

    [Fact]
    public void Favourites_toggle_move_and_drop_pages_that_are_gone()
    {
        var l = Left9Rules.ToggleFavourite(new[] { "a", "b" }, "c");
        Assert.Equal(new[] { "a", "b", "c" }, l);
        Assert.Equal(new[] { "a", "c" }, Left9Rules.ToggleFavourite(l, "b"));
        Assert.Equal(new[] { "b", "a", "c" }, Left9Rules.MoveFavourite(l, "b", -1));
        Assert.Equal(new[] { "a", "b", "c" }, Left9Rules.MoveFavourite(l, "a", -1));      // already first
        Assert.Equal(new[] { "a", "b", "c" }, Left9Rules.MoveFavourite(l, "c", 1));       // already last
        Assert.Equal(new[] { "a", "b", "c" }, Left9Rules.MoveFavourite(l, "zz", 1));      // not pinned
        Assert.Equal(new[] { "c", "a" }, Left9Rules.LiveFavourites(new[] { "c", "gone", "a", "c" }, new HashSet<string> { "a", "c" }));
    }

    [Fact]
    public void The_pages_panel_sorts_by_manual_order_title_or_last_edited()
    {
        var pages = new[] { new PageSummary("1", "beta", 0), new PageSummary("2", "", 0), new PageSummary("3", "Alpha", 0) };
        Assert.Equal(new[] { "1", "2", "3" }, Left9Rules.SortPages(pages, "manual", new[] { "3" }).Select(p => p.Id));
        Assert.Equal(new[] { "3", "1", "2" }, Left9Rules.SortPages(pages, "title", Array.Empty<string>()).Select(p => p.Id));   // "" reads as Untitled
        Assert.Equal(new[] { "3", "1", "2" }, Left9Rules.SortPages(pages, "updated", new[] { "3", "x", "1" }).Select(p => p.Id));   // unknown last, in order
    }

    [Fact]
    public void Only_a_page_drag_offers_the_pin_hint()
    {
        Assert.True(Left9Rules.OffersPinHint(draggingPage: true, fromFavourites: false));
        Assert.False(Left9Rules.OffersPinHint(draggingPage: false, fromFavourites: false));   // a section
        Assert.False(Left9Rules.OffersPinHint(draggingPage: true, fromFavourites: true));
        Assert.True(Left9Rules.MovesInTree(fromFavourites: false));
        Assert.False(Left9Rules.MovesInTree(fromFavourites: true));   // a favourite dropped on the tree leaves the page where it is
    }

    [Fact]
    public void A_page_dropped_on_the_favourites_lands_before_or_after_the_row_or_at_the_end()
    {
        var l = new[] { "a", "b", "c" };
        Assert.Equal(new[] { "a", "x", "b", "c" }, Left9Rules.PlaceFavourite(l, "x", "b", after: false));
        Assert.Equal(new[] { "a", "b", "x", "c" }, Left9Rules.PlaceFavourite(l, "x", "b", after: true));
        Assert.Equal(new[] { "a", "b", "c", "x" }, Left9Rules.PlaceFavourite(l, "x", null, after: false));   // the heading: at the end
        Assert.Equal(new[] { "c", "a", "b" }, Left9Rules.PlaceFavourite(l, "c", "a", after: false));        // a pinned page moves
        Assert.Equal(new[] { "a", "b", "c" }, Left9Rules.PlaceFavourite(l, "a", "a", after: true));         // onto itself: stays
    }

    [Fact]
    public void Favourites_are_one_list_on_the_device_in_memory_for_the_offline_sample()
    {
        Environment.SetEnvironmentVariable("NOTIVELO_SOURCE", "offline");
        AppSettings.SetFavourites(new List<string> { "a", "b" });
        Assert.Equal(new[] { "a", "b" }, AppSettings.Favourites());
        AppSettings.SetFavourites(new List<string>());
        Assert.Empty(AppSettings.Favourites());
    }

    [Fact]
    public void An_opened_page_leads_Recent_and_eight_are_kept()
    {
        Assert.Equal(new[] { "b", "a" }, Left9Rules.Visit(new[] { "a" }, "b"));
        Assert.Equal(new[] { "a", "b", "c" }, Left9Rules.Visit(new[] { "b", "a", "c" }, "a"));
        Assert.Equal(new[] { "a", "b" }, Left9Rules.Visit(new[] { "a", "b" }, "a"));
        var full = Enumerable.Range(1, 8).Select(i => "p" + i).ToList();
        Assert.Equal(new[] { "x" }.Concat(full.Take(7)), Left9Rules.Visit(full, "x"));
    }

    [Fact]
    public void Recent_is_the_last_opened_without_favourites_the_open_page_and_deleted_pages()
    {
        var visited = new[] { "open", "a", "fav", "gone", "b", "c", "d", "e", "f" };
        var rows = Left9Rules.RecentRows(visited, new HashSet<string> { "fav" }, "open", id => id != "gone");
        Assert.Equal(new[] { "a", "b", "c", "d", "e" }, rows);
        Assert.Empty(Left9Rules.RecentRows(Array.Empty<string>(), new HashSet<string>(), null, _ => true));   // never opened here: not in Recent, however lately edited
    }

    [Fact]
    public void Recent_pages_are_kept_in_memory_for_the_offline_sample()
    {
        Environment.SetEnvironmentVariable("NOTIVELO_SOURCE", "offline");
        AppSettings.SetRecentPages(new List<string> { "a", "b" });
        Assert.Equal(new[] { "a", "b" }, AppSettings.RecentPages());
        AppSettings.SetRecentPages(new List<string>());
        Assert.Empty(AppSettings.RecentPages());
    }

    [Fact]
    public void Favourites_kept_per_workspace_by_older_versions_become_the_one_list()
    {
        var old = new Dictionary<string, List<string>> { ["ws-2"] = new() { "c", "a" }, ["ws-1"] = new() { "a", "b" } };
        Assert.Equal(new[] { "a", "b", "c" }, AppSettings.MergedFavourites(old));
        old[AppSettings.DeviceFavourites] = new() { "x", "b" };
        Assert.Equal(new[] { "x", "b", "a", "c" }, AppSettings.MergedFavourites(old));
        Assert.Empty(AppSettings.MergedFavourites(new Dictionary<string, List<string>>()));
    }

    [Theory]
    [InlineData(4, -1, false, 0)]
    [InlineData(4, -1, true, 3)]
    [InlineData(4, 0, false, 1)]
    [InlineData(4, 3, false, 0)]
    [InlineData(4, 0, true, 3)]
    [InlineData(0, 0, false, -1)]
    public void F6_goes_round_the_regions(int count, int current, bool back, int expected) => Assert.Equal(expected, Left9Rules.NextRegion(count, current, back));

    [Theory]
    [InlineData(null, "privacy", "https://app.notiveloapp.com/privacy")]
    [InlineData("", "terms", "https://app.notiveloapp.com/terms")]
    [InlineData("app.notiveloapp.com", "support", "https://app.notiveloapp.com/support")]
    [InlineData("staging.notiveloapp.com", "privacy", "https://staging.notiveloapp.com/privacy")]
    [InlineData("127.0.0.1:4417", "terms", "http://127.0.0.1:4417/terms")]
    [InlineData("https://example.com/", "support", "https://example.com/support")]
    public void The_legal_links_point_at_the_server_in_use(string? server, string doc, string expected) => Assert.Equal(expected, Left9Rules.LegalUrl(server, doc));

    [Fact]
    public void The_title_bar_is_light_only_for_the_light_theme()
    {
        Assert.Equal(0xF7F7F8u, Left9Rules.TitleBar(true).Back);
        Assert.Equal(0x141416u, Left9Rules.TitleBar(false).Back);
        Assert.NotEqual(Left9Rules.TitleBar(true).Fore, Left9Rules.TitleBar(false).Fore);
    }

    [Fact]
    public void A_page_is_found_in_its_section_at_any_depth_and_a_page_outside_the_tree_has_none()
    {
        var deep = new Section("s2", "Deep", "#fff", new[] { new PageSummary("p2", "Two", 0) }, Array.Empty<Section>());
        var top = new Section("s1", "Top", "#fff", new[] { new PageSummary("p1", "One", 0) }, new[] { deep });
        var nbs = new[] { new Notebook("n1", "N", "N", "#fff", false, new[] { top }) };
        Assert.Equal("s1", Left9Rules.SectionOfPage(nbs, "p1"));
        Assert.Equal("s2", Left9Rules.SectionOfPage(nbs, "p2"));
        Assert.Null(Left9Rules.SectionOfPage(nbs, "elsewhere"));
    }

    [Fact]
    public void The_panes_stay_on_the_source_section_of_the_moved_open_page()
    {
        Assert.Equal("app", Left9Rules.KeepSection("p1", "p1", "app", "archive"));
        Assert.Null(Left9Rules.KeepSection("p2", "p1", "app", "archive"));   // not the open page
        Assert.Null(Left9Rules.KeepSection("p1", "p1", "app", "app"));       // reordered in its section
        Assert.Null(Left9Rules.KeepSection("p1", "p1", null, "archive"));
    }

    // "Move to…" and a move of several picked pages hold the section too (ShellHost.KeepSectionOf), not only a drag.
    [Fact]
    public void The_panes_stay_when_the_open_page_is_one_of_several_moved()
    {
        Assert.Equal("app", Left9Rules.KeepSection(new[] { "p0", "p1" }, "p1", "app", "archive"));
        Assert.Equal("app", Left9Rules.KeepSection(new[] { "p1" }, "p1", "app", "archive"));
        Assert.Null(Left9Rules.KeepSection(new[] { "p0", "p2" }, "p1", "app", "archive"));   // the open page stays where it is
        Assert.Null(Left9Rules.KeepSection(new[] { "p1" }, null, "app", "archive"));           // no page open
        Assert.Null(Left9Rules.KeepSection(new[] { "p0", "p1" }, "p1", "app", "app"));
    }
}
