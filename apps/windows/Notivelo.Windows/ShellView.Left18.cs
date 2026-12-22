using System.Runtime.InteropServices;
using Microsoft.UI.Xaml;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Views;

namespace Notivelo.Windows;

/// <summary>left18: the new-version prompt and self-updater (PARITY 66, 258). Outside the Microsoft Store only: the desktop feed is asked shortly after the start, every few hours while the app runs
/// (it can stay in the tray for weeks) and after the PC wakes up. A newer native installer opens one dialog that asks before the app restarts; "Cancel" keeps the app as it is until the next day or
/// launch. When to check and when to ask: <see cref="UpdateSchedule"/>.</summary>
public sealed partial class ShellView
{
    private static UpdateSchedule? _updates;   // one per run: a new shell (sign-out and in) must not ask again
    private DispatcherTimer? _updateTimer;
    private DateTime? _behindSince;

    private void StartUpdateCheck()
    {
        if (_updateTimer is not null || !UpdateService.Enabled) return;
        _updates ??= new UpdateSchedule(DateTime.UtcNow);
        _updateTimer = new DispatcherTimer { Interval = UpdateSchedule.TickEvery };
        _updateTimer.Tick += (_, _) => { CheckForUpdate(); OfferUpdate(TimeSpan.Zero); };
        _updateTimer.Start();
        MainWindow.WindowActivated += UpdateWindowActivated;
        MainWindow.WindowDeactivated += UpdateWindowDeactivated;
        Unloaded += StopUpdateCheck;
    }

    private void StopUpdateCheck(object sender, RoutedEventArgs e)
    {
        Unloaded -= StopUpdateCheck;
        MainWindow.WindowActivated -= UpdateWindowActivated;
        MainWindow.WindowDeactivated -= UpdateWindowDeactivated;
        _updateTimer?.Stop();
        _updateTimer = null;
    }

    private void UpdateWindowDeactivated() => _behindSince ??= DateTime.UtcNow;

    private void UpdateWindowActivated()
    {
        var away = _behindSince is { } since ? DateTime.UtcNow - since : TimeSpan.Zero;
        _behindSince = null;
        DispatcherQueue.TryEnqueue(() => OfferUpdate(away));
    }

    private static async void CheckForUpdate()
    {
        if (_updates is not { } updates || !updates.CheckDue(DateTime.UtcNow)) return;
        updates.Checked(await Task.Run(UpdateService.CheckAsync), DateTime.UtcNow);   // CheckAsync never throws
    }

    private void OfferUpdate(TimeSpan away)
    {
        if (!IsLoaded || _updates?.ToAsk(DateTime.Now, MainWindow.InFront, _overlay.IsOpen, SinceLastInput(), away) is not { } offer) return;
        _updates.Asked(offer, DateTime.Now);
        OverlayHost.Layer? dialog = null;
        dialog = Dialogs.Confirm(_overlay, $"Notivelo {offer.Version} is available",
            $"You have {UpdateService.CurrentVersion}. Notivelo will download the update, then close and restart to install it.",
            "Update and restart", false, async () =>
            {
                var err = await UpdateService.InstallAsync(offer, () => dialog?.IsOpen == true);
                if (err is null) DispatcherQueue.TryEnqueue(() => MainWindow.Instance?.Quit());
                return err;
            }, focusCancel: true);
    }

    /// <summary>Time since the last key, click, touch or pen input on this PC.</summary>
    private static TimeSpan SinceLastInput()
    {
        var info = new LastInputInfo { Size = (uint)Marshal.SizeOf<LastInputInfo>() };
        return GetLastInputInfo(ref info) ? TimeSpan.FromMilliseconds(unchecked((uint)Environment.TickCount - info.Time)) : TimeSpan.Zero;
    }

    [StructLayout(LayoutKind.Sequential)] private struct LastInputInfo { public uint Size, Time; }
    [DllImport("user32.dll")] private static extern bool GetLastInputInfo(ref LastInputInfo info);
}
