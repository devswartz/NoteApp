using System.Runtime.InteropServices;
using Microsoft.UI.Xaml;

namespace Notivelo.Windows;

public partial class App : Application
{
    private Window? _window;
    private Mutex? _single;

    /// <summary>WM_APP + 2: a second launch asks the running app to come to the front (Tauri's single-instance plugin; the app lives on in the tray after its window is closed).</summary>
    public const uint ShowMessage = 0x8002;

    public App()
    {
        InitializeComponent();
        // Dev aid: write unhandled UI exceptions where they can be read (stowed exceptions give no message otherwise).
        UnhandledException += (_, e) =>
        {
            try { File.WriteAllText(Path.Combine(Path.GetTempPath(), "notivelo-crash.log"), e.Exception.ToString()); } catch { }
            Data.ErrorReporter.Report("error", e.Exception);   // PARITY 72: the server logs it (once someone is signed in)
        };
        Data.ErrorReporter.Install(null);
    }

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        Data.PushRegistration.Initialise();
        // a Snooze button on a server toast: the token is the credential, so no window and no sign-in are needed
        if (Data.PushRegistration.LaunchToast() is { Kind: Data.PushToastKind.Snooze } snooze)
        {
            Task.Run(() => Data.PushRegistration.Snooze(Data.PushRegistration.ServerUrl, snooze.SnoozeToken!, snooze.Option!)).Wait(TimeSpan.FromSeconds(8));
            Environment.Exit(0);
            return;
        }
        var link = ActivationLink();
        if (!IsFirstInstance(link)) { Environment.Exit(0); return; }
        _ = Task.Run(Views.TextPdf.SweepStale);   // a crash may have left a print job's temp HTML behind
        var window = new MainWindow();
        _window = window;
        window.Activate();
        if (link is not null) window.OpenLink(link);
    }

    /// <summary>Only the real app is single: the test and screenshot modes (NOTIVELO_SOURCE=offline|sample|signup) can run side by side. A second real launch finds the first one's window and asks it to show itself.</summary>
    private bool IsFirstInstance(string? link)
    {
        if (Environment.GetEnvironmentVariable("NOTIVELO_SOURCE") is { Length: > 0 }) return true;
        try
        {
            _single = new Mutex(true, @"Local\Notivelo.Main", out var created);
            if (created) return true;
            var hwnd = FindWindow(null, "Notivelo");
            if (hwnd != IntPtr.Zero)
            {
                if (link is null) PostMessage(hwnd, ShowMessage, IntPtr.Zero, IntPtr.Zero);
                else SendLink(hwnd, link);
            }
            return false;
        }
        catch (Exception) { return true; }
    }

    /// <summary>The notivelo:// link this launch was given: a protocol activation (the package registers the scheme) or, outside the package, a command-line argument.</summary>
    private static string? ActivationLink()
    {
        try
        {
            if (Microsoft.Windows.AppLifecycle.AppInstance.GetCurrent().GetActivatedEventArgs() is { Kind: Microsoft.Windows.AppLifecycle.ExtendedActivationKind.Protocol } a
                && a.Data is global::Windows.ApplicationModel.Activation.IProtocolActivatedEventArgs p
                && Notivelo.Windows.Text.AppLinkRules.IsOurs(p.Uri.AbsoluteUri)   // notivelo://, or https://app.notiveloapp.com/w/... (uap3:AppUriHandler)
                && Notivelo.Windows.Text.Left12Rules.ParseLink(p.Uri.AbsoluteUri) is not null)
                return p.Uri.AbsoluteUri;
        }
        catch (Exception) { }
        // a tap on a server toast: its in-app path
        if (Data.PushRegistration.LaunchToast() is { Kind: Data.PushToastKind.Open } open && Data.PushRules.LinkOf(open.Url) is { } fromToast
            && Notivelo.Windows.Text.Left12Rules.ParseLink(fromToast) is not null) return fromToast;
        return Notivelo.Windows.Text.Left12Rules.LinkFromArgs(Environment.GetCommandLineArgs().Skip(1));
    }

    private const int LinkData = 0x4E4C;   // COPYDATASTRUCT.dwData of a link sent to the running app

    private struct CopyData { public IntPtr Id; public int Size; public IntPtr Data; }

    private static void SendLink(IntPtr hwnd, string link)
    {
        var bytes = System.Text.Encoding.Unicode.GetBytes(link);
        var buf = Marshal.AllocHGlobal(bytes.Length);
        var p = Marshal.AllocHGlobal(Marshal.SizeOf<CopyData>());
        try
        {
            Marshal.Copy(bytes, 0, buf, bytes.Length);
            Marshal.StructureToPtr(new CopyData { Id = (IntPtr)LinkData, Size = bytes.Length, Data = buf }, p, false);
            SendMessage(hwnd, 0x004A, IntPtr.Zero, p);
        }
        finally { Marshal.FreeHGlobal(p); Marshal.FreeHGlobal(buf); }
    }

    /// <summary>The link in a WM_COPYDATA message from a second launch, or null when it is not one of ours.</summary>
    public static string? LinkFromCopyData(IntPtr lParam)
    {
        try
        {
            var cd = Marshal.PtrToStructure<CopyData>(lParam);
            if (cd.Id != (IntPtr)LinkData || cd.Size <= 0 || cd.Size > 4096 || cd.Data == IntPtr.Zero) return null;
            return Marshal.PtrToStringUni(cd.Data, cd.Size / 2);
        }
        catch (Exception) { return null; }
    }

    [DllImport("user32.dll")] private static extern IntPtr SendMessage(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr FindWindow(string? cls, string title);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);
}
