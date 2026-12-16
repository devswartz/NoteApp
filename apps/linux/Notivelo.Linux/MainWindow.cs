using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Data;
#if NV_LINUX_SHELL
using Notivelo.Windows.Controls;
using Notivelo.Windows.Views;
#endif

namespace Notivelo.Windows;

/// <summary>The Linux main window: the same public surface as apps/windows/Notivelo.Windows/MainWindow.xaml.cs (the shared shell calls
/// Instance, InFront, WindowActivated/Deactivated, Quit, ToggleFullScreen, ApplyTitleBar, SetTodayCount, HotkeyProblem), the same source switch
/// (NOTIVELO_SOURCE=offline|sample|signup|bdd, else the Rust core) and the same ShowPhase/ShowShell flow. The Win32 parts (window subclass,
/// tray, global hotkey, title-bar colours, DPI) are Linux no-ops for now (tray: StatusNotifierItem later; hotkey: the GlobalShortcuts portal).</summary>
public sealed partial class MainWindow : Window
{
    private const double StartWidth = 1180, StartHeight = 820;

    public static MainWindow? Instance { get; private set; }
    public static event Action? WindowActivated;
    public static event Action? WindowDeactivated;
    public static bool InFront { get; private set; } = true;
    /// <summary>No global shortcut on Linux yet (the GlobalShortcuts portal is the plan); the in-app Ctrl+Alt+N still works.</summary>
    public static string? HotkeyProblem { get; private set; }

    private readonly Grid Host = new();

    public MainWindow()
    {
        Title = "Notivelo";
        Instance = this;
        Content = Host;
        Activated += (_, e) => { InFront = e.WindowActivationState != WindowActivationState.Deactivated; if (InFront) WindowActivated?.Invoke(); else WindowDeactivated?.Invoke(); };
        try { AppWindow.Resize(new global::Windows.Graphics.SizeInt32((int)StartWidth, (int)StartHeight)); } catch (Exception e) { Notivelo.Linux.LinuxLog.Write("WINDOW", "resize failed " + e.Message); }
        Start();
        Notivelo.Linux.Probe.Start(this);
    }

#if NV_LINUX_SHELL
    private AppSession? _session;
    private SessionPhase? _shown;
    private bool _checkShown;
    private SignInView? _signIn;
    private ShellView? _shell;
    private INotesSource? _shellSource;
    private string? _pendingLink;
    private readonly List<Notivelo.Windows.Text.SharedItem> _pendingShares = new();
    private bool _followingInvite;

    private void Start()
    {
        var sourceMode = Environment.GetEnvironmentVariable("NOTIVELO_SOURCE");
        var offline = string.Equals(sourceMode, "offline", StringComparison.OrdinalIgnoreCase);
        if (string.Equals(sourceMode, "bdd", StringComparison.OrdinalIgnoreCase))
            ShowShell(Data.BddHooks.Fixtures is { } fixtures ? SampleNotesSource.ForBdd(fixtures) : new SampleNotesSource(true), null, null);
        else if (offline || string.Equals(sourceMode, "sample", StringComparison.OrdinalIgnoreCase))
            ShowShell(new SampleNotesSource(offline), null, null);
        else if (string.Equals(sourceMode, "signup", StringComparison.OrdinalIgnoreCase))
        {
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
    }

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
            if (_shown == SessionPhase.SignedOut) return;
            _checkShown = false;
            _shell = null; _shellSource = null;
            _shown = SessionPhase.SignedOut;
            _signIn = new SignInView(s);
            Host.Children.Clear();
            Host.Children.Add(_signIn);
            ApplyTheme(ThemeMode.Hybrid);
        }
    }

    public void OfferShare(Notivelo.Windows.Text.SharedItem item)
    {
        ShowMain();
        if (_shell is { IsLoaded: true } shell) shell.OfferShare(item);
        else if (_shell is { } early) early.Loaded += (_, _) => early.OfferShare(item);
        else _pendingShares.Add(item);
    }

    public void OpenLink(string link)
    {
        ShowMain();
        if (Notivelo.Windows.Text.AppLinkRules.IsInvite(link)) { _session?.TakeInviteLink(link); return; }
        if (Notivelo.Windows.Text.Left12Rules.ParseLink(link) is not { } parsed) return;
        if (_shell is { IsLoaded: true } shell) shell.FollowLink(parsed);
        else if (_shell is { } early) early.Loaded += (_, _) => early.FollowLink(parsed);
        else _pendingLink = link;
    }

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
        if (Enum.TryParse<ThemeMode>(Environment.GetEnvironmentVariable("NOTIVELO_THEME"), true, out var mode)) shell.SetTheme(mode, false);
        if (Enum.TryParse<AppRoute>(Environment.GetEnvironmentVariable("NOTIVELO_ROUTE"), true, out var route)) shell.Navigate(route);
        Host.Children.Clear();
        Host.Children.Add(shell);
        if (Data.BddHooks.On) Host.Children.Add(BddReadout.Create());
    }

    private void ApplyTheme(ThemeMode mode)
    {
        Host.RequestedTheme = mode == ThemeMode.Light ? ElementTheme.Light : ElementTheme.Dark;
        ApplyTitleBar(mode == ThemeMode.Light);
    }

    /// <summary>Tray tooltip on Windows; no tray on Linux yet.</summary>
    public static void SetTodayCount(int count) { }

    public void ToggleQuickCapture() { }   // QuickCaptureWindow is Win32 (a second top-level window); Linux: later
