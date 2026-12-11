import Foundation
import NotiveloCore
import Security
import SwiftUI
import LocalAuthentication

// Locked pages: the unlock prompt that stands in for a locked page, and Face ID for it.
// Core: `unlockLockedNotes`, `registerUnlockDevice`, `unlockLockedNotesWithDevice`, `keepLockedNotesUnlocked`, `lockLockedNotes`
// (docs/rewrite/status/core.md, "For apple: locked pages").

/// Face ID for the locked pages. After a password unlock the core hands out a device id and secret once; they are kept in the
/// keychain behind the biometric check (this device only) with a random install id. iPad, iPhone and the Mac (Touch ID; the
/// Mac needs the data protection keychain for an item behind biometrics).
enum DeviceUnlock {
    struct Credential {
        let id: String
        let secret: String
    }

    private static let service = "com.devswartz.notivelo.native.unlock"

    /// This device can check a face or finger.
    static var available: Bool {
        var error: NSError?
        return LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
    }

    /// What the device checks with: "Face ID", "Touch ID" or "Optic ID".
    static var name: String {
        let context = LAContext()
        var error: NSError?
        _ = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
        switch context.biometryType {
        case .touchID: return "Touch ID"
        case .opticID: return "Optic ID"
        default:
            #if os(macOS)
            return "Touch ID"
            #else
            return "Face ID"
            #endif
        }
    }

    /// The Lucide icon for `name`.
    static var icon: String { name == "Touch ID" ? "fingerprint-pattern" : "scan-face" }

    /// Made once per install (at least 16 characters, as the server asks).
    static var installId: String {
        let key = "lockInstallId"
        if let s = UserDefaults.standard.string(forKey: key), s.count >= 16 { return s }
        let s = UUID().uuidString + UUID().uuidString
        UserDefaults.standard.set(s, forKey: key)
        return s
    }

    private static func flag(_ account: String) -> String { "lockDevice \(account)" }

    /// A secret is kept for this server (asking the keychain would show the Face ID sheet, so this is a flag).
    static func has(account: String) -> Bool { available && UserDefaults.standard.bool(forKey: flag(account)) }

    private static func query(_ account: String) -> [String: Any] {
        var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                kSecAttrService as String: service,
                                kSecAttrAccount as String: account]
        #if os(macOS)
        q[kSecUseDataProtectionKeychain as String] = true
        #endif
        return q
    }

    static func forget(account: String) {
        SecItemDelete(query(account) as CFDictionary)
        UserDefaults.standard.removeObject(forKey: flag(account))
    }

    static func store(id: String, secret: String, account: String) {
        forget(account: account)
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, .biometryCurrentSet, nil) else { return }
        var add = query(account)
        add[kSecValueData as String] = Data("\(id)\n\(secret)".utf8)
        add[kSecAttrAccessControl as String] = access
        if SecItemAdd(add as CFDictionary, nil) == errSecSuccess {
            UserDefaults.standard.set(true, forKey: flag(account))
        }
    }

    /// Reads the secret: the system asks for Face ID. `done` runs on the main thread, with nil when it was cancelled or is gone.
    static func read(account: String, done: @escaping (Credential?) -> Void) {
        DispatchQueue.global(qos: .userInitiated).async {
            let context = LAContext()
            context.localizedReason = "Unlock your locked pages"
            var q = query(account)
            q[kSecReturnData as String] = true
            q[kSecMatchLimit as String] = kSecMatchLimitOne
            q[kSecUseAuthenticationContext as String] = context
            var out: CFTypeRef?
            let status = SecItemCopyMatching(q as CFDictionary, &out)
            var credential: Credential?
            if status == errSecSuccess, let data = out as? Data, let text = String(data: data, encoding: .utf8) {
                let parts = text.split(separator: "\n", maxSplits: 1).map(String.init)
                if parts.count == 2 { credential = Credential(id: parts[0], secret: parts[1]) }
            } else if status == errSecItemNotFound {
                // The face or finger set changed: the keychain dropped the item.
                forget(account: account)
            }
            DispatchQueue.main.async { done(credential) }
        }
    }
}

