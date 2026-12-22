using System.Text;
using System.Text.Json;
using Org.BouncyCastle.Crypto.Digests;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Crypto.Signers;

namespace Notivelo.Windows.Data;

/// <summary>One update the feed offers this machine: the version, where the installer is, its minisign signature (the text of the .sig file, base64 as Tauri's latest.json stores it) and what kind of installer it is.</summary>
internal sealed record UpdateOffer(string Version, string Url, string Signature, InstallerKind Kind, string? Notes);

internal enum InstallerKind { Exe, Msi, Msix }

/// <summary>left18: the pure half of the self-updater (PARITY 66, 258), no WinUI so the unit tests compile it. It reads the desktop feed (latest.json, the Tauri updater
/// format written by apps/desktop/scripts/latest-json.mjs), compares versions, picks this machine's entry and verifies the download's minisign signature against the public key.</summary>
internal static class UpdateRules
{
    /// <summary>The Tauri updater public key (the repo variable TAURI_UPDATER_PUBKEY: base64 of the minisign .pub file). A public key; nothing secret is embedded.</summary>
    public const string PublicKey = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDJDMENBMjc0RkFGMjIwNDUKUldSRklQTDZkS0lNTE1pVFdVK05mdmRqM05LMHVXRmxoNU83ZU4vWXYwNEVEMjhkMndrWGZycXAK";

    /// <summary>The feed the Tauri apps read (from v1.5.93): latest/latest.json on our download host, written when a release is published as Latest (docs/DOWNLOADS.md). The installer is verified against <see cref="PublicKey"/> whatever host it comes from.</summary>
    public const string FeedUrl = "https://downloads.notiveloapp.com/latest/latest.json";

    public const int MaxDownloadBytes = 400 * 1024 * 1024;

    // ---- versions ----

    /// <summary>Semver order of two version strings ("1.5.12", "v1.6.0", "1.2.3-beta.1", "1.2.3.0"): negative when a is older. A pre-release is older than its release; unreadable versions compare as 0.0.0.</summary>
    public static int Compare(string? a, string? b)
    {
        var (na, pa) = Parse(a); var (nb, pb) = Parse(b);
        for (var i = 0; i < 4; i++) { var c = na[i].CompareTo(nb[i]); if (c != 0) return c; }
        if (pa is null && pb is null) return 0;
        if (pa is null) return 1;
        if (pb is null) return -1;
        var xa = pa.Split('.'); var xb = pb.Split('.');
        for (var i = 0; i < Math.Max(xa.Length, xb.Length); i++)
        {
            if (i >= xa.Length) return -1;
            if (i >= xb.Length) return 1;
            var ia = long.TryParse(xa[i], out var la); var ib = long.TryParse(xb[i], out var lb);
            var c = ia && ib ? la.CompareTo(lb) : ia ? -1 : ib ? 1 : string.CompareOrdinal(xa[i], xb[i]);
            if (c != 0) return c;
        }
        return 0;
    }

    private static (long[] Nums, string? Pre) Parse(string? v)
    {
        var nums = new long[4];
        if (string.IsNullOrWhiteSpace(v)) return (nums, null);
        v = v.Trim().TrimStart('v', 'V');
        var plus = v.IndexOf('+'); if (plus >= 0) v = v[..plus];
        string? pre = null;
        var dash = v.IndexOf('-'); if (dash >= 0) { pre = v[(dash + 1)..]; v = v[..dash]; }
        var parts = v.Split('.');
        for (var i = 0; i < 4 && i < parts.Length; i++) long.TryParse(parts[i], out nums[i]);
        return (nums, string.IsNullOrEmpty(pre) ? null : pre);
    }

    /// <summary>Development and unset versions (the manifest's 0.0.x, an unset assembly's 1.0.0) never ask to update: they would be offered the same update forever.</summary>
    public static bool IsDevVersion(string? v)
    {
        var (n, _) = Parse(v);
        return (n[0] == 0 && n[1] == 0) || (n[0] == 1 && n[1] == 0 && n[2] == 0);
    }

    /// <summary>Whether this copy may look for updates and install them: never the Microsoft Store's package (the Store updates it), a development version, or a test or screenshot mode.</summary>
    public static bool MayUpdate(bool storePackage, string? sourceMode, string? noUpdate, string version) =>
        !storePackage && string.IsNullOrEmpty(sourceMode) && string.IsNullOrEmpty(noUpdate) && !IsDevVersion(version);

