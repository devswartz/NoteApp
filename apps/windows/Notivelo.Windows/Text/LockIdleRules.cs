namespace Notivelo.Windows.Text;

/// <summary>What the locked-pages watch does on a tick.</summary>
public enum LockIdleStep { Wait, KeepAlive, Lock }

/// <summary>
/// When unlocked locked pages lock again, as on the web (<c>src/lib/lockedNotes.ts</c>): the unlock is kept alive only by the
/// person's own activity (keys, clicks, the wheel), at most one keep-alive a minute, and after the idle time (5 minutes) with
/// none the pages lock. They also lock when the PC locks, sleeps, or the session is handed to someone else.
/// </summary>
public static class LockIdleRules
{
    public const long KeepAliveMs = 60_000;
    public const long DefaultIdleMs = 5 * 60_000;
    /// <summary>How often the watch looks (the web's 5 s timer).</summary>
    public const int TickMs = 5_000;

    /// <summary>All times in milliseconds on one clock. <paramref name="idleMs"/> is the server's idle time (0 or less: the default).</summary>
    public static LockIdleStep Next(long now, long lastActivity, long lastKeepAlive, long idleMs)
    {
        if (idleMs <= 0) idleMs = DefaultIdleMs;
        if (now - lastActivity >= idleMs) return LockIdleStep.Lock;
        if (lastActivity > lastKeepAlive && now - lastKeepAlive >= KeepAliveMs) return LockIdleStep.KeepAlive;
        return LockIdleStep.Wait;
    }

    public const uint WmPowerBroadcast = 0x0218, WmWtsSessionChange = 0x02B1;

    /// <summary>A window message that means "nobody is at this PC now": the PC goes to sleep (PBT_APMSUSPEND), the session is locked
    /// (WTS_SESSION_LOCK), or it leaves this screen (console or remote disconnect, sign-off).</summary>
    public static bool LocksPages(uint msg, long wParam) => msg switch
    {
        WmPowerBroadcast => wParam == 4,
        WmWtsSessionChange => wParam is 2 or 4 or 6 or 7,
        _ => false,
    };
}
