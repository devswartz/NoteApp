using FlaUI.Core.AutomationElements;
using Xunit;

namespace Notivelo.Windows.UiTests;

/// <summary>The left19 batch on the offline sample: Import Markdown from the page menu (one box per file, a title kept as a heading on a titled page) and the Notes ribbon's Import menu.
/// Written, not run, on the dev PC: they run on the CI runner only.</summary>
public class Left19Tests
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

    private static List<string> BoxIds(AppHost h) =>
        h.Window.FindAllDescendants().Select(e => { try { return e.Properties.AutomationId.ValueOrDefault ?? ""; } catch (Exception) { return ""; } }).Where(i => i.StartsWith("box-box-")).Select(i => i["box-box-".Length..]).OrderBy(i => i).ToList();

    private static List<string> SafeIds(AppHost h) { try { return BoxIds(h); } catch (Exception) { return new List<string>(); } }

    private static string Write(string name, string text)
    {
        var d = Path.Combine(Path.GetTempPath(), "notivelo-uitest-md");
        Directory.CreateDirectory(d);
        var p = Path.Combine(d, name);
        File.WriteAllText(p, text);
        return p;
    }

    private static string TextOf(AppHost h, string id) { try { return new Box(h, id).State.Text; } catch (Exception) { return ""; } }

    [Fact]
    public void The_page_menu_imports_each_markdown_file_as_a_new_box()
    {
        var one = Write("one.md", "# Trip plan\n\nPack the **tent**\n");
        var two = Write("two.markdown", "second file text\n");
        using var h2 = AppHost.Launch(TestMedia.Pick(one, two));   // the picker returns both files in this order
        try
        {
            var before = AppHost.Wait(() => { var l = SafeIds(h2); return l.Count >= 2 ? l : null; }, "the starting boxes");
            Press(h2, "page-options");
            Press(h2, "menu-import-markdown");
            AppHost.Wait(() => SafeIds(h2).Except(before).Count() == 2 ? "x" : null, "two new boxes; there are " + string.Join(",", SafeIds(h2)), 30000);
            var added = SafeIds(h2).Except(before).ToList();
            AppHost.Wait(() => added.All(i => TextOf(h2, i).Length > 0) ? "x" : null, "text in both new boxes");
            var texts = added.Select(i => TextOf(h2, i)).ToList();
            Assert.Contains(texts, t => t.Contains("Trip plan") && t.Contains("tent"));
            Assert.Contains(texts, t => t.Contains("second file text"));
        }
        catch { h2.Shot(nameof(The_page_menu_imports_each_markdown_file_as_a_new_box)); throw; }
    }

    [Fact]
    public void The_page_ribbon_has_no_Import_like_the_web_and_the_page_menu_does() => AppHost.Run(nameof(The_page_ribbon_has_no_Import_like_the_web_and_the_page_menu_does), h =>
    {
        // the web's page ribbon has no Import (its section ribbon, shown while no page is open, has); on a page it is in the page menu
        Press(h, "page-options");
        Find(h, "menu-import-markdown");
        Assert.Null(h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId("ribbon-import")));
    });
}
