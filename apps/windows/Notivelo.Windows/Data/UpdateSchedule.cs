namespace Notivelo.Windows.Data;

/// <summary>When a running app asks the feed for a newer version and when it may show the question, with no WinUI and no clock of its own (the unit tests compile this file).
/// The app can stay in the tray for weeks, so it asks again every few hours and after the PC wakes up. A version is offered at most once per day and run, and only at a moment that doesn't
/// interrupt typing. Nothing here installs anything: only the button in the question does. One instance per run of the app, used on the UI thread.</summary>
internal sealed class UpdateSchedule
{
    /// <summary>How often the shell calls <see cref="CheckDue"/>.</summary>
    public static readonly TimeSpan TickEvery = TimeSpan.FromSeconds(30);
    /// <summary>After the start, so the check doesn't compete with sign-in and the first sync.</summary>
    public static readonly TimeSpan FirstDelay = TimeSpan.FromSeconds(25);
    public static readonly TimeSpan Every = TimeSpan.FromHours(4);
    /// <summary>After a check that didn't reach the feed (offline), and at least this long between any two checks.</summary>
    public static readonly TimeSpan RetryAfter = TimeSpan.FromMinutes(15);
    /// <summary>Ticks this far apart mean the PC slept.</summary>
    public static readonly TimeSpan SleepGap = TimeSpan.FromMinutes(5);
    /// <summary>After waking up: time for the network to come back.</summary>
    public static readonly TimeSpan WakeDelay = TimeSpan.FromMinutes(1);
    /// <summary>No key, click or pen for this long in the window counts as "not typing".</summary>
    public static readonly TimeSpan Idle = TimeSpan.FromSeconds(30);
    /// <summary>Coming back to the window after this long is a good moment too: nothing is being typed yet.</summary>
    public static readonly TimeSpan Away = TimeSpan.FromMinutes(1);

    private DateTime _next, _lastTick;
    private DateTime? _lastCheck;
    private bool _checking;
    private UpdateOffer? _offer;
    private (string Version, DateTime Day)? _asked;

    public UpdateSchedule(DateTime utcNow) { _next = utcNow + FirstDelay; _lastTick = utcNow; }

    /// <summary>Whether to ask the feed now. True starts a check: report its result to <see cref="Checked"/>.</summary>
    public bool CheckDue(DateTime utcNow)
    {
        var gap = utcNow - _lastTick;
        _lastTick = utcNow;
        if (gap >= SleepGap || gap < TimeSpan.Zero)   // woke up, or the clock was set back (a time far ahead would otherwise stop the checks)
        {
            var soon = utcNow + WakeDelay;
            if (_lastCheck is { } last && last <= utcNow && last + RetryAfter > soon) soon = last + RetryAfter;
            _next = soon;   // also when a check is overdue: right after waking up it would only fail
        }
        if (_checking || utcNow < _next) return false;
        _checking = true;
        return true;
    }

    /// <summary>A check ended. A failed one keeps the offer known so far and is tried again sooner.</summary>
    public void Checked(UpdateCheck result, DateTime utcNow)
    {
        _checking = false;
        _lastCheck = utcNow;
        _next = utcNow + (result.Reached ? Every : RetryAfter);
        if (result.Reached) _offer = result.Offer;
    }

    /// <summary>The offer to show now, or null. <paramref name="idle"/> is the time since the last input, <paramref name="away"/> how long the window was not in front when it has just come back (else zero).</summary>
    public UpdateOffer? ToAsk(DateTime localNow, bool inFront, bool dialogOpen, TimeSpan idle, TimeSpan away)
    {
        if (_offer is not { } offer || !inFront || dialogOpen) return null;
        if (idle < Idle && away < Away) return null;
        return _asked is { } a && a.Version == offer.Version && a.Day == localNow.Date ? null : offer;
    }

    /// <summary>The question was shown: not again for this version until the next day or start.</summary>
    public void Asked(UpdateOffer offer, DateTime localNow) => _asked = (offer.Version, localNow.Date);
}

/// <summary>What a check found: whether the feed answered, and the newer version it offers, if any.</summary>
internal readonly record struct UpdateCheck(bool Reached, UpdateOffer? Offer);
