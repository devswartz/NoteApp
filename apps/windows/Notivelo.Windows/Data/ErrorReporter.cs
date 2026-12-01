using Notivelo.Windows.Text;
using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

/// <summary>Send error reports the way the web does (src/lib/errorReporting.ts): an exception that is caught by one of the unhandled-exception hooks goes to the server's
/// <c>POST /client-errors</c> through the core's <c>ReportClientError</c>, which only logs it. Best effort and silent: throttled, never from the sample or preview, kept in memory (five at most)
/// until someone is signed in, no retries, and nothing in here throws or reports itself. The send is asynchronous, so a crash that ends the process at once may not get its report out.</summary>
internal static class ErrorReporter
{
    private static AppSession? _session;
    private static readonly ErrorReportRules.Throttle Gate = new();
    private static readonly List<(string Kind, string Message, string? Stack)> Pending = new();
    private static int _busy;
    private static bool _installed;
    private static int _sent;
    /// <summary>Reports sent, for the tests.</summary>
    internal static int Sent => Volatile.Read(ref _sent);

    /// <summary>Hook the .NET-level unhandled exception events (the XAML one is passed in by the App) and send for this session once it is signed in.</summary>
    public static void Install(AppSession? session)
    {
        _session = session;
        if (session is not null) session.Changed += () => Flush();
        if (_installed) return;
        _installed = true;
        try
        {
            AppDomain.CurrentDomain.UnhandledException += (_, e) => { if (e.ExceptionObject is Exception ex) Report("error", ex); };
            TaskScheduler.UnobservedTaskException += (_, e) => Report("unhandledrejection", e.Exception);
        }
        catch (Exception) { }
    }

    /// <summary>Report a caught exception: <paramref name="kind"/> is "error" or "unhandledrejection".</summary>
    public static void Report(string kind, Exception e)
    {
        if (Interlocked.Exchange(ref _busy, 1) == 1) return;   // an error raised while reporting is dropped, never reported
        try
        {
            var (message, stack) = ErrorReportRules.Describe(e is AggregateException a && a.InnerExceptions.Count == 1 ? a.InnerException! : e, Environment.GetFolderPath(Environment.SpecialFolder.UserProfile));
            if (ErrorReportRules.Ignore(message, e)) return;
            bool allowed;
            lock (Gate) allowed = Gate.Allow(message, stack);
            if (!allowed) return;
            lock (Pending)
            {
                Pending.Add((kind, message, stack));
                while (Pending.Count > ErrorReportRules.MaxPending) Pending.RemoveAt(0);
            }
            Flush();
        }
        catch (Exception) { /* the reporter must never throw */ }
        finally { Volatile.Write(ref _busy, 0); }
    }

    private static void Flush()
    {
        try
        {
            if (_session is not { Phase: SessionPhase.SignedIn, Preview: false } s) return;
            (string Kind, string Message, string? Stack)[] list;
            lock (Pending) { list = Pending.ToArray(); Pending.Clear(); }
            if (list.Length == 0) return;
            var version = typeof(ErrorReporter).Assembly.GetName().Version?.ToString(3);
            foreach (var r in list)
            {
                var report = r;
                _ = Task.Run(async () =>
                {
                    try { await s.CallAsync(c => { c.ReportClientError(report.Kind, report.Message, report.Stack, "windows", version, "Notivelo native Windows"); return true; }); Interlocked.Increment(ref _sent); }
                    catch (Exception) { /* offline or signed out: dropped, as the web does */ }
                });
            }
        }
        catch (Exception) { }
    }
}