#else
    // Until the seams land (rewrite/linux-uno-seams) the shell, sign-in and page views do not compile on Linux (SharedSources.props, NvPendingSeams):
    // the window shows a placeholder that proves the head, the theme dictionaries, the fonts and the Rust core load.
    private void Start()
    {
        string core;
        try { core = $"core {Notivelo.Native.NvCore.CoreVersion()}, page format {Notivelo.Native.NvCore.PageFormatVersion()}"; }
        catch (Exception e) { core = "core failed to load: " + e.GetBaseException().Message; }
        Notivelo.Linux.LinuxLog.Write("CORE", core);
        Notivelo.Linux.LinuxLog.Write("SHELL", "placeholder (the shell is not compiled on Linux until the seams land)");
        var panel = new StackPanel { Padding = new Thickness(32), Spacing = 12 };
        if (Application.Current.Resources.TryGetValue("BgSidebar", out var bg) && bg is Brush b) Host.Background = b;
        panel.Children.Add(new TextBlock { Text = "Notivelo for Linux", FontSize = 24, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold });
        panel.Children.Add(new TextBlock { Text = core, FontSize = 14 });
        panel.Children.Add(new TextBlock { Text = "Data folder: " + Notivelo.Linux.LinuxPaths.DataDir, FontSize = 14 });
        panel.Children.Add(new TextBlock { Text = "The shell arrives with the platform seams (rewrite/linux-uno-seams).", FontSize = 14 });
        Host.Children.Add(panel);
    }

    public void OfferShare(Notivelo.Windows.Text.SharedItem item) { }
    public void OpenLink(string link) { }
    public static void SetTodayCount(int count) { }
    public void ToggleQuickCapture() { }
#endif

    /// <summary>Server-side decoration colours: X11 window managers draw their own title bar; nothing to set.</summary>
    public void ApplyTitleBar(bool lightChrome) { }

    public void ShowMain() => Activate();

    private bool _fullScreen;

    public void ToggleFullScreen()
    {
        try
        {
            _fullScreen = !_fullScreen;
            AppWindow.SetPresenter(_fullScreen ? Microsoft.UI.Windowing.AppWindowPresenterKind.FullScreen : Microsoft.UI.Windowing.AppWindowPresenterKind.Overlapped);
        }
        catch (Exception e) { Notivelo.Linux.LinuxLog.Write("WINDOW", "full screen failed " + e.Message); }
    }

    public void Quit()
    {
        try { Close(); } catch (Exception) { }
        Application.Current.Exit();
    }
}
