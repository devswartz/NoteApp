import XCTest

/// Which pages a page row's "Move to…" moves (`MoveSelection`, compiled into this bundle on its own).
final class MoveSelectionTests: XCTestCase {
    func testARowAmongSeveralSelectedPagesMovesThemAllInSelectionOrder() {
        XCTAssertEqual(MoveSelection.pageIds(row: "p2", selection: ["p3", "p1", "p2"]), ["p3", "p1", "p2"])
    }

    func testARowOutsideTheSelectionMovesAlone() {
        XCTAssertEqual(MoveSelection.pageIds(row: "p9", selection: ["p1", "p2"]), ["p9"])
    }

    func testWithoutASelectionOrWithOnlyThisRowSelectedTheRowMovesAlone() {
        XCTAssertEqual(MoveSelection.pageIds(row: "p1", selection: []), ["p1"])
        XCTAssertEqual(MoveSelection.pageIds(row: "p1", selection: ["p1"]), ["p1"])
    }

    func testOneOtherSelectedPageIsNotTakenAlong() {
        XCTAssertEqual(MoveSelection.pageIds(row: "p1", selection: ["p2"]), ["p1"])
    }
}
