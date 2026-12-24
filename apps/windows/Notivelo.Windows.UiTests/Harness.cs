using System.Diagnostics;
using System.Drawing;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using FlaUI.Core;
using FlaUI.Core.AutomationElements;
using FlaUI.Core.Definitions;
using FlaUI.Core.Input;
using FlaUI.UIA3;
using Xunit;

[assembly: CollectionBehavior(DisableTestParallelization = true)]

namespace Notivelo.Windows.UiTests;

/// <summary>What the box exposes through UIA: the Value pattern is the view text, ItemStatus the rest
/// (<c>block=paragraph;sel=A,H;focus=1;menu=slash:2/18;undo=1;redo=0;marked=0</c>).</summary>
internal sealed record BoxState(string Text, int Anchor, int Head, string Block, bool Focus, string Menu, bool Undo, bool Redo, string Link = "", bool Editor = false)
{
    public static BoxState Parse(string text, string status)
    {
        var kv = status.Split(';').Select(p => p.Split('=', 2)).Where(p => p.Length == 2).ToDictionary(p => p[0], p => p[1]);
        var sel = kv.GetValueOrDefault("sel", "-1,-1")!.Split(',');
        return new BoxState(text, int.Parse(sel[0]), int.Parse(sel[1]), kv.GetValueOrDefault("block", "?")!, kv.GetValueOrDefault("focus") == "1",
            kv.GetValueOrDefault("menu", "?")!, kv.GetValueOrDefault("undo") == "1", kv.GetValueOrDefault("redo") == "1", kv.GetValueOrDefault("link", "")!, kv.GetValueOrDefault("editor") == "1");
    }
    public override string ToString() => $"text={Text.Replace("\n", "\\n")} sel={Anchor},{Head} block={Block} focus={Focus} menu={Menu} undo={Undo} redo={Redo}";
}

/// <summary>One box of the offline page ("a" is empty, "b" starts as "Second box").</summary>
internal sealed class Box
{
    private readonly AppHost _host;
    public string Id { get; }
    public Box(AppHost host, string id) { _host = host; Id = id; }

    private AutomationElement Element => AppHost.Wait(
        () => _host.Window.FindFirstDescendant(_host.Window.ConditionFactory.ByAutomationId("box-box-" + Id)), "box " + Id + " in the UIA tree");

    public System.Drawing.Rectangle Bounds => Element.BoundingRectangle;

    /// <summary>The raw ItemStatus (<c>...;images=loaded,loading;files=a.pdf|b.zip;sizes=200x100;node=image;upload=0</c>).</summary>
    public string Status => Element.Properties.ItemStatus.ValueOrDefault ?? "";

    /// <summary>One key of the ItemStatus (<c>images</c>, <c>files</c>, <c>sizes</c>, <c>node</c>, <c>upload</c>).</summary>
    public string Media(string key) =>
        Status.Split(';').Select(p => p.Split('=', 2)).Where(p => p.Length == 2 && p[0] == key).Select(p => p[1]).FirstOrDefault() ?? "";

    public void WaitMedia(string key, Func<string, bool> ok, string what, int ms = 15000)
    {
        var sw = Stopwatch.StartNew();
        string last = "";
        while (sw.ElapsedMilliseconds < ms)
        {
            try { last = Media(key); if (ok(last)) return; } catch (Exception) { }
            Thread.Sleep(100);
        }
        Assert.Fail($"waited for {what} in box {Id}; {key}=\"{last}\" status: {(TryStatus() ?? "?")}");
    }

    private string? TryStatus() { try { return Status; } catch { return null; } }

    public BoxState State
    {
        get
        {
            var e = Element;
            return BoxState.Parse(e.Patterns.Value.Pattern.Value.ValueOrDefault ?? "", e.Properties.ItemStatus.ValueOrDefault ?? "");
        }
    }

    /// <summary>Click near the right end of the box's first line (the caret goes to the end of a short line), and wait for the focus.</summary>
    public void Focus()
    {
        var r = Element.BoundingRectangle;
        Mouse.Click(new Point((int)r.Right - _host.Px(12), (int)r.Top + _host.Px(14)));
        WaitFor(s => s.Focus, "focus");
    }

    public BoxState WaitFor(Func<BoxState, bool> ok, string what, int ms = 8000)
    {
        BoxState? last = null;
        var sw = Stopwatch.StartNew();
        while (true)
        {
            try { last = State; if (ok(last)) return last; } catch (Exception) when (sw.ElapsedMilliseconds < ms) { }
            if (sw.ElapsedMilliseconds >= ms) break;
            Thread.Sleep(50);
        }
        Assert.Fail("waited for " + what + " in box " + Id + "; last state: " + last);
        return last!;
    }

    public BoxState WaitText(string text) => WaitFor(s => s.Text == text, "text \"" + text.Replace("\n", "\\n") + "\"");
}

