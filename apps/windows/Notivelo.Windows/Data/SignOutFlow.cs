namespace Notivelo.Windows.Data;

/// <summary>Signing out with changes the server doesn't have yet: they are sent first, and when some are still unsent the person is asked.
/// The core keeps those for this account and sends them when it signs in again. With nothing unsent, signing out is immediate.</summary>
/// <summary>What signing out would leave unsent: <paramref name="Count"/> changes; <paramref name="Locked"/> when some are edits on an unlocked
/// locked page, which this device can't keep (signing out loses them).</summary>
internal readonly record struct Unsent(int Count, bool Locked = false);

internal static class SignOutFlow
{
    /// <summary>How long signing out may wait for the changes to be sent (the web's limit).</summary>
    public const uint SyncMs = 8000;
    /// <summary>A sync quicker than this isn't worth a notice.</summary>
    public const int NoticeAfterMs = 300;

    private static bool _running;

    /// <summary><paramref name="prepare"/> sends what is waiting and answers what is still unsent (null: the session ended meanwhile);
    /// <paramref name="syncing"/> shows a notice until the task it is given ends; <paramref name="ask"/> asks "Sign out anyway?". A second click while it runs does nothing.</summary>
    public static async Task Run(Func<Task<Unsent?>> prepare, Action<Task> syncing, Action<Unsent> ask, Action signOut)
    {
        if (_running) return;
        _running = true;
        Unsent? left;
        try
        {
            var work = prepare();
            if (await Task.WhenAny(work, Task.Delay(NoticeAfterMs)) != work) syncing(work);
            left = await work;
        }
        finally { _running = false; }
        if (left is null) return;
        if (left.Value.Count > 0) ask(left.Value); else signOut();
    }
}
