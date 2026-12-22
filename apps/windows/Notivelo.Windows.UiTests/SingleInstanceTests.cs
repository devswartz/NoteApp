using System.Diagnostics;
using System.Runtime.InteropServices;
using Xunit;

namespace Notivelo.Windows.UiTests;

/// <summary>"The app does not open": it was closed to the tray, another program had a window called "Notivelo", and every new launch ended without showing anything.</summary>
public class SingleInstanceTests
{
    [Fact]
    public void A_second_launch_brings_the_app_back_from_the_tray_past_another_window_called_Notivelo()
    {
        var env = new Dictionary<string, string> { ["NOTIVELO_TEST_INSTANCE"] = Guid.NewGuid().ToString("N") };
        using var h = AppHost.Launch(env);
        var decoy = IntPtr.Zero;
        try
        {
            var main = h.Window.Properties.NativeWindowHandle.Value;
            h.Window.Close();
            AppHost.Wait(() => IsWindowVisible(main) ? null : "hidden", "the closed window to hide in the tray");
            Assert.False(Process.GetProcessById(h.ProcessId).HasExited);

            decoy = CreateWindowEx(0, "Static", "Notivelo", 0x10CF0000 /* WS_OVERLAPPEDWINDOW | WS_VISIBLE */, 50, 50, 300, 200, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
            Assert.NotEqual(IntPtr.Zero, decoy);

            var psi = new ProcessStartInfo(AppHost.ExePath()) { UseShellExecute = false };
            psi.Environment["NOTIVELO_SOURCE"] = "offline";
            foreach (var kv in env) psi.Environment[kv.Key] = kv.Value;
            using var second = Process.Start(psi)!;
            try
            {
                Assert.True(second.WaitForExit(30000), "the second launch hands over and ends");
                AppHost.Wait(() => IsWindowVisible(main) ? "shown" : null, "the running app's window to come back");
            }
            finally { if (!second.HasExited) second.Kill(); }
        }
        catch { h.Shot(nameof(A_second_launch_brings_the_app_back_from_the_tray_past_another_window_called_Notivelo)); throw; }
        finally { if (decoy != IntPtr.Zero) DestroyWindow(decoy); }
    }

    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] private static extern bool DestroyWindow(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "CreateWindowExW")] private static extern IntPtr CreateWindowEx(uint ex, string cls, string title, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);
}
