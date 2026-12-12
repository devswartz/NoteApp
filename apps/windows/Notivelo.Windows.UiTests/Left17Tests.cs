using System.Text;
using FlaUI.Core.AutomationElements;
using Xunit;

namespace Notivelo.Windows.UiTests;

/// <summary>The left17 batch: Export / Print as a real text PDF (WebView2 prints the page's HTML) and View > Full width. Written to run on the CI runner only. Under
/// <c>NOTIVELO_TEST_TEXTPDF=1</c> the print test hook writes the PDF that Export makes (text when WebView2 can) and says which engine made it in <c>path.txt</c>.</summary>
public class Left17Tests
{
    private static AutomationElement Find(AppHost h, string id, int ms = 20000) =>
        AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId(id)), "element " + id, ms);

    private static void Press(AppHost h, string id)
    {
        var sw = System.Diagnostics.Stopwatch.StartNew();
        while (true)
        {
            try { var e = Find(h, id); if (e.Patterns.Invoke.IsSupported) e.Patterns.Invoke.Pattern.Invoke(); else { e.Click(); Thread.Sleep(250); } return; }
            catch (Exception) when (sw.ElapsedMilliseconds < 15000) { Thread.Sleep(200); }
        }
    }

    [Fact]
    public void Print_from_the_page_menu_makes_a_text_pdf_with_embedded_fonts()
    {
        var path = Path.Combine(Path.GetTempPath(), "notivelo-left17-" + Guid.NewGuid().ToString("N") + ".pdf");
        using var h = AppHost.Launch(new Dictionary<string, string> { ["NOTIVELO_TEST_PRINT"] = path, ["NOTIVELO_TEST_TEXTPDF"] = "1" });
        Press(h, "page-options"); Press(h, "menu-print");
        var job = AppHost.Wait(() => File.Exists(path + ".txt") && File.Exists(path) ? File.ReadAllText(path + ".txt") : null, "the printed job", 90000);
        Assert.Contains("p: Second box", job);
        // the engine line says which made it; a runner without the WebView2 runtime falls back to pictures and the test says so
        Assert.Contains("engine=text", job);
        var pdf = Encoding.Latin1.GetString(File.ReadAllBytes(path));
        Assert.StartsWith("%PDF-", pdf);
        Assert.Contains("/ToUnicode", pdf);              // text fonts with a character map: the words are real text, not a picture
        Assert.DoesNotContain("/DCTDecode", pdf);        // no page JPEGs
        File.Delete(path); File.Delete(path + ".txt");
    }
}
