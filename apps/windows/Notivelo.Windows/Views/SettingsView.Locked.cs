using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;

namespace Notivelo.Windows.Views;

// Settings > Security > Locked notes (the web's LockedNotesSettings): the locked-notes password (create, change), this device's status with Lock now, and the devices
// that unlock with biometrics (remove). Biometrics are left out, as on the web when a device has none: Windows Hello needs the app registered as a unlock device
// (Devon). Reset with the sign-in password and an emailed code is the "Forgot it?" row (left14).
internal sealed partial class SettingsView
{
    private FrameworkElement LockedNotesCard()
    {
        var body = new StackPanel { Spacing = 16, Padding = new Thickness(20) };
        var card = new Border { Background = B("BgElevated"), BorderBrush = B("Border"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(12), Child = body };
        void Fill()
        {
            var info = _source.LockState;
            body.Children.Clear();
            body.Children.Add(Ui.Text("Locked notes", 15, B("Text"), 700, lineHeight: 22));
            body.Children.Add(Ui.Text("Lock a page from its ⋯ menu. Only you can open a locked page, with a password separate from your sign-in password; it disappears for everyone else in the workspace, admins included, and from search, tasks and connected AI apps.",
                13, B("TextMuted"), lineHeight: 18).With(t => { t.Margin = new Thickness(0, -12, 0, 0); t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; }));

            var pwLine = PageToolRules.PasswordLine(info.HasPassword, info.LockedPages);
            var change = Dialogs.Btn(_h(), PageToolRules.PasswordButton(info.HasPassword), false, id: "settings-locked-password-button");
            change.Click += (_, _) => PageDialogs.Lock(Host!, info.HasPassword ? LockMode.ChangePassword : LockMode.SetPassword, null);
            body.Children.Add(RowOf("Locked-notes password", pwLine, "settings-locked-password", change));

            if (info.HasPassword)
            {
                Button? lockNow = null;
                if (info.Unlocked)
                {
                    lockNow = Dialogs.Btn(_h(), "Lock now", false, id: "settings-locked-lock-now");
                    lockNow.Click += async (_, _) =>
                    {
                        lockNow.IsEnabled = false;
                        var err = await _source.LockNow();
                        if (err is not null) lockNow.IsEnabled = true;
                        Host?.Toast(err ?? "Locked pages are locked", err is not null);
                    };
                }
                body.Children.Add(RowOf("Status on this device", PageToolRules.StatusLine(info.Unlocked), "settings-locked-status", lockNow));
                var reset = Dialogs.Btn(_h(), "Reset...", false, id: "settings-locked-reset");
                reset.Click += (_, _) => PageDialogs.LockReset(Host!);
                body.Children.Add(RowOf("Forgot it?", Notivelo.Windows.Text.LockResetRules.SettingsLine, "settings-locked-reset-line", reset));
            }
            if (info.Devices is { Count: > 0 } devices)
            {
                var list = new StackPanel { Spacing = 4 };
                foreach (var d in devices)
                {
                    var id = d.Id;
                    var rm = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 26, Padding = new Thickness(8, 0, 8, 0), Content = Ui.Text("Remove", 12.5, B("Accent"), 500) };
                    AutomationProperties.SetAutomationId(rm, "settings-locked-device-remove-" + id);
                    AutomationProperties.SetName(rm, "Remove " + d.Label);
                    rm.Click += async (_, _) => { rm.IsEnabled = false; var err = await _source.RemoveLockDevice(id); if (err is not null) { Host?.Toast(err, true); rm.IsEnabled = true; } };
                    var line = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
                    line.Children.Add(Ui.Text(d.Label + " ·", 12.5, B("TextMuted")).With(t => t.VerticalAlignment = VerticalAlignment.Center));
                    line.Children.Add(rm);
                    list.Children.Add(line);
                }
                body.Children.Add(RowOf("Devices that unlock with biometrics", null, "settings-locked-devices", null, list));
            }
        }
        EventHandler changed = (_, _) => DispatcherQueue.TryEnqueue(Fill);
        card.Loaded += (_, _) => _source.Changed += changed;
        card.Unloaded += (_, _) => _source.Changed -= changed;
        Fill();
        return card;
    }

    /// <summary>A setting row: title and a muted line on the left, an action on the right (the web's setting-row).</summary>
    private UIElement RowOf(string title, string? line, string id, UIElement? action, UIElement? extra = null)
    {
        var g = new Grid { ColumnSpacing = 16 };
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var text = new StackPanel { Spacing = 2 };
        text.Children.Add(Ui.Text(title, 14, B("Text"), 600));
        if (line is not null)
        {
            var l = Ui.Text(line, 12.5, B("TextMuted"), lineHeight: 18).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; });
            AutomationProperties.SetAutomationId(l, id);
            AutomationProperties.SetName(l, line);
            text.Children.Add(l);
        }
        if (extra is not null) text.Children.Add(extra);
        g.Children.Add(text);
        if (action is not null) { Grid.SetColumn((FrameworkElement)action, 1); ((FrameworkElement)action).VerticalAlignment = VerticalAlignment.Top; g.Children.Add(action); }
        return g;
    }
}
