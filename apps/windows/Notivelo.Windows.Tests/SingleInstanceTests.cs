using System.Runtime.InteropServices;
using Notivelo.Windows.Platform;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>A second launch must reach the running copy, also when that copy is hidden in the tray and another program has a window called "Notivelo" (a browser tab, an Explorer folder).
/// The windows here are real, never shown, and the instance names are the tests' own.</summary>
public class SingleInstanceTests
{
    private static InstanceWindow Win(int h, bool marked = false, string cls = SingleInstance.MainWindowClass, string title = "Notivelo", string exe = @"C:\Apps\Notivelo\Notivelo.exe") => new(h, marked, cls, title, exe);

    [Fact]
    public void The_marked_window_wins() => Assert.Equal(2, SingleInstance.Pick(new[] { Win(1), Win(2, marked: true, title: "x") }, SingleInstance.MainTitle, SingleInstance.MainExe)!.Handle);

    [Fact]
    public void A_running_version_from_before_the_mark_is_found_by_class_title_and_program() =>
        Assert.Equal(4, SingleInstance.Pick(new[] { Win(1, cls: "Windows.Internal.Shell.TabProxyWindow", exe: @"C:\Windows\explorer.exe"), Win(2, exe: @"C:\Other\App.exe"), Win(3, title: "Quick Capture"), Win(4) }, SingleInstance.MainTitle, SingleInstance.MainExe)!.Handle);

    [Fact]
    public void Nothing_matches_by_title_alone() =>
        Assert.Null(SingleInstance.Pick(new[] { Win(1, cls: "CabinetWClass", exe: @"C:\Windows\explorer.exe"), Win(2, exe: "") }, SingleInstance.MainTitle, SingleInstance.MainExe));

    [WindowsFact]
    public void The_hidden_main_window_is_found_behind_another_window_with_the_same_title()
    {
        var name = Guid.NewGuid().ToString("N");
        var title = "Notivelo " + name;   // unique, so FindWindow below cannot meet a real Notivelo
        var main = Create(title);
        var decoy = Create(title);   // created later, so above it in the window order
        try
        {
            var single = new SingleInstance(name);
            Assert.Equal(IntPtr.Zero, single.Find());
            single.Mark(main);
            Assert.Equal(decoy, FindWindow(null, title));   // what the app did before: the wrong window
            Assert.Equal(main, single.Find());
            single.MarkLeaving(main);
            Assert.Equal(IntPtr.Zero, single.Find());
        }
        finally { DestroyWindow(decoy); DestroyWindow(main); }
    }

    /// <summary>The running copy may be an older version (seen: 1.5.74 in the tray when the Store's 1.5.101 was opened), which never marks its window.</summary>
    [WindowsFact]
    public void The_hidden_window_of_a_version_without_the_mark_is_found_behind_another_window_with_the_same_title()
    {
        var name = Guid.NewGuid().ToString("N");
        var title = "Notivelo " + name;
        RegisterWinUIClass();
        var old = Create(title, SingleInstance.MainWindowClass);
        var decoy = Create(title);
        using var held = new Mutex(true, @"Local\Notivelo.Main." + name, out _);   // the old version holds the name
        try
        {
            Assert.Equal(decoy, FindWindow(null, title));
            var second = new SingleInstance(name, title, Path.GetFileName(Environment.ProcessPath!));
            Assert.Equal(InstanceRole.Second, second.Acquire(TimeSpan.Zero, out var found));
            Assert.Equal(old, found);
            Assert.False(SingleInstance.WaitShown(found, TimeSpan.FromMilliseconds(100)));   // nobody showed it: the launch says so
            Assert.Equal(IntPtr.Zero, new SingleInstance(name, title, "Other.exe").Find());
        }
        finally { DestroyWindow(decoy); DestroyWindow(old); }
    }

    /// <summary>Quit, then opened again at once: the closing window must not pass for that of an older version, or the launch waits for it and then says Notivelo cannot be reached.</summary>
    [WindowsFact]
    public void The_window_of_a_copy_that_is_quitting_is_not_taken_for_an_older_version()
    {
        var name = Guid.NewGuid().ToString("N");
        var title = "Notivelo " + name;
        RegisterWinUIClass();
        var main = Create(title, SingleInstance.MainWindowClass);
        try
        {
            var single = new SingleInstance(name, title, Path.GetFileName(Environment.ProcessPath!));
            Assert.Equal(main, single.Find());
            single.Mark(main);
            Assert.Equal(main, single.Find());
            single.MarkLeaving(main);
            Assert.Equal(IntPtr.Zero, single.Find());
        }
        finally { DestroyWindow(main); }
    }

