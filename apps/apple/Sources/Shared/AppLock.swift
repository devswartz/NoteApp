import LocalAuthentication
import Observation
import SwiftUI
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

// The optional app lock (src/components/shell/AppLockSettings.tsx, platform.appLock in src/platform/capacitor.ts):
// Settings > Security > This device > "Lock with Face ID". When on, the app asks to unlock when it opens and when it has
// been in the background for more than a minute (RELOCK_AFTER_MS), and a cover hides the page in the app switcher.
// Unlocking is the device's own check: Face ID or Touch ID, then the passcode.
// The Mac (native only: today's Tauri app has no app lock): "Lock with Touch ID" asks when the app opens, at once when the
// Mac sleeps, its screen sleeps or locks or another user takes over, and when the app was hidden (Command-H) for more than a
// minute. Switching to another app does not lock, and no cover shows then (a desktop keeps its windows visible).

@Observable
final class AppLock {
    static let shared = AppLock()
    static let relockAfter: TimeInterval = 60
    private static let key = "appLockEnabled"

    private(set) var enabled: Bool
    /// The lock is showing and not yet opened.
    private(set) var locked: Bool
    private(set) var error: String?
    private var checking = false
    private var leftAt: Date?

    private init() {
        let on = UserDefaults.standard.bool(forKey: Self.key)
        enabled = on
        locked = on
    }

    /// What the device offers: "Face ID", "Touch ID", "Optic ID", "Passcode", or nil when nothing is set up.
    static var method: String? {
        let context = LAContext()
        var error: NSError?
        if context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) {
            switch context.biometryType {
            case .faceID: return "Face ID"
            case .touchID: return "Touch ID"
            case .opticID: return "Optic ID"
            default: return "Biometrics"
            }
        }
        #if os(macOS)
        return LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) ? "Password" : nil
        #else
        return LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) ? "Passcode" : nil
        #endif
    }

    /// Ask the device to unlock; `done` gets whether it worked (on the main thread).
    private static func authenticate(reason: String, done: @escaping (Bool, String?) -> Void) {
        let context = LAContext()
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, error in
            DispatchQueue.main.async {
                let quiet: [LAError.Code] = [.userCancel, .appCancel, .systemCancel]
                let cancelled = (error as? LAError).map { quiet.contains($0.code) } ?? false
                done(ok, ok || cancelled ? nil : error?.localizedDescription)
            }
        }
    }

    /// Turning it on asks for one successful unlock first (as the web's does).
    func setEnabled(_ on: Bool, done: @escaping (String?) -> Void) {
        guard on != enabled else { return done(nil) }
        Self.authenticate(reason: on ? "Turn on the app lock" : "Turn off the app lock") { ok, problem in
            if ok {
                self.enabled = on
                self.locked = false
                UserDefaults.standard.set(on, forKey: Self.key)
            }
            done(problem)
        }
    }

    func unlock() {
        guard enabled, locked, !checking else { return }
        checking = true
        error = nil
        Self.authenticate(reason: "Unlock Notivelo") { ok, problem in
            self.checking = false
            if ok { self.locked = false }
            self.error = problem
        }
    }

    /// Lock at once (the Mac sleeping or its screen locking; the palette's "Lock app").
    func lockNow() {
        guard enabled else { return }
        locked = true
        leftAt = nil
        askWhenShown = true
    }

    /// Locked by `lockNow` while away: ask once when the app is in front again (not on every activation after a cancel).
    private var askWhenShown = false

    #if os(macOS)
    /// The app was hidden (Command-H).
    func hidden() {
        guard enabled, leftAt == nil else { return }
        leftAt = Date()
    }

    /// The app is in front again: lock when it was hidden for more than a minute, and ask.
    func shown() {
        guard enabled else { return }
        if let at = leftAt, Date().timeIntervalSince(at) > Self.relockAfter { locked = true }
        let ask = leftAt != nil || askWhenShown
        leftAt = nil
        askWhenShown = false
        if locked && ask { unlock() }
    }
    #endif

    func scene(_ phase: ScenePhase) {
        guard enabled else { return }
        switch phase {
        case .background:
            if leftAt == nil { leftAt = Date() }
        case .active:
            let wasAway = leftAt != nil
            if let at = leftAt, Date().timeIntervalSince(at) > Self.relockAfter { locked = true }
            leftAt = nil
            // Only when coming back from the background: a cancelled prompt must not ask again by itself (Unlock does).
            if locked && wasAway { unlock() }
        default:
            break
        }
    }
}

