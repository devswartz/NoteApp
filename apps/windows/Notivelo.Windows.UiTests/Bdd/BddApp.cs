// The app as the BDD steps drive it (docs/testing/bdd.md, sections 6, 8 and 11): one launch of the unpackaged app in BDD mode (NOTIVELO_SOURCE=bdd) over the
// shared sample data, with the scenario's own state folder and file-picker queue, plus the element look-ups and condition waits every step uses.
// No fixed sleeps: every wait is a condition with a timeout (AppHost.Wait-style polling). The only time-based checks are the "still for 100 ms" menu check and
// page.scroll_unchanged's 500 ms window, both stability checks (section 11, rules 1 and 7).
#nullable enable
using System.Diagnostics;
using System.Drawing;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Nodes;
using FlaUI.Core.AutomationElements;
using FlaUI.Core.Capturing;
using FlaUI.Core.Input;

namespace Notivelo.Windows.UiTests.Bdd;

/// <summary>The sample data the scenarios name things from (features/fixtures/sample-data.json).</summary>
internal sealed class BddFixture
{
    public string Dir { get; }
    public string LockedPassword { get; }
    /// <summary>Page title → (page id, section id, section name).</summary>
    public Dictionary<string, (string PageId, string SectionId, string Section)> Pages { get; } = new();
    /// <summary>Task title → task id.</summary>
    public Dictionary<string, string> Tasks { get; } = new();

    private BddFixture(string dir)
    {
        Dir = dir;
        var root = JsonNode.Parse(File.ReadAllText(Path.Combine(dir, "sample-data.json")))!;
        LockedPassword = root["lockedNotesPassword"]?.GetValue<string>() ?? "";
        foreach (var nb in root["notebooks"]!.AsArray())
            foreach (var sec in nb!["sections"]!.AsArray())
                foreach (var pg in sec!["pages"]!.AsArray())
                    Pages[pg!["title"]!.GetValue<string>()] = (pg["id"]!.GetValue<string>(), sec["id"]!.GetValue<string>(), sec["name"]!.GetValue<string>());
        foreach (var t in root["tasks"]!.AsArray()) Tasks[t!["title"]!.GetValue<string>()] = t["id"]!.GetValue<string>();
    }

    private static BddFixture? _shared;

    /// <summary>NV_BDD_FIXTURES, else the first <c>.bdd/features/fixtures</c> or <c>features/fixtures</c> above the test assembly (CI checks the scenarios out into .bdd/).</summary>
    public static BddFixture Load()
    {
        if (_shared is not null) return _shared;
        string? dir = Environment.GetEnvironmentVariable("NV_BDD_FIXTURES") is { Length: > 0 } e ? e : null;
        for (var d = new DirectoryInfo(AppContext.BaseDirectory); dir is null && d is not null; d = d.Parent)
            foreach (var c in new[] { Path.Combine(d.FullName, ".bdd", "features", "fixtures"), Path.Combine(d.FullName, "features", "fixtures") })
                if (File.Exists(Path.Combine(c, "sample-data.json"))) { dir = c; break; }
        if (dir is null) throw new FileNotFoundException("features/fixtures/sample-data.json not found: set NV_BDD_FIXTURES");
        return _shared = new BddFixture(Path.GetFullPath(dir));
    }
}

internal sealed class BddApp : IDisposable
{
    public const int StepMs = 10000;

    private readonly BddFixture _fx;
    private readonly string _stateDir;
    private readonly IReadOnlyList<string> _picks;
    public AppHost Host { get; private set; }
    public BddFixture Fixture => _fx;

    private BddApp(BddFixture fx, string stateDir, IReadOnlyList<string> picks)
    {
        _fx = fx; _stateDir = stateDir; _picks = picks;
        Host = Start(null);
    }

