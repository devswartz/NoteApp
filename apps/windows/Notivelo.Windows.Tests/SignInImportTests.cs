using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using Notivelo.Native;
using Notivelo.Windows.Data;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>The sign-in import from the old Tauri app (final-release-plan §5.3–5.4): a credential planted in Windows Credential Manager exactly as the Tauri
/// app's keyring crate writes it is found, forked through the real core against a small local fake server, and left in place for the old app.</summary>
public class SignInImportTests
{
    // ---- planting a keyring-style credential (GENERIC, target "{user}.{service}", UTF-16LE blob) ----

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct CREDENTIAL
    {
        public uint Flags;
        public uint Type;
        public string TargetName;
        public string? Comment;
        public long LastWritten;
        public uint CredentialBlobSize;
        public IntPtr CredentialBlob;
        public uint Persist;
        public uint AttributeCount;
        public IntPtr Attributes;
        public string? TargetAlias;
        public string UserName;
    }

    [DllImport("advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredWrite(ref CREDENTIAL credential, uint flags);

    [DllImport("advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredDelete(string target, uint type, uint flags);

    /// <summary>What the Tauri app's <c>keyring::Entry::new("com.devswartz.notivelo", "noteapp.refreshToken@{server}").set_password(token)</c> leaves behind.</summary>
    private static void PlantTauriToken(string server, string token)
    {
        var user = "noteapp.refreshToken@" + server;
        var blob = Encoding.Unicode.GetBytes(token);
        var p = Marshal.AllocHGlobal(blob.Length);
        try
        {
            Marshal.Copy(blob, 0, p, blob.Length);
            var c = new CREDENTIAL
            {
                Type = 1, // CRED_TYPE_GENERIC
                TargetName = user + ".com.devswartz.notivelo",
                Comment = "keyring v3.6.3",
                CredentialBlobSize = (uint)blob.Length,
                CredentialBlob = p,
                Persist = 2, // CRED_PERSIST_LOCAL_MACHINE
                UserName = user,
            };
            Assert.True(CredWrite(ref c, 0), $"CredWrite failed: {Marshal.GetLastWin32Error()}");
        }
        finally { Marshal.FreeHGlobal(p); }
    }

    private static void Unplant(string server) => CredDelete("noteapp.refreshToken@" + server + ".com.devswartz.notivelo", 1, 0);

    // ---- a fake server for /api/auth/fork (and anything else: 404) ----

    private sealed class FakeServer : IDisposable
    {
        private readonly TcpListener _listener = new(IPAddress.Loopback, 0);
        public readonly List<(string Path, string Body)> Requests = new();
        public (int Status, string Body) Fork = (200, Session("native-1"));
        public string Url { get; }

        public FakeServer()
        {
            _listener.Start();
            Url = $"http://127.0.0.1:{((IPEndPoint)_listener.LocalEndpoint).Port}";
            _ = System.Threading.Tasks.Task.Run(Loop);
        }

        public static string Session(string refresh) =>
            $"{{\"accessToken\":\"acc-{refresh}\",\"refreshToken\":\"{refresh}\",\"expiresIn\":900,\"user\":{{\"id\":\"u1\",\"email\":\"a@b.c\",\"name\":\"Ann\",\"color\":\"#123456\",\"emailVerified\":true}}}}";

        private async System.Threading.Tasks.Task Loop()
        {
            while (true)
            {
                TcpClient client;
                try { client = await _listener.AcceptTcpClientAsync(); } catch { return; }
                _ = System.Threading.Tasks.Task.Run(() => Serve(client));
            }
        }

        private void Serve(TcpClient client)
        {
            using var _ = client;
            var s = client.GetStream();
            var head = new List<byte>();
            while (!(head.Count >= 4 && head[^4] == '\r' && head[^3] == '\n' && head[^2] == '\r' && head[^1] == '\n'))
            {
                var b = s.ReadByte();
                if (b < 0) return;
                head.Add((byte)b);
            }
            var lines = Encoding.ASCII.GetString(head.ToArray()).Split("\r\n");
            var path = lines[0].Split(' ')[1];
            var len = lines.Where(l => l.StartsWith("content-length:", StringComparison.OrdinalIgnoreCase)).Select(l => int.Parse(l[15..].Trim())).FirstOrDefault();
            var body = new byte[len];
            for (var read = 0; read < len;) { var n = s.Read(body, read, len - read); if (n <= 0) break; read += n; }
            var text = Encoding.UTF8.GetString(body);
            lock (Requests) Requests.Add((path, text));
            var (status, reply) = path == "/api/auth/fork" ? Fork : (404, "{\"error\":\"Not found\"}");
            var bytes = Encoding.UTF8.GetBytes(reply);
            var header = $"HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {bytes.Length}\r\nConnection: close\r\n\r\n";
            s.Write(Encoding.ASCII.GetBytes(header));
            s.Write(bytes);
            s.Flush();
        }

        public void Dispose() => _listener.Stop();
    }

    private sealed class Keeper : TokenListener
    {
        public readonly List<string> Kept = new();
        public void OnTokenRotated(string refreshToken) { lock (Kept) Kept.Add(refreshToken); }
    }

    private static (Core Core, Keeper Keeper) NewCore(string url)
    {
        var core = new Core(url);
        var keeper = new Keeper();
        core.SetTokenListener(keeper);
        return (core, keeper);
    }

    [Fact]
    public void Target_name_matches_the_keyring_crate()
    {
        Assert.Equal("noteapp.refreshToken@https://app.notiveloapp.com.com.devswartz.notivelo", TauriCredential.TargetName("https://app.notiveloapp.com"));
    }

    [WindowsFact]
    public void A_planted_Tauri_token_is_forked_and_left_for_the_old_app()
    {
        using var server = new FakeServer();
        PlantTauriToken(server.Url, "tauri-old-1");
        try
        {
            Assert.Equal("tauri-old-1", TauriCredential.Read(server.Url));
            var (core, keeper) = NewCore(server.Url);

            var (result, signedIn) = SignInImport.Run(core, server.Url);

            Assert.Equal(ImportResult.Imported, result);
            Assert.Equal("native-1", signedIn!.RefreshToken);
            Assert.Equal("a@b.c", signedIn.User.Email);
            Assert.Equal(new[] { "native-1" }, keeper.Kept);           // the native app's own token reached the token listener (→ PasswordVault)
            Assert.Equal("native-1", core.RefreshToken());
            var calls = server.Requests.ToList();
            Assert.Single(calls);                                      // only the fork: the old token was never refreshed (rotated) by the new app
            Assert.Equal("/api/auth/fork", calls[0].Path);
            Assert.Contains("\"refreshToken\":\"tauri-old-1\"", calls[0].Body);
            Assert.Equal("tauri-old-1", TauriCredential.Read(server.Url)); // still there for the old app (R5)
        }
        finally { Unplant(server.Url); }
    }

    [WindowsFact]
    public void A_rejected_token_is_settled_and_signs_nobody_in()
    {
        using var server = new FakeServer { Fork = (401, "{\"error\":\"Session expired, please sign in again\"}") };
        PlantTauriToken(server.Url, "tauri-expired");
        try
        {
            var (core, keeper) = NewCore(server.Url);
            var (result, signedIn) = SignInImport.Run(core, server.Url);
            Assert.Equal(ImportResult.Rejected, result);
            Assert.Null(signedIn);
            Assert.Null(core.RefreshToken());
            Assert.Empty(keeper.Kept);
            Assert.Equal("tauri-expired", TauriCredential.Read(server.Url));
        }
        finally { Unplant(server.Url); }
    }

    [WindowsFact]
    public void A_rate_limit_or_no_network_is_tried_again_later()
    {
        using var server = new FakeServer { Fork = (429, "{\"error\":\"Too many requests\"}") };
        PlantTauriToken(server.Url, "tauri-old-1");
        try
        {
            Assert.Equal(ImportResult.RetryLater, SignInImport.Run(NewCore(server.Url).Core, server.Url).Result);
            server.Dispose();   // nobody listens now: connection refused
            Assert.Equal(ImportResult.RetryLater, SignInImport.Run(NewCore(server.Url).Core, server.Url).Result);
        }
        finally { Unplant(server.Url); }
    }

    [Fact]
    public void No_Tauri_sign_in_means_no_request()
    {
        using var server = new FakeServer();
        Assert.Null(TauriCredential.Read(server.Url));
        Assert.Equal(ImportResult.NoOldSignIn, SignInImport.Run(NewCore(server.Url).Core, server.Url).Result);
        Assert.Empty(server.Requests);
    }

    [Theory]
    [InlineData(false, null, false, false, true)]
    [InlineData(true, null, false, false, false)]       // the sign-up preview
    [InlineData(false, "offline", false, false, false)] // UI tests and look shots
    [InlineData(false, null, true, false, false)]       // a native sign-in is kept already
    [InlineData(false, null, false, true, false)]       // imported, rejected, or signed in here before
    public void Tries_only_on_a_real_first_launch(bool preview, string? source, bool hasNativeToken, bool settled, bool expected) =>
        Assert.Equal(expected, SignInImport.ShouldTry(preview, source, hasNativeToken, settled));
}
