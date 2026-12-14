import Foundation
import Security

/// The sign-in's refresh token in the keychain: a generic password, service
/// `com.devswartz.notivelo.native`, account = the server URL (so production and staging keep
/// their own). The old apps' tokens (Capacitor, Tauri) are imported once by `LegacySignIn`.
enum Keychain {
    static let service = "com.devswartz.notivelo.native"

    private static func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }

    static func read(account: String) -> String? {
        if ShotArgs.storeShots { return nil } // Debug store screenshots: the sign-in lasts this run only
        var q = query(account)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func write(_ value: String, account: String) {
        if ShotArgs.storeShots { return }
        let data = Data(value.utf8)
        let update: [String: Any] = [kSecValueData as String: data]
        let status = SecItemUpdate(query(account) as CFDictionary, update as CFDictionary)
        if status == errSecItemNotFound {
            var add = query(account)
            add[kSecValueData as String] = data
            add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            SecItemAdd(add as CFDictionary, nil)
        }
    }

    static func delete(account: String) {
        if ShotArgs.storeShots { return }
        SecItemDelete(query(account) as CFDictionary)
    }
}
