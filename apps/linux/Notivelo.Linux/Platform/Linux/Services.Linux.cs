using System.Diagnostics;
using Notivelo.Windows.Text;

// Linux sides of the service seams (rewrite/linux-uno-seams). Each is the Linux counterpart of apps/windows/Notivelo.Windows/Platform/Windows/<Name>.Windows.cs.

namespace Notivelo.Windows.Data
{
    /// <summary>Linux: the refresh token in the Secret Service (GNOME Keyring, KWallet) through libsecret's <c>secret-tool</c>. Without it there is
    /// no store: the token is not written anywhere else (as on Windows), so the person signs in again next launch.</summary>
    internal static partial class CredentialStore
    {
        private const string Label = "Notivelo refresh token";

        private static (int Code, string Out) Tool(string stdin, params string[] args)
        {
            try
            {
                var psi = new ProcessStartInfo("secret-tool") { RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false };
                foreach (var a in args) psi.ArgumentList.Add(a);
                using var p = Process.Start(psi);
                if (p is null) return (-1, "");
                p.StandardInput.Write(stdin);
                p.StandardInput.Close();
                var output = p.StandardOutput.ReadToEnd();
                if (!p.WaitForExit(10000)) { try { p.Kill(); } catch { } return (-1, ""); }
                return (p.ExitCode, output);
            }
            catch (Exception) { return (-1, ""); }   // no secret-tool, no D-Bus session
        }

        public static partial string? Read(string server)
        {
            var (code, output) = Tool("", "lookup", "application", "notivelo", "server", server);
            return code == 0 && output.Length > 0 ? output.TrimEnd('\n') : null;
        }

        public static partial void Write(string server, string token) =>
            Tool(token, "store", "--label", Label, "application", "notivelo", "server", server);

        public static partial void Delete(string server) =>
            Tool("", "clear", "application", "notivelo", "server", server);
    }

#if NV_LINUX_SHELL   // the shared PushRegistration.cs needs AppSession, which is linked with the shell
    /// <summary>Linux: no push service (WNS is Windows-only); reminders come from the local schedule (ReminderToasts) while the app runs.</summary>
    internal static partial class PushRegistration
    {
        private static partial bool RegisterPlatform() => false;
        private static partial Task<string?> CreateChannelAsync(Guid objectId) => Task.FromResult<string?>(null);
        private static partial string? LaunchNotificationArgument() => null;
    }
#endif
}

namespace Notivelo.Windows.Controls
{
    /// <summary>Linux: no taskbar badge (no package identity; Unity's LauncherEntry badge could come later).</summary>
    internal static partial class TaskbarBadge
    {
        private static partial bool HasIdentity() => false;
        private static partial void ShowBadge(int value) { }
    }

    /// <summary>Linux: reminders as desktop notifications (<c>notify-send</c>, freedesktop) fired by in-process timers, so only while the app runs
    /// (the Windows app hands them to the OS scheduler). Snooze/Open buttons on the notification come later (they need the D-Bus action signal).</summary>
    internal static partial class ReminderToasts
    {
        private static readonly List<System.Threading.Timer> _timers = new();

        private static partial void RegisterPlatformActivation(Action<string, IDictionary<string, string>> invoked) { }

        private static partial void ScheduleToasts(IReadOnlyList<ReminderEntry> planned)
        {
            UnscheduleToasts();
            var now = DateTime.UtcNow;
            lock (_timers)
                foreach (var e in planned)
                {
                    var due = e.FireAtUtc - now;
                    if (due < TimeSpan.Zero || due > TimeSpan.FromDays(24)) continue;   // Timer's limit; the plan is redone on every sync anyway
                    var entry = e;
                    _timers.Add(new System.Threading.Timer(_ => Show(entry), null, due, System.Threading.Timeout.InfiniteTimeSpan));
                }
        }

        private static void Show(ReminderEntry e)
        {
            try
            {
                var psi = new ProcessStartInfo("notify-send") { UseShellExecute = false };
                foreach (var a in new[] { "--app-name=Notivelo", "Notivelo", string.IsNullOrEmpty(e.Title) ? "Reminder" : e.Title }) psi.ArgumentList.Add(a);
                Process.Start(psi)?.Dispose();
            }
            catch (Exception) { }
        }

        private static partial void UnscheduleToasts()
        {
            lock (_timers)
            {
                foreach (var t in _timers) t.Dispose();
                _timers.Clear();
            }
        }
    }
}
