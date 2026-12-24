import Foundation
#if os(iOS)
import UIKit
import UIKit.UIGestureRecognizerSubclass
#else
import AppKit
#endif

/// The app's "someone is here" clock for locked pages (`LockIdleRule`). Before, the keep-alive went out every minute for as long as a
/// locked page was on screen, so a Mac or iPad left alone with its screen on kept the page readable.
/// Main thread only.
enum LockIdleWatch {
    private(set) static var lastActivity = now()
    static var lastKeepAlive = now()
    private static var installed = false

    static func now() -> TimeInterval { ProcessInfo.processInfo.systemUptime }

    /// A key, a click, a touch, a scroll or typed text.
    static func note() { lastActivity = now() }

    /// Unlocking is activity, and the server's clock starts then.
    static func unlocked() {
        lastActivity = now()
        lastKeepAlive = lastActivity
    }

    /// What to do now; a keep-alive is counted as sent.
    static func step() -> LockIdleRule.Step {
        let t = now()
        let s = LockIdleRule.next(now: t, lastActivity: lastActivity, lastKeepAlive: lastKeepAlive)
        if s == .keepAlive { lastKeepAlive = t }
        return s
    }

    /// Start noticing activity (once). Mac: the app's own key, mouse and scroll events. iPhone and iPad: touches in every window (a
    /// recogniser that only watches) and hardware or screen-keyboard typing (the text views call `note()`).
    static func install() {
        #if os(macOS)
        guard !installed else { return }
        installed = true
        NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel]) { event in
            note()
            return event
        }
        #else
        if !installed {
            installed = true
            NotificationCenter.default.addObserver(forName: UIWindow.didBecomeKeyNotification, object: nil, queue: .main) { n in
                if let w = n.object as? UIWindow { watch(w) }
            }
            NotificationCenter.default.addObserver(forName: UITextView.textDidChangeNotification, object: nil, queue: .main) { _ in note() }
            NotificationCenter.default.addObserver(forName: UITextField.textDidChangeNotification, object: nil, queue: .main) { _ in note() }
        }
        for scene in UIApplication.shared.connectedScenes {
            for w in (scene as? UIWindowScene)?.windows ?? [] { watch(w) }
        }
        #endif
    }

    #if os(iOS)
    private static func watch(_ window: UIWindow) {
        if window.gestureRecognizers?.contains(where: { $0 is TouchWatcher }) == true { return }
        window.addGestureRecognizer(TouchWatcher())
    }

    /// Sees every touch begin in its window and never takes one: it fails at once, so buttons, scrolling and text are untouched.
    private final class TouchWatcher: UIGestureRecognizer, UIGestureRecognizerDelegate {
        init() {
            super.init(target: nil, action: nil)
            cancelsTouchesInView = false
            delaysTouchesBegan = false
            delaysTouchesEnded = false
            delegate = self
        }

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
            LockIdleWatch.note()
            state = .failed
        }

        override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { false }
        override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool { false }

        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    }
    #endif
}
