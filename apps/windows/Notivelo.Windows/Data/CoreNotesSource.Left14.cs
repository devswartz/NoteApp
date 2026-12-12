using Notivelo.Windows.Text;
using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

// left14 over the core (apple-left11): quiet hours per workspace, the private calendar feed, the test notification, and the locked-notes password reset by an emailed code.
internal sealed partial class CoreNotesSource
{
    public async Task<AccountResult<IReadOnlyList<QuietWindow>>> LoadQuietHours() =>
        await Account<IReadOnlyList<QuietWindow>>(c => c.QuietHours().Select(q => new QuietWindow(q.WorkspaceId, q.Start, q.End)).ToList());

    public async Task<AccountResult<QuietWindow>> SetQuietHours(string workspaceId, string start, string end) =>
        await Account(c => { var q = c.SetQuietHours(workspaceId, start, end); return new QuietWindow(q.WorkspaceId, q.Start, q.End); });

    public async Task<AccountResult<bool>> ClearQuietHours(string workspaceId) => await Account(c => { c.ClearQuietHours(workspaceId); return true; });

    public async Task<AccountResult<bool>> LoadCalendarFeed() => await Account(c => c.CalendarFeedEnabled());

    public async Task<AccountResult<string>> ResetCalendarFeed() => await Account(c => c.ResetCalendarFeed());

    public async Task<AccountResult<bool>> DisableCalendarFeed() => await Account(c => { c.DisableCalendarFeed(); return true; });

    public async Task<AccountResult<uint>> SendTestNotification() => await Account(c => c.SendTestNotification().Sent);

    public Task<string?> StartLockedReset(string accountPassword) => Lock(c => { c.StartLockedNotesReset(accountPassword); return null; });

    public Task<string?> FinishLockedReset(string code, string newPassword) => Lock(c => { c.FinishLockedNotesReset(LockResetRules.Clean(code), newPassword); return null; });
}
