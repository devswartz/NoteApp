using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using N = Notivelo.Native;

namespace Notivelo.Windows.Views;

/// <summary>
/// The rescue of the old Tauri app's unsynced page edits (final-release-plan §6.1 R2, §6.2; notes/offline-rescue.md): a read-only copy of
/// the Tauri app's WebView2 IndexedDB (<see cref="TauriRescueRules.CopyForReading"/>, in our own folder) opened by a hidden WebView2 that serves a
/// tiny page under the old origin (<c>http://tauri.localhost</c>, answered from memory), so it sees the old app's databases. Each
/// <c>noteapp-page-&lt;id&gt;</c> database's Yjs updates go to the core (<c>ApplyRescuedUpdates</c>), which queues them like an offline edit;
/// Yjs merges, so what the server already has changes nothing. The Tauri folder is never written (the old app may still run). Only counts
/// are logged. Call on the UI thread after an online sync; the core calls run off it.
/// </summary>
internal static class TauriRescue
{
    private static bool _ran;

    /// <summary>Once per launch, until every page found is settled. Answers the pages queued (to flush), or none.</summary>
    public static async Task<IReadOnlyList<string>> RunAsync(N.Core core, bool preview)
    {
        if (_ran || !TauriRescueRules.Due(preview, Environment.GetEnvironmentVariable("NOTIVELO_SOURCE"), AppSettings.TauriRescueDone, AppSettings.TauriRescueRuns)) return Array.Empty<string>();
        _ran = true;
        var source = TauriRescueRules.SourceRoot(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData));
        if (source is null) { AppSettings.TauriRescueDone = true; return Array.Empty<string>(); }   // no old app data on this PC
        var copy = Path.Combine(AppSettings.Folder, "TauriRescue");
        var tally = new RescueTally();
        var queued = new List<string>();
        var found = 0;
        Reader? reader = null;
        try
        {
            var busy = await Task.Run(() => TauriRescueRules.CopyForReading(source, copy));
            tally.Unreadable += busy;
            var origins = TauriRescueRules.Origins(Directory.EnumerateDirectories(Path.Combine(copy, "EBWebView", "Default", "IndexedDB")).Select(Path.GetFileName).OfType<string>());
            foreach (var origin in origins)
            {
                reader?.Close();
                reader = await Reader.OpenAsync(copy, origin);
                if (reader is null) { tally.Unreadable++; continue; }
                foreach (var name in await reader.PageDatabasesAsync() ?? Array.Empty<string>())
                {
                    if (TauriRescueRules.PageId(name) is not { } pageId) continue;
                    found++;
                    var updates = await reader.UpdatesAsync(name);
                    if (updates is null) { tally.Unreadable++; continue; }
                    var outcome = await Task.Run(() =>
                    {
                        try { return core.ApplyRescuedUpdates(pageId, updates); }
                        catch (Exception) { return N.RescueOutcome.RetryLater; }
                    });
                    tally.Add(outcome);
                    if (outcome == N.RescueOutcome.Queued) queued.Add(pageId);
                }
            }
        }
        catch (Exception e)
        {
            BoxTextView.Log("tauri rescue", e);
            tally.Unreadable++;
        }
        finally
        {
            reader?.Close();
            try { if (Directory.Exists(copy)) Directory.Delete(copy, true); } catch (Exception) { }
        }
        AppSettings.TauriRescueRuns++;
        if (tally.Finished) AppSettings.TauriRescueDone = true;
        if (found > 0 || !tally.Finished) BoxTextView.LogText("tauri rescue", $"{found} old page databases; {tally.Line}");
        return queued;
    }

    /// <summary>A hidden WebView2 on the copied profile, showing a blank page under the old origin.</summary>
    private sealed class Reader
    {
        private readonly CoreWebView2Controller _controller;
        private readonly CoreWebView2 _web;
        private readonly Dictionary<string, TaskCompletionSource<JsonElement?>> _waiting = new();
        private int _next;

        private Reader(CoreWebView2Controller controller)
        {
            _controller = controller;
            _web = controller.CoreWebView2;
            _web.WebMessageReceived += (_, e) =>
            {
                try
                {
                    using var doc = JsonDocument.Parse(e.WebMessageAsJson);
                    var id = doc.RootElement.GetProperty("id").GetString() ?? "";
                    if (!_waiting.Remove(id, out var tcs)) return;
                    tcs.TrySetResult(doc.RootElement.GetProperty("ok").GetBoolean() ? doc.RootElement.GetProperty("r").Clone() : null);
                }
                catch (Exception) { }
            };
        }

        public static async Task<Reader?> OpenAsync(string userDataFolder, string origin)
        {
            if (MainWindow.Instance is not { } window) return null;
            var hwnd = WinRT.Interop.WindowNative.GetWindowHandle(window);
            // WEBVIEW2_USER_DATA_FOLDER (set for the print view) would win over the folder given here: point it at the copy while the environment is made.
            var before = Environment.GetEnvironmentVariable("WEBVIEW2_USER_DATA_FOLDER");
            CoreWebView2Environment env;
            try
            {
                Environment.SetEnvironmentVariable("WEBVIEW2_USER_DATA_FOLDER", userDataFolder);
                env = await CoreWebView2Environment.CreateWithOptionsAsync(null, userDataFolder, new CoreWebView2EnvironmentOptions()).AsTask().WaitAsync(TimeSpan.FromSeconds(30));
            }
            finally { Environment.SetEnvironmentVariable("WEBVIEW2_USER_DATA_FOLDER", before); }
            var controller = await env.CreateCoreWebView2ControllerAsync(CoreWebView2ControllerWindowReference.CreateFromWindowHandle((ulong)hwnd)).AsTask().WaitAsync(TimeSpan.FromSeconds(30));
            controller.IsVisible = false;
            var web = controller.CoreWebView2;
            web.Settings.AreDevToolsEnabled = false;
            web.AddWebResourceRequestedFilter(origin + "/*", CoreWebView2WebResourceContext.All);
            web.WebResourceRequested += (_, e) =>
            {
                var html = System.Text.Encoding.UTF8.GetBytes("<!doctype html><meta charset=\"utf-8\"><title>Notivelo</title>");
                var stream = new MemoryStream(html).AsRandomAccessStream();
                e.Response = env.CreateWebResourceResponse(stream, 200, "OK", "Content-Type: text/html; charset=utf-8");
            };
            var loaded = new TaskCompletionSource<bool>();
            web.NavigationCompleted += (_, e) => loaded.TrySetResult(e.IsSuccess);
            web.Navigate(origin + "/notivelo-rescue.html");
            bool ok;
            try { ok = await loaded.Task.WaitAsync(TimeSpan.FromSeconds(30)); } catch (TimeoutException) { ok = false; }
            if (!ok) { try { controller.Close(); } catch (Exception) { } return null; }
            return new Reader(controller);
        }

        /// <summary>Run an async script body in the page; its result as JSON, or null when it threw or took over a minute.</summary>
        private async Task<JsonElement?> RunAsync(string body, string name)
        {
            var id = (++_next).ToString();
            var tcs = new TaskCompletionSource<JsonElement?>();
            _waiting[id] = tcs;
            var script = "(async () => { const name = " + JsonSerializer.Serialize(name) + "; try { const r = await (async () => { " + body + " })(); "
                + "chrome.webview.postMessage({ id: " + JsonSerializer.Serialize(id) + ", ok: true, r }); } catch (e) { "
                + "chrome.webview.postMessage({ id: " + JsonSerializer.Serialize(id) + ", ok: false }); } })();";
            await _web.ExecuteScriptAsync(script);
            try { return await tcs.Task.WaitAsync(TimeSpan.FromSeconds(60)); }
            catch (TimeoutException) { _waiting.Remove(id); return null; }
        }

        public async Task<string[]?> PageDatabasesAsync()
        {
            var r = await RunAsync("const dbs = await indexedDB.databases(); return dbs.map(d => d.name).filter(n => typeof n === 'string' && n.startsWith('"
                + TauriRescueRules.Prefix + "'));", "");
            return r is { ValueKind: JsonValueKind.Array } a ? a.EnumerateArray().Select(e => e.GetString()).OfType<string>().ToArray() : null;
        }

        /// <summary>A database's Yjs updates, oldest first; null when it couldn't be read.</summary>
        public async Task<byte[][]?> UpdatesAsync(string name)
        {
            var r = await RunAsync(ReadScript, name);
            if (r is not { ValueKind: JsonValueKind.Array } a) return null;
            try { return a.EnumerateArray().Select(e => Convert.FromBase64String(e.GetString() ?? "")).ToArray(); }
            catch (FormatException) { return null; }
        }

        public void Close()
        {
            _waiting.Clear();
            try { _controller.Close(); } catch (Exception) { }
        }

        // y-indexeddb: object store 'updates', auto-increment keys, Uint8Array rows. A database that isn't there is not created by looking.
        private const string ReadScript = """
            const db = await new Promise((ok, fail) => {
              const r = indexedDB.open(name);
              r.onupgradeneeded = () => r.transaction.abort();
              r.onsuccess = () => ok(r.result);
              r.onerror = () => fail(r.error);
              r.onblocked = () => fail(new Error('blocked'));
            });
            try {
              if (!db.objectStoreNames.contains('updates')) return [];
              const all = await new Promise((ok, fail) => {
                const q = db.transaction('updates', 'readonly').objectStore('updates').getAll();
                q.onsuccess = () => ok(q.result);
                q.onerror = () => fail(q.error);
              });
              const out = [];
              for (const u of all) {
                const b = u instanceof Uint8Array ? u : (u instanceof ArrayBuffer ? new Uint8Array(u) : null);
                if (!b) continue;
                let s = '';
                for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
                out.push(btoa(s));
              }
              return out;
            } finally { db.close(); }
            """;
    }
}
