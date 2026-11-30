using FlaUI.Core.AutomationElements;
using Xunit;
using static FlaUI.Core.WindowsAPI.VirtualKeyShort;

namespace Notivelo.Windows.UiTests;

/// <summary>The left9 batch on the offline sample: Favourites in the sidebar, the search palette's commands, F6 region cycling, the About legal links and "Create page" in the [[ menu.
/// Keyboard and menu paths only. Written, not run, on the dev PC: they run on the CI runner only.</summary>
public class Left9Tests
{
    private static AutomationElement Find(AppHost h, string id, int ms = 20000) =>
        AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId(id)), "element " + id, ms);

    private static bool Exists(AppHost h, string id) => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId(id)) is not null;

    private static void WaitGone(AppHost h, string id, int ms = 15000) => AppHost.Wait(() => Exists(h, id) ? null : "x", id + " to go", ms);

    private static void Retry(Action a)
    {
        var sw = System.Diagnostics.Stopwatch.StartNew();
        while (true)
        {
            try { a(); return; }
            catch (Exception) when (sw.ElapsedMilliseconds < 15000) { Thread.Sleep(200); }
        }
    }

    // tree rows have no Invoke pattern: click those
    private static void Press(AppHost h, string id) => Retry(() =>
    {
        var e = Find(h, id);
        if (e.Patterns.Invoke.IsSupported) e.Patterns.Invoke.Pattern.Invoke();
        else { e.Click(); Thread.Sleep(250); }
    });

    // ---- Favourites ----

    [Fact]
    public void A_page_is_pinned_from_its_menu_reordered_and_unpinned() => AppHost.Run(nameof(A_page_is_pinned_from_its_menu_reordered_and_unpinned), h =>
    {
        Assert.False(Exists(h, "sidebar-favourites"));                  // no favourites: no group
        Press(h, "page-more-lists"); Press(h, "menu-favourite");
        Find(h, "sidebar-favourites"); Find(h, "fav-row-lists");
        Press(h, "page-more-sandbox"); Press(h, "menu-favourite");
        Find(h, "fav-row-sandbox");
        Assert.True(Find(h, "fav-row-lists").BoundingRectangle.Top < Find(h, "fav-row-sandbox").BoundingRectangle.Top);   // pinned order
        Press(h, "fav-more-sandbox"); Press(h, "menu-favourite-up");
        AppHost.Wait(() => Find(h, "fav-row-sandbox").BoundingRectangle.Top < Find(h, "fav-row-lists").BoundingRectangle.Top ? "x" : null, "sandbox moved above lists");
        Press(h, "fav-more-lists"); Press(h, "menu-favourite");        // "Remove from favourites"
        WaitGone(h, "fav-row-lists");
        Press(h, "fav-more-sandbox"); Press(h, "menu-favourite");
        WaitGone(h, "sidebar-favourites");                              // the last one gone: the group goes
    });

    // ---- the palette's commands ----

    [Fact]
    public void The_palette_lists_commands_and_runs_one() => AppHost.Run(nameof(The_palette_lists_commands_and_runs_one), h =>
    {
        Press(h, "rail-search");
        Find(h, "search-input");
        Find(h, "search-command-nav.calendar");                        // with no query: the commands are listed after the recent pages
        h.Type("calendar");
        Press(h, "search-command-nav.calendar");
        Find(h, "ribbon-week");                                         // the Calendar's ribbon
        Press(h, "rail-search");
        h.Type("shortcuts");
        Press(h, "search-command-app.shortcuts");
        Find(h, "shortcuts-sheet");
    });

    [Fact]
    public void A_typed_phrase_offers_Create_task_which_opens_quick_add() => AppHost.Run(nameof(A_typed_phrase_offers_Create_task_which_opens_quick_add), h =>
    {
        Press(h, "rail-search");
        Find(h, "search-input");
        h.Type("zzqx water the plants");
        Press(h, "search-command-create-task");
        Find(h, "quickadd-card");
    });

    // ---- F6 ----

    [Fact]
    public void F6_moves_between_the_rail_the_sidebar_the_page_and_the_ribbon_and_Shift_F6_goes_back() => AppHost.Run(nameof(F6_moves_between_the_rail_the_sidebar_the_page_and_the_ribbon_and_Shift_F6_goes_back), h =>
    {
        Retry(() => Find(h, "rail-notes").Click());
        var rail = Find(h, "rail-notes").BoundingRectangle;
        var picker = Find(h, "notebook-picker").BoundingRectangle;
        Thread.Sleep(300);
        h.Press(F6);
        AppHost.Wait(() => h.Focused is { } f && f.BoundingRectangle.Left >= rail.Right - 1 && f.BoundingRectangle.Left < picker.Right ? "x" : null, "the focus in the sidebar");
        h.Press(F6);
        AppHost.Wait(() => h.Focused is { } f && f.BoundingRectangle.Left >= picker.Right ? "x" : null, "the focus in the page");
        h.Press(F6);
        AppHost.Wait(() => h.Focused is { } f && f.BoundingRectangle.Bottom <= rail.Top + 2 ? "x" : null, "the focus in the ribbon");
        h.Chord(SHIFT, F6);
        AppHost.Wait(() => h.Focused is { } f && f.BoundingRectangle.Left >= picker.Right ? "x" : null, "Shift+F6 back to the page");
    });

    // ---- About ----

    [Fact]
    public void About_shows_the_Privacy_Terms_and_Support_links() => AppHost.Run(nameof(About_shows_the_Privacy_Terms_and_Support_links), h =>
    {
        Press(h, "rail-account"); Find(h, "menu-account"); Press(h, "menu-settings");
        Find(h, "settings-root");
        Press(h, "settings-section-about");
        Find(h, "settings-legal-privacy"); Find(h, "settings-legal-terms"); Find(h, "settings-legal-support");
    });

    // ---- [[ create ----

    [Fact]
    public void The_page_link_menu_creates_a_page_with_the_typed_title() => AppHost.Run(nameof(The_page_link_menu_creates_a_page_with_the_typed_title), h =>
    {
        h.A.Focus();
        h.Type("see [[Zebra crossing notes");
        h.A.WaitFor(x => x.Menu.StartsWith("pagelink"), "the page link menu");
        h.Press(ENTER);                                                 // the only row is Create “Zebra crossing notes”
        AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByName("Zebra crossing notes")), "the new page in the tree");
        h.A.WaitFor(x => !x.Menu.StartsWith("pagelink"), "the menu closed");
    });
}
