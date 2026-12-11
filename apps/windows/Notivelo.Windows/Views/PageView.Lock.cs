using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

// The locked page's screen (the web's LockedNotes unlock card, Apple's UnlockPrompt; Mac audit 38): the page's title, the web's sentence, the password, the tries left
// or the pause after too many wrong ones, the note that unlocking opens every locked page, and "Forgot the password?" (Settings › Security, where the reset is).
internal sealed partial class PageView
{
    /// <summary>The locked page's screen. The source reopens the page once it is unlocked.</summary>
    private FrameworkElement UnlockPrompt(NotePage page)
    {
        var col = new StackPanel { Spacing = 8, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, Width = 340 };
        col.Children.Add(new Icon("lock", 28, B("TextMuted")) { HorizontalAlignment = HorizontalAlignment.Center });
        col.Children.Add(Ui.Text(page.Title.Length == 0 ? "Untitled" : page.Title, 22, B("Text"), 700).With(t => { t.HorizontalAlignment = HorizontalAlignment.Center; t.TextAlignment = TextAlignment.Center; t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; }));
        col.Children.Add(LockText(L10n.LockIntro, 14, B("TextMuted")));
        var pw = new PasswordBox { PlaceholderText = L10n.LockPassword, Width = 280, HorizontalAlignment = HorizontalAlignment.Center, Height = 36, FontSize = 14, Padding = new Thickness(10, 7, 10, 7), CornerRadius = new CornerRadius(8), Margin = new Thickness(0, 8, 0, 0) };
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(pw, "unlock-password");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(pw, L10n.LockPassword);
        col.Children.Add(pw);
        var err = LockText("", 12.5, B("Danger")).With(t => t.Visibility = Visibility.Collapsed);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(err, "unlock-error");
        col.Children.Add(err);
        // the tries left (amber), or the pause (red) with the time it ends
        var attempts = LockText("", 12.5, B("Warn")).With(t => t.Visibility = Visibility.Collapsed);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(attempts, "unlock-attempts");
        col.Children.Add(attempts);
        var ok = new Button { Style = Ui.Style("SolidButtonStyle"), Height = 32, Padding = new Thickness(18, 0, 18, 0), CornerRadius = new CornerRadius(8), HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 4, 0, 0), Background = B("AccentSolid"), Content = Ui.Text(L10n.LockUnlock, 14, B("TextOnAccent"), 600) };
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(ok, "unlock-ok");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(ok, L10n.LockUnlock);
        col.Children.Add(ok);
        col.Children.Add(LockText(L10n.LockNote, 12.5, B("TextMuted")).With(t => t.Margin = new Thickness(0, 8, 0, 0)));
        var forgot = new HyperlinkButton { Content = L10n.LockForgot, FontSize = 12.5, Padding = new Thickness(2, 0, 2, 0), HorizontalAlignment = HorizontalAlignment.Center, Foreground = B("Accent") };
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(forgot, "unlock-forgot");
        forgot.Click += (_, _) => Host?.OpenSettingsAt("password");
        col.Children.Add(forgot);

        var busy = false;
        void Status()
        {
            var info = _source.LockState;
            var now = DateTimeOffset.Now;
            var paused = PageToolRules.PausedUntil(info, now);
            var left = PageToolRules.TriesLeftShown(info, now);
            attempts.Text = paused is { } until ? L10n.LockPaused(until.ToLocalTime().ToString("t", System.Globalization.CultureInfo.CurrentCulture))
                : left is { } n ? (n == 1 ? L10n.LockTriesLeftOne : L10n.LockTriesLeft(n)) : "";
            attempts.Foreground = paused is null ? B("Warn") : B("Danger");
            attempts.Visibility = attempts.Text.Length == 0 ? Visibility.Collapsed : Visibility.Visible;
            pw.IsEnabled = paused is null;   // not on HasPassword: an unknown status (offline) must still let the password be typed
            ok.IsEnabled = paused is null && !busy;
        }
        async void Go()
        {
            if (busy || pw.Password.Length == 0 || PageToolRules.PausedUntil(_source.LockState, DateTimeOffset.Now) is not null) return;
            busy = true; ok.IsEnabled = false; err.Visibility = Visibility.Collapsed;
            var e = await _source.UnlockLocked(pw.Password);
            busy = false;
            if (e is not null) { pw.Password = ""; err.Text = e; err.Visibility = Visibility.Visible; }
            Status();
        }
        ok.Click += (_, _) => Go();
        pw.KeyDown += (_, e) => { if (e.Key == global::Windows.System.VirtualKey.Enter) { e.Handled = true; Go(); } };
        pw.Loaded += (_, _) => pw.Focus(FocusState.Programmatic);
        // the pause ends on its own: look again every 15 seconds while the screen is up
        var timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(15) };
        timer.Tick += (_, _) => Status();
        col.Loaded += (_, _) => { Status(); timer.Start(); };
        col.Unloaded += (_, _) => timer.Stop();
        Status();
        var wrap = new StackPanel { VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Stretch, Children = { col } };
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(wrap, "locked-page");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(wrap, "Locked page");
        return wrap;
    }

    private static TextBlock LockText(string text, double size, Microsoft.UI.Xaml.Media.Brush fg) =>
        Ui.Text(text, size, fg).With(t => { t.HorizontalAlignment = HorizontalAlignment.Center; t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; t.TextAlignment = TextAlignment.Center; });
}