    /// <summary>A fresh app on the sample data: a new process, a new empty state folder, this scenario's picks.</summary>
    public static BddApp Launch(IReadOnlyList<string> picks)
    {
        var dir = Path.Combine(Path.GetTempPath(), "notivelo-bdd", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        return new BddApp(BddFixture.Load(), dir, picks);
    }

    private AppHost Start(Func<AppHost, bool>? ready)
    {
        var env = new Dictionary<string, string>
        {
            ["NOTIVELO_SOURCE"] = "bdd",
            ["NV_BDD_FIXTURES"] = _fx.Dir,
            ["NV_BDD_STATE_DIR"] = _stateDir,
            ["NV_BDD_PICKS"] = JsonSerializer.Serialize(_picks),
            ["NOTIVELO_THEME"] = "Light",
            ["NOTIVELO_TRACE"] = "1",   // the text view's trace (BoxTextView.Trace): its tail goes next to a failure's screenshot
        };
        return AppHost.Launch(env, 1440, 900, readyWhen: ready ?? (h => PageTitleOf(h) == "Welcome"));
    }

    /// <summary>Quit and relaunch with the same state folder (the sample data is not loaded over it: kept settings and documents win).</summary>
    public void Restart()
    {
        var old = Host.ProcessId;
        Host.Dispose();
        AppHost.Wait(() => { try { Process.GetProcessById(old); return null; } catch (ArgumentException) { return "gone"; } }, "the old app process to end", StepMs);
        Host = Start(h => PageTitleOf(h) is { Length: > 0 });
    }

    public void Dispose()
    {
        try { Host.Dispose(); } catch { }
        try { Directory.Delete(_stateDir, true); } catch { }
    }

    public void Screenshot(string path)
    {
        try { Capture.Screen().ToFile(path); } catch { }
        try
        {
            var log = Path.Combine(Path.GetTempPath(), "notivelo-text.log");
            if (File.Exists(log)) File.WriteAllLines(path + ".log", File.ReadAllLines(log).TakeLast(150));
        }
        catch { }
    }

    // ---- waiting ----

    /// <summary>Waits until <paramref name="ok"/> holds (polled every 100 ms, exceptions count as "not yet"); the timeout error says what it waited for and what it last saw.</summary>
    public static T Until<T>(Func<T?> f, string what, int ms = StepMs) where T : class
    {
        var sw = Stopwatch.StartNew();
        Exception? last = null;
        while (true)
        {
            try { if (f() is { } v) return v; } catch (Exception e) { last = e; }
            if (sw.ElapsedMilliseconds >= ms) throw new TimeoutException($"timed out after {ms / 1000.0:0.#} s waiting for {what}" + (last is null ? "" : $" ({last.GetType().Name}: {last.Message})"));
            Poll();
        }
    }

    /// <summary><see cref="Until{T}(Func{T}, string, int)"/>, and on timeout what was last seen.</summary>
    public static T Until<T>(Func<T?> f, string what, Func<string> seen, int ms = StepMs) where T : class
    {
        try { return Until(f, what, ms); }
        catch (TimeoutException e)
        {
            string s;
            try { s = seen(); } catch (Exception x) { s = x.Message; }
            throw new TimeoutException(e.Message + "; last seen: " + s);
        }
    }

    /// <summary>The same wait for a value (a tuple): until <paramref name="f"/> gives one.</summary>
    public static T UntilValue<T>(Func<T?> f, string what, int ms = StepMs) where T : struct =>
        ((StrongBox<T>)Until(() => f() is { } v ? new StrongBox<T>(v) : null, what, ms)).Value!;

    public static void Until(Func<bool> ok, string what, Func<string>? seen = null, int ms = StepMs)
    {
        try { Until(() => ok() ? "ok" : null, what, ms); }
        catch (TimeoutException e) when (seen is not null)
        {
            string s;
            try { s = seen(); } catch (Exception x) { s = x.Message; }
            throw new TimeoutException(e.Message + "; last seen: " + s);
        }
    }

    /// <summary>The polling interval of every wait (a condition is checked again after it).</summary>
    private static void Poll() => Thread.Sleep(100);

    // ---- elements ----

    public Window Window => Host.Window;

    public AutomationElement? TryFind(string id)
    {
        try { return Window.FindFirstDescendant(Window.ConditionFactory.ByAutomationId(id)); } catch { return null; }
    }

    public AutomationElement Find(string id, int ms = StepMs) => Until(() => TryFind(id), "element " + id, ms);

    /// <summary>Every element under <paramref name="root"/> (the window by default) whose automation id starts with <paramref name="prefix"/>.</summary>
    public IReadOnlyList<AutomationElement> All(string prefix, AutomationElement? root = null)
    {
        var r = root ?? Window;
        try { return r.FindAllDescendants().Where(e => (Id(e)).StartsWith(prefix, StringComparison.Ordinal)).ToList(); }
        catch { return Array.Empty<AutomationElement>(); }
    }

    public static string Id(AutomationElement e) { try { return e.Properties.AutomationId.ValueOrDefault ?? ""; } catch { return ""; } }
    public static string Name(AutomationElement e) { try { return e.Properties.Name.ValueOrDefault ?? ""; } catch { return ""; } }
    public static string Status(AutomationElement e) { try { return e.Properties.ItemStatus.ValueOrDefault ?? ""; } catch { return ""; } }
    public static string Value(AutomationElement e) { try { return e.Patterns.Value.IsSupported ? e.Patterns.Value.Pattern.Value.ValueOrDefault ?? "" : ""; } catch { return ""; } }

    /// <summary>One key of a <c>k=v;k=v</c> readout.</summary>
    public static string? Key(string status, string key) =>
        status.Split(';').Select(p => p.Split('=', 2)).Where(p => p.Length == 2 && p[0] == key).Select(p => p[1]).FirstOrDefault();

    private static string? PageTitleOf(AppHost h)
    {
        var t = h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId("page-title"));
        return t?.Properties.Name.ValueOrDefault;
    }

