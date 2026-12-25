import XCTest

/// Locked pages lock again when nobody is there (`LockIdleRule`, compiled into this bundle on its own).
final class LockIdleRuleTests: XCTestCase {
    private let minute: TimeInterval = 60

    func testNothingToDoRightAfterUnlocking() {
        XCTAssertEqual(LockIdleRule.next(now: 5, lastActivity: 0, lastKeepAlive: 0), .wait)
    }

    func testActivityIsKeptAliveAtMostOnceAMinute() {
        XCTAssertEqual(LockIdleRule.next(now: 30, lastActivity: 20, lastKeepAlive: 0), .wait)
        XCTAssertEqual(LockIdleRule.next(now: 60, lastActivity: 20, lastKeepAlive: 0), .keepAlive)
    }

    func testNoKeepAliveWithoutActivitySinceTheLastOne() {
        XCTAssertEqual(LockIdleRule.next(now: 4 * minute, lastActivity: 30, lastKeepAlive: 60), .wait)
    }

    func testAnUnattendedOpenPageLocksAfterTheIdleTime() {
        XCTAssertEqual(LockIdleRule.next(now: 5 * minute - 1, lastActivity: 0, lastKeepAlive: 0), .wait)
        XCTAssertEqual(LockIdleRule.next(now: 5 * minute, lastActivity: 0, lastKeepAlive: 0), .lock)
    }

    func testTheIdleTimeCanBeGivenAndZeroMeansFiveMinutes() {
        XCTAssertEqual(LockIdleRule.next(now: 2 * minute, lastActivity: 0, lastKeepAlive: 0, idle: 2 * minute), .lock)
        XCTAssertEqual(LockIdleRule.next(now: 4 * minute, lastActivity: 0, lastKeepAlive: 0, idle: 0), .wait)
    }
}
