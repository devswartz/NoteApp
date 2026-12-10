using System.Globalization;

namespace Notivelo.Windows.Text;

// Settings > Admin stats (the core's is_server_admin / server_admin_stats): the XAML-free wording of the numbers. Unit tested in AdminStatsRulesTests.

/// <summary>How the Admin stats screen writes the server's numbers: counts with thousands separators, uptime as "3 d 4 h", sizes in MB, times in ms.</summary>
internal static class AdminStatsRules
{
    private static readonly CultureInfo Inv = CultureInfo.InvariantCulture;

    /// <summary>A count, e.g. "1,234".</summary>
    public static string Count(ulong n) => n.ToString("N0", Inv);

    /// <summary>The server's uptime: "3 d 4 h" from a day, "4 h 12 min" from an hour, else "12 min".</summary>
    public static string Uptime(ulong seconds)
    {
        var d = seconds / 86400;
        var h = seconds % 86400 / 3600;
        var m = seconds % 3600 / 60;
        if (d > 0) return d + " d " + h + " h";
        if (h > 0) return h + " h " + m + " min";
        return m + " min";
    }

    /// <summary>Bytes as MB (10^6 bytes) with one decimal, e.g. "12.3 MB".</summary>
    public static string Mb(ulong bytes) => (bytes / 1_000_000.0).ToString("N1", Inv) + " MB";

    /// <summary>A whole number of MB, e.g. "84 MB".</summary>
    public static string WholeMb(ulong mb) => Count(mb) + " MB";

    /// <summary>Process memory: "RSS 120 MB, heap 64 MB".</summary>
    public static string Memory(ulong rssMb, ulong heapMb) => "RSS " + WholeMb(rssMb) + ", heap " + WholeMb(heapMb);

    /// <summary>A time in ms with one decimal, e.g. "12.5 ms".</summary>
    public static string Ms(double ms) => ms.ToString("N1", Inv) + " ms";

    /// <summary>A whole time in ms, e.g. "40 ms".</summary>
    public static string Ms(ulong ms) => Count(ms) + " ms";

    /// <summary>Two counts on one line, e.g. "3 / 5" (event users / sockets).</summary>
    public static string Pair(ulong a, ulong b) => Count(a) + " / " + Count(b);

    /// <summary>Sync updates with their size: "1,234 (5.6 MB)".</summary>
    public static string Updates(ulong updates, ulong bytes) => Count(updates) + " (" + Mb(bytes) + ")";

    /// <summary>The request percentiles: "p50 12 ms, p95 40 ms, p99 120 ms".</summary>
    public static string Latency(ulong p50, ulong p95, ulong p99) => "p50 " + Ms(p50) + ", p95 " + Ms(p95) + ", p99 " + Ms(p99);

    /// <summary>The label of the latency row: how many requests the percentiles cover.</summary>
    public static string LatencyLabel(ulong samples) => samples == 1 ? "Latency (last request)" : "Latency (last " + Count(samples) + " requests)";

    /// <summary>The label of one status class row, e.g. "Answered 2xx".</summary>
    public static string StatusLabel(string status) => "Answered " + status;

    /// <summary>When the request counters started, in local time ("2 Dec 2026, 14:05"); the raw text when it isn't a date.</summary>
    public static string Since(string iso)
    {
        if (!DateTimeOffset.TryParse(iso, Inv, DateTimeStyles.AssumeUniversal, out var t)) return iso;
        return t.ToLocalTime().ToString("d MMM yyyy, HH:mm", CultureInfo.CurrentCulture);
    }
}
