using Notivelo.Windows.Data;
using Notivelo.Windows.Views;

namespace Notivelo.Windows;

/// <summary>left18: the new-version prompt and self-updater (PARITY 66, 258). Outside the Microsoft Store only: a short while after the shell shows, the desktop feed is asked once per launch;
/// a newer native installer opens one dialog that asks before the app restarts. "Later" keeps the app as it is until the next launch.</summary>
public sealed partial class ShellView
{
    private static bool _updateAsked;

    private void StartUpdateCheck()
    {
        if (_updateAsked || !UpdateService.Enabled) return;
        _updateAsked = true;
        _ = Task.Run(async () =>
        {
            await Task.Delay(TimeSpan.FromSeconds(25));
            var offer = await UpdateService.CheckAsync();
            if (offer is not null) DispatcherQueue.TryEnqueue(() => AskToUpdate(offer));
        });
    }

    private void AskToUpdate(UpdateOffer offer)
    {
        if (!IsLoaded) { _updateAsked = false; return; }   // the shell went away (sign-out): ask again with the next one
        Dialogs.Confirm(_overlay, $"Notivelo {offer.Version} is available",
            $"You have {UpdateService.CurrentVersion}. Notivelo will download the update, then close and restart to install it.",
            "Update and restart", false, async () =>
            {
                var err = await UpdateService.InstallAsync(offer);
                if (err is null) DispatcherQueue.TryEnqueue(() => MainWindow.Instance?.Quit());
                return err;
            });
    }
}
