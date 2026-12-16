using System.Reflection;
using Notivelo.Windows.Text;
using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

/// <summary>left18: WNS push for a packaged build. The channel is requested through the Windows App SDK (CreateChannelAsync with the Entra object id) and its URI is sent to the server
/// on every launch after sign-in (channels expire after about 30 days); it is removed again on sign-out and account deletion. With no Entra object id configured, or without package
/// identity, none of this runs. The server's toasts are shown by Windows itself; their buttons come back as app notification activations (see <see cref="Snooze"/> and ShellView).</summary>
internal static partial class PushRegistration
{
    /// <summary>The Entra object id (the service principal's, not the application id): the MSBuild property <c>WnsEntraObjectId</c> (Notivelo.Identity.props: set for the Store build, -p:NvStoreBuild=true, empty for test builds) or, for a trial, the
    /// environment variable <c>NOTIVELO_WNS_OBJECT_ID</c>.</summary>
    public static string ConfiguredObjectId
    {
        get
        {
            if (Environment.GetEnvironmentVariable("NOTIVELO_WNS_OBJECT_ID") is { Length: > 0 } env) return env;
            return typeof(PushRegistration).Assembly.GetCustomAttributes<AssemblyMetadataAttribute>().FirstOrDefault(a => a.Key == "WnsEntraObjectId")?.Value ?? "";
        }
    }

    private static bool Enabled => PushRules.ObjectId(ConfiguredObjectId) is not null && !string.Equals(Environment.GetEnvironmentVariable("NOTIVELO_SOURCE"), "offline", StringComparison.OrdinalIgnoreCase);

    private static bool _registered;
    private static int _retrying;

    /// <summary>The URI the server currently has for this launch, or null.</summary>
    public static string? Uri { get; private set; }

    /// <summary>Start the push platform (once, early: the manifest's COM class is what Windows activates). Quietly nothing when push is off or the app has no package identity.</summary>
    public static void Initialise()
    {
        if (_registered || !Enabled) return;
        try
        {
            if (!RegisterPlatform()) return;
            _registered = true;
        }
        catch (Exception) { }
    }

    /// <summary>Ask Windows for a channel and tell the server about it. Called after every sign-in and restore; failures are silent (reminders still work locally). A failed attempt is tried again
    /// a few times with longer waits (<see cref="PushRetryRules"/>, left19) while the account is still signed in, then left for the next launch.</summary>
    public static async Task RegisterAsync(AppSession session)
    {
        if (!Enabled || !_registered || PushRules.ObjectId(ConfiguredObjectId) is not { } id) return;
        if (System.Threading.Interlocked.Exchange(ref _retrying, 1) == 1) return;   // one retry loop at a time (a quick sign-out and sign-in must not start a second)
        try
        {
        for (var failures = 0; ;)
        {
            if (await TryRegisterAsync(session, id)) return;
            if (PushRetryRules.NextDelay(++failures, true) is not { } wait) return;
            await Task.Delay(wait);
            if (session.Phase != SessionPhase.SignedIn || Uri is not null) return;
        }
        }
        finally { System.Threading.Volatile.Write(ref _retrying, 0); }
    }

    private static async Task<bool> TryRegisterAsync(AppSession session, Guid id)
    {
        try
        {
            if (await CreateChannelAsync(id) is not { } uri) return false;
            if (!PushRules.IsChannelUri(uri)) return false;
            await session.CallAsync(c => { c.RegisterPushDevice(uri, "windows"); return 0; });
            Uri = uri;
            return true;
        }
        catch (Exception) { return false; }
    }

    /// <summary>Remove this device's channel from the signed-in account (call before the core signs out: it needs the session). Best effort.</summary>
    public static void Unregister(N.Core core)
    {
        if (Uri is not { } uri) return;
        try { core.UnregisterPushDevice(uri); Uri = null; } catch (Exception) { }
    }

    /// <summary>Put the channel back (an account deletion that failed after <see cref="Unregister"/>).</summary>
    public static void Reregister(N.Core core, string? uri)
    {
        if (uri is null) return;
        try { core.RegisterPushDevice(uri, "windows"); Uri = uri; } catch (Exception) { }
    }

    /// <summary>The server this device talks to (the same choice AppSession makes).</summary>
    public static string ServerUrl =>
        Environment.GetEnvironmentVariable("NOTIVELO_SERVER")?.Trim().TrimEnd('/') is { Length: > 0 } env ? env : AppSettings.Staging ? AppSession.Staging : AppSession.Production;

    /// <summary>The push toast this launch was started by (a button or the body of a server toast), or null.</summary>
    public static PushToast? LaunchToast()
    {
        try
        {
            if (LaunchNotificationArgument() is { } argument) return PushRules.Parse(argument);
        }
        catch (Exception) { }
        return null;
    }

    /// <summary>Snooze from a push toast's button, with no session: the server's snooze token is the credential. Returns null when snoozed, else a sentence.</summary>
    public static string? Snooze(string serverUrl, string token, string option)
    {
        try
        {
            using var core = new N.Core(serverUrl);
            core.SnoozeReminder(token, option);
            return null;
        }
        catch (Exception e) { return ErrorText.Message(e); }
    }

    // ---- platform seam (Windows: Platform/Windows/PushRegistration.Windows.cs; Linux: no push, so RegisterPlatform returns false) ----

    /// <summary>Start the OS push platform; false when it isn't supported here. May throw.</summary>
    private static partial bool RegisterPlatform();

    /// <summary>A push channel URI for the Entra object id, or null when the OS didn't give one. May throw.</summary>
    private static partial Task<string?> CreateChannelAsync(Guid objectId);

    /// <summary>The argument of the notification this launch was activated by, or null. May throw.</summary>
    private static partial string? LaunchNotificationArgument();
}
