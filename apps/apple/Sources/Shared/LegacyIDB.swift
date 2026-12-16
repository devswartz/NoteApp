// The old app's page databases (final-release-plan §6.1 R2, §6.2): the web-view apps this one replaces kept every page they
// had open as Yjs updates in IndexedDB (y-indexeddb, databases `noteapp-page-<pageId>`, object store `updates`). Edits made
// offline that never reached the server before the update sit only there.
//
// WebKit keeps IndexedDB per origin, in the app's own website data store, which the update keeps: the Capacitor app on iPhone
// and iPad ran at `capacitor://localhost`, the Tauri app on the Mac (App Store and direct download) at `tauri://localhost`.
// This reader is a hidden WKWebView on the default data store that serves a tiny page under that same origin through a
// scheme handler (WebKit lets an app handle any scheme it doesn't own), so its IndexedDB is the old app's.
// See docs/rewrite/status/notes/offline-rescue.md (what is confirmed only on a device).
import Foundation
import WebKit

@MainActor
final class LegacyIDB: NSObject {
    /// The old app's scheme: Capacitor on iPhone and iPad, Tauri on the Mac.
    #if os(iOS)
    static let oldScheme = "capacitor"
    #else
    static let oldScheme = "tauri"
    #endif
    static let prefix = "noteapp-page-"

    /// The page id of a y-indexeddb page database, or nil for anything else.
    nonisolated static func pageId(database name: String) -> String? {
        guard name.hasPrefix(prefix) else { return nil }
        let id = String(name.dropFirst(prefix.count))
        return id.isEmpty ? nil : id
    }

    private let scheme: String
    private let dataStore: WKWebsiteDataStore
    private var view: WKWebView?
    private var loaded: CheckedContinuation<Bool, Never>?

    /// `dataStore`: the old app's (the default store); tests pass a non-persistent one.
    init(scheme: String = LegacyIDB.oldScheme, dataStore: WKWebsiteDataStore = .default()) {
        self.scheme = scheme
        self.dataStore = dataStore
    }

    /// Load the page under the old origin. False when it couldn't (no web content process in `timeout` seconds; a cold web process is slow on old hardware).
    func open(timeout: TimeInterval = 30) async -> Bool {
        if view != nil { return true }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = dataStore
        config.setURLSchemeHandler(PageServer(), forURLScheme: scheme)
        let v = WKWebView(frame: CGRect(x: 0, y: 0, width: 1, height: 1), configuration: config)
        v.navigationDelegate = self
        view = v
        let ok = await withCheckedContinuation { (c: CheckedContinuation<Bool, Never>) in
            loaded = c
            v.load(URLRequest(url: URL(string: "\(scheme)://localhost/notivelo-rescue.html")!))
            DispatchQueue.main.asyncAfter(deadline: .now() + timeout) { [weak self] in self?.finish(false) }
        }
        if !ok { close() }
        return ok
    }

    private func finish(_ ok: Bool) {
        loaded?.resume(returning: ok)
        loaded = nil
    }

    func close() {
        view?.stopLoading()
        view?.navigationDelegate = nil
        view = nil
    }

    /// Run a script body (it may `await`) in the page; nil when it threw or there is no page.
    func run(_ body: String, _ arguments: [String: Any] = [:]) async -> Any? {
        guard let view else { return nil }
        return try? await view.callAsyncJavaScript(body, arguments: arguments, in: nil, contentWorld: .page)
    }

    /// The names of the page databases (`noteapp-page-*`).
    func pageDatabases() async -> [String] {
        let names = await run("""
        const dbs = await indexedDB.databases();
        return dbs.map(d => d.name).filter(n => typeof n === 'string' && n.startsWith('\(Self.prefix)'));
        """) as? [String]
        return names ?? []
    }

    /// A database's Yjs updates, oldest first. Nil when it couldn't be read; empty when it has none.
    func updates(_ name: String) async -> [Data]? {
        let rows = await run("""
        // open() creates a database that isn't there, and WebKit can keep one whose creation was aborted: look first.
        const known = await indexedDB.databases();
        if (!known.some(d => d.name === name)) throw new Error('no such database');
        const db = await new Promise((ok, fail) => {
          const r = indexedDB.open(name);
          // Raced away since the look: abort the creation.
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
        """, ["name": name]) as? [String]
        return rows?.compactMap { Data(base64Encoded: $0) }
    }

    /// Delete a database. True when it is gone.
    func delete(_ name: String) async -> Bool {
        let ok = await run("""
        return await new Promise(ok => {
          const r = indexedDB.deleteDatabase(name);
          r.onsuccess = () => ok(true);
          r.onerror = () => ok(false);
          r.onblocked = () => ok(false);
        });
        """, ["name": name]) as? Bool
        return ok ?? false
    }
}

extension LegacyIDB: WKNavigationDelegate {
    nonisolated func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        _Concurrency.Task { @MainActor in self.finish(true) }
    }

    nonisolated func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        _Concurrency.Task { @MainActor in self.finish(false) }
    }

    nonisolated func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        _Concurrency.Task { @MainActor in self.finish(false) }
    }

    nonisolated func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        _Concurrency.Task { @MainActor in self.finish(false) }
    }
}

/// Serves the one tiny page (the scripts come from the app through `callAsyncJavaScript`).
private final class PageServer: NSObject, WKURLSchemeHandler {
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let html = Data("<!doctype html><meta charset=\"utf-8\"><title>Notivelo</title>".utf8)
        let url = task.request.url ?? URL(string: "about:blank")!
        task.didReceive(URLResponse(url: url, mimeType: "text/html", expectedContentLength: html.count, textEncodingName: "utf-8"))
        task.didReceive(html)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
