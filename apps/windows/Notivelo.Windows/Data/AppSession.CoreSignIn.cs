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
    /// <summary>"Create account" on the first screen when accounts are made at the core (<see cref="PasswordsAllowed"/> is false): straight to its
    /// sign-up page, through the view that explains the next page, or by invitation only (a sentence, no button).</summary>
    public N.CoreSignup CoreSignup { get; private set; } = N.CoreSignup.Off;

    /// <summary>Ask the server what the sign-in screen should offer (quietly keeps the password form when offline).</summary>
    public async void LoadSignInOptions()
    {
        if (Preview) return;
        var core = _core;
        try
        {
            var o = await RunAsync(core, c => c.SignInOptions());
            if (core != _core) return;
            if (CoreSignInName == o.CoreName && PasswordsAllowed == o.Passwords && CoreSignup == o.CoreSignup) return;
            CoreSignInName = o.CoreName; PasswordsAllowed = o.Passwords; CoreSignup = o.CoreSignup; Raise();
        }
        catch (Exception) { }
    }

    public async void SignInWithCore() => await SignInWithCoreAsync();

    /// <summary>"Create account": the same sign-in, opened on the core's sign-up page when the core supports that (the Rust core decides).</summary>
    public async void SignUpWithCore() => await SignInWithCoreAsync(signUp: true);

    /// <summary>The core sign-in; true when it finished. While signed in (the members screen's "Sign in again" after core_reauth_required) it replaces the
    /// session for the same user and the shell stays; a failure is left in <see cref="Error"/>.</summary>
    /// <summary>Set by a sign-in that came from "Create account": the email the shell shows once in "Signed in as …" with Sign out (ShellView).</summary>
    public static string? SignedUpAs { get; set; }

    public async Task<bool> SignInWithCoreAsync(bool signUp = false, bool retried = false)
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
            var start = await RunAsync(core, c => signUp ? c.BeginCoreSignUp(redirect) : c.BeginCoreSignIn(redirect));
            await global::Windows.System.Launcher.LaunchUriAsync(new Uri(start.AuthorizeUrl));
            var callback = await LoopbackCallback.WaitAsync(listener, port, TimeSpan.FromMinutes(5));
            if (callback is null) throw new TimeoutException("Sign-in took too long. Try again.");
            var (signedIn, latest) = await RunAsync(core, c => (c.FinishCoreSignIn(callback), c.RefreshToken()));
            if (core != _core) return false;
            Busy = false;
            // A browser the core already knew continues as that account without the sign-up page: the shell says who is signed in.
            if (signUp) SignedUpAs = signedIn.User.Email;
            DidSignIn(signedIn.User, latest ?? signedIn.RefreshToken);
            return true;
        }
        catch (Exception e)
        {
            if (core != _core) return false;
            Busy = false;
            // The account's sign-up page was refused (a core that lists prompt=create but doesn't take it): once more,
            // through its sign-in page. The core doesn't send `create` again, and `retried` stops a second round.
            if (signUp && !retried && e is N.CoreException.Server { code: "oidc_create_refused" })
                return await SignInWithCoreAsync(signUp: true, retried: true);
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
    /// <summary>The page the browser shows when it comes back: Notivelo's sign-in card (logo, colours and type from the web's styles.css), light or dark with the system.</summary>
    private const string Done = "<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content=\"width=device-width,initial-scale=1\"><title>Notivelo</title>"
        + "<style>:root{color-scheme:light dark;--bg:#f9f9fb;--card:#fff;--border:#e7e7ea;--text:#1f1f23;--muted:#686871;--shadow:0 4px 12px rgba(0,0,0,.08)}"
        + "@media(prefers-color-scheme:dark){:root{--bg:#1d1d21;--card:#232328;--border:#2c2c32;--text:#ececef;--muted:#9d9da6;--shadow:0 4px 12px rgba(0,0,0,.4)}}"
        + "body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:var(--bg);color:var(--text);font:14px/1.5 'Segoe UI Variable Text','Segoe UI',system-ui,sans-serif}"
        + "main{box-sizing:border-box;width:100%;max-width:400px;margin:24px 16px;padding:32px;background:var(--card);border:1px solid var(--border);border-radius:16px;box-shadow:var(--shadow)}"
        + ".brand{display:flex;align-items:center;gap:10px;font-size:17px;font-weight:700}.brand svg{border-radius:9px}"
        + "h1{margin:20px 0 4px;font-size:22px;font-weight:700;letter-spacing:-.02em}p{margin:0;font-size:13.5px;color:var(--muted)}</style>"
        + "<main><div class=brand><svg xmlns=\"http://www.w3.org/2000/svg\" width=34 height=34 viewBox=\"0 0 512 512\" aria-hidden=true><rect width=512 height=512 rx=112 fill=\"#4f46e5\"/>"
        + "<path d=\"M150 140h150l62 62v170a20 20 0 0 1-20 20H150a20 20 0 0 1-20-20V160a20 20 0 0 1 20-20z\" fill=\"#fff\"/>"
        + "<path d=\"M190 270l40 40 90-100\" fill=none stroke=\"#4f46e5\" stroke-width=30 stroke-linecap=round stroke-linejoin=round /></svg>Notivelo</div>"
        + "<h1>You're signed in</h1><p>You can close this tab and go back to Notivelo.</p></main></html>";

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
