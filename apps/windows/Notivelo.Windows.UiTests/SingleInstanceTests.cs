using System.Diagnostics;
using System.Runtime.InteropServices;
using Xunit;

namespace Notivelo.Windows.UiTests;

/// <summary>"The app does not open": it was closed to the tray, another program had a window called "Notivelo", and every new launch ended without showing anything.
/// Safe next to a real Notivelo: its own instance name and data folder, no keys, mouse or clipboard, and only the processes it started are ended.</summary>
public class SingleInstanceTests
{
    [Theory]
    [InlineData("tray", null)]
    [InlineData("minimised", null)]
    [InlineData("tray", "notivelo://w/sample/tasks/today?task=t-launch")]
    public void A_second_launch_brings_the_app_back_past_another_window_called_Notivelo(string from, string? link)
    {
        var env = new Dictionary<string, string> { ["NOTIVELO_TEST_INSTANCE"] = Guid.NewGuid().ToString("N") };
        using var h = AppHost.Launch(env);
        var decoy = IntPtr.Zero;
        try
        {
            var main = h.Window.Properties.NativeWindowHandle.Value;
            if (from == "tray") h.Window.Close();
            else h.Window.Patterns.Window.Pattern.SetWindowVisualState(FlaUI.Core.Definitions.WindowVisualState.Minimized);
            AppHost.Wait(() => IsWindowVisible(main) && !IsIconic(main) ? null : "away", "the window to go to the " + from + " state");
            Assert.False(Process.GetProcessById(h.ProcessId).HasExited);

            decoy = CreateWindowEx(0, "Static", "Notivelo", 0x10CF0000 /* WS_OVERLAPPEDWINDOW | WS_VISIBLE */, 50, 50, 300, 200, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
            Assert.NotEqual(IntPtr.Zero, decoy);

            var psi = new ProcessStartInfo(AppHost.ExePath()) { UseShellExecute = false, Arguments = link ?? "" };
            psi.Environment["NOTIVELO_SOURCE"] = "offline";
            psi.Environment["NOTIVELO_DATA_DIR"] = h.DataDir;
            foreach (var kv in env) psi.Environment[kv.Key] = kv.Value;
            using var second = Process.Start(psi)!;
            try
            {
                Assert.True(second.WaitForExit(30000), "the second launch hands over and ends");
                AppHost.Wait(() => IsWindowVisible(main) && !IsIconic(main) && GetForegroundWindow() == main ? "shown" : null, "the running app's window to come back to the front");
                if (link is not null) AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId("task-sheet-title")), "the linked task in the running app");
            }
            finally { if (!second.HasExited) second.Kill(); }
        }
        catch { h.Shot($"second-launch-{from}{(link is null ? "" : "-link")}"); throw; }
        finally { if (decoy != IntPtr.Zero) DestroyWindow(decoy); }
    }

    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool DestroyWindow(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "CreateWindowExW")] private static extern IntPtr CreateWindowEx(uint ex, string cls, string title, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);
}
