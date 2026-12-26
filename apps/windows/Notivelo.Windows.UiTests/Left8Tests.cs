using System.Text.RegularExpressions;
using FlaUI.Core.AutomationElements;
using Xunit;

namespace Notivelo.Windows.UiTests;

/// <summary>The left8 batch on the offline sample: page colour and rule lines from the ribbon, the Check your email screen's Resend, Send feedback (its limits), Export my data
/// (saved through the save-picker hook) and a page in the Trash opened read-only with Restore. Keyboard and menu paths only; the page title reports the page's settings
/// (<c>colour=…;rules=…;trashed=…;edit=…</c>) and the Trash banner reports <c>trashed=1;readonly=1</c>. Written, not run, on the dev PC: they run on the CI runner only.</summary>
public class Left8Tests
{
    private static AutomationElement Find(AppHost h, string id, int ms = 20000) =>
        AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId(id)), "element " + id, ms);

    private static bool Exists(AppHost h, string id) => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId(id)) is not null;

    private static void WaitGone(AppHost h, string id, int ms = 15000) =>
        AppHost.Wait(() => Exists(h, id) ? null : "x", id + " to go", ms);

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

    private static string Name(AppHost h, string id) => Find(h, id).Properties.Name.ValueOrDefault ?? "";
    private static string Status(AppHost h, string id) => Find(h, id).Properties.ItemStatus.ValueOrDefault ?? "";

    private static void WaitStatus(AppHost h, string id, string part, int ms = 15000) =>
        AppHost.Wait(() => Status(h, id).Contains(part) ? "x" : null, id + " to say " + part, ms);

    private static string TempPath(string ext) => Path.Combine(Path.GetTempPath(), "notivelo-left8-" + Guid.NewGuid().ToString("N") + ext);

    private static void OpenSettings(AppHost h, string? section)
    {
        Press(h, "rail-account"); Find(h, "menu-account"); Press(h, "menu-settings");
        Find(h, "settings-root");
        if (section is not null) Press(h, "settings-section-" + section);
    }

    // ---- page colour and rule lines ----

    [Fact]
    public void The_ribbon_changes_the_page_colour_and_the_rule_lines() => AppHost.Run(nameof(The_ribbon_changes_the_page_colour_and_the_rule_lines), h =>
    {
        WaitStatus(h, "page-title", "colour=none;rules=none;trashed=0;edit=1");
        Press(h, "ribbon-page-colour");
        Press(h, "page-colour-blue");
        WaitStatus(h, "page-title", "colour=blue;rules=none");
        Press(h, "ribbon-rule-lines");
        Press(h, "rule-lines-grid");
        WaitStatus(h, "page-title", "colour=blue;rules=grid");
        Press(h, "ribbon-rule-lines");
        Press(h, "rule-lines-lines");
        WaitStatus(h, "page-title", "rules=lines");
        Press(h, "ribbon-page-colour");
        Press(h, "page-colour-none");
        Press(h, "ribbon-rule-lines");
        Press(h, "rule-lines-none");
        WaitStatus(h, "page-title", "colour=none;rules=none");
    });

    // ---- Check your email: Resend ----

    [Fact]
    public void Check_your_email_resends_and_then_waits_a_minute()
    {
        using var h = AppHost.Launch(new Dictionary<string, string> { ["NOTIVELO_SOURCE"] = "signup" }, 1196, 859);
        try
        {
            Find(h, "signin");
            Press(h, "signin-toggle-mode");
            Find(h, "signup");
            Retry(() => Find(h, "signup-name").AsTextBox().Text = "Demo User");
            Retry(() => Find(h, "signin-email").AsTextBox().Text = "demo@example.com");
            Retry(() => { Find(h, "signin-password").Focus(); h.Type("correct horse battery"); });
            Press(h, "signin-submit");
            Find(h, "check-email");
            Assert.Equal("Resend email", Name(h, "check-email-resend"));
            Assert.True(Find(h, "check-email-resend").IsEnabled);
            Press(h, "check-email-resend");
            AppHost.Wait(() => Exists(h, "check-email-info") && Name(h, "check-email-info") == "We sent a new code and link to demo@example.com. Older ones no longer work." ? "x" : null, "the new-link note");
            var resend = Find(h, "check-email-resend");
            Assert.False(resend.IsEnabled);
            // the wait counts down: "Resend email (59s)", then lower
            AppHost.Wait(() => Regex.Match(Name(h, "check-email-resend"), @"^Resend email \((\d+)s\)$") is { Success: true } m && int.Parse(m.Groups[1].Value) < 60 ? "x" : null, "the countdown");
            Assert.False(Find(h, "check-email-resend").IsEnabled);
            Press(h, "check-email-continue");                            // the other button still works while it waits
            AppHost.Wait(() => Name(h, "check-email-info").StartsWith("Not confirmed yet") ? "x" : null, "the not-confirmed note");
            Press(h, "check-email-signout");
            Find(h, "signin");
        }
        catch { h.Shot(nameof(Check_your_email_resends_and_then_waits_a_minute)); throw; }
    }

    // ---- Send feedback ----

    private static void OpenFeedbackFromSettings(AppHost h)
    {
        Press(h, "settings-feedback");
        Find(h, "feedback-dialog");
    }

    [Fact]
    public void Feedback_counts_to_4000_and_sends_from_Settings_About() => AppHost.Run(nameof(Feedback_counts_to_4000_and_sends_from_Settings_About), h =>
    {
        OpenSettings(h, "about");
        OpenFeedbackFromSettings(h);
        Assert.Equal("0 / 4000", Name(h, "feedback-count"));
        Assert.False(Find(h, "feedback-send").IsEnabled);                        // nothing to send yet
        Retry(() => Find(h, "feedback-input").AsTextBox().Text = new string('x', 4001));
        AppHost.Wait(() => Name(h, "feedback-count") == "4001 / 4000" ? "x" : null, "the count past the limit");
        Assert.False(Find(h, "feedback-send").IsEnabled);                        // too long
        Retry(() => Find(h, "feedback-input").AsTextBox().Text = "The new page colours are lovely.");
        AppHost.Wait(() => Name(h, "feedback-count") == "32 / 4000" ? "x" : null, "the count");
        AppHost.Wait(() => Find(h, "feedback-send").IsEnabled ? "x" : null, "Send to turn on");
        // closing keeps the draft
        Press(h, "feedback-cancel");
        WaitGone(h, "feedback-dialog");
        OpenFeedbackFromSettings(h);
        AppHost.Wait(() => Name(h, "feedback-count") == "32 / 4000" ? "x" : null, "the draft kept");
        Press(h, "feedback-send");
        WaitGone(h, "feedback-dialog");
        // a send clears the draft
        OpenFeedbackFromSettings(h);
        Assert.Equal("0 / 4000", Name(h, "feedback-count"));
        Press(h, "feedback-cancel");
    });

    [Fact]
    public void Settings_has_a_Keyboard_shortcuts_section_with_the_list_of_the_sheet() => AppHost.Run(nameof(Settings_has_a_Keyboard_shortcuts_section_with_the_list_of_the_sheet), h =>
    {
        OpenSettings(h, "shortcuts");
        Find(h, "settings-shortcuts");
        Assert.Equal("Search: Ctrl K", Name(h, "shortcut-search"));
        Press(h, "settings-shortcuts-feedback");                                 // the Help group at the foot of the list, as on the web
        Find(h, "feedback-dialog");
    });

    [Fact]
    public void Feedback_is_also_in_the_shortcut_sheet_Help_group_and_stops_at_five_an_hour() => AppHost.Run(nameof(Feedback_is_also_in_the_shortcut_sheet_Help_group_and_stops_at_five_an_hour), h =>
    {
        Press(h, "rail-account"); Find(h, "menu-account"); Press(h, "menu-shortcuts");
        Find(h, "shortcuts-sheet");
        Press(h, "shortcuts-feedback");
        Find(h, "feedback-dialog");
        for (var i = 1; i <= 5; i++)
        {
            Retry(() => Find(h, "feedback-input").AsTextBox().Text = "Message number " + i);
            AppHost.Wait(() => Find(h, "feedback-send").IsEnabled ? "x" : null, "Send to turn on");
            Press(h, "feedback-send");
            WaitGone(h, "feedback-dialog");
            if (i < 5) { OpenSettings(h, "about"); OpenFeedbackFromSettings(h); }
        }
        // the sixth within the hour is held back, with the dialog and the draft kept
        OpenSettings(h, "about");
        OpenFeedbackFromSettings(h);
        Retry(() => Find(h, "feedback-input").AsTextBox().Text = "A sixth one");
        AppHost.Wait(() => Find(h, "feedback-send").IsEnabled ? "x" : null, "Send to turn on");
        Press(h, "feedback-send");
        AppHost.Wait(() => Exists(h, "feedback-error") && Name(h, "feedback-error").Contains("5 messages in the last hour") ? "x" : null, "the limit sentence");
        Assert.True(Exists(h, "feedback-dialog"));
    });

    // ---- Export my data ----

    [Fact]
    public void Export_my_data_saves_a_zip_under_the_name_the_server_gives()
    {
        var path = TempPath(".zip");
        using var h = AppHost.Launch(new Dictionary<string, string> { ["NOTIVELO_TEST_SAVE"] = path, ["NOTIVELO_TEST_NOLAUNCH"] = "1" });
        try
        {
            OpenSettings(h, null);
            Press(h, "settings-export");
            AppHost.Wait(() => File.Exists(path) ? "x" : null, "the zip written to " + path);
            var bytes = File.ReadAllBytes(path);
            Assert.True(bytes.Length >= 4);
            Assert.Equal((byte)'P', bytes[0]);
            Assert.Equal((byte)'K', bytes[1]);
            AppHost.Wait(() => Exists(h, "settings-export-status") && Name(h, "settings-export-status") == "Saved Notivelo data - Demo User.zip." ? "x" : null, "the saved note");
            Assert.True(Find(h, "settings-export").IsEnabled);
        }
        catch { h.Shot(nameof(Export_my_data_saves_a_zip_under_the_name_the_server_gives)); throw; }
        finally { try { File.Delete(path); } catch { } }
    }

    // ---- a page in the Trash ----

    private static void DeleteListsPage(AppHost h)
    {
        Press(h, "page-more-lists");
        Press(h, "menu-delete-page");   // no question: it goes to the Trash with an Undo toast (as the web)
        WaitGone(h, "page-more-lists");
    }

    private static void OpenTrash(AppHost h)
    {
        UnifiedNav.Trash(h);
        Find(h, "trash-dialog");
    }

    [Fact]
    public void A_page_from_the_Trash_opens_read_only_with_a_banner_and_Restore() => AppHost.Run(nameof(A_page_from_the_Trash_opens_read_only_with_a_banner_and_Restore), h =>
    {
        DeleteListsPage(h);
        OpenTrash(h);
        Press(h, "trash-open-lists");
        WaitGone(h, "trash-dialog");
        var banner = Find(h, "trash-banner");
        Assert.Equal("This page is in the Trash. It is read-only until you restore it.", banner.Properties.Name.ValueOrDefault);
        Assert.Contains("trashed=1;readonly=1", banner.Properties.ItemStatus.ValueOrDefault ?? "");
        WaitStatus(h, "page-title", "trashed=1;edit=0");
        Assert.False(Exists(h, "page-share"));                                     // nothing to share or change on a trashed page
        Assert.False(Exists(h, "page-options"));
        Assert.False(Exists(h, "page-more-lists"));                                // it is not in the tree while it is in the Trash

        // Page colour is refused: the page stays as it was
        Press(h, "ribbon-page-colour");
        Press(h, "page-colour-blue");
        Thread.Sleep(700);
        Assert.Contains("colour=none", Status(h, "page-title"));

        Press(h, "trash-banner-restore");
        WaitGone(h, "trash-banner");
        Find(h, "page-more-lists");                                                // back in the tree
        WaitStatus(h, "page-title", "trashed=0;edit=1");
    });

    [Fact]
    public void Back_to_the_Trash_from_a_trashed_page_and_Restore_from_the_list_still_work() => AppHost.Run(nameof(Back_to_the_Trash_from_a_trashed_page_and_Restore_from_the_list_still_work), h =>
    {
        DeleteListsPage(h);
        OpenTrash(h);
        Press(h, "trash-open-lists");
        Find(h, "trash-banner");
        Press(h, "trash-crumb");                                                   // the top bar's way back to the list
        Find(h, "trash-dialog");
        Press(h, "trash-restore-lists");
        Press(h, "trash-close");
        Find(h, "page-more-lists");
    });
}