    // ---- the feed ----

    /// <summary>The offer for this machine, or null: the feed is unreadable, has no installer for this architecture, the installer is not https or an unknown kind, or it is not newer than <paramref name="current"/>.
    /// Only native entries count (the Tauri app's windows-x86_64 entry is that app's installer and would replace this one): <c>windows-native-&lt;arch&gt;</c>, or <c>windows-&lt;arch&gt;</c> carrying <c>"app": "native"</c>.</summary>
    public static UpdateOffer? Pick(string feedJson, string arch, string current)
    {
        try
        {
            using var doc = JsonDocument.Parse(feedJson);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("version", out var ver) || ver.GetString() is not { Length: > 0 } version) return null;
            if (!root.TryGetProperty("platforms", out var platforms) || platforms.ValueKind != JsonValueKind.Object) return null;
            if (Compare(version, current) <= 0) return null;
            foreach (var key in new[] { $"windows-native-{arch}", $"windows-{arch}" })
            {
                if (!platforms.TryGetProperty(key, out var e) || e.ValueKind != JsonValueKind.Object) continue;
                var native = key.StartsWith("windows-native-", StringComparison.Ordinal) || (e.TryGetProperty("app", out var app) && app.GetString() == "native");
                if (!native) continue;
                var url = e.TryGetProperty("url", out var u) ? u.GetString() : null;
                var sig = e.TryGetProperty("signature", out var s) ? s.GetString() : null;
                if (string.IsNullOrEmpty(url) || string.IsNullOrEmpty(sig) || KindOf(url) is not { } kind) continue;
                var notes = root.TryGetProperty("notes", out var n) && n.ValueKind == JsonValueKind.String ? n.GetString() : null;
                return new UpdateOffer(version.TrimStart('v'), url, sig, kind, notes);
            }
        }
        catch (Exception) { }
        return null;
    }

    /// <summary>The feed's platform key suffix for this process: x86_64 or aarch64.</summary>
    public static string Arch(System.Runtime.InteropServices.Architecture a) => a == System.Runtime.InteropServices.Architecture.Arm64 ? "aarch64" : "x86_64";

    /// <summary>The kind of installer a download address names (https only; .exe NSIS, .msi, .msix / .msixbundle), or null.</summary>
    public static InstallerKind? KindOf(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var u) || u.Scheme != Uri.UriSchemeHttps || !string.IsNullOrEmpty(u.UserInfo)) return null;
        var path = u.AbsolutePath.ToLowerInvariant();
        if (path.EndsWith(".exe")) return InstallerKind.Exe;
        if (path.EndsWith(".msi")) return InstallerKind.Msi;
        if (path.EndsWith(".msix") || path.EndsWith(".msixbundle") || path.EndsWith(".appx")) return InstallerKind.Msix;
        return null;
    }

    /// <summary>The installer's file name on disk: fixed words and the kind's extension, never anything else from the feed.</summary>
    public static string FileName(string version, InstallerKind kind)
    {
        var safe = new string(version.Where(c => char.IsAsciiLetterOrDigit(c) || c is '.' or '-').ToArray());
        return $"Notivelo-{safe}" + kind switch { InstallerKind.Exe => ".exe", InstallerKind.Msi => ".msi", _ => ".msix" };
    }

    /// <summary>Write the verified installer to the new folder <paramref name="dir"/> and start it. Returns an error sentence, or null once it is running.
    /// <paramref name="stillWanted"/> is asked last, after the write: a slow disk or a virus scan leaves time to cancel there too.</summary>
    public static async Task<string?> RunInstallerAsync(byte[] data, UpdateOffer offer, string dir, Func<bool> stillWanted, Action<string, string, bool> start)
    {
        try
        {
            Directory.CreateDirectory(dir);
            var path = Path.Combine(dir, FileName(offer.Version, offer.Kind));
            await File.WriteAllBytesAsync(path, data);
            if (!stillWanted())
            {
                Directory.Delete(dir, true);
                return "The update was cancelled.";
            }
            var (file, args, shell) = InstallCommand(path, offer.Kind);
            start(file, args, shell);
            return null;
        }
        catch (Exception) { return "The update could not be started."; }
    }

    /// <summary>The command to run the downloaded installer: file name, arguments and whether the shell opens it. An .exe is the Inno Setup installer (installer/Notivelo.iss): silent with a progress window,
    /// no prompts, no reboot, closes a running Notivelo, and /RELAUNCH (our own switch, read by the script's [Run] entry) starts the app again when done. msiexec passive; an MSIX opens in App Installer.</summary>
    public static (string File, string Args, bool Shell) InstallCommand(string path, InstallerKind kind) => kind switch
    {
        InstallerKind.Exe => (path, "/SILENT /SUPPRESSMSGBOXES /NORESTART /CLOSEAPPLICATIONS /RELAUNCH", false),
        InstallerKind.Msi => (Path.Combine(Environment.SystemDirectory, "msiexec.exe"), $"/i \"{path}\" /passive /norestart", false),
        _ => (path, "", true),
    };

    // ---- minisign ----

    /// <summary>Whether <paramref name="data"/> is signed by <paramref name="publicKey"/>. <paramref name="signature"/> is the text of the .sig file base64-encoded (latest.json's "signature") or the .sig text itself;
    /// <paramref name="publicKey"/> is the base64 of the .pub file (Tauri's config form) or the .pub text. Both minisign forms verify: legacy "Ed" (the message) and "ED" (its BLAKE2b-512 hash).
    /// The key id must match, and so must the trusted comment's global signature.</summary>
    public static bool Verify(byte[] data, string signature, string publicKey) => Verify(data, signature, publicKey, out _);

    /// <summary>As <see cref="Verify(byte[], string, string)"/>, also giving the signed trusted comment (Tauri writes "timestamp:... file:&lt;installer name&gt;").</summary>
    public static bool Verify(byte[] data, string signature, string publicKey, out string comment)
    {
        comment = "";
        try
        {
            var pk = Lines(publicKey);
            var sg = Lines(signature);
            if (pk.Length < 2 || sg.Length < 4) return false;
            var key = Convert.FromBase64String(pk[1]);
            var sig = Convert.FromBase64String(sg[1]);
            if (key.Length != 42 || sig.Length != 74 || key[0] != 'E' || key[1] != 'd' || sig[0] != 'E') return false;
            if (sig[1] != 'd' && sig[1] != 'D') return false;
            if (!key.AsSpan(2, 8).SequenceEqual(sig.AsSpan(2, 8))) return false;   // another key's signature
            var pub = new Ed25519PublicKeyParameters(key, 10);
            var raw = sig.AsSpan(10, 64).ToArray();
            var message = data;
            if (sig[1] == 'D')
            {
                var h = new Blake2bDigest(512);
                h.BlockUpdate(data, 0, data.Length);
                message = new byte[64];
                h.DoFinal(message, 0);
            }
            if (!Check(pub, message, raw)) return false;
            // the trusted comment is signed too (over the signature and the comment text): a swapped comment is a bad file
            const string prefix = "trusted comment: ";
            if (!sg[2].StartsWith(prefix, StringComparison.Ordinal)) return false;
            var global = Convert.FromBase64String(sg[3]);
            if (global.Length != 64) return false;
            var text = sg[2][prefix.Length..];
            if (!Check(pub, raw.Concat(Encoding.UTF8.GetBytes(text)).ToArray(), global)) return false;
            comment = text;
            return true;
        }
        catch (Exception) { return false; }
    }

    /// <summary>Rollback guard: the feed's version is unsigned, so the signed comment (which names the installer file) must carry the offered version, or an old signed installer could be passed off as a new one.</summary>
    public static bool VerifyOffer(byte[] data, UpdateOffer offer, string publicKey, string current) =>
        Compare(offer.Version, current) > 0 && Verify(data, offer.Signature, publicKey, out var comment)
        && comment.Contains(offer.Version, StringComparison.Ordinal);

    private static bool Check(Ed25519PublicKeyParameters pub, byte[] message, byte[] sig)
    {
        var v = new Ed25519Signer();
        v.Init(false, pub);
        v.BlockUpdate(message, 0, message.Length);
        return v.VerifySignature(sig);
    }

    /// <summary>The lines of a minisign file: given base64 of the whole file (Tauri's form, recognised by not starting with "untrusted comment") it is decoded first.</summary>
    private static string[] Lines(string text)
    {
        text = text.Trim();
        if (!text.StartsWith("untrusted comment", StringComparison.Ordinal)) text = Encoding.UTF8.GetString(Convert.FromBase64String(text));
        return text.Split('\n', StringSplitOptions.RemoveEmptyEntries).Select(l => l.Trim('\r', ' ')).ToArray();
    }
}
