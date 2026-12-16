import Foundation
import NotiveloCore
import UserNotifications
#if os(iOS)
import UIKit
#else
import AppKit
#endif

/// Pushes (reminders, mentions, comments; whatever the server's APNs channel sends) on iOS and the Mac: the device token goes
/// to the server after sign-in, the REMINDER category carries the snooze actions, a tap opens the page or task (`url` in the
/// payload). The Mac uses the same bundle id, so it registers with platform "ios": the server's APNs channel sends to it with the
/// same topic and finds sandbox or production by itself (server/reminders/apns.ts).
enum Push {
    static let tokenKey = "pushDeviceToken"
    /// The hex token APNs gave this install (kept so it can be sent again after a sign-in and removed at sign-out).
    static var token: String? { UserDefaults.standard.string(forKey: tokenKey) }
    /// Set by the app once the session exists; a link from a tapped push that arrived earlier waits here.
    static var openLink: ((DeepLink) -> Void)? {
        didSet { if let link = pendingLink, let open = openLink { pendingLink = nil; open(link) } }
    }
    private static var pendingLink: DeepLink?

    static func open(_ path: String) {
        guard let url = URL(string: SessionModel.production + path), let link = DeepLink.parse(url) else { return }
        if let open = openLink { open(link) } else { pendingLink = link }
    }

    /// The categories and the delegate; called as the app starts (before launch finishes, so a tap that launched the app
    /// reaches the delegate).
    static func start() {
        let actions = [("10m", "Snooze 10 minutes"), ("1h", "Snooze 1 hour"), ("tomorrow", "Tomorrow morning")]
            .map { UNNotificationAction(identifier: $0.0, title: $0.1, options: []) }
        let reminder = UNNotificationCategory(identifier: "REMINDER", actions: actions, intentIdentifiers: [], options: [])
        let center = UNUserNotificationCenter.current()
        center.setNotificationCategories([reminder])
        center.delegate = PushCenter.shared
    }

    /// Ask for alert, sound and badge once (the badge prompt is part of it), then register with APNs. Without the
    /// permission nothing is registered.
    static func askAndRegister() {
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in
            switch settings.authorizationStatus {
            case .notDetermined:
                center.requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
                    if granted { DispatchQueue.main.async { registerWithAPNs() } }
                }
            case .authorized, .provisional:
                DispatchQueue.main.async { registerWithAPNs() }
            default:
                #if os(iOS)
                if settings.authorizationStatus == .ephemeral { DispatchQueue.main.async { registerWithAPNs() } }
                #endif
                break
            }
        }
    }

    private static func registerWithAPNs() {
        #if os(iOS)
        UIApplication.shared.registerForRemoteNotifications()
        #else
        NSApplication.shared.registerForRemoteNotifications()
        #endif
    }

    /// The app delegates pass APNs' token here.
    static func didRegister(_ deviceToken: Data) {
        let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
        UserDefaults.standard.set(hex, forKey: tokenKey)
        NotificationCenter.default.post(name: .pushTokenChanged, object: nil)
    }
}

/// Banners while the app is in front, taps and the snooze actions (both platforms).
final class PushCenter: NSObject, UNUserNotificationCenterDelegate {
    static let shared = PushCenter()

    /// A push that arrives while the app is in front still shows as a banner.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        let info = response.notification.request.content.userInfo
        let action = response.actionIdentifier
        if action == UNNotificationDefaultActionIdentifier {
            if let path = info["url"] as? String {
                DispatchQueue.main.async {
                    #if os(macOS)
                    NSApp.activate()
                    #endif
                    Push.open(path)
                }
            }
            completionHandler()
        } else if let token = info["snoozeToken"] as? String, ["10m", "1h", "tomorrow"].contains(action) {
            // The snooze token is the credential: no sign-in is needed, the app need not open.
            let server = UserDefaults.standard.bool(forKey: "useStaging") ? SessionModel.staging : SessionModel.production
            #if os(iOS)
            var task: UIBackgroundTaskIdentifier = .invalid
            task = UIApplication.shared.beginBackgroundTask { UIApplication.shared.endBackgroundTask(task) }
            #endif
            DispatchQueue.global(qos: .userInitiated).async {
                _ = try? Core(serverUrl: server).snoozeReminder(snoozeToken: token, option: action)
                DispatchQueue.main.async {
                    #if os(iOS)
                    if task != .invalid { UIApplication.shared.endBackgroundTask(task) }
                    #endif
                    completionHandler()
                }
            }
        } else {
            completionHandler()
        }
    }
}

#if os(iOS)
final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        Push.start()
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Push.didRegister(deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {}
}
#endif

extension Notification.Name {
    static let pushTokenChanged = Notification.Name("pushTokenChanged")
}
