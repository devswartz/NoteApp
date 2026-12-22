using System.Runtime.InteropServices;
using System.Text;

namespace Notivelo.Windows.Platform;

/// <summary>What a launch found: it is the first one, another copy runs and was reached, or another copy holds the name but has no window that answers.</summary>
public enum InstanceRole { First, Second, Unreachable }

/// <summary>A top-level window as <see cref="SingleInstance.Pick"/> judges it.</summary>
public sealed record InstanceWindow(IntPtr Handle, bool Marked, string Class, string Title, string Exe);

/// <summary>One running Notivelo per signed-in user, shared by the Store package and the direct download. The running app may have no visible window (closing it leaves it in the tray), so a second launch
/// must find that hidden window. It used to ask Windows for "a window titled Notivelo", which can just as well be a browser tab or an Explorer folder of that name: the request went there and the launch
/// ended with nothing on screen. The main window now carries a mark (a window property) and nothing is matched by title alone.
/// No WinUI here: the unit tests compile this file and run it against real windows.</summary>
public sealed class SingleInstance
{
    public const string MainWindowClass = "WinUIDesktopWin32WindowClass";
    public const string MainTitle = "Notivelo";
    public const string MainExe = "Notivelo.exe";

    private readonly string _name;
    private readonly string? _unmarkedTitle, _unmarkedExe;
    private Mutex? _mutex;

    /// <param name="testName">Null for the real app. The tests give their own name, so they never see, or wake, the Notivelo of whoever uses the PC.</param>
    /// <param name="testTitle">With <paramref name="testExe"/>: the title and program a test's "version from before the mark" has. Without them a test instance finds marked windows only.</param>
    public SingleInstance(string? testName = null, string? testTitle = null, string? testExe = null)
    {
        var real = string.IsNullOrEmpty(testName);
        _name = real ? "Notivelo.Main" : "Notivelo.Main." + testName;
        _unmarkedTitle = real ? MainTitle : testTitle;
        _unmarkedExe = real ? MainExe : testExe;
    }

    /// <summary>Take the name, or find the copy that has it. That copy may still be starting (no window yet) or be on its way out (the name comes free), so both are tried until <paramref name="wait"/> is over. <paramref name="running"/> is its window, for <see cref="InstanceRole.Second"/>.</summary>
    public InstanceRole Acquire(TimeSpan wait, out IntPtr running)
    {
        running = IntPtr.Zero;
        var until = DateTime.UtcNow + wait;
        while (true)
        {
            var m = new Mutex(true, @"Local\" + _name, out var created);
            if (created) { _mutex = m; return InstanceRole.First; }
            m.Dispose();
            var hwnd = Find();
            if (hwnd != IntPtr.Zero && Answers(hwnd)) { running = hwnd; return InstanceRole.Second; }
            if (DateTime.UtcNow >= until) return InstanceRole.Unreachable;
            Thread.Sleep(100);
        }
    }

    /// <summary>Mark the main window, so later launches find it.</summary>
    public void Mark(IntPtr hwnd) => SetProp(hwnd, _name, 1);

    /// <summary>This copy is quitting: its window is no longer one to hand over to. The mark is changed, not removed: without one the window would pass for that of a version from before the mark.</summary>
    public void MarkLeaving(IntPtr hwnd) => SetProp(hwnd, _name, Leaving);

    private const int Leaving = 2;

    /// <summary>The running copy's main window, visible or not, or zero.</summary>
    public IntPtr Find()
    {
        var all = new List<InstanceWindow>();
        EnumWindows((h, _) =>
        {
            var mark = GetProp(h, _name);
            if (mark == Leaving) return true;
            var marked = mark != IntPtr.Zero;
            var cls = ClassOf(h);
            if (marked || cls == MainWindowClass) all.Add(new InstanceWindow(h, marked, cls, TitleOf(h), ExeOf(h)));
            return true;
        }, IntPtr.Zero);
        return Pick(all, _unmarkedTitle, _unmarkedExe)?.Handle ?? IntPtr.Zero;
    }

    /// <summary>The marked window; else, for a running version from before the mark, the WinUI window with the app's title that belongs to the app's program.</summary>
    public static InstanceWindow? Pick(IReadOnlyList<InstanceWindow> windows, string? unmarkedTitle, string? unmarkedExe) =>
        windows.FirstOrDefault(w => w.Marked)
        ?? (unmarkedTitle is not null && unmarkedExe is not null
            ? windows.FirstOrDefault(w => w.Class == MainWindowClass && w.Title == unmarkedTitle && w.Exe.EndsWith("\\" + unmarkedExe, StringComparison.OrdinalIgnoreCase))
            : null);

    /// <summary>Let the running copy come to the front: Windows allows that only to the program the user just started, which is this one.</summary>
    public static void AllowForeground(IntPtr hwnd)
    {
        GetWindowThreadProcessId(hwnd, out var pid);
        AllowSetForegroundWindow(pid);
    }

    /// <summary>Whether the window still exists. When it is gone, the copy it belonged to was quitting and the name comes free.</summary>
    public static bool Exists(IntPtr hwnd) => IsWindow(hwnd);

    /// <summary>Whether the window is on screen (not hidden, not minimised) before <paramref name="wait"/> is over; false at once when it is gone.</summary>
    public static bool WaitShown(IntPtr hwnd, TimeSpan wait)
    {
        var until = DateTime.UtcNow + wait;
        while (!IsWindowVisible(hwnd) || IsIconic(hwnd))
        {
            if (DateTime.UtcNow >= until || !IsWindow(hwnd)) return false;
            Thread.Sleep(50);
        }
        return true;
    }

    /// <summary>Whether the window's thread handles messages (a hung app would swallow the request).</summary>
    private static bool Answers(IntPtr hwnd) => SendMessageTimeout(hwnd, 0, IntPtr.Zero, IntPtr.Zero, 0x0002 /* SMTO_ABORTIFHUNG */, 2000, out _) != IntPtr.Zero;

    private static string ClassOf(IntPtr h) { var b = new StringBuilder(256); GetClassName(h, b, b.Capacity); return b.ToString(); }

    private static string TitleOf(IntPtr h) { var b = new StringBuilder(256); GetWindowText(h, b, b.Capacity); return b.ToString(); }

    private static string ExeOf(IntPtr h)
    {
        GetWindowThreadProcessId(h, out var pid);
        var p = OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, false, pid);
        if (p == IntPtr.Zero) return "";
        try
        {
            var b = new StringBuilder(1024);
            var n = b.Capacity;
            return QueryFullProcessImageName(p, 0, b, ref n) ? b.ToString() : "";
        }
        finally { CloseHandle(p); }
    }

    private delegate bool EnumProc(IntPtr hwnd, IntPtr l);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc proc, IntPtr l);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool SetProp(IntPtr hwnd, string name, IntPtr value);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr GetProp(IntPtr hwnd, string name);
    [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool AllowSetForegroundWindow(uint pid);
    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW")] private static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr result);
    [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "QueryFullProcessImageNameW")] private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref int size);
}
