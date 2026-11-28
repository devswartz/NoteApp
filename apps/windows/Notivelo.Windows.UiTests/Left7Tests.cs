using System.Text.RegularExpressions;
using FlaUI.Core.AutomationElements;
using Xunit;
using static FlaUI.Core.WindowsAPI.VirtualKeyShort;

namespace Notivelo.Windows.UiTests;

/// <summary>The left7 batch on the offline sample: print and Save as PDF, print selection, print section and notebook, print task view, the contextual Table group of the
/// ribbon and Settings > Security > Locked notes. The Windows print dialog is a system window and is not driven: under <c>NOTIVELO_TEST_PRINT=path</c> a print job is written to
/// <c>path</c> as a PDF with its words in <c>path.txt</c> instead of the dialog opening (Export PDF goes to <c>NOTIVELO_TEST_SAVE</c>). Keyboard and menu paths only.
/// Written, not run, on the dev PC: they run on the CI runner only.</summary>
public class Left7Tests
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

    private static void PageMenu(AppHost h, string item) { Press(h, "page-options"); Press(h, item); }

    private static string TempPath(string ext) => Path.Combine(Path.GetTempPath(), "notivelo-left7-" + Guid.NewGuid().ToString("N") + ext);

    private static AppHost LaunchPrinting(out string path)
    {
        path = TempPath(".pdf");
        return AppHost.Launch(new Dictionary<string, string> { ["NOTIVELO_TEST_PRINT"] = path });
    }

    /// <summary>The words of the job the app wrote (the test hook), once it has.</summary>
    private static string Job(string path) =>
        AppHost.Wait(() => File.Exists(path + ".txt") && File.Exists(path) ? File.ReadAllText(path + ".txt") : null, "the printed job at " + path);

    private static void AssertPdf(string path)
    {
        var head = File.ReadAllBytes(path);
        Assert.StartsWith("%PDF-1.4", System.Text.Encoding.Latin1.GetString(head, 0, 8));
        Assert.EndsWith("%%EOF\n", System.Text.Encoding.Latin1.GetString(head, Math.Max(0, head.Length - 8), Math.Min(8, head.Length)));
        Assert.Contains("/Type /Page /", System.Text.Encoding.Latin1.GetString(head));
    }

    private static void Cleanup(string path) { foreach (var p in new[] { path, path + ".txt" }) try { File.Delete(p); } catch { } }

    // ---- export and print a page ----

    [Fact]
    public void Export_as_PDF_saves_a_pdf_of_the_page_through_the_save_path()
    {
        var path = TempPath(".pdf");
        using var h = AppHost.Launch(new Dictionary<string, string> { ["NOTIVELO_TEST_SAVE"] = path });
        PageMenu(h, "menu-export-pdf");
        AppHost.Wait(() => File.Exists(path) && new FileInfo(path).Length > 200 ? "x" : null, "the exported PDF");
        AssertPdf(path);
        File.Delete(path);
    }

    [Fact]
    public void Print_from_the_page_menu_prints_the_page_with_its_title_and_boxes()
    {
        using var h = LaunchPrinting(out var path);
        PageMenu(h, "menu-print");
        var job = Job(path);
        Assert.Contains("job=UI test;docs=1", job);
        Assert.Contains("page=UI test", job);
        Assert.Contains("p: Second box", job);          // the empty first box prints nothing
        Assert.Matches(new Regex(@"sheets=[1-9]"), job);
        AssertPdf(path);
        Cleanup(path);
    }

    [Fact]
    public void Ctrl_P_with_text_selected_asks_and_Print_selection_prints_only_that_text()
    {
        using var h = LaunchPrinting(out var path);
        h.B.Focus();
        h.Chord(LCONTROL, KEY_A);
        h.Chord(LCONTROL, KEY_P);
        Press(h, "choose-primary");                      // "Print selection"
        var job = Job(path);
        Assert.Contains("selection=UI test", job);
        Assert.Contains("p: Second box", job);
        Assert.DoesNotContain("page=UI test", job);
        AssertPdf(path);
        Cleanup(path);
    }

    [Fact]
    public void Ctrl_P_with_text_selected_prints_the_whole_page_when_asked_to()
    {
        using var h = LaunchPrinting(out var path);
        h.B.Focus();
        h.Chord(LCONTROL, KEY_A);
        h.Chord(LCONTROL, KEY_P);
        Press(h, "choose-secondary");                    // "Whole page"
        var job = Job(path);
        Assert.Contains("page=UI test", job);
        Assert.DoesNotContain("selection=", job);
        Cleanup(path);
    }

    [Fact]
    public void Ctrl_P_with_nothing_selected_prints_the_page_without_asking()
    {
        using var h = LaunchPrinting(out var path);
        Retry(() => Find(h, "rail-notes").Click());      // the shell has the keyboard (a fresh launch has no focus)
        h.Chord(LCONTROL, KEY_P);
        var job = Job(path);
        Assert.Contains("page=UI test", job);
        Assert.False(Exists(h, "choose-primary"));
        Cleanup(path);
    }

    // ---- print a section or a notebook ----

    [Fact]
    public void Print_section_asks_and_Contents_only_prints_the_titles_in_a_list()
    {
        using var h = LaunchPrinting(out var path);
        Press(h, "section-more-corpus");
        Press(h, "menu-section-print");
        Press(h, "choose-secondary");                    // "Contents only"
        var job = Job(path);
        Assert.Contains("contents=Corpus;summary=9 pages", job);
        Assert.Contains("page: Canvas", job);
        Assert.DoesNotContain("page=Canvas", job);       // titles only: no page content
        AssertPdf(path);
        Cleanup(path);
    }

    [Fact]
    public void Print_section_All_pages_prints_every_page_each_on_its_own_sheet()
    {
        using var h = LaunchPrinting(out var path);
        Press(h, "section-more-corpus");
        Press(h, "menu-section-print");
        Press(h, "choose-primary");                      // "All pages"
        var job = Job(path);
        var docs = int.Parse(Regex.Match(job, @"job=Corpus;docs=(\d+)").Groups[1].Value);
        Assert.True(docs >= 2, job);
        var sheets = int.Parse(Regex.Match(job, @"sheets=(\d+)").Groups[1].Value);
        Assert.True(sheets >= docs, job);
        Assert.Contains("page=Canvas", job);
        Cleanup(path);
    }

    // ---- print the task view ----

    [Fact]
    public void Ctrl_P_in_the_task_view_prints_the_list_as_it_is_laid_out()
    {
        using var h = LaunchPrinting(out var path);
        Retry(() => Find(h, "rail-tasks").Click());
        Find(h, "tasks-title");
        Thread.Sleep(600);
        h.Chord(LCONTROL, KEY_P);
        var text = AppHost.Wait(() => File.Exists(path + ".txt") ? File.ReadAllText(path + ".txt") : null, "the printed view");
        Assert.Contains("job=Today;view=1", text);
        Assert.Matches(new Regex(@"sheets=[1-9]"), text);
        Cleanup(path);
    }

    // ---- the ribbon's Table group ----

    [Fact]
    public void The_Table_group_shows_while_the_caret_is_in_a_table_and_its_buttons_edit_it()
    {
        using var h = AppHost.Launch();
        try
        {
            Assert.False(Exists(h, "ribbon-delete-table"));    // no table: no Table group
            h.B.Focus();
            Press(h, "ribbon-table");
            h.B.WaitMedia("tables", v => v == "3x3", "a 3x3 table");
            Find(h, "ribbon-delete-table");                    // the caret is in the table: the group shows
            Assert.False(Exists(h, "ribbon-table"));           // and the Insert group's Table button goes
            Press(h, "ribbon-add-row");
            h.B.WaitMedia("tables", v => v == "4x3", "a fourth row");
            Press(h, "ribbon-insert-column-left");
            h.B.WaitMedia("tables", v => v == "4x4", "a fourth column");
            Press(h, "ribbon-delete-column");
            h.B.WaitMedia("tables", v => v == "4x3", "the column deleted");
            Press(h, "ribbon-delete-table");
            h.B.WaitMedia("tables", v => v == "", "no table left");
            WaitGone(h, "ribbon-delete-table");                // the group leaves with the table
            Find(h, "ribbon-table");
        }
        catch { h.Shot(nameof(The_Table_group_shows_while_the_caret_is_in_a_table_and_its_buttons_edit_it)); throw; }
    }

    // ---- Settings > Security > Locked notes ----

    [Fact]
    public void Settings_Security_creates_the_locked_notes_password_and_Lock_now_locks_again() => AppHost.Run(nameof(Settings_Security_creates_the_locked_notes_password_and_Lock_now_locks_again), h =>
    {
        Press(h, "rail-account");
        Press(h, "menu-settings");
        Find(h, "settings-root");
        Press(h, "settings-section-password");
        var line = Find(h, "settings-locked-password");
        Assert.StartsWith("Not set yet.", line.Properties.Name.ValueOrDefault ?? "");
        Assert.Equal("Create…", Find(h, "settings-locked-password-button").Properties.Name.ValueOrDefault);
        Press(h, "settings-locked-password-button");
        Find(h, "lock-dialog");
        h.Type("secret1"); h.Press(TAB); h.Type("secret1");
        AppHost.Wait(() => Find(h, "lock-ok").IsEnabled ? "x" : null, "Set password enabled");
        Press(h, "lock-ok");
        WaitGone(h, "lock-dialog");
        AppHost.Wait(() => (Find(h, "settings-locked-password").Properties.Name.ValueOrDefault ?? "").StartsWith("Set ·") ? "x" : null, "the row to say the password is set");
        Assert.Equal("Change…", AppHost.Wait(() => { var n = Find(h, "settings-locked-password-button").Properties.Name.ValueOrDefault; return n == "Change…" ? n : null; }, "the button to say Change"));
        Assert.StartsWith("Unlocked.", Find(h, "settings-locked-status").Properties.Name.ValueOrDefault ?? "");   // setting the password leaves this sign-in unlocked
        Press(h, "settings-locked-lock-now");
        AppHost.Wait(() => (Find(h, "settings-locked-status").Properties.Name.ValueOrDefault ?? "").StartsWith("Locked:") ? "x" : null, "the status to say locked");
        Assert.False(Exists(h, "settings-locked-lock-now"));
    });

    [Fact]
    public void Settings_Security_offers_no_biometrics_and_no_reset_on_this_PC() => AppHost.Run(nameof(Settings_Security_offers_no_biometrics_and_no_reset_on_this_PC), h =>
    {
        Press(h, "rail-account");
        Press(h, "menu-settings");
        Find(h, "settings-root");
        Press(h, "settings-section-password");
        Find(h, "settings-locked-password");
        Assert.False(Exists(h, "settings-locked-biometrics"));
        Assert.False(Exists(h, "settings-locked-devices"));
    });
}
