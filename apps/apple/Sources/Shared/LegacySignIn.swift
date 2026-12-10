import Foundation
import Security

/// The one-time sign-in import from the app this one replaces (final-release-plan §5.4, risk R1;
/// docs/rewrite/status/notes/signin-import-apple.md).
///
/// On a launch with no native token, the old app's refresh token is looked up in the keychain:
/// - **iOS, Capacitor 1.5.x** (same bundle id, so the keychain survives the update): `@aparajita/capacitor-secure-storage` 8
///   stores through KeychainSwift a generic password with **no service**, account `capacitor-storage_noteapp.refreshToken`
///   (the plugin's default key prefix + the app's key), the raw token as UTF-8 data, not synchronizable, in the app's default
///   access group. The unprefixed account is tried too, and a JSON-quoted value is unwrapped.
/// - **Mac App Store, Tauri 1.5.x**: the `keyring` crate's generic password, service `com.devswartz.notivelo`, account
///   `noteapp.refreshToken@<server>` (plus the variants with a trailing slash and without a server), in the login keychain.
/// The token is forked on the server (`Core.importSession`, `POST /auth/fork`) into a new token family, stored in the native
/// keychain by the core's `TokenListener`, and only then is the old item deleted. A rejected token (401) deletes the old item;
/// no network keeps it for the next launch.
///
/// Plain values and closures, so the unit tests run it without the core or an app host.
enum LegacySignIn {
    /// Where an old token was found (enough to delete exactly that item).
    struct Found: Equatable {
        let service: String?
        let account: String
        let token: String
    }

    /// What the server said to the fork.
    enum ForkAnswer {
        /// A new session; the core's `TokenListener` has stored its refresh token.
        case imported
        /// The old token is no good (expired, revoked, rotated away): sign in by hand.
        case rejected
        /// No network, a timeout, 429/5xx or another answer: try again at the next launch.
        case unreachable
    }

    enum Result: Equatable {
        /// A native token is already kept: nothing to import.
        case notNeeded
        /// No old item.
        case nothingFound
        /// Signed in on a new token family; the old item is deleted.
        case imported
        /// The old token was rejected and deleted: the normal sign-in shows.
        case rejected
        /// Not reached (or the new token couldn't be confirmed stored): the old item stays for the next launch.
        case retryLater
    }

    static let production = "https://app.notiveloapp.com"
    static let capacitorKey = "noteapp.refreshToken"
    static let capacitorPrefix = "capacitor-storage_"
    static let tauriService = "com.devswartz.notivelo"

    /// The places to look, in order, for `server`. The Capacitor item isn't namespaced by server and the store app only ever
    /// talked to production, so it is only tried for production (never forked against staging, where it would be rejected and
    /// then deleted).
    static func candidates(server: String) -> [(service: String?, account: String)] {
        var out: [(String?, String)] = []
        if server == production {
            out.append((nil, capacitorPrefix + capacitorKey))
            out.append((nil, capacitorKey))
        }
        let bare = server.hasSuffix("/") ? String(server.dropLast()) : server
        for s in [bare, bare + "/"] { out.append((tauriService, "\(capacitorKey)@\(s)")) }
        out.append((tauriService, capacitorKey))
        return out
    }

    /// The stored value as a token: trimmed, a JSON string unwrapped (the plugin's `set` stores JSON), nil if empty.
    static func token(from data: Data) -> String? {
        guard var s = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty else {
            return nil
        }
        if s.hasPrefix("\""), let unwrapped = try? JSONDecoder().decode(String.self, from: Data(s.utf8)) { s = unwrapped }
        return s.isEmpty ? nil : s
    }

    /// The import itself. `find`: the old item, if any. `fork`: `Core.importSession` (blocks). `newTokenStored`: the native
    /// keychain now holds a token. `delete`: removes the old item.
    static func run(hasNativeToken: Bool,
                    find: () -> Found?,
                    fork: (String) -> ForkAnswer,
                    newTokenStored: () -> Bool,
                    delete: (Found) -> Void) -> Result {
        if hasNativeToken { return .notNeeded }
        guard let old = find() else { return .nothingFound }
        switch fork(old.token) {
        case .imported:
            // Only once the new family's token is safely kept: otherwise the old item is the only sign-in left.
            guard newTokenStored() else { return .retryLater }
            delete(old)
            return .imported
        case .rejected:
            delete(old)
            return .rejected
        case .unreachable:
            return .retryLater
        }
    }

    // MARK: Keychain

    private static func query(service: String?, account: String) -> [String: Any] {
        var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                kSecAttrAccount as String: account]
        if let service {
            q[kSecAttrService as String] = service
        } else {
            // The Capacitor item: KeychainSwift adds the attribute only when syncing; match either way.
            q[kSecAttrSynchronizable as String] = kSecAttrSynchronizableAny
        }
        return q
    }

    /// The first old item found for `server`. Never logs the token.
    static func findInKeychain(server: String) -> Found? {
        for c in candidates(server: server) {
            var q = query(service: c.service, account: c.account)
            q[kSecReturnData as String] = true
            q[kSecMatchLimit as String] = kSecMatchLimitOne
            var out: CFTypeRef?
            guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data,
                  let token = token(from: data) else { continue }
            return Found(service: c.service, account: c.account, token: token)
        }
        return nil
    }

    static func deleteFromKeychain(_ found: Found) {
        SecItemDelete(query(service: found.service, account: found.account) as CFDictionary)
    }
}

#if DEBUG
import SwiftUI

extension LegacySignIn {
    /// UI-test probe (`-legacyImportProbe YES`, LegacySignInProbeTests): inside the app, with its real keychain entitlements,
    /// plant an item the way each old app wrote it, run the import with a stand-in fork (no network), and say what happened.
    /// "ok" when each planted item was found with its token, forked, and deleted afterwards.
    static func probe() -> String {
        let server = production
        var steps: [String] = []
        let planted: [(service: String?, account: String, value: String)] = [
            (nil, capacitorPrefix + capacitorKey, "probe-capacitor"),
            (tauriService, "\(capacitorKey)@\(server)", "probe-tauri"),
        ]
        for p in planted {
            var item: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                       kSecAttrAccount as String: p.account,
                                       kSecValueData as String: Data(p.value.utf8),
                                       kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
            if let s = p.service { item[kSecAttrService as String] = s }
            var del = item
            del.removeValue(forKey: kSecValueData as String)
            del.removeValue(forKey: kSecAttrAccessible as String)
            SecItemDelete(del as CFDictionary)
            let status = SecItemAdd(item as CFDictionary, nil)
            guard status == errSecSuccess else { return "plant failed \(status)" }
            var forked: String?
            let r = run(hasNativeToken: false, find: { findInKeychain(server: server) },
                        fork: { forked = $0; return .imported }, newTokenStored: { true }, delete: deleteFromKeychain)
            guard r == .imported, forked == p.value else { return "\(p.account): \(r), forked the wrong value" }
            if findInKeychain(server: server) != nil { return "\(p.account): still there after the import" }
            steps.append(p.service == nil ? "capacitor" : "tauri")
        }
        return "ok " + steps.joined(separator: ",")
    }
}

/// Shows `LegacySignIn.probe()` for the UI test (DEBUG builds, `-legacyImportProbe YES` only).
struct LegacySignInProbeLabel: View {
    @State private var result = "probing"
    var body: some View {
        Text(result)
            .font(.caption)
            .accessibilityIdentifier("legacy-probe")
            .accessibilityLabel(result)
            .onAppear { result = LegacySignIn.probe() }
    }
}
#endif
