using System.Runtime.InteropServices;
using Microsoft.UI;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Views;
using WinRT.Interop;

namespace Notivelo.Windows;

public sealed partial class MainWindow : Window
{
    // LOOK 3.3: the wide layout needs > 760 pt; the phone layout is not built, so the window never goes below it.
    private const double MinWidthDip = 800, MinHeightDip = 560;

    /// <summary>The window, so a tapped reminder toast can bring it forward.</summary>
    public static MainWindow? Instance { get; private set; }

    public MainWindow()
    {
        InitializeComponent();
        Title = "Notivelo";
        Instance = this;
        Activated += (_, e) => { InFront = e.WindowActivationState != WindowActivationState.Deactivated; if (InFront) WindowActivated?.Invoke(); else WindowDeactivated?.Invoke(); };
        // NOTIVELO_SOURCE=sample: the fake data of the reference captures, no sign-in (offline screenshots). Default: the Rust core.
        // NOTIVELO_SOURCE=offline: the UI tests' mode: sample data plus a page of editable boxes over local documents, no server.
        var sourceMode = Environment.GetEnvironmentVariable("NOTIVELO_SOURCE");
        var offline = string.Equals(sourceMode, "offline", StringComparison.OrdinalIgnoreCase);
        if (string.Equals(sourceMode, "bdd", StringComparison.OrdinalIgnoreCase))
        {
            // NOTIVELO_SOURCE=bdd (unpackaged test builds only): the shared BDD scenarios' sample data (docs/testing/bdd.md section 6); never the real account
            ShowShell(Data.BddHooks.Fixtures is { } fixtures ? SampleNotesSource.ForBdd(fixtures) : new SampleNotesSource(true), null, null);
        }
        else if (offline || string.Equals(sourceMode, "sample", StringComparison.OrdinalIgnoreCase))
        {
            ShowShell(new SampleNotesSource(offline), null, null);
        }
        else if (string.Equals(sourceMode, "signup", StringComparison.OrdinalIgnoreCase))
        {
            // NOTIVELO_SOURCE=signup: the sign-in, sign-up and check-email screens with no server (UI tests, look screenshots); sign-up succeeds with nothing sent.
            _session = new AppSession(preview: true);
            _session.Changed += ShowPhase;
            ShowPhase();
        }
        else
        {
            _session = new AppSession();
            Data.ErrorReporter.Install(_session);
            _session.Changed += ShowPhase;
            _session.InviteReady += FollowInvite;
            ShowPhase();
            _session.Restore();
        }

        var hwnd = WindowNative.GetWindowHandle(this);
        Controls.BoxTextView.WindowHandle = hwnd;
        Controls.DevShot.Arm(hwnd);
        var scale = GetDpiForWindow(hwnd) / 96.0;
        AppWindow.ResizeClient(new global::Windows.Graphics.SizeInt32((int)(1180 * scale), (int)(820 * scale)));
        ApplyTitleBar(false);
        SetWindowIcon();
        _subclass = (h, msg, w, l, id, data) =>
        {
            if (msg == App.ShowMessage) { ShowMain(); return IntPtr.Zero; }
            if (msg == 0x004A && App.LinkFromCopyData(l) is { } link) { OpenLink(link); return (IntPtr)1; }   // WM_COPYDATA: a second launch passes the link it was given
            if (msg == 0x004A && App.ShareFromCopyData(l) is { } shared) { OfferShare(shared); return (IntPtr)1; }   // ... or the item the Share target gave it
            if (msg == 0x0016 && w != IntPtr.Zero) { _quitting = true; Cleanup(); }   // WM_ENDSESSION: the OS is shutting down or the user signs out; never hold that up in the tray
            if (msg == 0x0312 && _hotkeys?.Owns((int)w) == true) { ToggleQuickCapture(); return IntPtr.Zero; }   // WM_HOTKEY
            if (Notivelo.Windows.Text.LockIdleRules.LocksPages(msg, (long)w)) _shellSource?.LockForAbsence();   // the PC locks or sleeps: locked pages lock again
            if (_tray?.HandleMessage(msg, w, l) == true) return IntPtr.Zero;
            if (msg == 0x0024) // WM_GETMINMAXINFO: ptMinTrackSize is at offset 24
            {
                var s = GetDpiForWindow(h) / 96.0;
                Marshal.WriteInt32(l, 24, (int)(MinWidthDip * s));
                Marshal.WriteInt32(l, 28, (int)(MinHeightDip * s));
            }
            return DefSubclassProc(h, msg, w, l);
        };
        SetWindowSubclass(hwnd, _subclass, 1, 0);
        try { WTSRegisterSessionNotification(hwnd, 0); } catch (Exception) { }   // WM_WTSSESSION_CHANGE for this session (lock, disconnect)
        // Only the person's own keys, clicks and wheel keep unlocked pages unlocked (handled events too: a text box swallows its keys)
        Host.AddHandler(UIElement.KeyDownEvent, new Microsoft.UI.Xaml.Input.KeyEventHandler((_, _) => _shellSource?.NoteActivity()), true);
        Host.AddHandler(UIElement.PointerPressedEvent, new Microsoft.UI.Xaml.Input.PointerEventHandler((_, _) => _shellSource?.NoteActivity()), true);
        Host.AddHandler(UIElement.PointerWheelChangedEvent, new Microsoft.UI.Xaml.Input.PointerEventHandler((_, _) => _shellSource?.NoteActivity()), true);
        App.Instance.Mark(hwnd);   // from here on a second launch can hand over to this window
        StartTray(hwnd);
    }

