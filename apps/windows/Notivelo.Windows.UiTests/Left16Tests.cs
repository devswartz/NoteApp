using FlaUI.Core.AutomationElements;
using Xunit;
using static FlaUI.Core.WindowsAPI.VirtualKeyShort;

namespace Notivelo.Windows.UiTests;

/// <summary>The left16 batch on the offline sample (final run with the review fixes): the code block's language select and a table column dragged to a new width. Written, not run, on the dev PC: they run on the CI runner only.</summary>
public class Left16Tests
{
    private static AutomationElement Find(AppHost h, string id, int ms = 20000) =>
        AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId(id)), "element " + id, ms);

    private static void Retry(Action a)
    {
        var sw = System.Diagnostics.Stopwatch.StartNew();
        while (true)
        {
            try { a(); return; }
            catch (Exception) when (sw.ElapsedMilliseconds < 15000) { Thread.Sleep(200); }
        }
    }

    private static void Press(AppHost h, string id) => Retry(() => { var e = Find(h, id); if (e.Patterns.Invoke.IsSupported) e.Patterns.Invoke.Pattern.Invoke(); else { e.Click(); Thread.Sleep(250); } });

    /// <summary>Open the code block's language menu from its label and pick an item. The flyout slides in as it opens: a click on an item that is still moving can
    /// land beside it and only close the menu (CI failed so now and then with the language unchanged), so the item is used once it stands still, by its Toggle
    /// pattern where it has one, and the whole pick is tried again (menu closed first) if the language didn't take.</summary>
    private static void PickLanguage(AppHost h, string item, string want, string what)
    {
        for (var attempt = 1; ; attempt++)
        {
            var r = h.A.Bounds;
            var scale = r.Width / 420.0;                                 // the sample box is 420 wide
            FlaUI.Core.Input.Mouse.Click(new System.Drawing.Point((int)(r.Left + 30 * scale), (int)(r.Top + 14 * scale)));
            var e = Find(h, item);
            AppHost.Wait(() => { var a = e.BoundingRectangle; Thread.Sleep(150); return a == e.BoundingRectangle && a.Width > 0 ? "x" : null; }, "the language menu to stop moving", 5000);
            if (e.Patterns.Toggle.IsSupported) e.Patterns.Toggle.Pattern.Toggle();
            else if (e.Patterns.Invoke.IsSupported) e.Patterns.Invoke.Pattern.Invoke();
            else e.Click();
            try { h.A.WaitMedia("codelang", v => v == want, what, attempt < 3 ? 6000 : 15000); return; }
            catch (Exception) when (attempt < 3)
            {
                if (h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId(item)) is not null) h.Press(ESCAPE);
                Thread.Sleep(300);
            }
        }
    }

    [Fact]
    public void The_code_language_select_sets_the_language_of_the_block() => AppHost.Run(nameof(The_code_language_select_sets_the_language_of_the_block), h =>
    {
        h.A.Focus();
        h.Type("``` ");
        h.Type("let x = 1;");
        AppHost.Wait(() => h.A.State.Block == "codeBlock" ? "x" : null, "box a to hold a code block; status: " + h.A.Status);
        h.A.WaitMedia("codelang", v => v == "auto", "a code block with no language");
        PickLanguage(h, "code-lang-rust", "rust", "the language to be Rust");
        PickLanguage(h, "code-lang-auto", "auto", "the language to be auto-detect again");
    });

    [Fact]
    public void Dragging_a_column_edge_sets_the_column_width() => AppHost.Run(nameof(Dragging_a_column_edge_sets_the_column_width), h =>
    {
        h.B.Focus();
        Press(h, "ribbon-table");
        h.B.WaitMedia("tables", v => v == "3x3", "a 3x3 table");
        h.B.WaitMedia("colw", v => v == "0/0/0", "no column widths yet");
        var r = h.B.Bounds;
        var scale = r.Width / 420.0;
        var x = (int)(r.Left + 139.5 * scale);                       // the edge after the first of three equal columns
        // the table sits somewhere in the box: try a few heights until a drag takes
        for (var dy = 20; dy <= 160 && !h.B.Media("colw").Split('/').Any(p => p.Length > 0 && p != "0" && p != "-"); dy += 20)
        {
            var y = (int)(r.Top + dy * scale);
            FlaUI.Core.Input.Mouse.Drag(new System.Drawing.Point(x, y), new System.Drawing.Point(x + (int)(60 * scale), y));
            Thread.Sleep(400);
        }
        h.B.WaitMedia("colw", v => v.Split('/') is { Length: 3 } p && int.Parse(p[0]) is > 150 and < 250, "the first column to be about 200 wide");
    });

    [Fact]
    public void On_a_ruled_page_every_line_of_a_box_sits_on_the_grid() => AppHost.Run(nameof(On_a_ruled_page_every_line_of_a_box_sits_on_the_grid), h =>
    {
        h.A.WaitMedia("grid", v => v == "off", "no grid on a page without rule lines");
        Press(h, "ribbon-rule-lines");
        Press(h, "rule-lines-grid");
        h.A.WaitMedia("grid", v => v == "ok", "the sample text on the grid; status: " + h.A.Status);
        h.A.Focus();
        h.Type("# Title");
        h.Press(ENTER);
        h.Type("a line of text");
        h.Press(ENTER);
        h.Type("``` ");
        h.Type("let x = 1;");
        AppHost.Wait(() => h.A.State.Block == "codeBlock" ? "x" : null, "box a to hold a code block; status: " + h.A.Status);
        h.A.WaitMedia("grid", v => v == "ok", "the heading, text and code block on the grid; status: " + h.A.Status);
    });

    private static string NameOf(AppHost h, string id) => Find(h, id).Properties.Name.ValueOrDefault ?? "";
    private static int TaskCount(AppHost h) => int.TryParse(NameOf(h, "tasks-count").Split(' ')[0], out var n) ? n : -1;

    [Fact]
    public void The_Assigned_by_filter_narrows_the_list_and_is_not_inverts_it() => AppHost.Run(nameof(The_Assigned_by_filter_narrows_the_list_and_is_not_inverts_it), h =>
    {
        Retry(() => Find(h, "rail-tasks").Click());
        Press(h, "ribbon-all-tasks");
        AppHost.Wait(() => TaskCount(h) > 0 ? "x" : null, "the task count");
        var all = TaskCount(h);
        Press(h, "ribbon-more-filters");
        Press(h, "menu-more-assignedby");
        Press(h, "menu-assignedby-me");
        AppHost.Wait(() => TaskCount(h) is > 0 and var n && n < all ? "x" : null, "fewer tasks assigned by me");
        Assert.Contains("Assigned by: Me", NameOf(h, "tasks-filter-summary"));
        Press(h, "menu-assignedby-isnot");
        AppHost.Wait(() => NameOf(h, "tasks-filter-summary").Contains("Assigned by is not") ? "x" : null, "the summary to say is not");
        Assert.Contains("Assigned by is not", NameOf(h, "tasks-filter-summary"));
    });

    [Fact]
    public void Picking_a_person_on_the_page_follows_them_until_the_chip_is_clicked() => AppHost.Run(nameof(Picking_a_person_on_the_page_follows_them_until_the_chip_is_clicked), h =>
    {
        Press(h, "page-presence");
        Press(h, "presence-sample-viewer");
        Assert.Equal("Following Sample Viewer", NameOf(h, "page-following"));
        Press(h, "page-following");
        AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId("page-following")) is null ? "x" : null, "the follow chip to go");
    });

    [Fact]
    public void Workspace_settings_offers_export_and_import() => AppHost.Run(nameof(Workspace_settings_offers_export_and_import), h =>
    {
        UnifiedNav.WorkspaceTab(h, "general");
        Find(h, "ws-import");
        Find(h, "ws-export");
    });
}