    [WindowsFact]
    public void Waiting_for_a_window_that_is_gone_ends_at_once()
    {
        var gone = Create("Notivelo " + Guid.NewGuid().ToString("N"));
        Assert.True(SingleInstance.Exists(gone));
        DestroyWindow(gone);
        var clock = System.Diagnostics.Stopwatch.StartNew();
        Assert.False(SingleInstance.WaitShown(gone, TimeSpan.FromSeconds(30)));
        Assert.False(SingleInstance.Exists(gone));
        Assert.True(clock.Elapsed < TimeSpan.FromSeconds(10));
    }

    [WindowsFact]
    public void A_second_launch_says_when_the_running_copy_has_no_window_and_takes_over_when_it_is_gone()
    {
        var name = Guid.NewGuid().ToString("N");
        using var held = new ManualResetEventSlim();
        using var release = new ManualResetEventSlim();
        var other = new Thread(() =>
        {
            using var m = new Mutex(true, @"Local\Notivelo.Main." + name, out _);
            held.Set();
            release.Wait();
        });
        other.Start();
        held.Wait();
        try { Assert.Equal(InstanceRole.Unreachable, new SingleInstance(name).Acquire(TimeSpan.FromMilliseconds(300), out _)); }
        finally { release.Set(); other.Join(); }
        Assert.Equal(InstanceRole.First, new SingleInstance(name).Acquire(TimeSpan.FromSeconds(2), out _));
    }

    [WindowsFact]
    public void A_second_launch_waits_for_a_window_that_is_still_being_made()
    {
        var name = Guid.NewGuid().ToString("N");
        var first = new SingleInstance(name);
        Assert.Equal(InstanceRole.First, first.Acquire(TimeSpan.Zero, out _));
        var main = Create("Notivelo " + name);
        try
        {
            var second = Task.Run(() => (Role: new SingleInstance(name).Acquire(TimeSpan.FromSeconds(20), out var found), Found: found));
            Thread.Sleep(300);
            Assert.False(second.IsCompleted);
            first.Mark(main);
            while (!second.IsCompleted) { while (PeekMessage(out _, IntPtr.Zero, 0, 0, 1)) { } Thread.Sleep(10); }   // this thread owns the window: it must answer
            Assert.Equal((InstanceRole.Second, main), second.Result);
        }
        finally { DestroyWindow(main); GC.KeepAlive(first); }
    }

    private static WndProc? _proc;   // kept alive for the class

    /// <summary>A plain window class with the name WinUI gives its windows.</summary>
    private static void RegisterWinUIClass()
    {
        if (_proc is not null) return;
        _proc = DefWindowProc;
        var c = new WndClass { Proc = Marshal.GetFunctionPointerForDelegate(_proc), Instance = GetModuleHandle(null), ClassName = SingleInstance.MainWindowClass };
        Assert.NotEqual(0, RegisterClass(ref c));
    }

    private static IntPtr Create(string title, string cls = "Static")
    {
        var h = CreateWindowEx(0, cls, title, 0, 0, 0, 10, 10, IntPtr.Zero, IntPtr.Zero, cls == "Static" ? IntPtr.Zero : GetModuleHandle(null), IntPtr.Zero);
        Assert.NotEqual(IntPtr.Zero, h);
        return h;
    }

    private delegate IntPtr WndProc(IntPtr h, uint msg, IntPtr w, IntPtr l);
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] private struct WndClass { public uint Style; public IntPtr Proc; public int ClassExtra, WindowExtra; public IntPtr Instance, Icon, Cursor, Background; public string? MenuName; public string ClassName; }
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "RegisterClassW")] private static extern ushort RegisterClass(ref WndClass c);
    [DllImport("user32.dll", EntryPoint = "DefWindowProcW")] private static extern IntPtr DefWindowProc(IntPtr h, uint msg, IntPtr w, IntPtr l);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetModuleHandleW")] private static extern IntPtr GetModuleHandle(string? name);
    [StructLayout(LayoutKind.Sequential)] private struct Msg { public IntPtr Hwnd; public uint Message; public IntPtr W, L; public uint Time; public int X, Y; public uint Private; }
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "CreateWindowExW")] private static extern IntPtr CreateWindowEx(uint ex, string cls, string title, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);
    [DllImport("user32.dll")] private static extern bool DestroyWindow(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr FindWindow(string? cls, string title);
    [DllImport("user32.dll", EntryPoint = "PeekMessageW")] private static extern bool PeekMessage(out Msg m, IntPtr h, uint min, uint max, uint remove);
}
