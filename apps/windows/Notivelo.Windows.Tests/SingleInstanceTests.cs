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
    public void The_marked_window_wins() => Assert.Equal(2, SingleInstance.Pick(new[] { Win(1), Win(2, marked: true, title: "x") }, true)!.Handle);

    [Fact]
    public void A_running_version_from_before_the_mark_is_found_by_class_title_and_program() =>
        Assert.Equal(4, SingleInstance.Pick(new[] { Win(1, cls: "Windows.Internal.Shell.TabProxyWindow", exe: @"C:\Windows\explorer.exe"), Win(2, exe: @"C:\Other\App.exe"), Win(3, title: "Quick Capture"), Win(4) }, true)!.Handle);

    [Fact]
    public void Nothing_matches_by_title_alone() =>
        Assert.Null(SingleInstance.Pick(new[] { Win(1, cls: "CabinetWClass", exe: @"C:\Windows\explorer.exe"), Win(2, exe: "") }, true));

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
            single.Unmark(main);
            Assert.Equal(IntPtr.Zero, single.Find());
        }
        finally { DestroyWindow(decoy); DestroyWindow(main); }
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

    private static IntPtr Create(string title)
    {
        var h = CreateWindowEx(0, "Static", title, 0, 0, 0, 10, 10, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
        Assert.NotEqual(IntPtr.Zero, h);
        return h;
    }

    [StructLayout(LayoutKind.Sequential)] private struct Msg { public IntPtr Hwnd; public uint Message; public IntPtr W, L; public uint Time; public int X, Y; public uint Private; }
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "CreateWindowExW")] private static extern IntPtr CreateWindowEx(uint ex, string cls, string title, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);
    [DllImport("user32.dll")] private static extern bool DestroyWindow(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr FindWindow(string? cls, string title);
    [DllImport("user32.dll", EntryPoint = "PeekMessageW")] private static extern bool PeekMessage(out Msg m, IntPtr h, uint min, uint max, uint remove);
}
