using FlaUI.Core.AutomationElements;
using Xunit;
using static FlaUI.Core.WindowsAPI.VirtualKeyShort;

namespace Notivelo.Windows.UiTests;

/// <summary>PARITY batch 2 on the offline sample (no server): a comment on selected text, lock and unlock a page, version history, the page icon, sharing,
/// Markdown export and "Shared with me". Driven through UI Automation (ids the app names) and a few real keys. Run on the CI runner only.</summary>
public class PageToolsTests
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

    // tree rows have no Invoke pattern: click those
    private static void Invoke(AppHost h, string id) => Retry(() =>
    {
        var e = Find(h, id);
        if (e.Patterns.Invoke.IsSupported) e.Patterns.Invoke.Pattern.Invoke();
        else { e.Click(); Thread.Sleep(250); }
    });
    private static void SetText(AppHost h, string id, string text) => Retry(() => Find(h, id).AsTextBox().Text = text);
    private static string Status(AppHost h, string id) => Find(h, id).Properties.ItemStatus.ValueOrDefault ?? "";
    private static string Log(AppHost h) => File.Exists(h.TaskLog) ? File.ReadAllText(h.TaskLog) : "";

    private static void PageMenu(AppHost h, string item) { Invoke(h, "page-options"); Invoke(h, item); }

    private static void WaitStatus(AppHost h, string id, string part) =>
        AppHost.Wait(() => Status(h, id).Contains(part) ? "x" : null, $"{id} to report {part}");

    [Fact]
    public void Comment_on_selected_text_starts_a_thread() => AppHost.Run(nameof(Comment_on_selected_text_starts_a_thread), h =>
    {
        h.A.Focus();
        h.Type("Check this line");
        h.Chord(LCONTROL, KEY_A);
        Invoke(h, "float-comment");
        Find(h, "comment-composer");
        SetText(h, "comment-input", "Looks good to me");
        Invoke(h, "comment-submit");
        WaitStatus(h, "comments-panel", "threads=1");
        Assert.Contains("comment add Looks good to me", Log(h));
        WaitStatus(h, "page-comments-button", "open=1");
    });

    [Fact]
    public void Reply_and_resolve_a_seeded_thread() => AppHost.Run(nameof(Reply_and_resolve_a_seeded_thread), h =>
    {
        Invoke(h, "page-row-canvas");
        Invoke(h, "page-comments-button");
        WaitStatus(h, "comments-panel", "open=1");
        Invoke(h, "thread-resolve-th-canvas-1");
        WaitStatus(h, "comments-panel", "open=0");
        Assert.Contains("comment resolve th-canvas-1", Log(h));
    });

    [Fact]
    public void Lock_a_page_then_unlock_it_with_the_password() => AppHost.Run(nameof(Lock_a_page_then_unlock_it_with_the_password), h =>
    {
        PageMenu(h, "menu-lock-page");
        Find(h, "lock-dialog");
        AppHost.Wait(() => Find(h, "lock-new").Properties.HasKeyboardFocus.ValueOrDefault ? "x" : null, "the first password field to have the keyboard");
        h.Type("secret1"); h.Press(TAB);                              // no password was set yet, so the first field is the new password
        AppHost.Wait(() => Find(h, "lock-repeat").Properties.HasKeyboardFocus.ValueOrDefault ? "x" : null, "the repeat field to have the keyboard");
        h.Type("secret1");
        AppHost.Wait(() => Find(h, "lock-ok").IsEnabled ? "x" : null, "Lock page enabled");
        Invoke(h, "lock-ok");
        AppHost.Wait(() => Gone(h, "lock-dialog") ? "x" : null, "the dialog closed");
        Assert.Contains("lock uitest", Log(h));
        PageMenu(h, "menu-lock-now");                                // the page shuts: the password prompt stands in for it
        Find(h, "locked-page");
        AppHost.Wait(() => Find(h, "unlock-password").Properties.HasKeyboardFocus.ValueOrDefault ? "x" : null, "the password box to have the keyboard");
        h.Type("wrongpass"); h.Press(ENTER);
        Find(h, "unlock-error");
        AppHost.Wait(() => Find(h, "unlock-password").Properties.HasKeyboardFocus.ValueOrDefault ? "x" : null, "the password box to have the keyboard again");
        h.Type("secret1"); h.Press(ENTER);
        AppHost.Wait(() => Gone(h, "locked-page") ? "x" : null, "the page opened again");
        Assert.Contains("unlock", Log(h));
    });

    [Fact]
    public void Version_history_lists_previews_and_restores() => AppHost.Run(nameof(Version_history_lists_previews_and_restores), h =>
    {
        PageMenu(h, "menu-version-history");
        WaitStatus(h, "version-dialog", "versions=3");
        AppHost.Wait(() => Find(h, "version-restore").IsEnabled ? "x" : null, "a version previewed");
        Invoke(h, "version-restore");
        AppHost.Wait(() => Gone(h, "version-dialog") ? "x" : null, "the dialog closed");
        Assert.Contains("version restore", Log(h));
    });

    [Fact]
    public void Pick_a_page_icon() => AppHost.Run(nameof(Pick_a_page_icon), h =>
    {
        PageMenu(h, "menu-page-icon");
        Find(h, "icon-picker");
        Invoke(h, "icon-pick-0");
        WaitStatus(h, "page-icon", "icon=\U0001F4C4");
        Assert.Contains("icon \U0001F4C4", Log(h));
        Invoke(h, "page-icon");                                      // the icon itself opens the picker again, now with Remove
        Invoke(h, "icon-remove");
        AppHost.Wait(() => Gone(h, "page-icon") ? "x" : null, "the icon removed");
    });

    [Fact]
    public void Share_a_page_with_a_member() => AppHost.Run(nameof(Share_a_page_with_a_member), h =>
    {
        Invoke(h, "page-share");
        WaitStatus(h, "share-dialog", "shares=0");
        SetText(h, "share-input", "Sam");
        Invoke(h, "share-suggest-u2");
        WaitStatus(h, "share-dialog", "shares=1");
        Find(h, "share-remove-u2");
        Invoke(h, "share-remove-u2");
        WaitStatus(h, "share-dialog", "shares=0");
        Invoke(h, "share-done");
    });

    [Fact]
    public void Export_writes_a_markdown_file()
    {
        var path = Path.Combine(Path.GetTempPath(), "notivelo-export-" + Guid.NewGuid().ToString("N") + ".md");
        using var h = AppHost.Launch(new Dictionary<string, string> { ["NOTIVELO_TEST_SAVE"] = path });
        PageMenu(h, "menu-export-markdown");
        AppHost.Wait(() => File.Exists(path) ? "x" : null, "the exported file");
        var text = File.ReadAllText(path);
        Assert.StartsWith("# UI test", text);
        Assert.Contains("Second box", text);
        File.Delete(path);
    }

    [Fact]
    public void Shared_with_me_lists_a_page_and_removes_it() => AppHost.Run(nameof(Shared_with_me_lists_a_page_and_removes_it), h =>
    {
        Find(h, "sidebar-shared");
        Invoke(h, "shared-row-shared-q4");
        Find(h, "page-share");
        Invoke(h, "shared-remove-shared-q4");
        AppHost.Wait(() => Gone(h, "shared-row-shared-q4") ? "x" : null, "the page gone from Shared with me");
    });

    // ---- Apple's rewrite/mac-audit-rest, ported: the page menu, Import PDF…, find in page, alt text ----

    [Fact]
    public void The_page_menu_offers_Move_to_and_Copy_to_and_Copy_to_opens_the_dialog_copying() => AppHost.Run(nameof(The_page_menu_offers_Move_to_and_Copy_to_and_Copy_to_opens_the_dialog_copying), h =>
    {
        Invoke(h, "page-options");
        Find(h, "menu-move-to");
        Find(h, "menu-print-colour");
        Find(h, "menu-import-pdf");
        Invoke(h, "menu-copy-to");
        AppHost.Wait(() => (Find(h, "pick-mode-copy").Properties.Name.ValueOrDefault ?? "").Contains("(selected)") ? "x" : null, "the dialog on Copy to");
        Invoke(h, "pick-cancel");
    });

    /// <summary>A small PDF of <paramref name="pages"/> blank A6 pages (a real xref table, so any reader takes it).</summary>
    private static string WritePdf(string name, int pages)
    {
        var objs = new List<string> { "<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [" + string.Join(" ", Enumerable.Range(0, pages).Select(i => $"{3 + i} 0 R")) + $"] /Count {pages} >>" };
        for (var i = 0; i < pages; i++) objs.Add("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 298 420] >>");
        var sb = new System.Text.StringBuilder("%PDF-1.4\n");
        var offsets = new List<int>();
        for (var i = 0; i < objs.Count; i++) { offsets.Add(sb.Length); sb.Append($"{i + 1} 0 obj\n{objs[i]}\nendobj\n"); }
        var xref = sb.Length;
        sb.Append($"xref\n0 {objs.Count + 1}\n0000000000 65535 f \n");
        foreach (var o in offsets) sb.Append($"{o:D10} 00000 n \n");
        sb.Append($"trailer\n<< /Size {objs.Count + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n");
        var d = Path.Combine(Path.GetTempPath(), "notivelo-uitest-pdf");
        Directory.CreateDirectory(d);
        var p = Path.Combine(d, name);
        File.WriteAllText(p, sb.ToString(), System.Text.Encoding.ASCII);
        return p;
    }

    [Fact]
    public void Import_PDF_makes_a_page_and_puts_the_pages_on_it_as_a_printout()
    {
        var pdf = WritePdf("Lease form.pdf", 2);
        using var h = AppHost.Launch(TestMedia.Pick(pdf));
        try
        {
            Invoke(h, "page-row-sandbox");                              // a page of the tree: the new page goes in its section (the UI test page has none)
            Find(h, "page-options");
            PageMenu(h, "menu-import-pdf");
            // the original and one picture per page go up, then the printout goes on the new page: 298 x 420 pt pages
            var toasts = new HashSet<string>();
            try
            {
                AppHost.Wait(() =>
                {
                    foreach (var t in h.Window.FindAllDescendants(h.Window.ConditionFactory.ByAutomationId("toast"))) toasts.Add(t.Properties.Name.ValueOrDefault ?? "");
                    return Log(h).Contains("printout Lease form.pdf 2 298x420,298x420") ? "x" : null;
                }, "the printout on the page", 30000);
            }
            catch (TimeoutException) { throw new TimeoutException("no printout; toasts: " + string.Join(" | ", toasts) + "; log: " + Log(h)); }
            Assert.Contains("upload Lease form.pdf", Log(h));
            Assert.Contains("upload Lease form p1.png", Log(h));
            Assert.Contains("upload Lease form p2.png", Log(h));
        }
        catch { h.Shot(nameof(Import_PDF_makes_a_page_and_puts_the_pages_on_it_as_a_printout)); throw; }
    }

    [Fact]
    public void Find_in_page_counts_the_matches_and_steps_through_them() => AppHost.Run(nameof(Find_in_page_counts_the_matches_and_steps_through_them), h =>
    {
        h.A.Focus();
        h.Type("zebrafish and Zebrafish");
        h.Chord(LCONTROL, KEY_F);
        AppHost.Wait(() => Find(h, "find-input").Properties.HasKeyboardFocus.ValueOrDefault ? "x" : null, "the find field to have the keyboard");
        h.Type("zebrafish");
        WaitStatus(h, "find-count", "matches=2;current=1");
        h.Press(F3);
        WaitStatus(h, "find-count", "matches=2;current=2");
        h.Press(F3);
        WaitStatus(h, "find-count", "matches=2;current=1");   // round the page
        h.Chord(LSHIFT, F3);
        WaitStatus(h, "find-count", "matches=2;current=2");
        h.Press(ESCAPE);
        AppHost.Wait(() => Gone(h, "find-input") ? "x" : null, "the bar closed");
    });

    [Fact]
    public void A_pictures_menu_sets_its_alt_text()
    {
        var png = TestMedia.WritePng("ui-alt.png", 200, 100);
        using var h = AppHost.Launch(TestMedia.Pick(png));
        try
        {
            h.A.Focus();
            Invoke(h, "ribbon-picture");
            h.A.WaitMedia("images", v => v == "loaded", "the picture drawn");
            var r = h.A.Bounds;
            var scale = r.Width / 420.0;
            FlaUI.Core.Input.Mouse.RightClick(new System.Drawing.Point((int)(r.Left + 40 * scale), (int)(r.Top + 30 * scale)));
            Invoke(h, "ctx-image-alt");
            SetText(h, "prompt-input", "A grey cat");
            Invoke(h, "prompt-ok");
            AppHost.Wait(() => Gone(h, "prompt-input") ? "x" : null, "the dialog closed");
            h.A.WaitMedia("alts", v => v == "A grey cat", "the picture's alt text");
        }
        catch { h.Shot(nameof(A_pictures_menu_sets_its_alt_text)); throw; }
    }
}
