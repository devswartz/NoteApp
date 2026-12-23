import Security
import XCTest

/// `LegacySignIn` (compiled into this bundle on its own: no app host, no core): the old app's token is found where Capacitor and
/// Tauri keep it, forked, and its item is deleted only after the new token is stored; 401 deletes it; no network keeps it.
final class LegacySignInTests: XCTestCase {
    private let server = LegacySignIn.production
    private let capacitorAccount = "capacitor-storage_noteapp.refreshToken"

    // MARK: The flow (fake keychain and server)

    private final class Log { var items: [String] = [] }

    private func found(_ token: String = "old-token") -> LegacySignIn.Found {
        LegacySignIn.Found(service: nil, account: capacitorAccount, token: token)
    }

    func testImportForksStoresThenDeletesTheOldItem() {
        let log = Log()
        var stored = false
        let r = LegacySignIn.run(
            hasNativeToken: false,
            find: { self.found() },
            fork: { t in log.items.append("fork \(t)"); stored = true; return .imported },
            newTokenStored: { log.items.append("stored? \(stored)"); return stored },
            delete: { log.items.append("delete \($0.account)") })
        XCTAssertEqual(r, .imported)
        XCTAssertEqual(log.items, ["fork old-token", "stored? true", "delete \(capacitorAccount)"])
    }

    func testTheOldItemStaysWhenTheNewTokenIsntStored() {
        var deleted = false
        let r = LegacySignIn.run(hasNativeToken: false, find: { self.found() }, fork: { _ in .imported },
                                 newTokenStored: { false }, delete: { _ in deleted = true })
        XCTAssertEqual(r, .retryLater)
        XCTAssertFalse(deleted)
    }

    func testARejectedTokenIsDeleted() {
        var deleted: LegacySignIn.Found?
        let r = LegacySignIn.run(hasNativeToken: false, find: { self.found() }, fork: { _ in .rejected },
                                 newTokenStored: { XCTFail("not asked"); return false }, delete: { deleted = $0 })
        XCTAssertEqual(r, .rejected)
        XCTAssertEqual(deleted, found())
    }

    func testNoNetworkKeepsTheOldItemForTheNextLaunch() {
        var deleted = false
        let r = LegacySignIn.run(hasNativeToken: false, find: { self.found() }, fork: { _ in .unreachable },
                                 newTokenStored: { false }, delete: { _ in deleted = true })
        XCTAssertEqual(r, .retryLater)
        XCTAssertFalse(deleted)
    }

    func testNothingHappensWithANativeTokenOrNoOldItem() {
        var forked = false
        XCTAssertEqual(LegacySignIn.run(hasNativeToken: true, find: { self.found() }, fork: { _ in forked = true; return .imported },
                                        newTokenStored: { true }, delete: { _ in }), .notNeeded)
        XCTAssertEqual(LegacySignIn.run(hasNativeToken: false, find: { nil }, fork: { _ in forked = true; return .imported },
                                        newTokenStored: { true }, delete: { _ in }), .nothingFound)
        XCTAssertFalse(forked)
    }

    func testCandidatesAndValues() {
        let prod = LegacySignIn.candidates(server: server).map { "\($0.service ?? "-")|\($0.account)" }
        XCTAssertEqual(prod, ["-|capacitor-storage_noteapp.refreshToken", "-|noteapp.refreshToken",
                              "com.devswartz.notivelo|noteapp.refreshToken@https://app.notiveloapp.com",
                              "com.devswartz.notivelo|noteapp.refreshToken@https://app.notiveloapp.com/",
                              "com.devswartz.notivelo|noteapp.refreshToken"])
        // Staging never tries the (production-only, unnamespaced) Capacitor item.
        XCTAssertFalse(LegacySignIn.candidates(server: "https://staging.example").contains { $0.service == nil })
        XCTAssertEqual(LegacySignIn.token(from: Data("abc.def".utf8)), "abc.def")
        XCTAssertEqual(LegacySignIn.token(from: Data("\"abc.def\"".utf8)), "abc.def")
        XCTAssertEqual(LegacySignIn.token(from: Data(" abc \n".utf8)), "abc")
        XCTAssertNil(LegacySignIn.token(from: Data()))
    }

    // MARK: The real keychain: a planted Capacitor item takes the import path

    /// Plants the item the way KeychainSwift (inside @aparajita/capacitor-secure-storage 8) writes it: generic password, no
    /// service, account = prefix + key, raw UTF-8, afterFirstUnlockThisDeviceOnly.
    private func plantCapacitorItem(_ token: String) throws {
        #if os(macOS)
        // On a Mac this is the signed-in user's login keychain (the build Mac's), where the search would also see a real
        // Tauri item. The Capacitor item only exists on iOS: these two tests run on the simulator.
        throw XCTSkip("iOS only: would use the Mac user's login keychain")
        #else
        let item: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                   kSecAttrAccount as String: capacitorAccount,
                                   kSecValueData as String: Data(token.utf8),
                                   kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: capacitorAccount] as CFDictionary)
        let status = SecItemAdd(item as CFDictionary, nil)
        if status == errSecMissingEntitlement {
            throw XCTSkip("No keychain in this hostless test bundle (\(status)); the flow tests above still ran.")
        }
        XCTAssertEqual(status, errSecSuccess)
        #endif
    }

    func testAPlantedCapacitorItemIsFoundForkedAndDeleted() throws {
        try plantCapacitorItem("planted-token")
        defer { SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: capacitorAccount] as CFDictionary) }

        let old = LegacySignIn.findInKeychain(server: server)
        XCTAssertEqual(old, LegacySignIn.Found(service: nil, account: capacitorAccount, token: "planted-token"))
        XCTAssertNil(LegacySignIn.findInKeychain(server: "https://staging.example"))

        var forkedWith: String?
        let r = LegacySignIn.run(hasNativeToken: false, find: { LegacySignIn.findInKeychain(server: self.server) },
                                 fork: { forkedWith = $0; return .imported }, newTokenStored: { true },
                                 delete: LegacySignIn.deleteFromKeychain)
        XCTAssertEqual(r, .imported)
        XCTAssertEqual(forkedWith, "planted-token")
        XCTAssertNil(LegacySignIn.findInKeychain(server: server), "the old item is gone after the import")
    }

    func testAPlantedItemStaysWhenOffline() throws {
        try plantCapacitorItem("planted-token")
        defer { SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: capacitorAccount] as CFDictionary) }
        let r = LegacySignIn.run(hasNativeToken: false, find: { LegacySignIn.findInKeychain(server: self.server) },
                                 fork: { _ in .unreachable }, newTokenStored: { false }, delete: LegacySignIn.deleteFromKeychain)
        XCTAssertEqual(r, .retryLater)
        XCTAssertEqual(LegacySignIn.findInKeychain(server: server)?.token, "planted-token")
    }
}
