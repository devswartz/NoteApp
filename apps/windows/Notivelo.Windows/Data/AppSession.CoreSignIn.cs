using System.Net;
using System.Net.Sockets;
using System.Text;
using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

/// <summary>
/// "Sign in with &lt;core&gt;" (docs/design/core-auth-migration.md §6 on the server's feat/core-auth): shown only when the server
/// advertises the Universal Core for the apps. The core's page opens in the default browser; it comes back to a one-shot
/// loopback listener on <c>http://127.0.0.1:&lt;any port&gt;/oauth/callback</c> (RFC 8252 §7.3, registered with the core), and the
/// Rust core finishes the code + PKCE exchange. The refresh token is kept in the Credential Locker exactly like a password sign-in.
/// </summary>
internal sealed partial class AppSession
{
    /// <summary>"Sign in with <see cref="CoreSignInName"/>": null when the server doesn't advertise the core.</summary>
    public string? CoreSignInName { get; private set; }
    /// <summary>False once the server is on the core only (AUTH_MODE=oidc): the password form hides.</summary>
    public bool PasswordsAllowed { get; private set; } = true;

    /// <summary>Ask the server what the sign-in screen should offer (quietly keeps the password form when offline).</summary>
    public async void LoadSignInOptions()
    {
        if (Preview) return;
        var core = _core;
        try
        {
            var o = await RunAsync(core, c => c.SignInOptions());
            if (core != _core) return;
            if (CoreSignInName == o.CoreName && PasswordsAllowed == o.Passwords) return;
            CoreSignInName = o.CoreName; PasswordsAllowed = o.Passwords; Raise();
        }
        catch (Exception) { }
    }

    public async void SignInWithCore() => await SignInWithCoreAsync();

    /// <summary>The core sign-in; true when it finished. While signed in (the members screen's "Sign in again" after core_reauth_required) it replaces the
    /// session for the same user and the shell stays; a failure is left in <see cref="Error"/>.</summary>
    public async Task<bool> SignInWithCoreAsync()
    {
        if (Preview || Busy) return false;
        Busy = true; Error = null; Raise();
        var core = _core;
        try
        {
            using var listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start();
            var port = ((IPEndPoint)listener.LocalEndpoint).Port;
            var redirect = $"http://127.0.0.1:{port}/oauth/callback";
            var start = await RunAsync(core, c => c.BeginCoreSignIn(redirect));
            await global::Windows.System.Launcher.LaunchUriAsync(new Uri(start.AuthorizeUrl));
            var callback = await LoopbackCallback.WaitAsync(listener, port, TimeSpan.FromMinutes(5));
            if (callback is null) throw new TimeoutException("Sign-in took too long. Try again.");
            var (signedIn, latest) = await RunAsync(core, c => (c.FinishCoreSignIn(callback), c.RefreshToken()));
            if (core != _core) return false;
            Busy = false;
            DidSignIn(signedIn.User, latest ?? signedIn.RefreshToken);
            return true;
        }
        catch (Exception e)
        {
            if (core != _core) return false;
            Busy = false;
            Error = e switch
            {
                N.CoreException.Server { code: "access_denied" } => null, // cancelled in the browser: say nothing
                TimeoutException t => t.Message,
                SocketException => "Couldn't start sign-in on this PC. Try again.",
                _ => ErrorText.Message(e),
            };
            Raise();
            return false;
        }
    }
}

/// <summary>The one HTTP request the browser makes back to the app after a core sign-in. Anything else (a favicon) gets a 404.</summary>
internal static class LoopbackCallback
{
    private const string Done = "<!doctype html><meta charset=utf-8><title>Notivelo</title><body style=\"font:15px system-ui;margin:3em;text-align:center\">You're signed in. You can close this tab and go back to Notivelo.</body>";

    public static async Task<string?> WaitAsync(TcpListener listener, int port, TimeSpan timeout)
    {
        using var cts = new CancellationTokenSource(timeout);
        try
        {
            while (true)
            {
                using var client = await listener.AcceptTcpClientAsync(cts.Token);
                using var stream = client.GetStream();
                var target = await ReadTargetAsync(stream, cts.Token);
                var ok = target is not null && target.StartsWith("/oauth/callback?", StringComparison.Ordinal);
                var body = Encoding.UTF8.GetBytes(ok ? Done : "Not found");
                var head = Encoding.ASCII.GetBytes($"HTTP/1.1 {(ok ? "200 OK" : "404 Not Found")}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {body.Length}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n");
                await stream.WriteAsync(head, cts.Token);
                await stream.WriteAsync(body, cts.Token);
                if (ok) return $"http://127.0.0.1:{port}{target}";
            }
        }
        catch (OperationCanceledException) { return null; }
    }

    /// <summary>The request target of "GET &lt;target&gt; HTTP/1.1", reading at most 16 KB of headers.</summary>
    private static async Task<string?> ReadTargetAsync(NetworkStream stream, CancellationToken ct)
    {
        var buf = new byte[16 * 1024];
        var n = 0;
        while (n < buf.Length)
        {
            var r = await stream.ReadAsync(buf.AsMemory(n), ct);
            if (r == 0) break;
            n += r;
            if (Encoding.ASCII.GetString(buf, 0, n).Contains("\r\n\r\n")) break;
        }
        var line = Encoding.ASCII.GetString(buf, 0, n).Split("\r\n")[0].Split(' ');
        return line.Length >= 2 && line[0] == "GET" ? line[1] : null;
    }
}
