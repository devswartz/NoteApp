using Microsoft.UI.Xaml;

namespace Notivelo.Windows;

/// <summary>The Linux app head (the Windows one, apps/windows/Notivelo.Windows/App.xaml.cs, is WinAppSDK-only: activation kinds, share target,
/// a named mutex and Win32 messages). Linux: one window, a notivelo:// link from the command line; single-instance and share come later
/// (D-Bus activation / the portal).</summary>
public partial class App : Application
{
    private Window? _window;

    public App()
    {
        InitializeComponent();
        UnhandledException += (_, e) =>
        {
            Notivelo.Linux.LinuxLog.Write("UNHANDLED", e.Exception.ToString());
            try { File.WriteAllText(Path.Combine(Path.GetTempPath(), "notivelo-crash.log"), e.Exception.ToString()); } catch { }
            e.Handled = true;   // keep running (the Windows app logs and lets WinUI decide); a CI run then still gets its screenshots and the log
        };
        AppDomain.CurrentDomain.UnhandledException += (_, e) => Notivelo.Linux.LinuxLog.Write("UNHANDLED_DOMAIN", e.ExceptionObject?.ToString() ?? "");
    }

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        var window = new MainWindow();
        _window = window;
        window.Activate();
        var link = Notivelo.Windows.Text.Left12Rules.LinkFromArgs(Environment.GetCommandLineArgs().Skip(1).ToList());
        if (link is not null) window.OpenLink(link);
    }
}
