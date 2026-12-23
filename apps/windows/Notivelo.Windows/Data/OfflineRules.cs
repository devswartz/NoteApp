namespace Notivelo.Windows.Data;

/// <summary>M7 local-first sync: the words and small decisions of the offline wiring (no WinUI, no core: the unit tests compile this file).
/// The core keeps the queue (tree changes, task changes, page edits); the app syncs on launch, on activation, when the network comes back,
/// every <see cref="SyncEvery"/> while the window is in front, and from the palette ("Sync now", "Refresh everything").</summary>
public static class OfflineRules
{
    /// <summary>How often the app asks the change feed while the window is in front (there is no push nudge yet; m7-uniffi.md says 30–60 s).</summary>
    public static readonly TimeSpan SyncEvery = TimeSpan.FromSeconds(45);

    /// <summary>A page made offline (a local id): the server doesn't know it yet, so it is not opened live until the sync gives it the server's id.</summary>
    public const string LocalPageText = "This page was made offline. You can write in it once it has synced.";
    /// <summary>Offline, a page never opened on this device: there is no stored copy to edit.</summary>
    public const string NotOnDeviceText = "This page isn't saved on this device yet, so it can't be opened offline.";
    public const string RemovedText = "This page was deleted on another device.";
    public const string ForgottenText = "This workspace is no longer available to you.";
    public const string SyncedText = "Synced.";

    /// <summary>"1 change" / "3 changes".</summary>
    public static string Changes(int n) => n == 1 ? "1 change" : $"{n} changes";

    /// <summary>The offline pill: the plain sentence, or how many changes wait for the connection.</summary>
    public static string PillText(int waiting) => waiting <= 0 ? ShellRules.OfflineText : $"Offline. {Changes(waiting)} waiting to sync.";

    /// <summary>The page bar's save status tooltip: what is still on this device only (null when nothing is).</summary>
    public static string? WaitingTip(bool offline, int waiting) =>
        waiting <= 0 ? null : offline ? $"{Changes(waiting)} kept on this device; they sync when you reconnect." : $"Sending {Changes(waiting)}…";

    /// <summary>The toast after "Sync now".</summary>
    public static string SyncResult(bool offline, int waiting, string? error) =>
        error is { Length: > 0 } ? error : offline ? PillText(waiting) : waiting > 0 ? $"Synced. {Changes(waiting)} still waiting." : SyncedText;

    /// <summary>The reason of one refusal ("kind id: reason" from the core), or the whole line when it has no reason.</summary>
    public static string ReasonOf(string refused)
    {
        var i = refused.IndexOf(": ", StringComparison.Ordinal);
        return i >= 0 && i + 2 < refused.Length ? refused[(i + 2)..].Trim() : refused.Trim();
    }

    /// <summary>The toast when the server refused changes made offline (the core keeps them on this device and reads the workspace again).</summary>
    public static string? RefusedNotice(IReadOnlyList<string> refused)
    {
        if (refused.Count == 0) return null;
        var reason = ReasonOf(refused[0]);
        var tail = reason.Length == 0 ? "" : (reason.EndsWith('.') ? " " + reason : " " + reason + ".");
        return refused.Count == 1 ? "A change made offline couldn't be saved." + tail : $"{refused.Count} changes made offline couldn't be saved." + tail;
    }

    /// <summary>The timer's sync is due: never synced, or <see cref="SyncEvery"/> since the last one (a sync on activation resets the clock).</summary>
    public static bool SyncDue(DateTime? last, DateTime now, bool inFront) => inFront && (last is null || now - last.Value >= SyncEvery - TimeSpan.FromSeconds(1));

    /// <summary>Where an id now points after the sync's remaps (local id → server id); the same id when it was not remapped.</summary>
    public static string? Remap(string? id, IReadOnlyDictionary<string, string> remaps) => id is not null && remaps.TryGetValue(id, out var to) ? to : id;
}
