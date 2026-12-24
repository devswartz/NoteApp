using FlaUI.Core.AutomationElements;
using Xunit;
using static FlaUI.Core.WindowsAPI.VirtualKeyShort;

namespace Notivelo.Windows.UiTests;

/// <summary>The left9 batch on the offline sample: Favourites in the sidebar, the search palette's commands, F6 region cycling and the About legal links ("Create page" in the [[ menu needs a page that is in the tree: unit-tested only).
/// Keyboard and menu paths, and one real pointer drag (the Favourites drop hint). Written, not run, on the dev PC: they run on the CI runner only.</summary>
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

    [Fact]
    public void With_nothing_pinned_a_page_drag_offers_a_drop_hint_that_pins_it() => AppHost.Run(nameof(With_nothing_pinned_a_page_drag_offers_a_drop_hint_that_pins_it), h =>
    {
        Assert.False(Exists(h, "sidebar-favourites-hint"));             // not dragging: nothing there
        var from = Find(h, "page-row-lists").BoundingRectangle;
        var start = new System.Drawing.Point(from.Left + from.Width / 2, from.Top + from.Height / 2);
        FlaUI.Core.Input.Mouse.Position = start;
        FlaUI.Core.Input.Mouse.Down(FlaUI.Core.Input.MouseButton.Left);
        try
        {
            for (var i = 1; i <= 6; i++) { FlaUI.Core.Input.Mouse.Position = new System.Drawing.Point(start.X, start.Y - i * h.Px(5)); Thread.Sleep(60); }
            var to = Find(h, "sidebar-favourites-hint").BoundingRectangle;
            var end = new System.Drawing.Point(to.Left + to.Width / 2, to.Top + to.Height / 2);
            FlaUI.Core.Input.Mouse.Position = end; Thread.Sleep(150);
            FlaUI.Core.Input.Mouse.Position = new System.Drawing.Point(end.X + h.Px(4), end.Y); Thread.Sleep(150);
        }
        finally { FlaUI.Core.Input.Mouse.Up(FlaUI.Core.Input.MouseButton.Left); }
        Find(h, "fav-row-lists");
        WaitGone(h, "sidebar-favourites-hint");                         // something is pinned: the hint is gone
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
    public void F6_goes_round_the_ribbon_rail_sidebar_and_page_and_Shift_F6_goes_back() => AppHost.Run(nameof(F6_goes_round_the_ribbon_rail_sidebar_and_page_and_Shift_F6_goes_back), h =>
    {
        // the regions by where they are on screen: ribbon on top, rail at the left edge, sidebar next to the notebook picker, the page to the right of it
        var rail = Find(h, "rail-notes").BoundingRectangle;
        var picker = Find(h, "notebook-picker").BoundingRectangle;
        var pageLeft = Find(h, "page-title").BoundingRectangle.Left - 40;
        bool InRibbon(System.Drawing.Rectangle r) => r.Bottom <= rail.Top;
        bool InRail(System.Drawing.Rectangle r) => r.Right <= picker.Left && r.Top >= rail.Top - 2;
        bool InSidebar(System.Drawing.Rectangle r) => r.Left >= picker.Left - 2 && r.Left < pageLeft && r.Top >= rail.Top - 2;
        bool InPage(System.Drawing.Rectangle r) => r.Left >= pageLeft && r.Top >= rail.Top - 2;
        void Expect(Func<System.Drawing.Rectangle, bool> where, string what) =>
            AppHost.Wait(() => h.Focused is { } f && where(f.BoundingRectangle) ? "x" : null, "the focus in the " + what);

        h.A.Focus();                                                    // start in the page
        h.Press(F6); Expect(InRibbon, "ribbon");
        h.Press(F6); Expect(InRail, "rail");
        h.Press(F6); Expect(InSidebar, "sidebar");
        h.Press(F6); Expect(InPage, "page");
        h.Press(F6); Expect(InRibbon, "ribbon again (it wraps)");
        h.Chord(SHIFT, F6); Expect(InPage, "page (Shift+F6 goes back)");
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
}