/// <summary>The app, started unpackaged in its offline mode, and the keys to drive it with.</summary>
internal sealed class AppHost : IDisposable
{
    private readonly Application _app;
    private readonly UIA3Automation _auto;
    public Window Window { get; }
    public string TaskLog { get; }
    /// <summary>This launch's own data folder (NOTIVELO_DATA_DIR), removed at the end: a real Notivelo on the PC keeps its data to itself.</summary>
    public string DataDir { get; }
    public Box A { get; }
    /// <summary>The element that has the keyboard focus now.</summary>
    public AutomationElement? Focused => _auto.FocusedElement();
    public Box B { get; }

    private AppHost(Application app, UIA3Automation auto, Window w, string log, string dataDir)
    {
        _app = app; _auto = auto; Window = w; TaskLog = log; DataDir = dataDir; A = new Box(this, "a"); B = new Box(this, "b");
    }

    /// <summary>Another top-level window of the app by title (the quick-capture window), or null while it is hidden or not made yet.</summary>
    public Window? OtherWindow(string title)
    {
        try { return _app.GetAllTopLevelWindows(_auto).FirstOrDefault(w => w.Title == title); } catch (Exception) { return null; }
    }

    /// <summary>The PC user's own %TEMP%: only the pictures' default folders are there (a run by hand, to look at afterwards).</summary>
    public static string UserTemp { get; } = Path.GetTempPath();

    /// <summary>This run's own temporary folder: the runner's (emptied after each job), else a new one that is removed when the run ends. It is TEMP for this
    /// process and all it starts, so the tests' files and the app's notivelo-*.log never go into, and are never read from, the PC user's own %TEMP%
    /// (where their real Notivelo writes too).</summary>
    public static string RunTemp { get; } = Directory.CreateDirectory(Environment.GetEnvironmentVariable("RUNNER_TEMP") is { Length: > 0 } r
        ? r : Path.Combine(UserTemp, "notivelo-uitest-" + Guid.NewGuid().ToString("N"))).FullName;

#pragma warning disable CA2255   // a module initializer in a test assembly: it has to come before any test's Path.GetTempPath()
    /// <summary>The test host is not DPI aware, so on a scaled display Windows gives it scaled-down rectangles and cursor positions, while UIA's
    /// clickable point stays in physical pixels: Click() then lands beside the button. Per-monitor aware, everything is in physical pixels.</summary>
    [ModuleInitializer]
    internal static void UsePhysicalPixels() => SetProcessDpiAwarenessContext(-4);

    [DllImport("user32.dll", SetLastError = true)] private static extern bool SetProcessDpiAwarenessContext(IntPtr context);

    [ModuleInitializer]
    internal static void UseRunTemp()
    {
        var own = RunTemp;
        Environment.SetEnvironmentVariable("TEMP", own);
        Environment.SetEnvironmentVariable("TMP", own);
        if (Environment.GetEnvironmentVariable("RUNNER_TEMP") is { Length: > 0 }) return;   // the runner empties its own
        AppDomain.CurrentDomain.ProcessExit += (_, _) => { try { Directory.Delete(own, true); } catch { } };
    }
#pragma warning restore CA2255

    public static string ExePath()
    {
        if (Environment.GetEnvironmentVariable("NOTIVELO_EXE") is { Length: > 0 } e) return e;
        for (var d = new DirectoryInfo(AppContext.BaseDirectory); d is not null; d = d.Parent)
            if (File.Exists(Path.Combine(d.FullName, "out-ui", "Notivelo.exe"))) return Path.Combine(d.FullName, "out-ui", "Notivelo.exe");
        throw new FileNotFoundException("Set NOTIVELO_EXE to the unpackaged Notivelo.exe");
    }

