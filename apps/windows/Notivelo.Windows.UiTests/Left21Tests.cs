using FlaUI.Core.AutomationElements;
using Xunit;

namespace Notivelo.Windows.UiTests;

/// <summary>The left21 Share target on the offline sample: NOTIVELO_SHARE_TEXT stands in for another app's share (the real Share sheet needs the installed package).
/// Written, not run, on the dev PC: they run on the CI runner only.</summary>
public class Left21Tests
{
    private static AutomationElement? Try(AppHost h, string id) => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId(id));

    private static AutomationElement Find(AppHost h, string id, int ms = 20000) => AppHost.Wait(() => Try(h, id), "element " + id, ms);

    private static void Press(AppHost h, string id)
    {
        var e = Find(h, id);
        if (e.Patterns.Invoke.IsSupported) e.Patterns.Invoke.Pattern.Invoke(); else e.Click();
    }

    private static Dictionary<string, string> Shared(string text, string? url = null, string? title = null)
    {
        var d = new Dictionary<string, string> { ["NOTIVELO_SHARE_TEXT"] = text };
        if (url is not null) d["NOTIVELO_SHARE_URL"] = url;
        if (title is not null) d["NOTIVELO_SHARE_TITLE"] = title;
        return d;
    }

    [Fact]
    public void A_share_asks_Add_as_task_or_Save_as_note_and_Add_as_task_fills_quick_add()
    {
        using var h = AppHost.Launch(Shared("Buy milk\nand eggs", "https://www.example.com/shop", "Shopping"));
        try
        {
            Find(h, "share-dialog");
            var preview = Find(h, "share-preview").Name;
            Assert.Contains("Shopping", preview);
            Assert.Contains("and eggs", preview);
            Assert.Contains("https://www.example.com/shop", preview);
            Find(h, "share-note");
            h.Shot("share-dialog");   // the look state of the dialog (compare with the iOS share card)
            Press(h, "share-task");
            Find(h, "quickadd-card");
            var input = Find(h, "quickadd-input").AsTextBox().Text;
            Assert.Equal("Shopping https://www.example.com/shop", input);
            Assert.Null(Try(h, "share-dialog"));
        }
        catch { h.Shot(nameof(A_share_asks_Add_as_task_or_Save_as_note_and_Add_as_task_fills_quick_add)); throw; }
    }

    [Fact]
    public void Cancel_closes_the_share_dialog_and_adds_nothing()
    {
        using var h = AppHost.Launch(Shared("Just a thought"));
        try
        {
            Find(h, "share-dialog");
            Press(h, "share-cancel");
            AppHost.Wait(() => Try(h, "share-dialog") is null ? "x" : null, "the dialog closed");
            Assert.Null(Try(h, "quickadd-card"));
        }
        catch { h.Shot(nameof(Cancel_closes_the_share_dialog_and_adds_nothing)); throw; }
    }
}