    /// <summary>The window came to the front (the shell asks the server for new notifications).</summary>
    public static event Action? WindowActivated;
    /// <summary>The window lost the front (Catch up's return toast stamps "last in front" here).</summary>
    public static event Action? WindowDeactivated;
    /// <summary>The main window is the active window (the offline sync's timer runs only then).</summary>
    public static bool InFront { get; private set; } = true;

    private AppSession? _session;
    private SessionPhase? _shown;
    private bool _checkShown;
    private SignInView? _signIn;

    /// <summary>Sign-in screen while signed out or restoring, the check-email screen when the new account's address is not confirmed, the shell once signed in (a new shell per sign-in).</summary>
    private void ShowPhase()
    {
        var s = _session!;
        var signedIn = s.Phase == SessionPhase.SignedIn && s.Source is not null;
        if (s.NeedsEmailCheck)
        {
            if (_checkShown) return;
            _checkShown = true; _shown = SessionPhase.SignedIn;
            _shell = null; _shellSource = null;
            Host.Children.Clear();
            Host.Children.Add(new CheckEmailView(s));
            ApplyTheme(ThemeMode.Hybrid);
        }
        else if (signedIn)
        {
            if (_shown == SessionPhase.SignedIn && !_checkShown) return;
            _shown = SessionPhase.SignedIn; _checkShown = false;
            ShowShell(s.Source!, s.SignOut, s.Host);
        }
        else
        {
            if (_shown == SessionPhase.SignedOut) return; // the sign-in view follows the session by itself
            _checkShown = false;
            _shell = null; _shellSource = null;
            _shown = SessionPhase.SignedOut;
            _signIn = new SignInView(s);
            Host.Children.Clear();
            Host.Children.Add(_signIn);
            ApplyTheme(ThemeMode.Hybrid);
        }
    }

    private string? _pendingLink;
    private readonly List<Notivelo.Windows.Text.SharedItem> _pendingShares = new();

    /// <summary>Something shared into the app (Windows' Share target): the window comes forward and the shell asks "Add as task" / "Save as note"; before sign-in the item waits for the shell.</summary>
    public void OfferShare(Notivelo.Windows.Text.SharedItem item)
    {
        ShowMain();
        if (_shell is { IsLoaded: true } shell) shell.OfferShare(item);
        else if (_shell is { } early) early.Loaded += (_, _) => early.OfferShare(item);
        else _pendingShares.Add(item);
    }

    /// <summary>A link into the app (notivelo://..., from a protocol launch or a second launch): the window comes forward and the shell goes there; before sign-in it waits for the shell.</summary>
    public void OpenLink(string link)
    {
        ShowMain();
        // an invite link: kept by the session (across restarts) through sign-up and confirmation; the shell opens its workspace once joined
        if (Notivelo.Windows.Text.AppLinkRules.IsInvite(link)) { _session?.TakeInviteLink(link); return; }
        if (Notivelo.Windows.Text.Left12Rules.ParseLink(link) is not { } parsed) return;
        if (_shell is { IsLoaded: true } shell) shell.FollowLink(parsed);
        else if (_shell is { } early) early.Loaded += (_, _) => early.FollowLink(parsed);   // the shell is built but not on screen yet
        else _pendingLink = link;
    }

    private bool _followingInvite;

    /// <summary>A kept invite link, signed in and confirmed: the shell opens its workspace when it was joined (sign-up or verify-invite did it), else shows the Join dialog
    /// (InviteRules). Then the invite is forgotten.</summary>
    private async void FollowInvite()
    {
        if (_session is not { } s || s.Invite is not { } p || _followingInvite || _shell is not { IsLoaded: true } shell || s.User is not { EmailVerified: true }) return;
        _followingInvite = true;
        try { if (await shell.FollowInviteAsync(p, s.InviteStatusAsync)) s.ClearInvite(); }
        finally { _followingInvite = false; }
    }

