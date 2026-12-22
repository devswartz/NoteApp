using System.Diagnostics;
using System.Runtime.InteropServices;

namespace Notivelo.Windows.Data;

/// <summary>left18: the self-updater for a build that does not come from the Microsoft Store (a direct download: unpackaged or a sideloaded MSIX). It asks the desktop feed for a newer native installer,
/// downloads it into memory, verifies its minisign signature with the embedded public key, and only then writes it to a fresh folder and runs it. The Store package never checks: the Store updates it.</summary>
internal static class UpdateService
{
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromMinutes(10) };

    /// <summary>The running version: the package's when packaged, else the assembly's.</summary>
    public static string CurrentVersion
    {
        get
        {
            try { var v = global::Windows.ApplicationModel.Package.Current.Id.Version; return $"{v.Major}.{v.Minor}.{v.Build}"; }
            catch (Exception) { return typeof(UpdateService).Assembly.GetName().Version?.ToString(3) ?? "0.0.1"; }
        }
    }

    /// <summary>Whether this is the Microsoft Store's package (the Store does the updating; no prompt, no check). An unpackaged run throws, so it is not the Store.</summary>
    public static bool IsStorePackage()
    {
        try { return global::Windows.ApplicationModel.Package.Current.SignatureKind == global::Windows.ApplicationModel.PackageSignatureKind.Store; }
        catch (Exception) { return false; }
    }

    /// <summary>Whether to look for updates at all (<see cref="UpdateRules.MayUpdate"/>).</summary>
    public static bool Enabled { get; } = UpdateRules.MayUpdate(IsStorePackage(), Environment.GetEnvironmentVariable("NOTIVELO_SOURCE"),
        Environment.GetEnvironmentVariable("NOTIVELO_NO_UPDATE"), CurrentVersion);

    /// <summary>The newer installer this machine is offered, if any (nothing newer, no native entry, the feed down: all quiet).</summary>
    public static async Task<UpdateCheck> CheckAsync()
    {
        if (!Enabled) return default;
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(20));
            var json = await Http.GetStringAsync(UpdateRules.FeedUrl, cts.Token);
            if (json.Length > 1_000_000) return default;
            return new(true, UpdateRules.Pick(json, UpdateRules.Arch(RuntimeInformation.ProcessArchitecture), CurrentVersion));
        }
        catch (Exception) { return default; }
    }

    /// <summary>Download, verify and start the installer. Returns an error sentence, or null once the installer is running (the caller then quits the app so the installer can replace it).
    /// The installer closes the app, so it is not started when <paramref name="stillWanted"/> says the question was closed during the download.</summary>
    public static async Task<string?> InstallAsync(UpdateOffer offer, Func<bool> stillWanted)
    {
        if (!Enabled) return "This copy of Notivelo is updated by the Microsoft Store.";
        byte[] data;
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromMinutes(10));   // bounds a stalled body too
            using var resp = await Http.GetAsync(offer.Url, HttpCompletionOption.ResponseHeadersRead, cts.Token);
            if (!resp.IsSuccessStatusCode) return "The update could not be downloaded. Try again later.";
            if (resp.Content.Headers.ContentLength is > UpdateRules.MaxDownloadBytes) return "The update could not be downloaded. Try again later.";
            if (resp.RequestMessage?.RequestUri is { Scheme: not "https" }) return "The update could not be downloaded. Try again later.";   // a redirect to plain http
            await using var body = await resp.Content.ReadAsStreamAsync(cts.Token);
            using var mem = new MemoryStream();
            var buf = new byte[81920];
            int n;
            while ((n = await body.ReadAsync(buf, cts.Token)) > 0)
            {
                if (mem.Length + n > UpdateRules.MaxDownloadBytes) return "The update could not be downloaded. Try again later.";
                mem.Write(buf, 0, n);
            }
            data = mem.ToArray();
        }
        catch (Exception) { return "The update could not be downloaded. Check your connection and try again."; }

        // nothing is written to disk, let alone run, before the signature matches
        if (!UpdateRules.VerifyOffer(data, offer, UpdateRules.PublicKey, CurrentVersion)) return "The update could not be verified, so it was not installed.";

        try
        {
            var dir = Path.Combine(Path.GetTempPath(), "Notivelo-update-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(dir);
            var path = Path.Combine(dir, UpdateRules.FileName(offer.Version, offer.Kind));
            if (!stillWanted()) return "The update was cancelled.";
            await File.WriteAllBytesAsync(path, data);
            var (file, args, shell) = UpdateRules.InstallCommand(path, offer.Kind);
            Process.Start(new ProcessStartInfo(file, args) { UseShellExecute = shell });
            return null;
        }
        catch (Exception) { return "The update could not be started."; }
    }
}
