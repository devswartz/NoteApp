using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

/// <summary>The one-time "Welcome to the new Notivelo" sheet (2.0; Apple: Shell/Welcome.swift): three bullets, What's new (the user guide) and
/// Get started, in the overlay dialog style of <see cref="FeedbackDialog"/>. When it shows: <see cref="WelcomeRules"/>. Every way out (Get started,
/// What's new, Esc, a click outside) marks it dismissed, so it never comes back on this device.</summary>
internal static class WelcomeDialog
{
    private static bool _shownThisRun;

    /// <summary>On the shell's first load: the sheet, if this device has not dismissed it yet.</summary>
    public static void Offer(ShellHost h)
    {
        if (!WelcomeRules.ShouldShow(Environment.GetEnvironmentVariable("NOTIVELO_SOURCE"), Environment.GetEnvironmentVariable("NOTIVELO_WELCOME"),
                AppSettings.WelcomeDismissed, _shownThisRun)) return;
        if (h.Overlay.IsOpen) return;   // never over another dialog; the next start offers it again
        _shownThisRun = true;
        Show(h);
    }

    public static void Show(ShellHost h)
    {
        var o = h.Overlay;
        Brush B(string k) => ThemeBrushes.Get(k, o);
        var panel = PageDialogs.Named("welcome-dialog", L10n.WelcomeTitle, 12);
        panel.Children.Add(Ui.Text(L10n.WelcomeTitle, 16, B("Text"), 650));

        var bullets = new StackPanel { Spacing = 12, Margin = new Thickness(0, 4, 0, 4) };
        bullets.Children.Add(Bullet("monitor", L10n.WelcomeNative, B));
        bullets.Children.Add(Bullet("cloud-off", L10n.WelcomeOffline, B));
        bullets.Children.Add(Bullet("user", L10n.WelcomeAccount, B));
        panel.Children.Add(bullets);

        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 6, 0, 0) };
        var whatsNew = Dialogs.Btn(o, L10n.WelcomeWhatsNew, false, id: "welcome-whats-new");
        var start = Dialogs.Btn(o, L10n.WelcomeStart, true, id: "welcome-start");
        row.Children.Add(whatsNew); row.Children.Add(start);
        panel.Children.Add(row);

        var layer = o.Show(Dialogs.Card(o, 440, panel), HorizontalAlignment.Center, VerticalAlignment.Top, new Thickness(0, 100, 0, 0),
            closed: () => AppSettings.WelcomeDismissed = true);
        start.Click += (_, _) => layer.Close();
        whatsNew.Click += async (_, _) =>
        {
            layer.Close();
            try { await global::Windows.System.Launcher.LaunchUriAsync(new Uri(WelcomeRules.WhatsNewUrl)); } catch { }
        };
        start.Loaded += (_, _) => start.Focus(FocusState.Programmatic);
    }

    private static Grid Bullet(string icon, string text, Func<string, Brush> B)
    {
        var g = new Grid { ColumnSpacing = 10 };
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        var badge = new Border
        {
            Width = 28, Height = 28, CornerRadius = new CornerRadius(7), Background = B("AccentSoft"), VerticalAlignment = VerticalAlignment.Top,
            Child = new Icon(icon, 16, B("Accent")) { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center },
        };
        g.Children.Add(badge);
        var t = PageDialogs.Wrap(Ui.Text(text, 14, B("Text"), lineHeight: 20));
        t.VerticalAlignment = VerticalAlignment.Center;
        AutomationProperties.SetName(t, text);
        Grid.SetColumn(t, 1);
        g.Children.Add(t);
        return g;
    }
}
