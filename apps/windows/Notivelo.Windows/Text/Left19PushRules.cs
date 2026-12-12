namespace Notivelo.Windows.Text;

/// <summary>left19: WNS channel registration at launch can fail (no network, WNS busy); it is tried again a few times, further apart each time, and then left for the next launch.</summary>
internal static class PushRetryRules
{
    /// <summary>Waits before attempt 2, 3, ... (the first attempt is at once): 30 s, 2 min, 10 min, 30 min.</summary>
    public static readonly TimeSpan[] Delays = { TimeSpan.FromSeconds(30), TimeSpan.FromMinutes(2), TimeSpan.FromMinutes(10), TimeSpan.FromMinutes(30) };

    /// <summary>The wait before the next attempt after <paramref name="failures"/> failed ones, or null when it is time to give up. Never retries without configuration.</summary>
    public static TimeSpan? NextDelay(int failures, bool configured) => configured && failures >= 1 && failures <= Delays.Length ? Delays[failures - 1] : null;
}
