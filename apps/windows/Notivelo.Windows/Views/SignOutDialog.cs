using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

/// <summary>"Sign out" in the account menu, Settings and the check-email screen (<see cref="SignOutFlow"/>): "Syncing your changes…" while it sends, then
/// "You have N unsynced changes" when some could not be sent (and that edits on a locked page will be lost, when some are).</summary>
internal static class SignOutDialog
{
    public static async void Start(OverlayHost overlay, Func<Task<Unsent?>> prepare, Action signOut)
    {
        Microsoft.UI.Xaml.Media.Brush B(string k) => ThemeBrushes.Get(k, overlay);
        try
        {
            await SignOutFlow.Run(prepare,
                work => overlay.Toast(L10n.SignOutSyncing, B("Text"), B("BgElevated"), B("Border"), until: work),
                left => Dialogs.Confirm(overlay, left.Count == 1 ? L10n.SignOutUnsyncedTitleOne : L10n.SignOutUnsyncedTitle(left.Count),
                    L10n.SignOutUnsyncedMessage + (left.Locked ? " " + L10n.SignOutUnsyncedLocked : ""), L10n.SignOutUnsyncedConfirm, danger: true,
                    () => { signOut(); return Task.FromResult<string?>(null); }),
                signOut);
        }
        catch (Exception e) { System.Diagnostics.Debug.WriteLine("sign out: " + e.Message); }
    }
}
