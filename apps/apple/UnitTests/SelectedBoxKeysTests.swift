import XCTest

/// The keys of a box selected as a whole (`SelectedBoxKeys`, compiled into this bundle on its own): reading order for Tab
/// and the arrow nudge, as the web's `adjacentBox`, `nudge` and `nudgeOnGrid`.
final class SelectedBoxKeysTests: XCTestCase {
    private let boxes = [
        SelectedBoxKeys.Spot(id: "low", x: 0, y: 300),
        SelectedBoxKeys.Spot(id: "right", x: 400, y: 40),
        SelectedBoxKeys.Spot(id: "left", x: 20, y: 40),
    ]

    func testReadingOrderIsTopToBottomThenLeftToRight() {
        XCTAssertEqual(SelectedBoxKeys.readingOrder(boxes), ["left", "right", "low"])
    }

    func testTabGoesToTheNextBoxAndStopsAtTheEnds() {
        XCTAssertEqual(SelectedBoxKeys.adjacent(to: "left", in: boxes, back: false), "right")
        XCTAssertEqual(SelectedBoxKeys.adjacent(to: "right", in: boxes, back: false), "low")
        XCTAssertNil(SelectedBoxKeys.adjacent(to: "low", in: boxes, back: false))
        XCTAssertEqual(SelectedBoxKeys.adjacent(to: "low", in: boxes, back: true), "right")
        XCTAssertNil(SelectedBoxKeys.adjacent(to: "left", in: boxes, back: true))
        XCTAssertNil(SelectedBoxKeys.adjacent(to: "gone", in: boxes, back: false))
    }

    func testArrowsMoveTenPointsAndOneWithShift() {
        var to = SelectedBoxKeys.nudged(x: 100, y: 50, arrow: .right, fine: false, ruled: false, unit: 28)
        XCTAssertEqual(to.x, 110); XCTAssertEqual(to.y, 50)
        to = SelectedBoxKeys.nudged(x: 100, y: 50, arrow: .left, fine: true, ruled: false, unit: 28)
        XCTAssertEqual(to.x, 99); XCTAssertEqual(to.y, 50)
        to = SelectedBoxKeys.nudged(x: 100, y: 50, arrow: .down, fine: false, ruled: false, unit: 28)
        XCTAssertEqual(to.x, 100); XCTAssertEqual(to.y, 60)
        to = SelectedBoxKeys.nudged(x: 100, y: 50, arrow: .up, fine: true, ruled: false, unit: 28)
        XCTAssertEqual(to.x, 100); XCTAssertEqual(to.y, 49)
    }

    func testABoxNeverLeavesThePageAtTheTopOrLeft() {
        var to = SelectedBoxKeys.nudged(x: 4, y: 3, arrow: .left, fine: false, ruled: false, unit: 28)
        XCTAssertEqual(to.x, 0); XCTAssertEqual(to.y, 3)
        to = SelectedBoxKeys.nudged(x: 4, y: 3, arrow: .up, fine: false, ruled: false, unit: 28)
        XCTAssertEqual(to.x, 4); XCTAssertEqual(to.y, 0)
    }

    func testOnARuledPageUpAndDownGoAWholeLine() {
        var to = SelectedBoxKeys.nudged(x: 10, y: 60, arrow: .down, fine: true, ruled: true, unit: 28)
        XCTAssertEqual(to.x, 10); XCTAssertEqual(to.y, 84) // 60 snaps to 56, then one line down
        to = SelectedBoxKeys.nudged(x: 10, y: 56, arrow: .up, fine: false, ruled: true, unit: 28)
        XCTAssertEqual(to.y, 28)
        to = SelectedBoxKeys.nudged(x: 10, y: 0, arrow: .up, fine: false, ruled: true, unit: 28)
        XCTAssertEqual(to.y, 0)
        to = SelectedBoxKeys.nudged(x: 10, y: 56, arrow: .right, fine: false, ruled: true, unit: 28)
        XCTAssertEqual(to.x, 20); XCTAssertEqual(to.y, 56)
    }
}