    private void ShowShell(INotesSource source, Action? signOut, string? server)
    {
        var shell = new ShellView(source, signOut, server);
        _shell = shell; _shellSource = source;
        shell.Loaded += (_, _) => FollowInvite();
        if (_pendingLink is { } pending)
        {
            _pendingLink = null;
            if (Notivelo.Windows.Text.Left12Rules.ParseLink(pending) is { } parsed) shell.Loaded += (_, _) => shell.FollowLink(parsed);
        }
        if (_pendingShares.Count > 0)
        {
            var waiting = _pendingShares.ToList();
            _pendingShares.Clear();
            shell.Loaded += (_, _) => { foreach (var s in waiting) shell.OfferShare(s); };
        }
        // test and screenshot modes only: NOTIVELO_SHARE_TEXT (and _URL, _TITLE) acts as if another app had shared that
        if (Environment.GetEnvironmentVariable("NOTIVELO_SOURCE") is { Length: > 0 } && Environment.GetEnvironmentVariable("NOTIVELO_SHARE_TEXT") is { Length: > 0 } demo)
        {
            var seeded = Notivelo.Windows.Text.ShareRules.Normalise(demo, Environment.GetEnvironmentVariable("NOTIVELO_SHARE_URL"), Environment.GetEnvironmentVariable("NOTIVELO_SHARE_TITLE"));
            shell.Loaded += (_, _) => shell.OfferShare(seeded);
        }
        if (Enum.TryParse<ThemeMode>(Environment.GetEnvironmentVariable("NOTIVELO_THEME"), true, out var mode)) shell.SetTheme(mode, false);
        if (Enum.TryParse<AppRoute>(Environment.GetEnvironmentVariable("NOTIVELO_ROUTE"), true, out var route)) shell.Navigate(route);
        Host.Children.Clear();
        Host.Children.Add(shell);
        if (Data.BddHooks.On) Host.Children.Add(BddReadout.Create());   // the hidden bdd-page-state element (BDD mode only)
    }

    /// <summary>The title bar's colours follow the theme of the chrome (Light is light; Hybrid, Dark and the sign-in screens are dark), as the Mac app's window does.</summary>
    public void ApplyTitleBar(bool lightChrome)
    {
        if (!AppWindowTitleBar.IsCustomizationSupported()) return;
        global::Windows.UI.Color C(uint v) => global::Windows.UI.Color.FromArgb(255, (byte)(v >> 16), (byte)(v >> 8), (byte)v);
        var t = Notivelo.Windows.Text.Left9Rules.TitleBar(lightChrome);
        var tb = AppWindow.TitleBar;
        tb.BackgroundColor = C(t.Back); tb.InactiveBackgroundColor = C(t.Back); tb.ForegroundColor = C(t.Fore); tb.InactiveForegroundColor = C(t.ForeInactive);
        tb.ButtonBackgroundColor = C(t.Back); tb.ButtonInactiveBackgroundColor = C(t.Back); tb.ButtonForegroundColor = C(t.Fore); tb.ButtonInactiveForegroundColor = C(t.ForeInactive);
        tb.ButtonHoverBackgroundColor = C(t.Hover); tb.ButtonHoverForegroundColor = C(t.Fore); tb.ButtonPressedBackgroundColor = C(t.Pressed); tb.ButtonPressedForegroundColor = C(t.Fore);
    }

    /// <summary>The title bar's app icon. A WinUI window gets none by itself, and in the MSIX the package's tile logos do not reach the title bar, so the window is given
    /// Assets\Notivelo.ico (also the exe's icon) by its full path in the install folder.</summary>
    private void SetWindowIcon()
    {
        try
        {
            var ico = Path.Combine(AppContext.BaseDirectory, "Assets", "Notivelo.ico");
            if (File.Exists(ico)) { AppWindow.SetIcon(ico); return; }
            // a build run from bin without its Assets: the exe's own icon (ApplicationIcon, resource 32512)
            var h = LoadIcon(GetModuleHandle(null), (IntPtr)32512);
            if (h != IntPtr.Zero) AppWindow.SetIcon(Win32Interop.GetIconIdFromIcon(h));
        }
        catch (Exception) { }
    }

    /// <summary>The sign-in screen follows the theme: Hybrid and Dark use the dark palette (as the reference does), Light the light one.</summary>
    private void ApplyTheme(ThemeMode mode)
    {
        Host.RequestedTheme = mode == ThemeMode.Light ? ElementTheme.Light : ElementTheme.Dark;
        ApplyTitleBar(mode == ThemeMode.Light);
    }

    // ---- tray icon, close to tray and global quick capture (Tauri's tray.rs, quick.rs, lib.rs) ----