    /// <summary>Start the app. <paramref name="env"/> adds environment variables (NOTIVELO_THEME...); a size (at 100 % scaling) gives a normal (not maximised) window of that size.</summary>
    /// <param name="readyWhen">When given, the launch waits (60 s) until it holds instead of waiting for the offline page's boxes "a" and "b" (the BDD runtime waits for
    /// the sample data's first page title).</param>
    public static AppHost Launch(IReadOnlyDictionary<string, string>? env = null, int? width = null, int? height = null, string? args = null, Func<AppHost, bool>? readyWhen = null)
    {
        var exe = ExePath();
        var log = Path.Combine(RunTemp, "notivelo-tasks-" + Guid.NewGuid().ToString("N") + ".log");
        var psi = new ProcessStartInfo(exe) { UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(exe)!, Arguments = args ?? "" };
        var dataDir = Path.Combine(RunTemp, "notivelo-uitest-data-" + Guid.NewGuid().ToString("N"));
        psi.Environment["NOTIVELO_SOURCE"] = "offline";
        psi.Environment["NOTIVELO_DATA_DIR"] = dataDir;
        psi.Environment["NOTIVELO_OFFLINE_LOG"] = log;
        psi.Environment["NOTIVELO_TRACE"] = "1";
        if (env is not null) foreach (var kv in env) psi.Environment[kv.Key] = kv.Value;
        if (RunRules.Refusal(psi.Environment["NOTIVELO_SOURCE"], psi.Environment.TryGetValue("NOTIVELO_SERVER", out var server) ? server : null, psi.Environment["NOTIVELO_DATA_DIR"]) is { } why)
            throw new InvalidOperationException("the app was not started: " + why);
        var app = Application.Launch(psi);
        var auto = new UIA3Automation();
        Window w;
        try { w = MainWindow(app, auto, TimeSpan.FromSeconds(60)); }
        catch
        {
            // no main window: whatever the process does show (its "could not start" message box), then nothing of it stays
            if (ShotsOn) Evidence(app.ProcessId, Path.Combine(ScreenshotDir, "launch.png"));
            try { app.Kill(); } catch { }
            try { auto.Dispose(); } catch { }
            DeleteFolder(dataDir);
            throw;
        }
        var host = new AppHost(app, auto, w, log, dataDir);
        if (width is { } ww && height is { } hh)
        {
            try { w.Patterns.Window.Pattern.SetWindowVisualState(WindowVisualState.Normal); } catch { }
            try { w.Patterns.Transform.Pattern.Move(int.TryParse(env?.GetValueOrDefault("NV_SHOT_X"), out var px) ? host.Px(px) : 0, 0); host.Resize(ww, hh); } catch { }
            Thread.Sleep(600);
        }
        else
        {
            try { w.Patterns.Window.Pattern.SetWindowVisualState(WindowVisualState.Maximized); } catch { }
        }
        try { w.SetForeground(); w.Focus(); } catch { }
        if (readyWhen is not null)
        {
            try { Wait(() => readyWhen(host) ? "ready" : null, "the app to be ready", 60000); }
            catch { host.Shot("launch"); host.Dispose(); throw; }
            return host;
        }
        // the page and its boxes appear once the shell has laid out (not in the sign-in preview: NOTIVELO_SOURCE=signup shows no shell)
        if (env is not null && env.TryGetValue("NOTIVELO_SOURCE", out var mode) && mode != "offline") return host;
        if (args is not null) return host;   // a launch link goes somewhere else than the test page: the test waits for what it expects
        try { _ = host.A.State; _ = host.B.State; }
        catch { host.Shot("launch"); host.Dispose(); throw; }
        return host;
    }

    /// <summary>The main window within <paramref name="limit"/>. UIA itself can time out while the app is still starting on a busy PC ("UIA Timeout"):
    /// that is asked again, for as long as the app runs and the limit lasts.</summary>
    private static Window MainWindow(Application app, UIA3Automation auto, TimeSpan limit)
    {
        var sw = Stopwatch.StartNew();
        while (true)
        {
            try { return app.GetMainWindow(auto, limit - sw.Elapsed); }
            catch (Exception e) when (e is TimeoutException or COMException && sw.Elapsed < limit && !app.HasExited) { Thread.Sleep(500); }
        }
    }

    public static T Wait<T>(Func<T?> f, string what, int ms = 30000) where T : class
    {
        var sw = Stopwatch.StartNew();
        while (true)
        {
            try { if (f() is { } v) return v; } catch (Exception) when (sw.ElapsedMilliseconds < ms) { }
            if (sw.ElapsedMilliseconds >= ms) throw new TimeoutException("timed out waiting for " + what);
            Thread.Sleep(100);
        }
    }

    // ---- sizes ----
    /// <summary>Device-independent pixels (what the app lays out in) as physical pixels, which every UIA rectangle and the mouse use.</summary>
    public int Px(double dip) => (int)Math.Round(dip * GetDpiForWindow(Window.Properties.NativeWindowHandle.Value) / 96.0);

