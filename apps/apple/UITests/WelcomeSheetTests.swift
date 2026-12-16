import UIKit
import XCTest

/// The one-time "Welcome to the new Notivelo" sheet (Shell/Welcome.swift) in corpus mode (look state "welcome"): the title, the
/// three bullets, What's new and Get started show, and Get started closes it. A screenshot goes to $SHOT_DIR/welcome-<device>.png
/// (scripts/scroll-test.sh sets TEST_RUNNER_SHOT_DIR) and is attached to the test result. The "never again" rule is WelcomeGateTests.
final class WelcomeSheetTests: XCTestCase {
    func testWelcomeShowsAndGetStartedCloses() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-previewSignedIn", "YES", "-lookState", "welcome", "-theme", "light"]
        app.launch()

        let title = app.staticTexts["Welcome to the new Notivelo"]
        XCTAssertTrue(title.waitForExistence(timeout: 40), "the welcome sheet did not show")
        XCTAssertTrue(app.staticTexts["Faster, and built natively for this device."].exists)
        XCTAssertTrue(app.staticTexts["Your notes are in your account, just as you left them."].exists)
        XCTAssertTrue(app.buttons["welcome-whats-new"].exists, "no What's new link")
        let start = app.buttons["welcome-start"]
        XCTAssertTrue(start.exists, "no Get started button")

        Thread.sleep(forTimeInterval: 0.8)
        let shot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = "welcome"
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir = ProcessInfo.processInfo.environment["SHOT_DIR"], !dir.isEmpty {
            let device = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
            try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            try? shot.pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent("welcome-\(device).png"))
        }

        start.tap()
        let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: title)
        XCTAssertEqual(XCTWaiter().wait(for: [gone], timeout: 5), .completed, "Get started did not close the welcome sheet")
    }
}
