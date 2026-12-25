import XCTest

/// Signing out with unsent changes (`SignOutStep`, compiled into this bundle on its own): ask only when some are left.
final class SignOutStepTests: XCTestCase {
    func testNothingUnsentSignsOutWithoutAsking() {
        XCTAssertNil(SignOutStep.after(unsent: 0))
    }

    func testUnsentChangesAreAskedAbout() {
        XCTAssertEqual(SignOutStep.after(unsent: 1), .unsynced(1, locked: false))
        XCTAssertEqual(SignOutStep.after(unsent: 12), .unsynced(12, locked: false))
    }

    func testEditsOnALockedPageAreAskedAboutAsLost() {
        XCTAssertEqual(SignOutStep.after(unsent: 1, locked: true), .unsynced(1, locked: true))
        XCTAssertNil(SignOutStep.after(unsent: 0, locked: false))
    }
}
