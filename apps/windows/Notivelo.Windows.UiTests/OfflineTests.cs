using FlaUI.Core.AutomationElements;
using Xunit;

namespace Notivelo.Windows.UiTests;

/// <summary>M7 offline wiring on the offline sample: with the connection forced off (NOTIVELO_FORCE_OFFLINE=1) the page's boxes stay editable, a tree change
/// counts as waiting in the offline pill, and the palette's "Sync now" / "Refresh everything" answer with a toast (logged as "sync now" / "sync everything").
/// The real queue, feed and id remaps are the core's (crates/nv-core/tests/feed.rs); not run against a server here. Written, not run, on the dev PC: CI only.</summary>
public class OfflineTests
{
    private static readonly Dictionary<string, string> Offline = new() { ["NOTIVELO_FORCE_OFFLINE"] = "1" };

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

    private static void Press(AppHost h, string id) => Retry(() =>
    {
        var e = Find(h, id);
        if (e.Patterns.Invoke.IsSupported) e.Patterns.Invoke.Pattern.Invoke();
        else { e.Click(); Thread.Sleep(250); }
    });

    private static string NameOf(AppHost h, string id) { try { return Find(h, id).Properties.Name.ValueOrDefault ?? ""; } catch (Exception) { return ""; } }
    private static string Log(AppHost h) => File.Exists(h.TaskLog) ? File.ReadAllText(h.TaskLog) : "";
    private static void WaitLog(AppHost h, string part) => AppHost.Wait(() => Log(h).Contains(part) ? "x" : null, "the change log to say \"" + part + "\"; it says: " + Log(h));
    private static void WaitName(AppHost h, string id, Func<string, bool> ok, string what) => AppHost.Wait(() => ok(NameOf(h, id)) ? "x" : null, what + " (now \"" + NameOf(h, id) + "\")");

    /// <summary>Any toast saying <paramref name="part"/> (toasts stack and fade after about 3 s).</summary>
    private static void WaitToast(AppHost h, string part) => AppHost.Wait(() =>
        h.Window.FindAllDescendants(h.Window.ConditionFactory.ByAutomationId("toast")).Any(t => (t.Properties.Name.ValueOrDefault ?? "").Contains(part)) ? "x" : null,
        "a toast saying \"" + part + "\"", 8000);

    private static void RunCommand(AppHost h, string query, string id)
    {
        Press(h, "rail-search");
        Find(h, "search-input");
        h.Type(query);
        Thread.Sleep(700);   // the list is rebuilt after typing: press the new row, not the one of the empty query
        Press(h, "search-command-" + id);
    }

    private static void With(IReadOnlyDictionary<string, string> env, string name, Action<AppHost> body)
    {
        using var h = AppHost.Launch(env);
        try { body(h); }
        catch { h.Shot(name); throw; }
    }

    [Fact]
    public void Offline_the_page_stays_editable() => With(Offline, nameof(Offline_the_page_stays_editable), h =>
    {
        Find(h, "offline-pill");
        WaitName(h, "page-status", n => n.StartsWith("Offline"), "the top bar to say Offline");
        h.A.Focus();
        h.Type("written offline");
        h.A.WaitText("written offline");
    });

    [Fact]
    public void Offline_a_new_page_waits_in_the_pill_and_Sync_now_says_so() => With(Offline, nameof(Offline_a_new_page_waits_in_the_pill_and_Sync_now_says_so), h =>
    {
        Find(h, "offline-pill");
        Assert.Equal("Offline. Changes sync when you reconnect.", NameOf(h, "offline-pill"));
        RunCommand(h, "new page", "pages.new");
        WaitLog(h, "page create");
        WaitName(h, "offline-pill", n => n.Contains("waiting to sync"), "the pill to count the waiting change");
        RunCommand(h, "sync now", "app.sync");
        WaitLog(h, "sync now");
        WaitToast(h, "waiting to sync");
    });

    [Fact]
    public void Online_Sync_now_answers() => AppHost.Run(nameof(Online_Sync_now_answers), h =>
    {
        RunCommand(h, "sync now", "app.sync");
        WaitLog(h, "sync now");
        WaitToast(h, "Synced.");
    });

    [Fact]
    public void Online_Refresh_everything_answers() => AppHost.Run(nameof(Online_Refresh_everything_answers), h =>
    {
        RunCommand(h, "refresh everything", "app.resync");
        WaitLog(h, "sync everything");
        WaitToast(h, "Synced.");
    });
}
