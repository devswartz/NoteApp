using System.Runtime.InteropServices;
using Microsoft.UI.Xaml;

namespace Notivelo.Windows;

public partial class App : Application
{
    private Window? _window;
    private const string TestInstanceVariable = "NOTIVELO_TEST_INSTANCE";

    /// <summary>The one-running-copy check. NOTIVELO_TEST_INSTANCE (with a NOTIVELO_SOURCE test mode only) gives a UI test its own name for it.</summary>
    internal static readonly Platform.SingleInstance Instance = new(TestMode ? Environment.GetEnvironmentVariable(TestInstanceVariable) : null);

    private static bool TestMode => Environment.GetEnvironmentVariable("NOTIVELO_SOURCE") is { Length: > 0 };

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
        var share = ShareActivation();
        var link = share is null ? ActivationLink() : null;
        if (!IsFirstInstance(link, share is not null))
        {
            if (share is null) { Environment.Exit(0); return; }
            _ = HandleShareAsync(share, null);   // hands the item to the running app, then exits
            return;
        }
        _ = Task.Run(Views.TextPdf.SweepStale);   // a crash may have left a print job's temp HTML behind
        var window = new MainWindow();
        _window = window;
        window.Activate();
        if (link is not null) window.OpenLink(link);
        if (share is not null) _ = HandleShareAsync(share, window);
    }

    /// <summary>left21: the Share target activation (the package declares uap:ShareTarget for text and links), or null.</summary>
    private static global::Windows.ApplicationModel.Activation.IShareTargetActivatedEventArgs? ShareActivation()
    {
        try
        {
            if (Microsoft.Windows.AppLifecycle.AppInstance.GetCurrent().GetActivatedEventArgs() is { Kind: Microsoft.Windows.AppLifecycle.ExtendedActivationKind.ShareTarget } a)
                return a.Data as global::Windows.ApplicationModel.Activation.IShareTargetActivatedEventArgs;
        }
        catch (Exception) { }
        return null;
    }

    /// <summary>Read what was shared (text, a web link, the sender's title), tell Windows the share is done, then show the dialog: in this app's window, or (a second process) in the running one, which is sent the item first.</summary>
    private static async Task HandleShareAsync(global::Windows.ApplicationModel.Activation.IShareTargetActivatedEventArgs share, MainWindow? window)
    {
        Notivelo.Windows.Text.SharedItem? item = null;
        try
        {
            var view = share.ShareOperation.Data;
            string? text = null, url = null;
            if (view.Contains(global::Windows.ApplicationModel.DataTransfer.StandardDataFormats.Text)) text = await view.GetTextAsync();
            if (view.Contains(global::Windows.ApplicationModel.DataTransfer.StandardDataFormats.WebLink)) url = (await view.GetWebLinkAsync())?.AbsoluteUri;
            else if (view.Contains(global::Windows.ApplicationModel.DataTransfer.StandardDataFormats.Uri)) url = (await view.GetUriAsync())?.AbsoluteUri;
            var n = Notivelo.Windows.Text.ShareRules.Normalise(text, url, view.Properties.Title);
            if (Notivelo.Windows.Text.ShareRules.CanSave(n)) item = n;
        }
        catch (Exception) { }
        if (window is not null)
        {
            try { share.ShareOperation.ReportCompleted(); } catch (Exception) { }
            if (item is not null) window.OfferShare(item);
            return;
        }
        var reached = false;
        try
        {
            var hwnd = Instance.Find();
            if (hwnd != IntPtr.Zero)
                reached = item is null ? PostMessage(hwnd, ShowMessage, IntPtr.Zero, IntPtr.Zero)   // nothing in it that can be saved: the app comes forward, as it does when it was not running
                    : SendData(hwnd, ShareData, Notivelo.Windows.Text.ShareRules.ToWire(item));
        }
        catch (Exception) { }
        try { share.ShareOperation.ReportCompleted(); } catch (Exception) { }   // only once the running app has the item
        if (!reached) TellUnreachable();   // the item was not saved: never end as if it was
        Environment.Exit(0);
    }

    /// <summary>Only the real app is single: the test and screenshot modes (NOTIVELO_SOURCE=offline|sample|signup) can run side by side. A second real launch finds the first one's window (hidden in the
    /// tray or not) and asks it to show itself. When a copy runs but cannot be reached, the user is told: a launch never ends with nothing on screen, and never opens the same notes twice.</summary>
    private static bool IsFirstInstance(string? link, bool sharing = false)
    {
        if (TestMode && string.IsNullOrEmpty(Environment.GetEnvironmentVariable(TestInstanceVariable))) return true;
        try
        {
            var until = DateTime.UtcNow + TimeSpan.FromSeconds(10);
            while (true)
            {
                var role = Instance.Acquire(until - DateTime.UtcNow, out var hwnd);
                if (role == Platform.InstanceRole.First) return true;
                if (role == Platform.InstanceRole.Second) Platform.SingleInstance.AllowForeground(hwnd);
                if (sharing) return false;   // HandleShareAsync sends the item once it is read, and tells the user when it cannot
                if (role == Platform.InstanceRole.Second)
                {
                    if (link is null) PostMessage(hwnd, ShowMessage, IntPtr.Zero, IntPtr.Zero);
                    else SendData(hwnd, LinkData, link);
                    if (Platform.SingleInstance.WaitShown(hwnd, TimeSpan.FromSeconds(5))) return false;
                    if (!Platform.SingleInstance.Exists(hwnd)) continue;   // that copy was quitting: take over from it
                }
                TellUnreachable();
                return false;
            }
        }
        catch (Exception) { return true; }
    }

    private static void TellUnreachable() =>
        MessageBox(IntPtr.Zero, Notivelo.Windows.Text.L10n.SingleInstanceUnreachable, "Notivelo", 0x00010030);   // MB_ICONWARNING | MB_SETFOREGROUND

    /// <summary>The notivelo:// link this launch was given: a protocol activation (the package registers the scheme) or, outside the package, a command-line argument.</summary>
    private static string? ActivationLink()
    {
        try
        {
            if (Microsoft.Windows.AppLifecycle.AppInstance.GetCurrent().GetActivatedEventArgs() is { Kind: Microsoft.Windows.AppLifecycle.ExtendedActivationKind.Protocol } a
                && a.Data is global::Windows.ApplicationModel.Activation.IProtocolActivatedEventArgs p
                && p.Uri.OriginalString is { } uri   // the whole link: an emailed invite's proof is in the #e= fragment
                && Notivelo.Windows.Text.AppLinkRules.IsOurs(uri)   // notivelo://, or https://app.notiveloapp.com/w/... or /invite/... (uap3:AppUriHandler)
                && (Notivelo.Windows.Text.Left12Rules.ParseLink(uri) is not null || Notivelo.Windows.Text.AppLinkRules.IsInvite(uri)))
                return uri;
        }
        catch (Exception) { }
        // a tap on a server toast: its in-app path
        if (Data.PushRegistration.LaunchToast() is { Kind: Data.PushToastKind.Open } open && Data.PushRules.LinkOf(open.Url) is { } fromToast
            && Notivelo.Windows.Text.Left12Rules.ParseLink(fromToast) is not null) return fromToast;
        var args = Environment.GetCommandLineArgs().Skip(1).ToList();
        return Notivelo.Windows.Text.Left12Rules.LinkFromArgs(args) ?? args.FirstOrDefault(Notivelo.Windows.Text.AppLinkRules.IsInvite);
    }

    private const int LinkData = 0x4E4C;   // COPYDATASTRUCT.dwData of a link sent to the running app
    private const int ShareData = 0x4E53;   // ... and of a shared item (ShareRules.ToWire)

    private struct CopyData { public IntPtr Id; public int Size; public IntPtr Data; }

    /// <summary>Hand text to the running app; whether it took it.</summary>
    private static bool SendData(IntPtr hwnd, int id, string text)
    {
        var bytes = System.Text.Encoding.Unicode.GetBytes(text);
        var buf = Marshal.AllocHGlobal(bytes.Length);
        var p = Marshal.AllocHGlobal(Marshal.SizeOf<CopyData>());
        try
        {
            Marshal.Copy(bytes, 0, buf, bytes.Length);
            Marshal.StructureToPtr(new CopyData { Id = (IntPtr)id, Size = bytes.Length, Data = buf }, p, false);
            return SendMessage(hwnd, 0x004A, IntPtr.Zero, p) != IntPtr.Zero;
        }
        finally { Marshal.FreeHGlobal(p); Marshal.FreeHGlobal(buf); }
    }

    /// <summary>The link in a WM_COPYDATA message from a second launch, or null when it is not one of ours.</summary>
    public static string? LinkFromCopyData(IntPtr lParam) => TextFromCopyData(lParam, LinkData);

    /// <summary>The shared item in a WM_COPYDATA message from a second process that was started by the Share target.</summary>
    public static Notivelo.Windows.Text.SharedItem? ShareFromCopyData(IntPtr lParam) => Notivelo.Windows.Text.ShareRules.FromWire(TextFromCopyData(lParam, ShareData, 400_000));

    private static string? TextFromCopyData(IntPtr lParam, int id, int maxBytes = 4096)
    {
        try
        {
            var cd = Marshal.PtrToStructure<CopyData>(lParam);
            if (cd.Id != (IntPtr)id || cd.Size <= 0 || cd.Size > maxBytes || cd.Data == IntPtr.Zero) return null;
            return Marshal.PtrToStringUni(cd.Data, cd.Size / 2);
        }
        catch (Exception) { return null; }
    }

    [DllImport("user32.dll")] private static extern IntPtr SendMessage(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int MessageBox(IntPtr owner, string text, string caption, uint type);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);
}
