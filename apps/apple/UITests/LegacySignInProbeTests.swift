import XCTest

/// The sign-in import's keychain side inside the real app (its entitlements and default access group; the hostless unit bundle
/// has no keychain): items planted as the Capacitor plugin and the Tauri `keyring` crate write them are found, forked (a
/// stand-in, no network) and deleted. `LegacySignIn.probe()`, DEBUG builds only.
final class LegacySignInProbeTests: XCTestCase {
    func testPlantedOldItemsTakeTheImportPath() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-legacyImportProbe", "YES"]
        app.launch()
        let label = app.staticTexts["legacy-probe"]
        XCTAssertTrue(label.waitForExistence(timeout: 40), "no probe label")
        let done = NSPredicate(format: "label != 'probing'")
        XCTAssertEqual(XCTWaiter().wait(for: [expectation(for: done, evaluatedWith: label)], timeout: 10), .completed)
        // CI builds the simulator app with CODE_SIGNING_ALLOWED=NO: no entitlements, so no keychain (errSecMissingEntitlement).
        // Run it from Xcode (signed) to exercise the keychain.
        if label.label == "plant failed -34018" { throw XCTSkip("unsigned build: no keychain") }
        XCTAssertEqual(label.label, "ok capacitor,tauri")
    }
}
