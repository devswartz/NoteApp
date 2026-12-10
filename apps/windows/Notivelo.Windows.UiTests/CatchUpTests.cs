using FlaUI.Core.AutomationElements;
using Xunit;

namespace Notivelo.Windows.UiTests;

/// <summary>Catch up on the offline sample (SampleNotesSource.CatchUp.cs: Catch up on, two groups, one more page behind "+1 more page", "Look reference" followed at Catch-up only):
/// the bell's two tabs, the list, mark read, the Follow ▸ menu, the settings group and the merged return toast (NOTIVELO_SAMPLE_RETURN=1).</summary>
public class CatchUpTests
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

    private static void Press(AppHost h, string id) => Retry(() => { var e = Find(h, id); if (e.Patterns.Invoke.IsSupported) e.Patterns.Invoke.Pattern.Invoke(); else e.Click(); });
    private static string NameOf(AppHost h, string id) => Find(h, id).Properties.Name.ValueOrDefault ?? "";
    private static string Status(AppHost h, string id) => Find(h, id).Properties.ItemStatus.ValueOrDefault ?? "";

    [Fact]
    public void The_bell_has_for_you_and_catch_up_tabs() => AppHost.Run(nameof(The_bell_has_for_you_and_catch_up_tabs), h =>
    {
        AppHost.Wait(() => NameOf(h, "rail-bell") == "Notifications, 3 unread" ? "x" : null, "the badge counts For you only");
        Press(h, "rail-bell");
        Find(h, "inbox-popover");
        Find(h, "inbox-item-n1");                                       // For you first, today's list
        AppHost.Wait(() => NameOf(h, "inbox-tab-catchup") == "Catch up, 5" ? "x" : null, "the quiet count on Catch up");
        Assert.Contains("selected", Status(h, "inbox-tab-foryou"));
        Press(h, "inbox-tab-catchup");
        Find(h, "catchup-row-lists");
        Find(h, "catchup-group-look");
        Find(h, "catchup-group-shared");
        Assert.Equal("+1 more page", NameOf(h, "catchup-more"));
        Assert.Equal("Notifications, 3 unread", NameOf(h, "rail-bell"));   // Catch up never adds to the badge
        Press(h, "catchup-read-blocks");                                 // the row's ×
        AppHost.Wait(() => Gone(h, "catchup-row-blocks") ? "x" : null, "the row marked read");
        AppHost.Wait(() => NameOf(h, "inbox-tab-catchup") == "Catch up, 4" ? "x" : null, "the count follows");
        Press(h, "catchup-more");
        Find(h, "catchup-row-sandbox");
        Press(h, "catchup-nb-read-look");                                // Mark notebook read
        AppHost.Wait(() => Gone(h, "catchup-row-lists") && Gone(h, "catchup-row-sandbox") ? "x" : null, "the notebook marked read");
        Press(h, "catchup-mark-all");
        Find(h, "catchup-empty");
        Assert.Equal("You’re all caught up.", NameOf(h, "catchup-empty"));
        Press(h, "inbox-tab-foryou");
        Find(h, "inbox-item-n1");
    });

    [Fact]
    public void A_catch_up_row_opens_its_page_and_closes_the_panel() => AppHost.Run(nameof(A_catch_up_row_opens_its_page_and_closes_the_panel), h =>
    {
        Press(h, "rail-bell");
        Press(h, "inbox-tab-catchup");
        Press(h, "catchup-row-lists");
        AppHost.Wait(() => Gone(h, "inbox-popover") ? "x" : null, "the panel closed");
        AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId("page-title")) is { } t && (t.Properties.Name.ValueOrDefault ?? "").Contains("Lists") ? "x" : null, "the Lists page open");
    });

    [Fact]
    public void Follow_menu_sets_a_level_and_catches_up_on_one_notebook() => AppHost.Run(nameof(Follow_menu_sets_a_level_and_catches_up_on_one_notebook), h =>
    {
        Press(h, "notebook-more");
        Find(h, "menu-notebook");
        Press(h, "menu-notebook-follow");
        Find(h, "menu-follow");
        Assert.Equal("Catch-up only (selected)", NameOf(h, "menu-follow-catchup"));
        Press(h, "menu-follow-muted");
        AppHost.Wait(() => Gone(h, "menu-follow") ? "x" : null, "the menu closed");
        Press(h, "notebook-more");
        Press(h, "menu-notebook-follow");
        AppHost.Wait(() => NameOf(h, "menu-follow-muted") == "Muted (selected)" ? "x" : null, "Muted picked");
        Press(h, "menu-follow-catch-up");                                // Catch up on this notebook
        Find(h, "inbox-popover");
        AppHost.Wait(() => Status(h, "catchup-list").Contains("scope=look") ? "x" : null, "the list filtered to the notebook");
        Find(h, "catchup-row-lists");
        Assert.True(Gone(h, "catchup-row-settings-ink"));                // "Shared with me" is not in this notebook
        Find(h, "catchup-show-all");
    });

    [Fact]
    public void Settings_has_the_catch_up_group() => AppHost.Run(nameof(Settings_has_the_catch_up_group), h =>
    {
        Press(h, "rail-account");
        Find(h, "menu-account");
        Press(h, "menu-settings");
        Press(h, "settings-section-notifications");
        Find(h, "settings-catchup-card");
        Find(h, "settings-catchup-toast");
        Find(h, "settings-push-mentions");
        Find(h, "settings-push-followed");
        Find(h, "settings-follow-look");
        Retry(() => Find(h, "settings-catchup").Patterns.Toggle.Pattern.Toggle());   // Catch up off: the tab goes
        AppHost.Wait(() => NameOf(h, "settings-catchup-status") == "Saved." ? "x" : null, "saved");
        Press(h, "rail-bell");
        Find(h, "inbox-popover");
        AppHost.Wait(() => Status(h, "inbox-popover").Contains("tabs=0") ? "x" : null, "no tabs with Catch up off");
        Assert.True(Gone(h, "inbox-tab-catchup"));
    });

    [Fact]
    public void One_return_toast_opens_the_panel()
    {
        using var h = AppHost.Launch(new Dictionary<string, string> { ["NOTIVELO_SAMPLE_RETURN"] = "1" });
        try
        {
            AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByName("2 mentions · 14 changes in 2 notebooks")), "the merged toast");
            Find(h, "toast-action-2");                                   // Don't show again
            Assert.Single(h.Window.FindAllDescendants(h.Window.ConditionFactory.ByAutomationId("toast-action-2")));   // never two
            Assert.Equal("Don’t show again", NameOf(h, "toast-action-2"));
            Press(h, "toast-action");                                    // Open: the panel on For you (mentions first)
            Find(h, "inbox-popover");
            AppHost.Wait(() => Status(h, "inbox-popover").Contains("tab=foryou") ? "x" : null, "For you");
        }
        catch { h.Shot(nameof(One_return_toast_opens_the_panel)); throw; }
    }
}
