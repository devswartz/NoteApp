import Foundation
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

// "A new version is available" (PARITY row 66) on the App Store builds (iPhone, iPad, Mac App Store and TestFlight): the store's own
// lookup (`https://itunes.apple.com/lookup?bundleId=…`, public, it sends only the bundle id) says which version is live. A newer
// one shows the web's sticky toast ("A new version is available", src/components/AppUpdates.tsx) with an Update button that opens
// the store page and a close button; closing remembers that version, so it is not offered again until a newer one comes out. No
// network error says anything, and nothing here installs a thing: the store does.

enum StoreVersion {
    /// What the lookup found.
    struct Found: Equatable {
        let version: String
        let page: URL
    }

    private static let dismissedKey = "storeVersionDismissed"
    /// The check ran already in this launch (a second window does not ask again).
    static var checked = false

    /// `a` is a newer version than `b`, compared number by number ("1.10" > "1.9", "2" = "2.0"); parts that are not numbers count as 0.
    static func isNewer(_ a: String, than b: String) -> Bool {
        func parts(_ v: String) -> [Int] { v.split(separator: ".").map { Int($0.prefix { $0.isNumber }) ?? 0 } }
        let x = parts(a), y = parts(b)
        for i in 0..<max(x.count, y.count) {
            let l = i < x.count ? x[i] : 0, r = i < y.count ? y[i] : 0
            if l != r { return l > r }
        }
        return false
    }

    /// Reads the lookup's answer: its first result's `version` and store page (https, on Apple's store hosts only).
    static func parse(_ data: Data) -> Found? {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let first = (root["results"] as? [[String: Any]])?.first,
              let version = first["version"] as? String, !version.isEmpty,
              let link = first["trackViewUrl"] as? String, let page = URL(string: link),
              page.scheme == "https", let host = page.host,
              host == "apps.apple.com" || host == "itunes.apple.com" else { return nil }
        return Found(version: version, page: page)
    }

    /// This build came from the App Store or TestFlight. iOS: always (the only way an iOS build is installed here). Mac: it has a
    /// store receipt; a direct download does not (and gets the self-updater instead).
    static var fromStore: Bool {
        #if os(iOS)
        return true
        #else
        guard let receipt = Bundle.main.appStoreReceiptURL else { return false }
        return FileManager.default.fileExists(atPath: receipt.path)
        #endif
    }

    /// The version in the store when it is newer than this build and has not been closed, else nil (also on any error).
    static func newer() async -> Found? {
        guard fromStore, LookData.state == nil, !UserDefaults.standard.bool(forKey: "previewSignedIn"),
              let id = Bundle.main.bundleIdentifier,
              let current = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String else { return nil }
        var parts = URLComponents(string: "https://itunes.apple.com/lookup")
        var items = [URLQueryItem(name: "bundleId", value: id)]
        #if os(macOS)
        items.append(URLQueryItem(name: "entity", value: "macSoftware"))
        #endif
        parts?.queryItems = items
        guard let url = parts?.url else { return nil }
        var request = URLRequest(url: url, timeoutInterval: 15)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let found = parse(data), isNewer(found.version, than: current),
              UserDefaults.standard.string(forKey: dismissedKey) != found.version else { return nil }
        return found
    }

    static func dismiss(_ found: Found) { UserDefaults.standard.set(found.version, forKey: dismissedKey) }

    static func openStore(_ found: Found) {
        #if canImport(UIKit)
        UIApplication.shared.open(found.page)
        #else
        NSWorkspace.shared.open(found.page)
        #endif
    }
}

extension Shell {
    /// Once when the app opens: ask the store, and offer the new version when there is one.
    func checkStoreVersion() {
        guard !StoreVersion.checked else { return }
        StoreVersion.checked = true
        #if os(macOS) && !APP_STORE
        // A direct download updates itself (the Mac App Store and TestFlight builds get the banner below). App Store builds
        // (APP_STORE, apple-release.yml) do not even contain the updater (App Review guideline 2.4.5).
        if !StoreVersion.fromStore {
            Task { @MainActor in await SelfUpdater.shared.check(interactive: false) }
            return
        }
        #endif
        Task { @MainActor [weak self] in
            guard let found = await StoreVersion.newer() else { return }
            self?.sticky("A new version is available", action: (label: "Update", run: { StoreVersion.openStore(found) }),
                         dismiss: { StoreVersion.dismiss(found) })
        }
    }
}
