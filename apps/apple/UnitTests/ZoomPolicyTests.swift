import CoreGraphics
import XCTest

/// Page zoom only in ink mode (`ZoomPolicy`, compiled into this bundle on its own: no app host needed).
final class ZoomPolicyTests: XCTestCase {
    func testTypingLocksZoomToOne() {
        XCTAssertFalse(ZoomPolicy.allowsZoom(inking: false))
        XCTAssertEqual(ZoomPolicy.range(inking: false), 1...1)
        XCTAssertEqual(ZoomPolicy.range(inking: false, mac: true), 1...1)
    }

    func testInkAllowsThePlatformRange() {
        XCTAssertTrue(ZoomPolicy.allowsZoom(inking: true))
        XCTAssertEqual(ZoomPolicy.range(inking: true), 0.25...4)
        XCTAssertEqual(ZoomPolicy.range(inking: true, mac: true), 0.5...3)
        XCTAssertLessThan(ZoomPolicy.range(inking: true).lowerBound, ZoomPolicy.range(inking: true).upperBound)
    }

    func testLeavingInkResetsToOneAndInkKeepsItsZoom() {
        XCTAssertEqual(ZoomPolicy.scale(2.5, inking: false), 1)
        XCTAssertEqual(ZoomPolicy.scale(0.4, inking: false, mac: true), 1)
        XCTAssertEqual(ZoomPolicy.scale(2.5, inking: true), 2.5)
        XCTAssertEqual(ZoomPolicy.scale(9, inking: true), 4)
        XCTAssertEqual(ZoomPolicy.scale(0.1, inking: true, mac: true), 0.5)
    }
}
