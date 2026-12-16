import XCTest

/// The one-time welcome sheet (`WelcomeGate`, compiled into this bundle on its own): shown until dismissed, then never again.
final class WelcomeGateTests: XCTestCase {
    private var defaults: UserDefaults!
    private let suite = "WelcomeGateTests"

    override func setUp() {
        defaults = UserDefaults(suiteName: suite)
        defaults.removePersistentDomain(forName: suite)
        WelcomeGate.resetRun()
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suite)
        WelcomeGate.resetRun()
    }

    func testShownOnFirstStart() {
        XCTAssertTrue(WelcomeGate.shouldShow(defaults))
    }

    func testNeverAgainAfterDismissed() {
        WelcomeGate.dismiss(defaults)
        XCTAssertTrue(defaults.bool(forKey: WelcomeGate.key))
        // A new run (the app started again) still does not show it.
        WelcomeGate.resetRun()
        XCTAssertFalse(WelcomeGate.shouldShow(defaults))
    }

    func testOncePerRunWhileOnScreen() {
        WelcomeGate.markShown()
        XCTAssertFalse(WelcomeGate.shouldShow(defaults), "a second window must not show it too")
        // Not dismissed (the app was quit with the sheet up): the next start shows it again.
        WelcomeGate.resetRun()
        XCTAssertTrue(WelcomeGate.shouldShow(defaults))
    }

    func testWhatsNewIsTheGuide() {
        XCTAssertEqual(WelcomeGate.whatsNewURL.absoluteString, "https://notiveloapp.com/guide/")
    }
}
