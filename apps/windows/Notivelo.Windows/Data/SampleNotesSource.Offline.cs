namespace Notivelo.Windows.Data;

// M7 on the sample data (the UI tests): with NOTIVELO_FORCE_OFFLINE=1 every change counts as queued (the offline pill and the save status's
// tooltip say how many); "Sync now" answers what the real app would say and is logged (NOTIVELO_OFFLINE_LOG) as "sync now" / "sync everything".
public sealed partial class SampleNotesSource
{
    private int _queued;

    public int PendingChanges => _forcedOffline ? _queued : 0;

    public System.Threading.Tasks.Task<string?> SyncNow(bool everything)
    {
        Log(everything ? "sync everything" : "sync now");
        return System.Threading.Tasks.Task.FromResult<string?>(OfflineRules.SyncResult(_forcedOffline, PendingChanges, null));
    }
}