    /// <summary>The open page's title as shown (the title label; null while it is edited or the page is locked).</summary>
    public string? PageTitle => TryFind("page-title") is { } t ? Name(t) : null;

    /// <summary>The <c>bdd-page-state</c> readout (counts, caret, scroll, save state).</summary>
    public string PageState => TryFind("bdd-page-state") is { } e ? Status(e) : "";

    public int StateInt(string key) => int.TryParse(Key(PageState, key), out var v) ? v : -1;

    /// <summary>Device-independent pixels → screen pixels for the app's window.</summary>
    public double Scale
    {
        get
        {
            try { var hwnd = Window.Properties.NativeWindowHandle.ValueOrDefault; var dpi = GetDpiForWindow(hwnd); return dpi > 0 ? dpi / 96.0 : 1; }
            catch { return 1; }
        }
    }

    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr hwnd);

    // ---- real mouse moves (SendInput): the app gets a pointer move for each, also while a button is held (a drag) ----

    [StructLayout(LayoutKind.Sequential)]
    private struct MouseInput { public int Dx, Dy; public uint Data, Flags, Time; public IntPtr Extra; }

    [StructLayout(LayoutKind.Sequential)]
    private struct Input { public uint Type; public MouseInput Mi; }   // 40 bytes on x64: the INPUT union's largest member is MOUSEINPUT

    [DllImport("user32.dll", SetLastError = true)] private static extern uint SendInput(uint n, Input[] inputs, int size);
    [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);

    private const uint MoveFlag = 0x0001, AbsoluteFlag = 0x8000, VirtualDeskFlag = 0x4000;

    /// <summary>Move the pointer to a screen point with a real mouse-move input (MOUSEEVENTF_MOVE | ABSOLUTE over the virtual desktop).</summary>
    public static void MoveMouse(Point p)
    {
        int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = Math.Max(1, GetSystemMetrics(78)), vh = Math.Max(1, GetSystemMetrics(79));
        var input = new Input
        {
            Type = 0,
            Mi = new MouseInput { Dx = (int)Math.Round((p.X - vx) * 65535.0 / (vw - 1)), Dy = (int)Math.Round((p.Y - vy) * 65535.0 / (vh - 1)), Flags = MoveFlag | AbsoluteFlag | VirtualDeskFlag },
        };
        SendInput(1, new[] { input }, Marshal.SizeOf<Input>());
    }

    // ---- input ----

    public static Point Center(AutomationElement e)
    {
        var r = e.BoundingRectangle;
        return new Point(r.Left + r.Width / 2, r.Top + r.Height / 2);
    }

    /// <summary>One left click at a screen point.</summary>
    public static void ClickAt(Point p) { PointAt(p); Mouse.Click(MouseButton.Left); }

    /// <summary>Bring the pointer to a screen point with real mouse moves (one pixel off, then onto it), so the app sees the pointer arrive there. FlaUI's
    /// Mouse.MoveTo sets the cursor position, which WinUI does not take as pointer movement: a press after it is focused by where the app last saw the
    /// pointer (the window's root scroll viewer), which took the keyboard away from the box just clicked.</summary>
    public static void PointAt(Point p)
    {
        MoveMouse(new Point(p.X + 1, p.Y + 1));
        MoveMouse(p);
    }

    /// <summary>One left click in the middle of the element (it must be on screen).</summary>
    public static void Click(AutomationElement e)
    {
        var r = e.BoundingRectangle;
        if (r.Width <= 0 || r.Height <= 0) throw new InvalidOperationException($"element {Id(e)} \"{Name(e)}\" is not on screen");
        ClickAt(Center(e));
    }

    /// <summary>Find and click, retried while the element is being redrawn (a list rebuilt under the pointer leaves a found element stale).</summary>
    public void Click(string id, int ms = StepMs) => Until(() => { Click(Find(id, ms)); return "clicked"; }, "a click on " + id, ms);

    // ---- menus (popup lists: the page menu, the Task menu, the notebook picker …) ----

    private static readonly string[] MenuIds = { "task-menu", "menu-page", "menu-notebook-picker", "menu-box", "menu-pages-sort" };

    /// <summary>The open menu, once its items have stopped moving: the same bounding rectangle twice, 100 ms apart (rule 7: menus animate in).</summary>
    public AutomationElement OpenMenu()
    {
        var root = Until(() => MenuIds.Select(TryFind).FirstOrDefault(e => e is not null), "an open menu");
        Rectangle? prev = null;
        return Until(() =>
        {
            var now = root.BoundingRectangle;
            var still = prev == now && now.Width > 0;
            prev = now;
            if (!still) Poll();
            return still ? root : null;
        }, "the menu to stop moving");
    }

    public static AutomationElement? MenuItem(AutomationElement menu, string text)
    {
        try { return menu.FindAllDescendants().FirstOrDefault(e => Name(e) == text && Id(e).Length > 0); } catch { return null; }
    }
}