    /// <summary>Give the window this outer size, in device-independent pixels: the same layout at any display scale.</summary>
    public void Resize(int width, int height) => Window.Patterns.Transform.Pattern.Resize(Px(width), Px(height));

    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr hwnd);

    // ---- keys ----
    public void Type(string text) { Keyboard.Type(text); Thread.Sleep(150); }
    public void Press(FlaUI.Core.WindowsAPI.VirtualKeyShort k, int times = 1) { for (var i = 0; i < times; i++) { Keys.Type(k); Thread.Sleep(80); } }
    public void Chord(params FlaUI.Core.WindowsAPI.VirtualKeyShort[] keys) { Keys.TypeSimultaneously(keys); Thread.Sleep(150); }

    public static string ScreenshotDir => Environment.GetEnvironmentVariable("UITEST_SHOTS") is { Length: > 0 } d ? d : Path.Combine(UserTemp, "uitest-shots");

    /// <summary>The app's process id (the BDD runtime's restart checks the old process is gone).</summary>
    public int ProcessId => _app.ProcessId;

    /// <summary>A picture of the app's own windows (never the desktop). None with NOTIVELO_UITEST_NO_SHOTS set (a run of one test class, which uploads nothing).</summary>
    public void Shot(string name)
    {
        if (ShotsOn) Evidence(_app.ProcessId, Path.Combine(ScreenshotDir, name + ".png"));
    }

    private static bool ShotsOn => Environment.GetEnvironmentVariable("NOTIVELO_UITEST_NO_SHOTS") is not { Length: > 0 };

    /// <summary>What a failure leaves: the picture <paramref name="path"/> and, as <c>path.log</c>, why there is no picture (if so) and the end of the app's own log.</summary>
    public void Evidence(string path) => Evidence(_app.ProcessId, path);

    private static void Evidence(int processId, string path)
    {
        var lines = new List<string>();
        try { Directory.CreateDirectory(Path.GetDirectoryName(path)!); WindowShot.Save(processId, path); }
        catch (Exception e) { lines.Add("no picture: " + e.Message); }
        try
        {
            using var log = new StreamReader(new FileStream(Path.Combine(RunTemp, "notivelo-text.log"), FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete));
            lines.AddRange(log.ReadToEnd().Split('\n').Select(l => l.TrimEnd('\r')).TakeLast(150));
        }
        catch { }
        try { if (lines.Count > 0) File.WriteAllLines(path + ".log", lines); } catch { }
    }

    /// <summary>A PNG of the main window's visible frame, with the app's menus and popups that lie over it.</summary>
    public void PictureOfWindow(string path) => WindowShot.Save(_app.ProcessId, path, Window.Properties.NativeWindowHandle.Value);

    public void Dispose()
    {
        try { _app.Kill(); } catch { }   // the process this launch started, by its id; never by name
        try { _auto.Dispose(); } catch { }
        DeleteFolder(DataDir);
    }

    /// <summary>The files are free a moment after the app has ended.</summary>
    private static void DeleteFolder(string dir)
    {
        for (var i = 0; i < 20 && Directory.Exists(dir); i++) try { Directory.Delete(dir, true); } catch { Thread.Sleep(100); }
    }

    /// <summary>Run a test body against a fresh app; a failure leaves a picture of the app.</summary>
    public static void Run(string name, Action<AppHost> body, string? args = null)
    {
        using var host = Launch(args: args);
        try { body(host); }
        catch { host.Shot(name); throw; }
    }
}

internal static class Clip
{
    [DllImport("user32.dll", SetLastError = true)] private static extern bool OpenClipboard(IntPtr h);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool CloseClipboard();
    [DllImport("user32.dll")] private static extern bool EmptyClipboard();
    [DllImport("user32.dll")] private static extern IntPtr SetClipboardData(uint fmt, IntPtr mem);
    [DllImport("user32.dll")] private static extern IntPtr GetClipboardData(uint fmt);
    [DllImport("user32.dll")] private static extern bool IsClipboardFormatAvailable(uint fmt);
    [DllImport("kernel32.dll")] private static extern IntPtr GlobalAlloc(uint flags, UIntPtr bytes);
    [DllImport("kernel32.dll")] private static extern IntPtr GlobalLock(IntPtr h);
    [DllImport("kernel32.dll")] private static extern bool GlobalUnlock(IntPtr h);
    private const uint CfUnicode = 13, GmemMoveable = 2;

    private static void WithClipboard(Action a)
    {
        for (var i = 0; i < 40; i++)
        {
            if (OpenClipboard(IntPtr.Zero))
            {
                try { a(); } finally { CloseClipboard(); }
                return;
            }
            Thread.Sleep(50);
        }
        throw new InvalidOperationException("clipboard stays locked");
    }

    public static void Set(string text) => WithClipboard(() =>
    {
        EmptyClipboard();
        var bytes = (text.Length + 1) * 2;
        var h = GlobalAlloc(GmemMoveable, (UIntPtr)bytes);
        var p = GlobalLock(h);
        var buf = new byte[bytes];
        System.Text.Encoding.Unicode.GetBytes(text).CopyTo(buf, 0);
        Marshal.Copy(buf, 0, p, bytes);
        GlobalUnlock(h);
        SetClipboardData(CfUnicode, h);
    });

    public static string? Get()
    {
        string? r = null;
        WithClipboard(() =>
        {
            if (!IsClipboardFormatAvailable(CfUnicode)) return;
            var h = GetClipboardData(CfUnicode);
            var p = GlobalLock(h);
            r = Marshal.PtrToStringUni(p);
            GlobalUnlock(h);
        });
        return r;
    }
}
