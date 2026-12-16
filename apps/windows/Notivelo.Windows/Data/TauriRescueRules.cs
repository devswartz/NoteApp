using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

/// <summary>
/// The XAML-free half of the rescue of the old Tauri app's unsynced page edits (docs/rewrite/final-release-plan.md §6.1 R2, §6.2;
/// docs/rewrite/status/notes/offline-rescue.md). The Tauri app kept every page it had open as Yjs updates in IndexedDB (y-indexeddb,
/// databases <c>noteapp-page-&lt;pageId&gt;</c>) in its WebView2 user data folder, <c>%LOCALAPPDATA%\com.devswartz.notivelo</c> (Tauri's
/// app-local data folder; WebView2 adds <c>EBWebView</c>), under the origin <c>http://tauri.localhost</c>. The old app may still be installed
/// and running, so its folder is never written: the IndexedDB part is copied into our own folder (the leveldb <c>LOCK</c> files left out,
/// files opened for shared reading) and a hidden WebView2 is pointed at the copy (<see cref="Views.TauriRescue"/>).
/// </summary>
internal static class TauriRescueRules
{
    public const string Prefix = "noteapp-page-";
    /// <summary>Launches that try again while some pages can't be decided (offline, not synced yet, a file busy); then the rescue stops.</summary>
    public const int MaxRuns = 20;

    /// <summary>The Tauri app's WebView2 user data folder, when it has IndexedDB data; else null.</summary>
    public static string? SourceRoot(string localAppData)
    {
        var root = Path.Combine(localAppData, "com.devswartz.notivelo");
        return Directory.Exists(Path.Combine(root, "EBWebView", "Default", "IndexedDB")) ? root : null;
    }

    /// <summary>The old app's origins that have IndexedDB data: Chromium names each origin's folder <c>&lt;scheme&gt;_&lt;host&gt;_&lt;port&gt;.indexeddb.leveldb</c>
    /// (port 0: the default). Only <c>tauri.localhost</c> (http, or https with Tauri's useHttpsScheme), http first.</summary>
    public static IReadOnlyList<string> Origins(IEnumerable<string> folderNames)
    {
        var found = new List<string>();
        foreach (var name in folderNames)
        {
            const string suffix = ".indexeddb.leveldb";
            if (!name.EndsWith(suffix, StringComparison.OrdinalIgnoreCase)) continue;
            var parts = name[..^suffix.Length].Split('_');
            if (parts.Length != 3 || !parts[1].Equals("tauri.localhost", StringComparison.OrdinalIgnoreCase)) continue;
            var scheme = parts[0].ToLowerInvariant();
            if (scheme is not ("http" or "https")) continue;
            var origin = scheme + "://tauri.localhost" + (parts[2] == "0" ? "" : ":" + parts[2]);
            if (!found.Contains(origin)) found.Add(origin);
        }
        return found.OrderBy(o => o.StartsWith("https", StringComparison.Ordinal) ? 1 : 0).ThenBy(o => o, StringComparer.Ordinal).ToList();
    }

    /// <summary>Copy what WebView2 needs to read the old app's IndexedDB (<c>EBWebView\Local State</c> and <c>EBWebView\Default\IndexedDB</c>) from
    /// <paramref name="sourceRoot"/> into <paramref name="copyRoot"/> (emptied first). The source is only read, shared with a running Tauri app; leveldb
    /// <c>LOCK</c> files are left out. Answers how many files could not be read (busy): the caller tries again on a later launch then.</summary>
    public static int CopyForReading(string sourceRoot, string copyRoot)
    {
        if (Directory.Exists(copyRoot)) Directory.Delete(copyRoot, true);
        var failed = 0;
        var src = Path.Combine(sourceRoot, "EBWebView");
        var dst = Path.Combine(copyRoot, "EBWebView");
        Directory.CreateDirectory(dst);
        var localState = Path.Combine(src, "Local State");
        if (File.Exists(localState) && !CopyShared(localState, Path.Combine(dst, "Local State"))) failed++;
        var idb = Path.Combine(src, "Default", "IndexedDB");
        foreach (var file in Directory.EnumerateFiles(idb, "*", SearchOption.AllDirectories))
        {
            if (Path.GetFileName(file).Equals("LOCK", StringComparison.OrdinalIgnoreCase)) continue;
            var target = Path.Combine(dst, "Default", "IndexedDB", Path.GetRelativePath(idb, file));
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            if (!CopyShared(file, target)) failed++;
        }
        return failed;
    }

    private static bool CopyShared(string from, string to)
    {
        try
        {
            using var input = new FileStream(from, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            using var output = new FileStream(to, FileMode.Create, FileAccess.Write, FileShare.None);
            input.CopyTo(output);
            return true;
        }
        catch (IOException) { return false; }
        catch (UnauthorizedAccessException) { return false; }
    }

    /// <summary>The page id of a y-indexeddb page database, or null for anything else.</summary>
    public static string? PageId(string database) =>
        database.StartsWith(Prefix, StringComparison.Ordinal) && database.Length > Prefix.Length ? database[Prefix.Length..] : null;

    /// <summary>Whether this launch should run it: a real run (no preview, no test or sample source), not finished, not given up.</summary>
    public static bool Due(bool preview, string? source, bool done, int runs) => !preview && string.IsNullOrEmpty(source) && !done && runs < MaxRuns;
}

/// <summary>What one run did, counted per outcome (nothing else is kept or logged: no ids, no content).</summary>
internal sealed class RescueTally
{
    public int Queued, AlreadySynced, Gone, Locked, Invalid, Later, Unreadable;

    public void Add(N.RescueOutcome o)
    {
        switch (o)
        {
            case N.RescueOutcome.Queued: Queued++; break;
            case N.RescueOutcome.AlreadySynced: AlreadySynced++; break;
            case N.RescueOutcome.Gone: Gone++; break;
            case N.RescueOutcome.Locked: Locked++; break;
            case N.RescueOutcome.Invalid: Invalid++; break;
            default: Later++; break;
        }
    }

    /// <summary>Nothing is left for another run (the old folder itself is never touched on Windows).</summary>
    public bool Finished => Later == 0 && Unreadable == 0;

    public string Line => $"rescue: queued {Queued}, already synced {AlreadySynced}, gone {Gone}, locked {Locked}, invalid {Invalid}, later {Later}, unreadable {Unreadable}";
}
