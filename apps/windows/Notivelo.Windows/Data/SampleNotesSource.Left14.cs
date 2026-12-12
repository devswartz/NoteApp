using Notivelo.Windows.Text;
using Tsk = System.Threading.Tasks.Task;

namespace Notivelo.Windows.Data;

// left14 on the sample data (in memory, so the UI tests can drive it without a server): quiet hours, the calendar feed, the test notification and the locked-notes reset.
public sealed partial class SampleNotesSource
{
    private IReadOnlyList<QuietWindow> _quiet = Array.Empty<QuietWindow>();
    private bool _feedOn;
    private int _feedMade;
    /// <summary>The emailed code the sample "sends".</summary>
    internal const string SampleResetCode = "123456";
    private bool _resetAsked;

    public Task<AccountResult<IReadOnlyList<QuietWindow>>> LoadQuietHours() => Tsk.FromResult(new AccountResult<IReadOnlyList<QuietWindow>>(_quiet));

    public Task<AccountResult<QuietWindow>> SetQuietHours(string workspaceId, string start, string end)
    {
        var w = new QuietWindow(workspaceId, start, end);
        _quiet = NotificationExtrasRules.With(_quiet, w);
        Log($"quiet {workspaceId} {start}-{end}");
        return Tsk.FromResult(new AccountResult<QuietWindow>(w));
    }

    public Task<AccountResult<bool>> ClearQuietHours(string workspaceId)
    {
        _quiet = NotificationExtrasRules.Without(_quiet, workspaceId);
        Log("quiet off " + workspaceId);
        return Tsk.FromResult(new AccountResult<bool>(true));
    }

    public Task<AccountResult<bool>> LoadCalendarFeed() => Tsk.FromResult(new AccountResult<bool>(_feedOn));

    public Task<AccountResult<string>> ResetCalendarFeed()
    {
        _feedOn = true; _feedMade++;
        Log("feed reset " + _feedMade);
        return Tsk.FromResult(new AccountResult<string>($"https://app.notiveloapp.com/api/calendar/sample-{_feedMade}.ics"));
    }

    public Task<AccountResult<bool>> DisableCalendarFeed() { _feedOn = false; Log("feed off"); return Tsk.FromResult(new AccountResult<bool>(true)); }

    public Task<AccountResult<uint>> SendTestNotification() { Log("test notification"); return Tsk.FromResult(new AccountResult<uint>(1u)); }

    public Task<string?> StartLockedReset(string accountPassword)
    {
        if (accountPassword == "wrong") return Tsk.FromResult<string?>("Incorrect account password");
        _resetAsked = true;
        Log("locked reset start");
        return Tsk.FromResult<string?>(null);
    }

    public Task<string?> FinishLockedReset(string code, string newPassword)
    {
        if (!_resetAsked || LockResetRules.Clean(code) != SampleResetCode) return Tsk.FromResult<string?>("That code is wrong or has expired.");
        _resetAsked = false;
        _lockPassword = newPassword; _unlocked = false;
        Log("locked reset done");
        Raise();
        return Tsk.FromResult<string?>(null);
    }
}
