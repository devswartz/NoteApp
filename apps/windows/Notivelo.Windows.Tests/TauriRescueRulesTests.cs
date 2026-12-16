using Notivelo.Windows.Data;
using Xunit;
using N = Notivelo.Native;

namespace Notivelo.Windows.Tests;

/// <summary>The XAML-free half of the rescue of the old Tauri app's unsynced page edits (TauriRescueRules): where the old data is, which origins
/// it has, the read-only copy (the old folder is never written; a running Tauri app's leveldb LOCK is left out), page ids, when it runs, and the
/// counts it logs.</summary>
public class TauriRescueRulesTests
{
    private static string Temp(string name)
    {
        var dir = Path.Combine(Path.GetTempPath(), "nv-rescue-" + name + "-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        return dir;
    }

    [Fact]
    public void TheOldDataIsTauriLocalDataFolderWithIndexedDb()
    {
        var local = Temp("src");
        try
        {
            Assert.Null(TauriRescueRules.SourceRoot(local));
            Directory.CreateDirectory(Path.Combine(local, "com.devswartz.notivelo", "EBWebView", "Default", "IndexedDB"));
            Assert.Equal(Path.Combine(local, "com.devswartz.notivelo"), TauriRescueRules.SourceRoot(local));
        }
        finally { Directory.Delete(local, true); }
    }

    [Fact]
    public void OnlyTauriOriginsAreRead()
    {
        Assert.Equal(new[] { "http://tauri.localhost", "https://tauri.localhost" }, TauriRescueRules.Origins(new[]
        {
            "https_tauri.localhost_0.indexeddb.leveldb", "http_tauri.localhost_0.indexeddb.leveldb", "http_tauri.localhost_0.indexeddb.blob",
            "https_app.notiveloapp.com_0.indexeddb.leveldb", "http_localhost_5173.indexeddb.leveldb", "junk",
        }));
        Assert.Equal(new[] { "http://tauri.localhost:8080" }, TauriRescueRules.Origins(new[] { "http_tauri.localhost_8080.indexeddb.leveldb" }));
    }

    [Fact]
    public void TheCopyLeavesTheOldFolderAloneAndSkipsLocks()
    {
        var src = Temp("old");
        var dst = Temp("copy");
        try
        {
            var idb = Path.Combine(src, "EBWebView", "Default", "IndexedDB", "http_tauri.localhost_0.indexeddb.leveldb");
            Directory.CreateDirectory(idb);
            File.WriteAllText(Path.Combine(src, "EBWebView", "Local State"), "{}");
            File.WriteAllBytes(Path.Combine(idb, "000003.log"), new byte[] { 1, 2, 3 });
            File.WriteAllBytes(Path.Combine(idb, "CURRENT"), new byte[] { 4 });
            File.WriteAllBytes(Path.Combine(idb, "LOCK"), Array.Empty<byte>());
            File.WriteAllBytes(Path.Combine(src, "EBWebView", "Default", "Cookies"), new byte[] { 9 });
            var before = Directory.EnumerateFiles(src, "*", SearchOption.AllDirectories).ToDictionary(f => f, File.ReadAllBytes);
            File.WriteAllText(Path.Combine(dst, "stale.txt"), "from an earlier run");

            // The running old app: its LOCK held exclusively, its log open for writing (shared reading allowed, as leveldb does).
            using (var held = new FileStream(Path.Combine(idb, "LOCK"), FileMode.Open, FileAccess.ReadWrite, FileShare.None))
            using (var writing = new FileStream(Path.Combine(idb, "000003.log"), FileMode.Open, FileAccess.ReadWrite, FileShare.ReadWrite))
            {
                Assert.Equal(0, TauriRescueRules.CopyForReading(src, dst));
            }

            var copied = Path.Combine(dst, "EBWebView", "Default", "IndexedDB", "http_tauri.localhost_0.indexeddb.leveldb");
            Assert.Equal(new byte[] { 1, 2, 3 }, File.ReadAllBytes(Path.Combine(copied, "000003.log")));
            Assert.True(File.Exists(Path.Combine(copied, "CURRENT")));
            Assert.False(File.Exists(Path.Combine(copied, "LOCK")));
            Assert.True(File.Exists(Path.Combine(dst, "EBWebView", "Local State")));
            Assert.False(File.Exists(Path.Combine(dst, "EBWebView", "Default", "Cookies")), "only IndexedDB");
            Assert.False(File.Exists(Path.Combine(dst, "stale.txt")), "the copy starts empty");
            Assert.Equal(before.Keys.OrderBy(k => k), Directory.EnumerateFiles(src, "*", SearchOption.AllDirectories).OrderBy(k => k));
            foreach (var (f, bytes) in before) Assert.Equal(bytes, File.ReadAllBytes(f));

            // A file the old app holds with no sharing: counted, so the rescue tries again on a later launch.
            using (var exclusive = new FileStream(Path.Combine(idb, "CURRENT"), FileMode.Open, FileAccess.ReadWrite, FileShare.None))
            {
                Assert.Equal(1, TauriRescueRules.CopyForReading(src, dst));
            }
        }
        finally
        {
            Directory.Delete(src, true);
            if (Directory.Exists(dst)) Directory.Delete(dst, true);
        }
    }

    [Theory]
    [InlineData("noteapp-page-abc-123", "abc-123")]
    [InlineData("noteapp-page-", null)]
    [InlineData("noteapp-cache", null)]
    public void PageIdsComeFromTheDatabaseName(string name, string? expected) => Assert.Equal(expected, TauriRescueRules.PageId(name));

    [Theory]
    [InlineData(false, null, false, 0, true)]
    [InlineData(true, null, false, 0, false)]
    [InlineData(false, "offline", false, 0, false)]
    [InlineData(false, null, true, 0, false)]
    [InlineData(false, null, false, TauriRescueRules.MaxRuns, false)]
    public void RunsUntilSettledOrGivenUp(bool preview, string? source, bool done, int runs, bool expected) =>
        Assert.Equal(expected, TauriRescueRules.Due(preview, source, done, runs));

    [Fact]
    public void TheTallyCountsOutcomesOnly()
    {
        var t = new RescueTally();
        foreach (var o in new[] { N.RescueOutcome.Queued, N.RescueOutcome.AlreadySynced, N.RescueOutcome.Gone, N.RescueOutcome.Locked, N.RescueOutcome.Invalid })
            t.Add(o);
        Assert.True(t.Finished);
        Assert.Equal("rescue: queued 1, already synced 1, gone 1, locked 1, invalid 1, later 0, unreadable 0", t.Line);
        t.Add(N.RescueOutcome.RetryLater);
        Assert.False(t.Finished);
    }
}
