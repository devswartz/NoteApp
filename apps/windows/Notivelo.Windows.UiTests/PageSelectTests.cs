using FlaUI.Core.AutomationElements;
using FlaUI.Core.Input;
using Xunit;
using static FlaUI.Core.WindowsAPI.VirtualKeyShort;

namespace Notivelo.Windows.UiTests;

/// <summary>Several pages picked in the page list (the web's treeDnd.ts selectPageClick / movePages) on the offline sample: Ctrl-click and Shift-click pick pages
/// (a picked row says "selected" in its ItemStatus), Escape and a plain click end it, and "Move to…" from a picked row's menu moves them all, in list order (read
/// back from the sample's change log). The drag of the picked pages is not driven here (it needs real pointer drags). Run on the CI runner only.</summary>
public class PageSelectTests
{
    private static AutomationElement Find(AppHost h, string id, int ms = 20000) =>
        AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId(id)), "element " + id, ms);

    private static bool Gone(AppHost h, string id) => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId(id)) is null;

    private static void Retry(Action a)
    {
        var sw = System.Diagnostics.Stopwatch.StartNew();
        while (true)
        {
            try { a(); return; }
            catch (Exception) when (sw.ElapsedMilliseconds < 15000) { Thread.Sleep(200); }
        }
    }

    private static void Invoke(AppHost h, string id) => Retry(() => { var e = Find(h, id); if (e.Patterns.Invoke.IsSupported) e.Patterns.Invoke.Pattern.Invoke(); else { e.Click(); Thread.Sleep(250); } });
    private static string Log(AppHost h) => File.Exists(h.TaskLog) ? File.ReadAllText(h.TaskLog) : "";
    private static void WaitLog(AppHost h, string part) =>
        AppHost.Wait(() => Log(h).Contains(part) ? "x" : null, "the change log to say \"" + part + "\"; it says: " + Log(h));

    private static bool Picked(AppHost h, string page) => (Find(h, "page-row-" + page).Properties.ItemStatus.ValueOrDefault ?? "") == "selected";

    private static void WaitPicked(AppHost h, params string[] pages) =>
        AppHost.Wait(() => { try { return All.All(p => Picked(h, p) == pages.Contains(p)) ? "x" : null; } catch (Exception) { return null; } },
            "only " + (pages.Length == 0 ? "no pages" : string.Join(", ", pages)) + " to be picked; picked: " + string.Join(", ", All.Where(p => { try { return Picked(h, p); } catch (Exception) { return false; } })));

    private static readonly string[] All = { "canvas", "sandbox", "blocks", "lists", "tasks" };

    /// <summary>A click on the page's row with a modifier held (the row's title, clear of its "⋯" button).</summary>
    private static void ClickWith(AppHost h, FlaUI.Core.WindowsAPI.VirtualKeyShort key, string page)
    {
        var r = Find(h, "page-row-" + page).BoundingRectangle;
        Keyboard.Press(key);
        try { Mouse.Click(new System.Drawing.Point(r.Left + r.Width / 3, r.Top + r.Height / 2)); Thread.Sleep(250); }
        finally { Keyboard.Release(key); }
        Thread.Sleep(150);
    }

    [Fact]
    public void Ctrl_and_shift_click_pick_pages_and_escape_ends_it() => AppHost.Run(nameof(Ctrl_and_shift_click_pick_pages_and_escape_ends_it), h =>
    {
        Invoke(h, "page-row-canvas");                 // the open page
        WaitPicked(h);
        ClickWith(h, CONTROL, "blocks");              // the open page stays picked with it
        WaitPicked(h, "canvas", "blocks");
        ClickWith(h, SHIFT, "tasks");                 // from the row last Ctrl-clicked
        WaitPicked(h, "blocks", "lists", "tasks");
        ClickWith(h, CONTROL, "lists");               // Ctrl-click on a picked page takes it out
        WaitPicked(h, "blocks", "tasks");
        h.Press(ESCAPE);
        WaitPicked(h);
        ClickWith(h, SHIFT, "blocks");                // from the open page
        WaitPicked(h, "canvas", "sandbox", "blocks");
        var r = Find(h, "page-row-lists").BoundingRectangle;
        Mouse.Click(new System.Drawing.Point(r.Left + r.Width / 3, r.Top + r.Height / 2));   // a plain click opens the page and ends it
        WaitPicked(h);
    });

    [Fact]
    public void Move_to_moves_all_the_picked_pages() => AppHost.Run(nameof(Move_to_moves_all_the_picked_pages), h =>
    {
        Invoke(h, "page-row-canvas");
        ClickWith(h, CONTROL, "lists");
        ClickWith(h, CONTROL, "blocks");
        WaitPicked(h, "canvas", "blocks", "lists");
        Invoke(h, "page-more-blocks");
        Invoke(h, "menu-move-to");
        Find(h, "dest-empty-section");
        Assert.NotNull(h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByName("Move 3 pages to…")));
        Invoke(h, "dest-empty-section");
        // in list order, whatever order they were picked in
        WaitLog(h, "move page canvas to empty at 0");
        WaitLog(h, "move page blocks to empty at 1");
        WaitLog(h, "move page lists to empty at 2");
        AppHost.Wait(() => Gone(h, "dest-empty-section") ? "x" : null, "the picker closed");
        Invoke(h, "section-row-empty");
        Find(h, "page-row-canvas"); Find(h, "page-row-blocks"); Find(h, "page-row-lists");
        Assert.False(Picked(h, "blocks"));            // the picking ended with the move
    });

    [Fact]
    public void Move_to_from_a_row_that_is_not_picked_moves_only_it() => AppHost.Run(nameof(Move_to_from_a_row_that_is_not_picked_moves_only_it), h =>
    {
        Invoke(h, "page-row-canvas");
        ClickWith(h, CONTROL, "blocks");
        WaitPicked(h, "canvas", "blocks");
        Invoke(h, "page-more-tasks");
        Invoke(h, "menu-move-to");
        Invoke(h, "dest-empty-section");
        AppHost.Wait(() => Gone(h, "dest-empty-section") ? "x" : null, "the picker closed");
        Find(h, "page-row-canvas"); Find(h, "page-row-blocks");
        AppHost.Wait(() => Gone(h, "page-row-tasks") ? "x" : null, "Tasks to leave the section");
    });
}