    private ShellView? _shell;
    private INotesSource? _shellSource;
    private TrayIcon? _tray;
    private HotkeyService? _hotkeys;
    private QuickCaptureWindow? _quick;
    private bool _quitting;

    /// <summary>Why the quick-capture shortcut is off (another app has it), or null; the shell says so once.</summary>
    public static string? HotkeyProblem { get; private set; }

    /// <summary>What the tray shows, for the shell to repeat in its test readout and to set the tooltip from: the count of tasks due today.</summary>
    public static void SetTodayCount(int count) => Instance?._tray?.SetTooltip(TrayRules.Tooltip(TrayRules.AppName, count));

    private void StartTray(IntPtr hwnd)
    {
        try
        {
            _quick = new QuickCaptureWindow(() => _shellSource, ShowMain, id => { ShowMain(); _shell?.OpenPageById(id); });
            _hotkeys = new HotkeyService(new Win32Hotkeys(hwnd));
            _hotkeys.Register();
            HotkeyProblem = _hotkeys.Problem;   // another app may own the shortcut: the tray item and the in-app Ctrl+Alt+N still work
            _tray = new TrayIcon(hwnd, TrayRules.AppName, HotkeyService.QuickCapture);
            _tray.Activated += ShowMain;
            _tray.Command += RunTrayCommand;
            _tray.Install();
        }
        catch (Exception e)
        {
            try { File.AppendAllText(Path.Combine(Path.GetTempPath(), "notivelo-tray.log"), e + "\n"); } catch { }
        }
        // closing hides the window while the tray icon is there to bring it back (lib.rs); Quit from the tray menu really quits
        AppWindow.Closing += (_, e) =>
        {
            if (TrayRules.HideOnClose(_quitting, _tray?.Installed == true)) { e.Cancel = true; _shellSource?.LockForAbsence(); AppWindow.Hide(); return; }   // out of sight in the tray: locked pages lock (the Mac's Hide)
            Cleanup();
            _quick?.Quit();   // its hidden window would keep the process alive
        };
    }

    /// <summary>Bring the main window back (tray click, tray menu, a second launch): restored if it was minimised, shown if it was hidden, in front.</summary>
    public void ShowMain()
    {
        var hwnd = WindowNative.GetWindowHandle(this);
        if (AppWindow.Presenter is OverlappedPresenter { State: OverlappedPresenterState.Minimized } p) p.Restore();
        AppWindow.Show();
        Activate();
        SetForegroundWindow(hwnd);
    }

    /// <summary>Ctrl+Alt+N (global, or inside the app) and the tray's Quick Capture.</summary>
    public void ToggleQuickCapture() => _quick?.Toggle();

    /// <summary>F11: full screen and back (the desktop app's "Toggle full screen").</summary>
    public void ToggleFullScreen() =>
        AppWindow.SetPresenter(AppWindow.Presenter.Kind == AppWindowPresenterKind.FullScreen ? AppWindowPresenterKind.Overlapped : AppWindowPresenterKind.FullScreen);

    private void RunTrayCommand(TrayCommand c)
    {
        switch (c)
        {
            case TrayCommand.QuickCapture: ToggleQuickCapture(); return;
            case TrayCommand.Quit: Quit(); return;
        }
        if (TrayRules.ShowsMain(c)) ShowMain();
        if (TrayRules.KeyOf(c) is var k and not ShellKey.None) _shell?.RunShellKeyPublic(k);
    }

    /// <summary>Quit for real (tray menu): remove the icon, free the shortcut, close the windows and exit.</summary>
    public void Quit()
    {
        _quitting = true;
        Cleanup();
        _quick?.Quit();
        try { Close(); } catch (Exception) { }
        Application.Current.Exit();
    }

    private void Cleanup()
    {
        try { App.Instance.MarkLeaving(WindowNative.GetWindowHandle(this)); } catch (Exception) { }
        try { _hotkeys?.Unregister(); } catch (Exception) { }
        try { _tray?.Dispose(); } catch (Exception) { }
        try { TextPdf.DeleteTemp(); } catch (Exception) { }   // the print job's temp HTML
    }

    private readonly SubclassProc _subclass;
    private delegate IntPtr SubclassProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam, nuint id, nuint data);
    [DllImport("comctl32.dll")] private static extern bool SetWindowSubclass(IntPtr hWnd, SubclassProc proc, nuint id, nuint data);
    [DllImport("comctl32.dll")] private static extern IntPtr DefSubclassProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern IntPtr LoadIcon(IntPtr hInstance, IntPtr name);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr GetModuleHandle(string? name);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("wtsapi32.dll")] private static extern bool WTSRegisterSessionNotification(IntPtr hWnd, uint flags);
}