/// The cover over the app: while it is locked, and while the app is not in front (the app switcher shows it).
struct AppLockOverlay: ViewModifier {
    @Environment(\.scenePhase) private var scenePhase
    @State private var lock = AppLock.shared
    let theme = Theme.shared

    private var showing: Bool {
        if LookData.state == "app-lock" { return true }
        #if os(macOS)
        return lock.enabled && lock.locked
        #else
        return lock.enabled && (lock.locked || scenePhase != .active)
        #endif
    }

    func body(content: Content) -> some View {
        content
            .overlay {
                if showing { cover.coversCanvas() }
            }
            #if os(macOS)
            .modifier(MacLockEvents(lock: lock))
            #else
            .onChange(of: scenePhase) { _, phase in lock.scene(phase) }
            #endif
            .onChange(of: showing) { _, on in
                // Put the keyboard away (the text field's focus) so typing does not go on under the cover.
                guard on else { return }
                #if canImport(UIKit)
                UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                #else
                NSApp.keyWindow?.makeFirstResponder(nil)
                #endif
            }
            .onAppear { if lock.locked && lock.enabled && LookData.state != "app-lock" && scenePhase == .active { lock.unlock() } }
    }

    private var cover: some View {
        let p = theme.chrome
        let method = AppLock.method ?? "Passcode"
        // "Unlock with Touch ID", but "with your password" (the Mac without Touch ID) or "your passcode".
        let how = method == "Password" || method == "Passcode" ? "your " + method.lowercased() : method
        return ZStack {
            p.bg.color.ignoresSafeArea()
            VStack(spacing: 10) {
                Icon("lock", 30, p.textMuted.color)
                Text("Notivelo is locked").font(.web(20, 650)).foregroundStyle(p.text.color)
                Text("Unlock with \(how) to continue.").font(.web(14)).foregroundStyle(p.textMuted.color)
                if let error = lock.error {
                    Text(error).font(.web(12.5)).foregroundStyle(p.danger.color).multilineTextAlignment(.center).frame(maxWidth: 300)
                }
                Button { lock.unlock() } label: {
                    HStack(spacing: 6) {
                        Icon(method == "Face ID" || method == "Optic ID" ? "scan-face" : "fingerprint-pattern", 16, .white)
                        Text("Unlock").font(.web(14, 500)).foregroundStyle(.white)
                    }
                    .padding(.horizontal, 18).frame(height: 38)
                    .background(p.accentSolid.color, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                }
                .buttonStyle(.plain)
                .padding(.top, 8)
            }
        }
    }
}

#if os(macOS)
/// The Mac's lock moments (see the top of this file).
private struct MacLockEvents: ViewModifier {
    let lock: AppLock

    func body(content: Content) -> some View {
        let ws = NSWorkspace.shared.notificationCenter
        content
            .onReceive(ws.publisher(for: NSWorkspace.willSleepNotification)) { _ in lock.lockNow() }
            .onReceive(ws.publisher(for: NSWorkspace.screensDidSleepNotification)) { _ in lock.lockNow() }
            .onReceive(ws.publisher(for: NSWorkspace.sessionDidResignActiveNotification)) { _ in lock.lockNow() }
            .onReceive(DistributedNotificationCenter.default().publisher(for: Notification.Name("com.apple.screenIsLocked"))) { _ in lock.lockNow() }
            .onReceive(NotificationCenter.default.publisher(for: NSApplication.didHideNotification)) { _ in lock.hidden() }
            // Back in front: ask once after a sleep, screen lock or a long hide (a cancelled prompt waits for Unlock).
            .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in lock.shown() }
    }
}
#endif
