using FlaUI.Core.AutomationElements;
using FlaUI.Core.Input;
using System.Drawing;
using System.Drawing.Imaging;
using Xunit;
using static FlaUI.Core.WindowsAPI.VirtualKeyShort;

namespace Notivelo.Windows.UiTests;

/// <summary>Microsoft Store screenshots of the real app (.github/workflows/store-screenshots.yml): signed in to the local demo server that
/// scripts/store-assets/native/serve-demo.sh started (made-up people and content only), Light theme, the window's visible frame at 1600x900 (16:9,
/// over the Store's 1366x768 minimum). Runs only when NV_STORE_SERVER is set (the loopback server), so ordinary UI test runs skip it.
/// Env: NV_STORE_SERVER, NV_STORE_PASSWORD (the run's throwaway demo password), NV_STORE_PAGES (brief,structure,checklist page ids), STORE_SHOTS (output folder).
/// Never fails on a screen it can't open: that is written to store-log.txt and skipped.</summary>
public class StoreShots
{
    private static string Dir => Environment.GetEnvironmentVariable("STORE_SHOTS") is { Length: > 0 } d ? d : Path.Combine(AppHost.UserTemp, "store-shots");

    private static void Log(string line)
    {
        try { Directory.CreateDirectory(Dir); File.AppendAllText(Path.Combine(Dir, "store-log.txt"), line + Environment.NewLine); } catch { }
    }

    /// <summary>The window's 1 px border is drawn by Windows, not by the window, so its own picture has a black line there: cut to 1600x900 inside it.</summary>
    private static void TrimBorder(string file)
    {
        Bitmap inside;
        using (var whole = new Bitmap(file))
        {
            if (whole.Width < 1600 || whole.Height < 900) return;
            inside = whole.Clone(new Rectangle((whole.Width - 1600) / 2, 0, 1600, 900), whole.PixelFormat);
        }
        using (inside) inside.Save(file, ImageFormat.Png);
    }

    [Fact]
    public void Light()
    {
        var server = Environment.GetEnvironmentVariable("NV_STORE_SERVER");
        var password = Environment.GetEnvironmentVariable("NV_STORE_PASSWORD");
        if (string.IsNullOrEmpty(server) || string.IsNullOrEmpty(password)) return;   // not a store-screenshot run
        var pages = (Environment.GetEnvironmentVariable("NV_STORE_PAGES") ?? "").Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
        var env = new Dictionary<string, string>
        {
            ["NOTIVELO_SOURCE"] = "core",   // the real app on the Rust core (any value but offline/sample/signup/bdd), single-instance and updater off
            ["NOTIVELO_SERVER"] = server,
            ["NOTIVELO_DEV_EMAIL"] = "demo@example.com",
            ["NOTIVELO_DEV_PASSWORD"] = password,
            ["NOTIVELO_THEME"] = "light",
            ["NOTIVELO_WORKSPACE"] = "Studio",
            ["NOTIVELO_NOTEBOOK"] = "Café",
            ["NOTIVELO_PAGE"] = "Kickoff meeting",
            ["NV_SHOT_X"] = "-8",
        };
        // checked here too, so that it fails the test: a launch that fails is only logged below
        Assert.Null(RunRules.Refusal(env["NOTIVELO_SOURCE"], server, "the harness's own"));
        AppHost host;
        // outer 1616x908: the visible frame is 1600 wide and 900 high (31 of it the title bar), at x = 0 (the 8 px invisible border off screen)
        try { host = AppHost.Launch(env, 1616, 908, readyWhen: h => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId("rail-tasks")) is not null); }
        catch (Exception e) { Log($"launch failed: {e.Message}"); return; }
        using var h = host;
        var w = h.Window;

        AutomationElement? Find(string id, int ms = 10000)
        {
            try { return AppHost.Wait(() => w.FindFirstDescendant(w.ConditionFactory.ByAutomationId(id)), id, ms); } catch (TimeoutException) { return null; }
        }
        void Invoke(string id)
        {
            var e = Find(id) ?? throw new InvalidOperationException("no element " + id);
            if (e.Patterns.Invoke.IsSupported) e.Patterns.Invoke.Pattern.Invoke(); else e.Click();
        }
        void Settle(int ms = 600) => Thread.Sleep(ms);
        var pictured = false;
        void Snap(string name)
        {
            // An empty spot under the sidebar's rows: a pointer left on a button it clicked keeps that button's tooltip in the picture. Not before the
            // first picture: nothing was clicked yet, and until a picture has made this process DPI-aware the move lands elsewhere (on the pane resizer).
            if (pictured)
            {
                var at = w.BoundingRectangle;
                Mouse.MoveTo(at.Left + 180, at.Top + 600);   // moved, not set: what the pointer leaves has to see it go
            }
            pictured = true;
            Settle(1200);
            try
            {
                Directory.CreateDirectory(Dir);
                var file = Path.Combine(Dir, $"{name}.png");
                h.PictureOfWindow(file);
                TrimBorder(file);
                using var img = Image.FromFile(file);
                Log($"{name}.png {img.Width}x{img.Height}");
            }
            catch (Exception e) { Log($"{name}: capture failed: {e.Message}"); }
        }
        void Reset()
        {
            for (var i = 0; i < 2; i++) { try { h.Press(ESCAPE); } catch { } Settle(200); }
        }
        void Step(string name, Action body)
        {
            try { body(); }
            catch (Exception e) { Log($"{name}: {e.GetType().Name}: {e.Message}"); }
            try { Reset(); } catch { }
        }
        void OpenPage(int i)
        {
            if (i >= pages.Length) throw new InvalidOperationException("no page id " + i);
            Find("rail-notes")?.Click(); Settle(500);
            Invoke("page-row-" + pages[i]); Settle(2500);
        }

        // The dev hooks open Studio Team's Café Website notebook on Kickoff meeting once the tree has loaded.
        Settle(6000);
        Step("page-kickoff", () => Snap("page-kickoff"));
        Step("page-brief", () => { OpenPage(0); Snap("page-brief"); });
        Step("share", () => { OpenPage(0); Invoke("page-share"); Find("share-dialog"); Settle(1500); Snap("share"); });
        Step("tasks-today", () => { Find("rail-tasks")!.Click(); Settle(500); Invoke("ribbon-today"); Settle(1500); Snap("tasks-today"); });
        Step("tasks-upcoming", () => { Find("rail-tasks")!.Click(); Settle(500); Invoke("ribbon-upcoming"); Settle(1500); Snap("tasks-upcoming"); });
        Step("tasks-my", () => { Find("rail-tasks")!.Click(); Settle(500); Invoke("ribbon-my-tasks"); Settle(1500); Snap("tasks-my"); });
        Step("calendar", () => { Find("rail-tasks")!.Click(); Settle(500); Invoke("ribbon-my-tasks"); Invoke("tasks-show-calendar"); Settle(1500); Snap("calendar"); Invoke("tasks-show-list"); });
    }
}