/// A locked page, until this sign-in unlocks the locked pages: the password (and Face ID when this device has it).
struct UnlockPrompt: View {
    let palette: Palette
    /// The page's title (the web heads the screen with it); nil: "Locked page".
    var title: String?
    /// "Forgot the password?": Settings ▸ Security (nil: the link isn't shown).
    var forgot: (() -> Void)?
    @Environment(SessionModel.self) private var session
    @State private var now = Date()
    private static let clock: DateFormatter = {
        let f = DateFormatter()
        f.setLocalizedDateFormatFromTemplate("jmm")
        return f
    }()
    @State private var password = ""
    @State private var error: String?
    @State private var busy = false
    @State private var triedFace = false
    @FocusState private var focused: Bool
    let theme = Theme.shared

    var body: some View {
        let p = palette
        let face = DeviceUnlock.has(account: session.serverURL)
        let status = session.lockStatus
        let blockedUntil = status?.blockedUntil.flatMap { Due.instant($0) }
        let blocked = blockedUntil.map { $0 > now } ?? false
        VStack(spacing: 8) {
            Icon("lock", 28, p.textMuted.color)
            Text(title.map { $0.isEmpty ? "Untitled" : $0 } ?? "Locked page").font(.web(22, 700)).foregroundStyle(p.text.color)
                .multilineTextAlignment(.center)
            Text("This page is locked. Enter your locked-notes password to open it.")
                .font(.web(14)).foregroundStyle(p.textMuted.color).multilineTextAlignment(.center)
            DialogField(label: nil, placeholder: "Locked-notes password", text: $password, secure: true, focused: $focused) { send() }
                .frame(width: 280)
                .padding(.top, 8)
                .disabled(blocked || status?.hasPassword == false)
            if let error {
                Text(error).font(.web(12.5)).foregroundStyle(p.danger.color).multilineTextAlignment(.center)
                    .frame(maxWidth: 300)
            }
            // The tries left, or the pause after too many wrong ones (LockedNotes.tsx).
            if blocked, let until = blockedUntil {
                Text("Too many wrong tries. You can try again at \(Self.clock.string(from: until)).")
                    .font(.web(12.5)).foregroundStyle(p.danger.color).multilineTextAlignment(.center).frame(maxWidth: 300)
            } else if let status, status.failures > 0 {
                let left = status.triesBeforeLockout
                Text("\(left) \(left == 1 ? "try" : "tries") left before unlocking is paused for 15 minutes.")
                    .font(.web(12.5)).foregroundStyle(p.warn.color).multilineTextAlignment(.center).frame(maxWidth: 300)
            }
            HStack(spacing: 8) {
                if face {
                    Button { useFace() } label: {
                        HStack(spacing: 6) {
                            Icon(DeviceUnlock.icon, 15, p.text.color)
                            Text(DeviceUnlock.name).font(.web(14, 500)).foregroundStyle(p.text.color)
                        }
                        .padding(.horizontal, 12).frame(height: 32)
                        .background(theme.chrome.bgElevated.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(theme.chrome.border.color, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                    .disabled(busy)
                }
                DialogButton(title: "Unlock", style: .primary, enabled: !password.isEmpty && !busy && !blocked) { send() }
            }
            .padding(.top, 4)
            HStack(spacing: 0) {
                Text("Unlocking opens all your locked pages until they lock again (after 5 minutes without activity). ")
                    .foregroundStyle(p.textMuted.color)
                + Text(forgot == nil ? "" : "Forgot the password?").foregroundStyle(p.accent.color)
            }
            .font(.web(12.5))
            .multilineTextAlignment(.center)
            .frame(maxWidth: 340)
            .padding(.top, 8)
            .onTapGesture { forgot?() }
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        // The pause ends on its own: check again every 15 seconds while it lasts.
        .onReceive(Timer.publish(every: 15, on: .main, in: .common).autoconnect()) { now = $0 }
        .onAppear {
            session.loadLockStatus()
            if face && !triedFace {
                triedFace = true
                useFace()
            } else {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { focused = true }
            }
        }
    }

    private func send() {
        guard !password.isEmpty, !busy else { return }
        busy = true
        error = nil
        session.unlock(password: password) { problem in
            busy = false
            if let problem {
                error = problem
                password = ""
            }
        }
    }

    private func useFace() {
        guard !busy else { return }
        busy = true
        error = nil
        session.unlockWithDevice { problem in
            busy = false
            if let problem { error = problem }
        }
    }
}
