import UIKit
import XCTest

/// Settings → About → Third-party notices (Shell/ThirdPartyNotices.swift) in corpus mode (`-lookState settings-about`): Show notices
/// lists the bundled packages (third-party-notices.json, written by crates/nv-core/build-xcframework.sh), the filter narrows the
/// list, and a package opens to its licence text. Screenshots go to $SHOT_DIR/notices-*.png (see WelcomeSheetTests).
final class ThirdPartyNoticesTests: XCTestCase {
    func testNoticesListPackagesWithTheirLicences() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-previewSignedIn", "YES", "-lookState", "settings-about", "-theme", "light"]
        app.launch()

        let toggle = app.buttons["notices-toggle"]
        XCTAssertTrue(toggle.waitForExistence(timeout: 40), "no Show notices button under Settings > About")
        reveal(toggle, in: app)
        toggle.tap()

        XCTAssertFalse(app.staticTexts["notices-unavailable"].waitForExistence(timeout: 3), "the notices JSON is not in the app bundle")
        let count = app.staticTexts["notices-count"]
        XCTAssertTrue(count.waitForExistence(timeout: 10), "the notices did not load")
        let total = Int(count.label.split(separator: " ").first ?? "") ?? 0
        XCTAssertGreaterThan(total, 20, "too few packages: \(count.label)")
        shot(app, "notices-list")

        let field = app.textFields.firstMatch
        XCTAssertTrue(field.exists, "no filter field")
        field.tap()
        field.typeText("serde_json\n") // Return ends editing, so the keyboard does not cover the list
        let serde = app.buttons["notices-package-serde_json"]
        XCTAssertTrue(serde.waitForExistence(timeout: 5), "serde_json is not listed")
        let filtered = Int(count.label.split(separator: " ").first ?? "") ?? 0
        XCTAssertTrue(filtered >= 1 && filtered < total, "the filter did not narrow the list: \(count.label)")

        serde.tap()
        let text = app.staticTexts["notices-text"]
        XCTAssertTrue(text.waitForExistence(timeout: 5), "serde_json has no licence text")
        XCTAssertTrue(text.label.contains("Permission") || text.label.contains("Apache") || text.label.contains("MIT"),
                      "unexpected licence text: \(text.label.prefix(80))")
        shot(app, "notices-package")
    }

    /// Scroll Settings until the element can be tapped (on the iPhone the notices card is under the About card).
    private func reveal(_ e: XCUIElement, in app: XCUIApplication) {
        var tries = 0
        while !e.isHittable && tries < 6 {
            app.swipeUp()
            tries += 1
        }
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        Thread.sleep(forTimeInterval: 0.6)
        let shot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir = ProcessInfo.processInfo.environment["SHOT_DIR"], !dir.isEmpty {
            let device = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
            try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            try? shot.pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name)-\(device).png"))
        }
    }
}
