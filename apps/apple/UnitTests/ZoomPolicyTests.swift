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

    // MARK: Narrow windows never overlap boxes (`PushDown`, compiled into this bundle too)

    private func box(_ id: String, x: CGFloat = 0, y: CGFloat, w: CGFloat = 600, h: CGFloat, squeezed: Bool = false) -> PushDown.Box {
        PushDown.Box(id: id, x: x, y: y, w: w, h: h, squeezed: squeezed)
    }

    func testWideWindowMovesNothing() {
        // The AI connector's column of wide boxes at full width: no box is squeezed, every y stays.
        let ys = PushDown.ys([box("a", y: 0, h: 100), box("b", y: 124, h: 80), box("c", y: 228, h: 40)])
        XCTAssertEqual(ys, ["a": 0, "b": 124, "c": 228])
    }

    func testSqueezedWideBoxPushesTheColumnDown() {
        // "a" re-wrapped to 200 high: "b" goes 16 under it, and "c" under the pushed "b" (input order does not matter).
        let ys = PushDown.ys([box("c", y: 228, h: 40, squeezed: true), box("a", y: 0, h: 200, squeezed: true), box("b", y: 124, h: 80, squeezed: true)])
        XCTAssertEqual(ys, ["a": 0, "b": 216, "c": 312])
    }

    func testOnlyBoxesSharingColumnsArePushed() {
        let ys = PushDown.ys([
            box("wide", x: 0, y: 0, w: 300, h: 200, squeezed: true),
            box("right", x: 320, y: 50, w: 200, h: 40),
            box("under", x: 100, y: 60, w: 100, h: 40),
        ])
        XCTAssertEqual(ys["right"], 50)
        XCTAssertEqual(ys["under"], 216)
    }

    func testOnlySqueezedOrPushedBoxesPush() {
        // "a" overlaps "b" in the document but is not squeezed: left as stored. "c" starts at the same y as "a": not pushed by it,
        // and as a squeezed box it ends (20) above "b" (100), so "b" stays.
        let ys = PushDown.ys([box("a", y: 0, h: 300), box("b", y: 100, h: 40), box("c", x: 0, y: 0, w: 100, h: 20, squeezed: true)])
        XCTAssertEqual(ys, ["a": 0, "b": 100, "c": 0])
    }
}
